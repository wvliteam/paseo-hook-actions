import { isCompactAction } from "../shared/rules";
import { randomUUID } from "node:crypto";
import type { PaseoApi } from "@getpaseo/client";
import type { RecoverySettings, RecoveryStatus } from "../shared/contracts";
import { matchRecoveryRule, matchesRuleError } from "../shared/rules";
import { assertIdle, assertUsable, bounded, configHash, delay, Inbox, inputTurnId, latestInput, runRecovery, Stop, userSeq } from "./recovery";
import { hash, Store, terminal, type Journal } from "./store";
import { sessionFor } from "./paseo-session";
import type { Session, TurnEvent } from "./types";

type Running = { abort: AbortController; inbox?: Inbox; done: Promise<void> };
export class Controller {
  private running = new Map<string, Running>();
  private compactCount = 0;
  private stopped = false;
  private bootstrap: Promise<void> | undefined;
  constructor(readonly store: Store, readonly settings: () => Promise<RecoverySettings>, readonly pollMs = 2000) {}

  connect(paseo: PaseoApi) {
    this.bootstrap ??= this.reconcile(paseo).catch(error => {
      this.bootstrap = undefined;
      throw error;
    });
    return this.bootstrap;
  }
  private async reconcile(paseo: PaseoApi) {
    for (const record of await this.store.list()) {
      if (terminal.has(record.phase)) continue;
      const release = await this.store.acquire(record.agentId);
      try {
        record.phase = record.compactSentAt || record.resumeSentAt ? "uncertain" : "paused";
        record.reason = "插件重新加载后已暂停，先核对原会话状态；未自动重发消息";
        record.updatedAt = Date.now();
        await this.store.write(record);
        void sessionFor(paseo, record.agentId).publish(record).catch(() => {});
      } finally { await release(); }
    }
  }
  turn(event: TurnEvent, session: Session) {
    const worker = this.running.get(event.agent.id);
    if (worker) { worker.inbox?.turn(event); return; }
    if (this.stopped || event.agent.background || event.outcome.kind !== "failed") return;
    this.start(event, session, false);
  }
  private start(event: TurnEvent, session: Session, manual: boolean) {
    if (this.running.has(session.id) || this.stopped) return;
    const worker: Running = { abort: new AbortController(), done: Promise.resolve() };
    this.running.set(session.id, worker);
    worker.done = this.execute(event, session, manual, worker)
      .catch(() => console.error("Recovery worker stopped before dispatch", { agentId: session.id }))
      .finally(() => this.running.delete(session.id));
  }
  private async execute(event: TurnEvent, session: Session, manual: boolean, worker: Running) {
    const signal = worker.abort.signal;
    const read = <T>(promise: Promise<T>) => bounded(promise, signal);
    const release = await this.store.acquire(session.id);
    let ownsSlot = false;
    const releaseSlot = () => { if (ownsSlot) { this.compactCount--; ownsSlot = false; } };
    try {
      let settings = await this.settings();
      const agent = await read(session.snapshot());
      assertUsable(agent, settings); assertIdle(agent);
      if (event.outcome.kind !== "failed") return;
      const errorCandidates = [event.outcome.error];
      if (agent.lastError && event.outcome.error.message &&
          (agent.lastError.includes(event.outcome.error.message) || event.outcome.error.message.includes(agent.lastError))) {
        // Some adapters expose only the outer proxy error in the hook and retain the
        // complete structured [System Error] envelope in the agent snapshot.
        errorCandidates.push({ message: agent.lastError });
      }
      const matchedRule = matchRecoveryRule(settings.rules, agent.provider, errorCandidates);
      const rule = matchedRule ? structuredClone(matchedRule) : undefined;
      if (!rule || !agent.lastError || !(matchesRuleError(rule, { message: agent.lastError }, agent.provider) ||
        (event.outcome.error.message === agent.lastError && matchesRuleError(rule, event.outcome.error, agent.provider)))) return;
      const page = await read(session.page());
      if (page.error || page.reset || page.gap || page.staleCursor) throw new Stop("paused", "无法定位失败时间线");
      const lastUser = userSeq(page.entries);
      if (lastUser < 0) throw new Stop("paused", "无法定位失败前的用户输入");
      const old = await this.store.read(session.id);
      const input = latestInput(page.entries);
      if (event.turnId && inputTurnId(input, old) !== event.turnId) return;
      const errors = page.entries.filter(entry => {
        if (entry.item.type === "error") return matchesRuleError(rule, { message: entry.item.message }, agent.provider);
        if (entry.item.type === "assistant_message" && entry.item.text.startsWith("[System Error]")) {
          return matchesRuleError(rule, { message: entry.item.text }, agent.provider);
        }
        return false;
      });
      const lastErrorSeq = errors.at(-1)?.seqEnd;
      if (!event.turnId && (lastErrorSeq === undefined || lastErrorSeq < lastUser)) return;
      const key = hash(`${session.id}:${event.turnId ?? `${page.epoch}:${lastErrorSeq}:${lastUser}`}`);
      const supersedesUncertain = old?.phase === "uncertain" && !!event.turnId &&
        event.turnId !== old.failedTurnId && event.turnId !== old.resumeTurnId &&
        page.epoch === old.epoch && !!input &&
        input.seqEnd > Math.max(old.baselineSeq, old.resumeUserSeq ?? old.baselineSeq) &&
        inputTurnId(input, old) === event.turnId;
      if (!manual && old && (old.processed.includes(key) || old.phase === "tripped" ||
        (!terminal.has(old.phase) && old.phase !== "uncertain") ||
        (old.phase === "uncertain" && !supersedesUncertain))) return;
      const attempts = (old?.attempts ?? []).filter(at => Date.now() - at < 3600000);
      if (attempts.length >= settings.maxRecoveriesPerHourPerAgent) {
        if (old) { old.phase = "tripped"; old.reason = "已达到每小时恢复次数限制"; old.updatedAt = Date.now(); await this.store.write(old); await session.publish(old); }
        return;
      }
      const incidentId = manual ? `${key}-${randomUUID()}` : key;
      const record: Journal = {
        schemaVersion: 1, agentId: session.id, provider: agent.provider, incidentId, phase: "detected",
        failedTurnId: event.turnId, epoch: page.epoch, baselineSeq: page.window.maxSeq,
        userSeq: lastUser, configHash: configHash(agent),
        compactMessageId: `tlr-compact-${incidentId}`, resumeMessageId: `tlr-resume-${incidentId}`,
        rule,
        lastFailure: event.turnId && input ? {
          turnId: event.turnId, inputSeq: input.seqEnd,
          messageHash: hash(event.outcome.error.message), code: event.outcome.error.code,
        } : undefined,
        resumeTurnId: null, resumeUserSeq: null, compactSentAt: null, resumeSentAt: null,
        attempts: [...attempts, Date.now()], processed: [...(old?.processed ?? []), key].slice(-128),
        startedAt: Date.now(), updatedAt: Date.now(), reason: "",
      };
      await this.store.write(record);
      void session.publish(record).catch(() => {});
      worker.inbox = new Inbox(record, rule);
      const needsCompact = rule.actions.some(isCompactAction);
      if (needsCompact) {
        while (this.compactCount >= settings.maxConcurrentCompactions) {
          await delay(this.pollMs, signal); settings = await this.settings();
          assertUsable(await read(session.snapshot()), settings);
        }
        this.compactCount++; ownsSlot = true;
      }
      await runRecovery(session, this.store, record, worker.inbox, rule, this.settings, signal, { pollMs: this.pollMs, releaseCompact: releaseSlot });
    } finally { releaseSlot(); await release(); }
  }
  async inspect(agentId: string): Promise<RecoveryStatus> {
    const record = await this.store.read(agentId);
    if (!record) return { agentId, incidentId: "", phase: "idle", updatedAt: Date.now(), reason: "尚无轮次上限恢复记录" };
    return record;
  }
  async retry(session: Session): Promise<RecoveryStatus> {
    if (this.running.has(session.id)) return this.inspect(session.id);
    const abort = new AbortController();
    const agent = await bounded(session.snapshot(), abort.signal);
    const settings = await this.settings();
    assertUsable(agent, settings); assertIdle(agent);
    const old = await this.store.read(session.id);
    if (!agent.lastError) throw new Error("当前会话没有匹配已启用恢复规则的错误");
    const error: { message: string; code?: string } = { message: agent.lastError };
    let turnId: string | null = null;
    const evidence = old?.lastFailure;
    if (old && evidence?.code && old.provider === agent.provider && evidence.messageHash === hash(agent.lastError)) {
      const page = await bounded(session.page(), abort.signal);
      const input = latestInput(page.entries);
      if (!page.error && !page.reset && !page.gap && !page.staleCursor && !page.hasNewer &&
          page.epoch === old.epoch && input?.seqEnd === evidence.inputSeq && inputTurnId(input, old) === evidence.turnId) {
        error.code = evidence.code;
        turnId = evidence.turnId;
      }
    }
    const rule = matchRecoveryRule(settings.rules, agent.provider, error);
    if (!rule) throw new Error("当前会话没有匹配已启用恢复规则的错误");
    if (old?.phase === "uncertain") {
      const page = await bounded(session.after(old.epoch, old.baselineSeq), abort.signal);
      if (page.error || page.epoch !== old.epoch || page.gap || page.staleCursor || page.hasNewer) throw new Error("仍无法确认上次操作结果，请先检查原会话");
      const previousRule = old.rule ?? rule;
      const requiresCompact = previousRule.actions.some(isCompactAction);
      const confirmed = old.resumeSentAt
        ? page.entries.some(e => e.seqEnd > (old.resumeUserSeq ?? Infinity) && e.item.type === "error" && matchesRuleError(previousRule, { message: e.item.message }, agent.provider))
        : requiresCompact && page.entries.some(e => e.item.type === "compaction" && e.item.status === "completed");
      if (!confirmed) throw new Error("上次命令是否结束尚不确定，不能重复提交");
    }
    const event: TurnEvent = { agent: {
      id: agent.id, workspaceId: agent.workspaceId ?? null, parentAgentId: null,
      provider: agent.provider, cwd: agent.cwd, title: agent.title, background: agent.background ?? false, metadata: agent.metadata ?? {},
    }, turnId, outcome: { kind: "failed", error } };
    this.start(event, session, true);
    return { agentId: session.id, incidentId: old?.incidentId ?? "", phase: "checking", updatedAt: Date.now(), reason: "已登记手动恢复请求" };
  }
  async cancel(agentId: string, session?: Session): Promise<RecoveryStatus> {
    const worker = this.running.get(agentId);
    if (worker) { worker.abort.abort(); await worker.done; }
    const record = await this.store.read(agentId);
    if (record && !["recovered", "tripped"].includes(record.phase)) {
      record.phase = record.compactSentAt || record.resumeSentAt ? "uncertain" : "paused";
      record.reason = "已取消自动续执行；已提交的操作可能继续运行"; record.updatedAt = Date.now();
      await this.store.write(record);
      if (session) await session.publish(record);
    }
    return this.inspect(agentId);
  }
  disable() { for (const worker of this.running.values()) worker.abort.abort(); }
  async dispose() { this.stopped = true; this.disable(); await Promise.allSettled([...this.running.values()].map(w => w.done)); }
  async waitIdle() { await Promise.allSettled([...this.running.values()].map(w => w.done)); }
}
