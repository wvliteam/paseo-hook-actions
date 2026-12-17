import type { ObservationReasonCode } from "../shared/rule-observation";
import { snapshotContract } from "../shared/execution-contract";
import { correlatedFailure } from "../shared/error";
import { canonicalType, completionFor, isModelAction } from "../shared/action-bindings";
import { HookRunner } from "./hook-runner";
import { RuleObservation } from "./rule-observation";
import { isCompletePage, messageIds } from "./prompt-tracker";
import { boundList, failureFields, renderActions, resolveFailure } from "../shared/hook-actions";
import { runThresholdCompact } from "./compact";
import { randomUUID } from "node:crypto";
import type { PaseoApi } from "./sdk-types";
import { STATUS_KEY, type HookExecutionStatus, type RecoverySettings, type RecoveryStatus } from "../shared/contracts";
import { isSessionUpdate, matchesRuleError, selectRecoveryRule, stepIdentity } from "../shared/rules";
import { assertIdle, assertUsable, bounded, hasUnconfirmedSubmission, Inbox, inputTurnId, latestInput, ruleVersion, runRecovery, sessionConfigHash, Stop, userSeq } from "./recovery";
import { hash, Store, terminal, type Journal } from "./store";
import { hookExecutionStatusForRecovery, publishHookExecutionSafely, sessionFor } from "./paseo-session";
import { REGEX_BUDGET_REASON, RegexBudgetExceeded, RegexWorkBudget } from "../shared/safe-regex";
import { DeliveryUncertain, type Session, type TurnEvent } from "./types";

type Running = {
  abort: AbortController;
  inbox?: Inbox;
  done: Promise<void>;
  feedback: boolean;
  queued: { event: TurnEvent; session: Session }[];
};

type OwnedLocks = {
  release: () => Promise<void>;
  releaseWorkflow: () => Promise<void>;
};

type Retrying = {
  abort: AbortController;
  done: Promise<void>;
  queued: { event: TurnEvent; session: Session }[];
};

function publishHookReminder(session: Session, status: HookExecutionStatus) {
  publishHookExecutionSafely(session, status);
}

async function hasRetryEvidence(
  record: Journal, session: Session, signal: AbortSignal, matchesFailure: (message: string) => boolean,
) {
  // Do not fall back to an earlier model step if the last submission was feedback.
  const step = record.steps?.findLast(s => s.submission !== undefined);
  if (record.steps) {
    if (!step?.deliveryId || step.state === "已完成" || !isModelAction({ type: step.type })) return false;
    if (record.steps.some(s => s !== step && s.submission !== undefined && s.state !== "已完成")) return false;
  } else if (record.rule?.actions.some(isSessionUpdate)) return false;

  // Pre-step journals only had the command/prompt IDs. Require the same
  // delivery-specific timeline proof for them as for current records.
  const compact = step ? canonicalType({ type: step.type }) === "command" : record.resumeSentAt === null;
  const delivery = compact ? record.compactMessageId : record.resumeMessageId;
  if (!delivery || (step && step.deliveryId !== delivery)) return false;
  if (compact ? record.compactSentAt === null || record.resumeSentAt !== null : record.resumeSentAt === null) return false;
  const observation = step?.observation;
  const cursor = observation?.baselineSeq ?? record.baselineSeq;
  if (!Number.isSafeInteger(cursor) || cursor < record.baselineSeq ||
      (observation?.epoch !== undefined && observation.epoch !== record.epoch)) return false;
  const page = await bounded(session.after(record.epoch, cursor), signal);
  if (!isCompletePage(page) || page.epoch !== record.epoch) throw new Error("仍无法确认上次操作结果，请先检查原会话");

  const input = latestInput(page.entries);
  if (!input || input.seqEnd <= cursor || !messageIds(input).includes(delivery) ||
      (observation?.inputSeq !== undefined && observation.inputSeq !== input.seqEnd)) return false;
  const turnId = input.turnId ?? (observation?.inputSeq === input.seqEnd ? observation.turnId : undefined);
  if (observation?.turnId && turnId !== observation.turnId) return false;
  if (compact) {
    return page.entries.some(e => e.seqStart > input.seqEnd && e.item.type === "compaction" &&
      e.item.trigger === "manual" && e.item.status === "completed" && (!turnId || !e.turnId || e.turnId === turnId));
  }
  if (!turnId || (record.resumeTurnId && record.resumeTurnId !== turnId) ||
      (record.resumeUserSeq !== null && record.resumeUserSeq !== input.seqEnd)) return false;
  return page.entries.some(e => e.seqStart > input.seqEnd && e.turnId === turnId &&
    e.item.type === "error" && matchesFailure(e.item.message));
}

export class Controller {
  private running = new Map<string, Running>();
  private retrying = new Map<string, Retrying>();
  private pendingRetries = new Set<Promise<void>>();
  private compactCount = 0;
  private readonly compactCapacityListeners = new Set<() => void>();
  private thresholdInboxes = new Map<string, Inbox>();
  private stopped = false;
  private bootstrap: Promise<void> | undefined;
  readonly hooks: HookRunner;
  readonly observation = new RuleObservation();
  constructor(readonly store: Store, readonly settings: () => Promise<RecoverySettings>, readonly pollMs = 2000, readonly compactAbsoluteCapMs?: number) {
    this.hooks = new HookRunner(store, settings, agent => this.busy(agent), this.compactOwned.bind(this), { observation: this.observation });
  }

  private tryAcquireCompact(limit: number): (() => void) | undefined {
    if (this.stopped || this.compactCount >= limit) return;
    this.compactCount++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.compactCount--;
      if (this.stopped) return;
      for (const listener of this.compactCapacityListeners) {
        try { listener(); } catch { console.error("Unable to wake compact capacity waiter"); }
      }
    };
  }

  reserveThresholdCompact(limit: number) { return this.tryAcquireCompact(limit); }

  onCompactCapacityReleased(listener: () => void): () => void {
    if (this.stopped) return () => {};
    this.compactCapacityListeners.add(listener);
    return () => { this.compactCapacityListeners.delete(listener); };
  }

  async compact(session: Session, messageId: string, signal: AbortSignal, eligible: () => Promise<boolean>, startTimer?: () => () => void, reservation?: () => void) {
    let releaseWorkflow: (() => Promise<void>) | undefined;
    try {
      releaseWorkflow = await this.store.claimWorkflow(session.id, "compact");
      return await this.compactOwned(session, messageId, signal, eligible, startTimer, reservation);
    } finally {
      try { await releaseWorkflow?.(); } finally { reservation?.(); }
    }
  }

  private async compactOwned(session: Session, messageId: string, signal: AbortSignal, eligible: () => Promise<boolean>, startTimer?: () => () => void, reservation?: () => void) {
    const settings = await this.settings();
    let releaseCapacity: (() => void) | undefined;
    let clearOnExit = false;
    try {
      releaseCapacity = reservation ?? this.tryAcquireCompact(settings.maxConcurrentCompactions);
      if (!releaseCapacity) throw new Error("压缩并发数已达上限");
      await runThresholdCompact(session, messageId, settings, signal, this.pollMs, async () => {
        if (!await eligible()) throw new Error("压缩条件已发生变化");
        const baseline = this.thresholdInboxes.get(session.id)!.record;
        await this.store.rememberRecoveryMessage(session.id, messageId);
        await this.store.writeThreshold(session.id, { messageId, epoch: baseline.epoch, baselineSeq: baseline.baselineSeq, startedAt: Date.now() });
        clearOnExit = true;
      }, inbox => this.thresholdInboxes.set(session.id, inbox), this.compactAbsoluteCapMs, startTimer);
    } catch (error) {
      // An ambiguous SDK submission keeps ownership after the in-process worker exits.
      if (error instanceof DeliveryUncertain) clearOnExit = false;
      throw error;
    } finally {
      this.thresholdInboxes.delete(session.id);
      releaseCapacity?.();
      if (clearOnExit) await this.store.clearThreshold(session.id);
    }
  }

  async thresholdStatus(agentId: string): Promise<RecoveryStatus | null> {
    const record = await this.store.thresholdSubmission(agentId);
    if (!record || this.thresholdInboxes.has(agentId)) return null;
    return { agentId, incidentId: record.messageId, updatedAt: record.startedAt, phase: "uncertain", reason: "阈值压缩结果待确认，请核对原会话" };
  }

  async releaseThreshold(session: Session, expectedId: string): Promise<boolean> {
    const previous = await this.store.thresholdSubmission(session.id);
    if (!previous || previous.messageId !== expectedId) return false;
    const release = await this.store.claimWorkflow(session.id, "inspectThreshold");
    try {
      const record = await this.store.thresholdSubmission(session.id);
      if (!record || record.messageId !== expectedId) return false;
      const signal = new AbortController().signal;
      let page = await bounded(session.after(record.epoch, record.baselineSeq), signal);
      if (page.hasNewer) page = await bounded(session.page(), signal);
      if (!isCompletePage(page) || page.epoch !== record.epoch) throw new Error("时间线不完整，仍无法核对阈值压缩");
      const entries = page.entries.filter(e => e.seqEnd > record.baselineSeq);
      const ownInput = entries.find(e => messageIds(e).includes(expectedId));
      const afterOwn = ownInput ? entries.filter(e => e.seqEnd > ownInput.seqEnd) : [];
      const nextInput = afterOwn.find(e => latestInput([e]));
      const manualEnd = afterOwn.some(e => (!nextInput || e.seqEnd < nextInput.seqStart) &&
        e.item.type === "compaction" && e.item.trigger !== "auto" && e.item.status === "completed");
      const latest = latestInput(entries);
      // A later verified user turn is also a superseding boundary. Never treat an
      // idle snapshot, a bare automatic compaction, or an unrelated callback as proof.
      const laterUser = latest?.item.type === "user_message" && !!latest.turnId &&
        entries.some(e => e.seqEnd > latest.seqEnd && e.turnId === latest.turnId && (e.item.type === "assistant_message" || e.item.type === "error")) &&
        await this.store.isUserInput(session.id, messageIds(latest), latest.turnId);
      if (!manualEnd && !laterUser) throw new Error("尚未找到对应压缩的结束证据，或此后已核实的用户轮次");
      assertIdle(await bounded(session.snapshot(), signal));
      await this.store.clearThreshold(session.id);
      return true;
    } finally { await release(); }
  }

  connect(paseo: PaseoApi, session = (id: string) => sessionFor(paseo, id)) {
    this.bootstrap ??= this.reconcile(session, paseo.agents).catch(error => {
      this.bootstrap = undefined;
      throw error;
    });
    return this.bootstrap;
  }
  private async reconcile(session: (id: string) => Session, agents: PaseoApi["agents"]) {
    await this.hooks.prompts.restore(session, agents);
    for (const candidate of await this.store.list()) {
      if (this.stopped) return;
      try {
        await this.pauseInterrupted(candidate, "reload", session);
      } catch {
        console.error("Skipped recovery journal during reconcile", { agentId: candidate.agentId });
      }
    }
  }
  private async pauseInterrupted(candidate: Journal, source: "reload" | "cancel", session: (id: string) => Session | undefined) {
    const release = await this.store.acquire(candidate.agentId);
    try {
      const record = await this.store.read(candidate.agentId);
      if (this.stopped || !record || record.incidentId !== candidate.incidentId) return;
      if (terminal.has(record.phase)) {
        if (source === "reload") await this.store.pruneExpired(record);
        return;
      }
      record.phase = hasUnconfirmedSubmission(record) ? "uncertain" : "paused";
      record.reason = source === "reload"
        ? "插件重新加载后已暂停，先核对原会话状态；未自动重发消息"
        : "已取消自动续执行；已提交的操作可能继续运行";
      record.updatedAt = Date.now();
      await this.store.write(record);
      if (this.stopped) return;
      const published = session(record.agentId)?.publish(record);
      if (source === "cancel") await published;
      else void published?.catch(() => {});
    } finally { await release(); }
  }
  busy(agentId: string) {
    const worker = this.running.get(agentId);
    return (!!worker && !worker.feedback) || this.thresholdInboxes.has(agentId) || this.retrying.has(agentId);
  }
  observeTurn(event: TurnEvent) {
    const inbox = this.running.get(event.agent.id)?.inbox ?? this.thresholdInboxes.get(event.agent.id);
    inbox?.turn(event);
    return !!inbox;
  }
  turn(event: TurnEvent, session: Session) {
    if (this.observeTurn(event)) return;
    if (this.stopped || event.agent.background || event.outcome.kind !== "failed") return;
    const worker = this.running.get(session.id);
    if (worker) {
      this.observation.recordFor(this.observation.ticket(event), "deferred", { reasonCode: "workflow-active" });
      worker.queued.push({ event, session }); return;
    }
    const pendingRetry = this.retrying.get(session.id);
    if (pendingRetry) {
      this.observation.recordFor(this.observation.ticket(event), "deferred", { reasonCode: "workflow-active" });
      pendingRetry.queued.push({ event, session }); return;
    }
    this.start(event, session, false);
  }
  private async publishFallbackStatus(session: Session, minUpdatedAt: number) {
    let status: RecoveryStatus;
    try {
      const current = await this.inspect(session.id);
      status = {
        agentId: current.agentId,
        incidentId: current.incidentId,
        phase: current.phase,
        updatedAt: Math.max(current.updatedAt, Date.now(), minUpdatedAt),
        reason: current.reason,
      };
    } catch {
      status = {
        agentId: session.id,
        incidentId: "",
        phase: "uncertain",
        updatedAt: Math.max(Date.now(), minUpdatedAt),
        reason: "恢复记录无法读取，不能确认手动恢复状态；请先核对原会话。",
      };
    }
    if (session.setMetadata) {
      await session.setMetadata({ [STATUS_KEY]: status }).catch(() => {});
    } else {
      await session.publish(status).catch(() => {});
    }
  }
  private start(
    event: TurnEvent,
    session: Session,
    manual: boolean,
    owned?: OwnedLocks,
    queued: { event: TurnEvent; session: Session }[] = [],
    manualAckAt?: number,
  ): boolean {
    if (this.running.has(session.id) || this.stopped) return false;
    const worker: Running = { abort: new AbortController(), done: Promise.resolve(), feedback: false, queued: [...queued] };
    this.running.set(session.id, worker);
    let current: { event: TurnEvent; session: Session; manual: boolean; owned?: OwnedLocks } = { event, session, manual, owned };
    let pendingManualAck = manual;
    const drain = async () => {
      try {
        while (!worker.abort.signal.aborted) {
          worker.feedback = false;
          const locks = current.owned;
          current.owned = undefined;
          await this.execute(current.event, current.session, current.manual, worker, locks, () => { pendingManualAck = false; });
          const next = worker.queued.shift();
          if (!next) return;
          current = { ...next, manual: false };
        }
      } finally {
        const remaining = current.owned;
        current.owned = undefined;
        if (remaining) {
          try { await remaining.releaseWorkflow(); } finally { await remaining.release(); }
        }
      }
    };
    worker.done = drain()
      .catch(async error => {
        if (worker.abort.signal.aborted || error instanceof Stop && error.silent) return;
        const failed = current;
        console.error("Recovery worker stopped before dispatch", { agentId: failed.session.id });
        let journal: Journal | null = null;
        let unreadable = false;
        try { journal = await this.store.read(failed.session.id); } catch { unreadable = true; }
        const executionId = failed.event.turnId ? hash(failed.session.id + ":" + failed.event.turnId) : hash(failed.session.id + ":recovery:" + Date.now());
        const matching = journal && failed.event.turnId && journal.failedTurnId === failed.event.turnId ? journal : null;
        if (matching && ["recovered", "accepted", "paused", "uncertain", "tripped"].includes(matching.phase)) {
          publishHookReminder(failed.session, hookExecutionStatusForRecovery(matching));
        } else if (matching) {
          const hasSubmission = matching.steps?.some(step => step.submission !== undefined) ?? false;
          const uncertain = hasUnconfirmedSubmission(matching);
          publishHookReminder(failed.session, {
            executionId: matching.incidentId,
            state: uncertain ? "uncertain" : "failed",
            updatedAt: Date.now(),
            summary: uncertain
              ? "提交结果无法确认，未自动重发；请先核对原会话。"
              : hasSubmission
                ? "自动恢复已停止；请查看已提交步骤的结果。"
                : "自动恢复在提交前停止；没有发出压缩或接续请求。",
          });
        } else {
          publishHookReminder(failed.session, {
            executionId,
            state: unreadable ? "uncertain" : "skipped",
            updatedAt: Date.now(),
            summary: unreadable
              ? "恢复记录无法读取，不能确认是否已提交；请先核对原会话。"
              : "自动恢复未能开始；没有提交新的压缩或接续请求。",
          });
        }
      })
      .finally(async () => {
        this.running.delete(session.id);
        if (pendingManualAck && !this.stopped) {
          await this.publishFallbackStatus(session, manualAckAt ?? Date.now());
        }
      });
    return true;
  }
  private async execute(
    event: TurnEvent,
    session: Session,
    manual: boolean,
    worker: Running,
    owned?: OwnedLocks,
    onPublished?: () => void,
  ) {
    const signal = worker.abort.signal;
    const read = <T>(promise: Promise<T>) => bounded(promise, signal);
    const release = owned?.release ?? await this.store.acquire(session.id);
    let releaseWorkflow: (() => Promise<void>) | undefined = owned?.releaseWorkflow;
    const reportBudget = () => publishHookReminder(session, {
      executionId: hash(JSON.stringify(["recovery-regex-budget", session.id, event.turnId])),
      state: "skipped", updatedAt: Date.now(), summary: REGEX_BUDGET_REASON,
    });
    try {
      const settings = await this.settings();
      const agent = await read(session.snapshot());
      const ticket = !manual ? this.observation.ticket(event) : undefined;
      const observe = (decision: import("../shared/rule-observation").ObservationEntry["decision"], rule?: { id: string; actionListId?: string }, reasonCode?: ObservationReasonCode) => {
        if (this.observation.isCurrent(ticket)) this.observation.recordFor(ticket, decision, {
          reasonCode, ...(rule && { ruleId: rule.id, revision: ruleVersion(rule, settings.actionLists) }),
        });
      };
      assertUsable(agent, settings);
      if (event.outcome.kind !== "failed") return;
      const evidence = correlatedFailure(event.outcome.error, agent.lastError);
      const errorCandidates = evidence.candidates;
      const facts = failureFields({ ...event.agent, turnId: event.turnId,
        error: evidence.error });
      const decide = (current: RecoverySettings, trace = false) => selectRecoveryRule(current.rules, agent.provider,
        errorCandidates, event.agent.workspaceId, facts, undefined, trace ? this.observation.evaluation(ticket) : undefined);
      if ((agent.workspaceId ?? null) !== event.agent.workspaceId) {
        observe("blocked", undefined, "workspace-mismatch");
        return;
      }
      if (this.observation.isCurrent(ticket)) this.observation.backfillLimitCode(ticket, errorCandidates, agent.provider);
      const selection = decide(settings, true);
      if (selection.status === "budget-exhausted") {
        observe("budget-exhausted");
        reportBudget();
        return;
      }
      if (selection.status !== "matched") { observe("no-match"); return; }
      const matchedRule = selection.rule;
      this.observation.lowerPriority(ticket, settings.rules, matchedRule);
      observe("selected", matchedRule);
      const select = (current: RecoverySettings) => {
        const next = decide(current);
        return next.status === "matched" ? next.rule : undefined;
      };
      const rule = structuredClone(resolveFailure(matchedRule, settings.actionLists));
      const feedback = rule.actions.every(isSessionUpdate);
      worker.feedback = feedback;
      const old = await this.store.read(session.id);
      const finishFeedback = async (key: string) => {
        if ((!manual && old?.processed.includes(key)) || await this.hooks.hasFailureFeedback(session.id, key)) { observe("deduplicated", matchedRule); return true; }
        if (!feedback) return false;
        if (signal.aborted) return true;
        observe("started", matchedRule);
        await this.hooks.failed(session.id, key, event.turnId, matchedRule, settings, facts, select, (id, text) => session.appendNote(id, text), signal, session, ticket);
        return true;
      };
      const turnKey = event.turnId ? hash(session.id + ":" + event.turnId) : undefined;
      if (turnKey && await finishFeedback(turnKey)) return;
      const proofBudget = new RegexWorkBudget();
      const matchesEvidence = (error: { code?: string; message: string }) => matchesRuleError(rule, error, agent.provider, facts, proofBudget);
      if (!feedback) {
        try { assertIdle(agent); }
        catch (error) { observe("blocked", matchedRule, "recovery-not-idle"); throw error; }
        if (!agent.lastError || !(matchesEvidence({ message: agent.lastError }) ||
          (event.outcome.error.message === agent.lastError && matchesEvidence(event.outcome.error)))) {
          observe("blocked", matchedRule, "last-error-unverified");
          return;
        }
      }
      const page = await read(session.page());
      if (!isCompletePage(page, { allowNewer: true })) throw new Stop("paused", "无法定位失败时间线");
      const lastUser = userSeq(page.entries);
      if (lastUser < 0) throw new Stop("paused", "无法定位失败前的用户输入");
      const input = latestInput(page.entries);
      if (event.turnId && inputTurnId(input, old) !== event.turnId) {
        observe("blocked", matchedRule, "input-turn-mismatch");
        return;
      }
      // A verified turn already identifies the failure; only no-ID events
      // need a fallback error sequence from the timeline.
      const lastErrorSeq = event.turnId ? undefined : page.entries.findLast(entry => {
        if (entry.seqEnd < lastUser) return false;
        if (entry.item.type === "error") return matchesEvidence({ message: entry.item.message });
        if (entry.item.type === "assistant_message" && entry.item.text.startsWith("[System Error]")) {
          return matchesEvidence({ message: entry.item.text });
        }
        return false;
      })?.seqEnd;
      if (!event.turnId && lastErrorSeq === undefined) {
        observe("blocked", matchedRule, "last-error-unverified");
        return;
      }
      const key = hash(`${session.id}:${event.turnId ?? `${page.epoch}:${lastErrorSeq}:${lastUser}`}`);
      if (!turnKey && await finishFeedback(key)) return;
      const supersedesUncertain = old?.phase === "uncertain" && !!event.turnId &&
        event.turnId !== old.failedTurnId && event.turnId !== old.resumeTurnId &&
        page.epoch === old.epoch && !!input &&
        input.seqEnd > Math.max(old.baselineSeq, old.resumeUserSeq ?? old.baselineSeq) &&
        inputTurnId(input, old) === event.turnId;
      if (!manual && old) {
        const alreadyProcessed = old.processed.includes(key);
        const blockedByState = old.phase === "tripped" || (!terminal.has(old.phase) && old.phase !== "uncertain");
        const blockedByUncertain = old.phase === "uncertain" && !supersedesUncertain;
        if (alreadyProcessed || blockedByState || blockedByUncertain) {
          if (alreadyProcessed) observe("deduplicated", matchedRule);
          if (!alreadyProcessed) {
            observe("blocked", matchedRule, blockedByUncertain ? "previous-uncertain" : old.phase === "tripped" ? "workflow-tripped" : "workflow-active");
            const summary = blockedByUncertain
              ? "此次自动恢复未开始：之前的接续结果仍待核对。为避免重复发送，没有发出新的压缩或接续请求。"
              : old.phase === "tripped"
                ? "自动恢复已停止；此次失败没有触发新的自动动作。"
                : "已有自动恢复任务；此次失败没有启动新的自动动作。";
            publishHookReminder(session, {
              executionId: hash("blocked:" + session.id + ":" + (old.incidentId || "active")),
              state: "skipped", updatedAt: Date.now(), summary,
            });
          }
          return;
        }
      }
      releaseWorkflow ??= await this.store.claimWorkflow(session.id, "recovery");
      const attempts = (old?.attempts ?? []).filter(at => Date.now() - at < 3600000);
      // A blocked failure still owns its history entry and replay key. It
      // neither consumes another attempt nor inherits the prior receipts.
      const limited = attempts.length >= settings.maxRecoveriesPerHourPerAgent;
      const list = boundList(matchedRule, settings.actionLists);
      const configuredRule = { ...rule, actions: rule.actions };
      let preflightError: string | undefined;
      if (limited) preflightError = "已达到每小时恢复次数限制";
      else {
        try { rule.actions = renderActions(rule.actions, facts); }
        catch (e) { preflightError = (e as Error).message; }
      }
      const incidentId = manual ? `${key}-${randomUUID()}` : key;
      const record: Journal = {
        schemaVersion: 1, agentId: session.id, provider: agent.provider, incidentId, phase: "detected",
        failedTurnId: event.turnId, epoch: page.epoch, baselineSeq: page.window.maxSeq,
        userSeq: lastUser, configHash: sessionConfigHash(agent),
        compactMessageId: `tlr-compact-${incidentId}`, resumeMessageId: `tlr-resume-${incidentId}`,
        contract: snapshotContract("failed", agent.id, event.turnId ?? key, matchedRule, configuredRule.actions, agent),
        rule: configuredRule, ruleConfigHash: ruleVersion(matchedRule, settings.actionLists), actionListId: list?.id, revision: list?.revision,
        steps: rule.actions.map((action, i) => ({ stepId: stepIdentity(action, i), type: action.type, completion: completionFor(action), state: "未提交" })),
        lastFailure: event.turnId && input ? {
          turnId: event.turnId, inputSeq: input.seqEnd,
          messageHash: hash(event.outcome.error.message), code: event.outcome.error.code,
        } : undefined,
        resumeTurnId: null, resumeUserSeq: null, compactSentAt: null, resumeSentAt: null,
        attempts: [...attempts, Date.now()], processed: [...(old?.processed ?? []), key].slice(-128),
        startedAt: Date.now(), updatedAt: Date.now(), reason: "",
      };
      if (preflightError) {
        record.phase = limited ? "tripped" : "paused"; record.reason = preflightError; record.attempts = attempts;
        await this.store.write(record); await session.publish(record); onPublished?.();
        this.observation.recordFor(ticket, "terminal", { ruleId: matchedRule.id, result: record.phase });
        return;
      }
      await this.store.write(record);
      void session.publish(record).catch(() => {});
      onPublished?.();
      observe("started", matchedRule);
      worker.inbox = new Inbox(record, rule);
      await runRecovery(session, this.store, record, worker.inbox, rule, this.settings, signal, {
        selectRule: select, pollMs: this.pollMs, compactAbsoluteCapMs: this.compactAbsoluteCapMs,
        tryAcquireCompact: limit => this.tryAcquireCompact(limit),
        reserveNotification: limit => this.hooks.reserveNotificationAttempt(session.id, rule.id, limit),
      });
      if (terminal.has(record.phase)) this.observation.recordFor(ticket, "terminal", { ruleId: matchedRule.id, result: record.phase });
    } catch (error) {
      if (!(error instanceof RegexBudgetExceeded)) throw error;
      reportBudget();
    } finally {
      try { await releaseWorkflow?.(); } finally { await release(); }
    }
  }
  hasHookActivity(agentId: string): boolean {
    return this.hooks.hasAgentWork(agentId) || this.running.get(agentId)?.feedback === true;
  }
  async inspect(agentId: string, session?: Session): Promise<RecoveryStatus> {
    const hookActive = this.hasHookActivity(agentId);
    const active = hookActive ? { hookActive: true } : {};
    const prompt = session && !hookActive
      ? await this.hooks.prompts.inspect(session) : await this.hooks.prompts.pending(agentId);
    if (prompt && (prompt.state === "pending" || prompt.state === "uncertain")) return {
      ...active, agentId, incidentId: prompt.id, updatedAt: prompt.updatedAt, reason: prompt.reason,
      phase: prompt.state === "pending" ? "resume_waiting" : "uncertain",
      ...(prompt.state === "uncertain" && { workflowId: prompt.id, workflowKind: "prompt" as const }),
    };
    const threshold = await this.thresholdStatus(agentId);
    if (threshold) return { ...threshold, ...active, workflowId: threshold.incidentId, workflowKind: "threshold" as const };
    const record = await this.store.read(agentId);
    const status: RecoveryStatus = record ?? { agentId, incidentId: "", phase: "idle", updatedAt: Date.now(), reason: "尚无轮次上限恢复记录" };
    const workflowId = record?.phase === "uncertain" && !this.running.has(agentId) ? record.incidentId : undefined;
    return { ...status, ...active, ...(workflowId && { workflowId, workflowKind: "recovery" as const }) };
  }
  private async releaseRecovery(session: Session, expectedId: string): Promise<RecoveryStatus | null> {
    const previous = await this.store.read(session.id);
    if (!previous || previous.phase !== "uncertain" || previous.incidentId !== expectedId) return null;
    const release = await this.store.acquire(session.id);
    try {
      const record = await this.store.read(session.id);
      if (!record || record.phase !== "uncertain" || record.incidentId !== expectedId) return null;
      const signal = new AbortController().signal;
      assertIdle(await bounded(session.snapshot(), signal));
      record.phase = "paused";
      record.reason = "已人工核对并解除恢复占用，原操作未重发";
      record.updatedAt = Date.now();
      await this.store.write(record);
      void session.publish(record).catch(() => {});
      return { agentId: session.id, incidentId: expectedId, phase: "paused", updatedAt: record.updatedAt, reason: record.reason };
    } finally { await release(); }
  }
  async releaseWorkflow(session: Session, executionId: string): Promise<RecoveryStatus> {
    const row = await this.hooks.prompts.inspect(session, { release: executionId });
    if (row?.state === "settled") {
      return { agentId: session.id, incidentId: executionId, phase: "paused", updatedAt: Date.now(), reason: row.reason };
    }
    if (await this.releaseThreshold(session, executionId)) {
      return { agentId: session.id, incidentId: executionId, phase: "paused", updatedAt: Date.now(), reason: "已人工核对并解除压缩占用，原命令未重发" };
    }
    const released = await this.releaseRecovery(session, executionId);
    if (released) return released;
    throw new Error("所选执行已变更，请重新检查状态");
  }
  async retry(session: Session): Promise<RecoveryStatus> {
    if (this.running.has(session.id)) return this.inspect(session.id);
    if (this.stopped) throw new Error("恢复控制器已停止");
    if (this.retrying.has(session.id)) throw new Error("另一个恢复任务持有会话锁");
    const abort = new AbortController();
    let settled!: () => void;
    const inflight = new Promise<void>(resolve => { settled = resolve; });
    const retryState: Retrying = { abort, done: inflight, queued: [] };
    this.retrying.set(session.id, retryState);
    this.pendingRetries.add(inflight);
    let release: (() => Promise<void>) | undefined;
    let releaseWorkflow: (() => Promise<void>) | undefined;
    let handedOff = false;
    try {
      release = await this.store.acquire(session.id);
      if (abort.signal.aborted) throw new Stop("paused", "自动续执行已取消；已提交的操作可能继续运行");
      if (this.running.has(session.id)) return this.inspect(session.id);
      if (this.stopped) throw new Error("恢复控制器已停止");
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
        if (isCompletePage(page) &&
            page.epoch === old.epoch && input?.seqEnd === evidence.inputSeq && inputTurnId(input, old) === evidence.turnId) {
          error.code = evidence.code;
          turnId = evidence.turnId;
        }
      }
      const facts = failureFields({ ...agent, turnId, error });
      const selection = selectRecoveryRule(settings.rules, agent.provider, [error], agent.workspaceId, facts);
      if (selection.status === "budget-exhausted") throw new Error(REGEX_BUDGET_REASON);
      const rule = selection.status === "matched" ? selection.rule : undefined;
      if (!rule || resolveFailure(rule, settings.actionLists).actions.every(isSessionUpdate)) throw new Error("当前错误没有匹配可手动重试的恢复动作");
      const proofBudget = new RegexWorkBudget();
      if (old?.phase === "accepted") {
        const page = await bounded(session.after(old.epoch, old.baselineSeq), abort.signal);
        const input = latestInput(page.entries);
        const laterFailure = input?.turnId && input.seqEnd > old.baselineSeq && page.entries.some(e =>
          e.turnId === input.turnId && e.seqEnd > input.seqEnd && e.item.type === "error" &&
          matchesRuleError(rule, { message: e.item.message }, agent.provider, facts, proofBudget));
        if (!isCompletePage(page) || page.epoch !== old.epoch || !laterFailure) {
          throw new Error("上次续执行提示已接收，请先核对其后的失败轮次");
        }
        turnId = input.turnId ?? null;
      }
      if (old?.phase === "uncertain") {
        const previousRule = old.rule ?? resolveFailure(rule, settings.actionLists);
        const confirmed = await hasRetryEvidence(old, session, abort.signal, message =>
          matchesRuleError(previousRule, { message }, agent.provider, facts, proofBudget));
        if (!confirmed) throw new Error("上次命令是否结束尚不确定，不能重复提交");
      }
      if (abort.signal.aborted) throw new Stop("paused", "自动续执行已取消；已提交的操作可能继续运行");
      releaseWorkflow = await this.store.claimWorkflow(session.id, "recovery");
      if (abort.signal.aborted) throw new Stop("paused", "自动续执行已取消；已提交的操作可能继续运行");
      if (this.running.has(session.id)) return this.inspect(session.id);
      if (this.stopped) throw new Error("恢复控制器已停止");
      const event: TurnEvent = { agent: {
        id: agent.id, workspaceId: agent.workspaceId ?? null, parentAgentId: null,
        provider: agent.provider, cwd: agent.cwd, title: agent.title, background: agent.background ?? false, metadata: agent.metadata ?? {},
      }, turnId, outcome: { kind: "failed", error } };
      this.retrying.delete(session.id);
      const updatedAt = Date.now();
      if (!this.start(event, session, true, { release, releaseWorkflow }, retryState.queued, updatedAt)) {
        if (this.running.has(session.id)) return this.inspect(session.id);
        throw new Error("恢复控制器已停止");
      }
      handedOff = true;
      return { agentId: session.id, incidentId: old?.incidentId ?? "", phase: "checking", updatedAt, reason: "已登记手动恢复请求" };
    } finally {
      try {
        if (!handedOff) {
          try { await releaseWorkflow?.(); } finally { await release?.(); }
          if (this.retrying.get(session.id) === retryState) this.retrying.delete(session.id);
          if (abort.signal.aborted || this.stopped) {
            retryState.queued.length = 0;
          } else if (retryState.queued.length > 0 && !this.running.has(session.id)) {
            const [first, ...rest] = retryState.queued;
            retryState.queued.length = 0;
            this.start(first.event, first.session, false, undefined, rest);
          }
        }
      } finally {
        if (this.retrying.get(session.id) === retryState) this.retrying.delete(session.id);
        this.pendingRetries.delete(inflight);
        settled();
      }
    }
  }
  stopAgent(agentId: string) {
    this.hooks.cancelAgent(agentId);
    this.retrying.get(agentId)?.abort.abort();
    this.running.get(agentId)?.abort.abort();
  }
  async cancel(agentId: string, session?: Session, ready?: Promise<void>): Promise<RecoveryStatus> {
    const retrying = this.retrying.get(agentId);
    const running = this.running.get(agentId);
    this.stopAgent(agentId);
    await Promise.all([retrying?.done, running?.done, ready]);
    await this.running.get(agentId)?.done;
    const record = await this.store.read(agentId);
    if (record && !terminal.has(record.phase)) {
      await this.pauseInterrupted(record, "cancel", () => session);
    }
    if (session) await this.hooks.prompts.inspect(session, "cancel");
    return this.inspect(agentId);
  }
  disable() {
    this.hooks.cancelAll();
    for (const pending of this.retrying.values()) pending.abort.abort();
    for (const worker of this.running.values()) worker.abort.abort();
  }
  async dispose() {
    this.observation.clear();
    this.stopped = true;
    this.compactCapacityListeners.clear();
    this.disable();
    await Promise.all([this.hooks.stop(), this.waitIdle(), this.bootstrap?.catch(() => {})]);
  }
  async waitIdle() {
    await Promise.allSettled([
      ...[...this.running.values()].map(w => w.done),
      ...this.pendingRetries,
    ]);
  }
}
