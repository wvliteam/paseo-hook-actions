import { chainIssue } from "../shared/action-bindings";
import type { Facts } from "../shared/event-catalog";
import { boundList, failureFields, type ActionList } from "../shared/hook-actions";
import { evaluateRecoveryRule, isCompactAction, isSessionUpdate, matchesRuleError, stepIdentity, type RecoveryRule, type RuleError } from "../shared/rules";
import { NOTIFY_QUOTA_EXCEEDED, performSessionUpdate } from "./feedback";
import { isCompletePage } from "./prompt-tracker";
import { DeliveryUncertain } from "./types";
import type { PaseoAgent } from "./sdk-types";
import { COMPACT_ABSOLUTE_CAP_MS, type Phase, type RecoverySettings } from "../shared/contracts";
import { hash, type Journal, type Store } from "./store";
import { ActionFailed, type Entry, type Live, type Session, type TurnEvent } from "./types";
import { correlatedFailure } from "../shared/error";
import { startStepTimer } from "./step-duration";

export { DEFAULT_CONTINUATION_PROMPT as RESUME_PROMPT } from "../shared/rules";
export class Stop extends Error {
  constructor(readonly phase: Phase, message: string, readonly silent = false) { super(message); }
}
export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
export function sessionConfigHash(agent: PaseoAgent) {
  return hash(stable([agent.provider, agent.cwd, agent.model, agent.currentModeId, agent.thinkingOptionId, agent.options, agent.persistence]));
}
function ruleBehavior(rule: { displayName?: string; description?: string }) {
  const { displayName, description, ...behavior } = rule;
  return behavior;
}
export function ruleVersion(rule: { actionListId?: string; displayName?: string; description?: string }, actionLists: ActionList[]) {
  return hash(stable([ruleBehavior(rule), boundList(rule, actionLists)]));
}
export function matchRecoveryRule(
  rules: RecoveryRule[], provider: string, error: RuleError | readonly RuleError[], workspaceId?: string | null, facts?: Facts,
): RecoveryRule | undefined {
  const errors = "message" in error ? [error] : error;
  return rules.find(rule => evaluateRecoveryRule(rule, provider, errors, workspaceId, facts ?? { "workspace.id": workspaceId, "outcome.kind": "failed", "outcome.error.code": errors[0]?.code }).matches);
}
export function hasUnconfirmedSubmission(record: Pick<Journal, "phase" | "compactSentAt" | "resumeSentAt" | "steps">): boolean {
  if (record.steps?.length) return record.steps.some(step => step.submission !== undefined && step.state !== "已完成");
  return Boolean(
    (record.compactSentAt && ["compact_dispatching", "compact_waiting", "settling"].includes(record.phase)) ||
    (record.resumeSentAt && ["resume_dispatching", "resume_waiting", "awaiting_permission"].includes(record.phase)),
  );
}
export const userSeq = (entries: Entry[]) => Math.max(-1, ...entries.filter(e => e.item.type === "user_message").map(e => e.seqEnd));
export const latestInput = (entries: Entry[]) => entries.filter(e =>
  e.item.type === "user_message" || (e.item.type === "tool_call" && e.item.agentMessage?.event === "message")
).reduce<Entry | undefined>((latest, entry) => !latest || entry.seqEnd > latest.seqEnd ? entry : latest, undefined);
export function inputTurnId(entry: Entry | undefined, record?: Journal | null) {
  if (entry?.turnId) return entry.turnId;
  if (record && entry?.seqEnd === record.resumeUserSeq) return record.resumeTurnId;
  return null;
}
export function assertUsable(agent: PaseoAgent, settings: RecoverySettings) {
  if (!settings.enabled) throw new Stop("paused", "自动恢复已关闭", true);
  if (agent.background) throw new Stop("paused", "后台会话不在恢复范围内", true);
  if (agent.archivedAt || agent.status === "closed") throw new Stop("paused", "会话已关闭或归档", true);
}
export function assertIdle(agent: PaseoAgent) {
  if (agent.activeTurn || agent.status === "running" || agent.status === "initializing") throw new Stop("paused", "会话已有运行请求，未提交自动恢复消息");
  if (agent.pendingPermissions.length) throw new Stop("paused", "会话有待处理权限请求");
}
export async function bounded<T>(promise: Promise<T>, signal: AbortSignal, timeoutMs = 15000): Promise<T> {
  if (signal.aborted) throw new Stop("paused", "自动续执行已取消；已提交的操作可能继续运行");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let listener: (() => void) | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      listener = () => reject(new Stop("paused", "自动续执行已取消；已提交的操作可能继续运行"));
      signal.addEventListener("abort", listener, { once: true });
      timer = setTimeout(() => reject(new Stop("uncertain", "请求超时，无法确认结果，未自动重发")), timeoutMs);
    })]);
  } finally { if (timer) clearTimeout(timer); if (listener) signal.removeEventListener("abort", listener); }
}
export const delay = (ms: number, signal: AbortSignal) => bounded(new Promise<void>(resolve => {
  const timer = setTimeout(done, ms);
  function done() { signal.removeEventListener("abort", abort); resolve(); }
  function abort() { clearTimeout(timer); done(); }
  signal.addEventListener("abort", abort, { once: true });
}), signal, ms + 1000);

export class Inbox {
  armed = false;
  lost = false;
  compactStartedAt: number | null = null;
  compactEndedAt: number | null = null;
  private latestSeq = -1;
  private compactAfterSeq = Infinity;
  private compactInputSeq: number | null = null;
  beginCompact() {
    this.compactStartedAt = null;
    this.compactEndedAt = null;
    this.compactInputSeq = null;
    this.compactAfterSeq = Math.max(this.record.baselineSeq, this.latestSeq);
  }
  compactError = false;
  foreignInput = false;
  readonly outcomes: Array<{ turnId: string | null; outcome: TurnEvent["outcome"]; observedAt: number }> = [];
  private waiters = new Set<() => void>();
  constructor(
    readonly record: Pick<Journal, "epoch" | "baselineSeq" | "failedTurnId" | "compactMessageId" | "resumeMessageId" | "resumeSentAt" | "resumeTurnId" | "resumeUserSeq">,
    readonly rule: Pick<RecoveryRule, "actions">,
  ) {}
  private changed() { for (const wake of this.waiters) wake(); this.waiters.clear(); }
  waitForChange(timeoutMs: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new Stop("paused", "自动续执行已取消"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(done, timeoutMs);
      const wake = () => done();
      const abort = () => { cleanup(); reject(new Stop("paused", "自动续执行已取消")); };
      const cleanup = () => { clearTimeout(timer); this.waiters.delete(wake); signal.removeEventListener("abort", abort); };
      function done() { cleanup(); resolve(); }
      this.waiters.add(wake); signal.addEventListener("abort", abort, { once: true });
    });
  }
  turn(event: TurnEvent) {
    if (!this.armed || (event.turnId && event.turnId === this.record.failedTurnId)) return;
    this.outcomes.push({ turnId: event.turnId, outcome: event.outcome, observedAt: performance.now() });
    if (this.outcomes.length > 64) this.lost = true;
    if (this.rule.actions.some(isCompactAction) && !this.record.resumeSentAt && event.outcome.kind !== "completed") this.compactError = true;
    this.changed();
  }
  live(event: Live) {
    if (!this.armed) return;
    const e = event.event;
    if (e.type === "replacement" || e.type === "subscription_restored" || e.type === "error") { this.lost = true; this.changed(); return; }
    if (e.type === "turn_failed" || e.type === "turn_canceled" || e.type === "turn_completed") {
      const outcome: TurnEvent["outcome"] = e.type === "turn_failed"
        ? { kind: "failed", error: { message: e.error, code: e.code } }
        : e.type === "turn_canceled" ? { kind: "canceled", reason: e.reason } : { kind: "completed" };
      // The normalized lifecycle hook supplies the authoritative turn id.
      if (this.rule.actions.some(isCompactAction) && !this.record.resumeSentAt && outcome.kind !== "completed") this.compactError = true;
      if (e.turnId) this.outcomes.push({ turnId: e.turnId, outcome, observedAt: performance.now() });
      this.changed();
    }
    if (this.record.resumeSentAt && e.type === "turn_started" && e.turnId && !this.record.resumeTurnId) {
      // Codex /compact is out-of-band and does not allocate a model turn. The first
      // subsequently started turn is therefore the one prompted by our continuation.
      this.record.resumeTurnId = e.turnId;
      this.changed();
    }
    if (e.type === "timeline" && "seq" in event && typeof event.seq === "number") {
      if (event.epoch && event.epoch !== this.record.epoch) { this.lost = true; this.changed(); return; }
      this.item(e.item, event.seq, e.turnId);
    }
  }
  item(item: Entry["item"], seq: number, turnId?: string) {
    if (!this.armed || seq <= this.record.baselineSeq) return;
    this.latestSeq = Math.max(this.latestSeq, seq);
    if (item.type === "user_message") {
      if (item.clientMessageId === this.record.compactMessageId || item.messageId === this.record.compactMessageId) this.compactInputSeq = seq;
      const own = [this.record.compactMessageId, this.record.resumeMessageId].some(id => item.clientMessageId === id || item.messageId === id);
      if (!own) this.foreignInput = true;
      else if (item.clientMessageId === this.record.resumeMessageId || item.messageId === this.record.resumeMessageId) {
        this.record.resumeUserSeq = seq;
        if (turnId) this.record.resumeTurnId = turnId;
      }
    }
    if (item.type === "tool_call" && item.agentMessage?.event === "message") {
      const ownCompact = item.callId === `paseo-agent-message:${this.record.compactMessageId}`;
      const ownResume = item.callId === `paseo-agent-message:${this.record.resumeMessageId}`;
      if (ownCompact) this.compactInputSeq = seq;
      if (!ownCompact && !ownResume) this.foreignInput = true;
      if (ownResume) {
        this.record.resumeUserSeq = seq;
        if (turnId) this.record.resumeTurnId = turnId;
      }
    }
    if (this.record.resumeSentAt) return;
    if (!this.rule.actions.some(isCompactAction)) return;
    const matchesCurrentCompact = item.type === "compaction" && seq > this.compactAfterSeq &&
      (item.trigger === "manual" || (item.trigger === undefined && this.compactInputSeq !== null &&
        this.compactInputSeq > this.compactAfterSeq && seq > this.compactInputSeq));
    if (matchesCurrentCompact && item.status === "loading") this.compactStartedAt ??= Date.now();
    if (matchesCurrentCompact && item.status === "completed") this.compactEndedAt ??= Date.now();
    if (item.type === "error" || (item.type === "notification" && item.level === "error")) this.compactError = true;
    if (item.type === "assistant_message" && /^(?:\[Error\]\s*)?Failed to compact context:|^\[Error\]/i.test(item.text.trim())) this.compactError = true;
    this.changed();
  }
  guard() {
    if (this.lost) throw new Stop("uncertain", "时间线观察中断或发生替换，未继续发送消息");
    if (this.foreignInput) throw new Stop("paused", "检测到新的外部输入，已暂停自动续执行");
    if (this.compactError) throw new Stop("paused", "压缩期间出现错误或取消，未继续发送消息");
  }
}

export function timelineScanner(session: Session, inbox: Inbox, signal: AbortSignal) {
  const { epoch, baselineSeq } = inbox.record;
  let cursor = baselineSeq;
  return async () => {
    for (let pages = 0; pages < 20; pages++) {
      const page = await bounded(session.after(epoch, cursor), signal);
      if (!isCompletePage(page, { allowNewer: true }) || page.epoch !== epoch ||
          (page.endCursor && (page.endCursor.epoch !== epoch || !Number.isSafeInteger(page.endCursor.seq)))) {
        throw new Stop("uncertain", "时间线窗口已失效，未继续发送消息");
      }
      let next = cursor;
      for (const entry of page.entries) {
        if (!Number.isSafeInteger(entry.seqEnd)) throw new Stop("uncertain", "时间线缺少有效序号");
        inbox.item(entry.item, entry.seqEnd, entry.turnId);
        next = Math.max(next, entry.seqEnd);
      }
      next = Math.max(next, page.endCursor?.seq ?? cursor);
      if (page.hasNewer && next <= cursor) break;
      cursor = next;
      if (!page.hasNewer) return;
    }
    throw new Stop("uncertain", "时间线变化过多，无法可靠核对恢复结果");
  };
}

export async function executeCompact(session: Session, messageId: string, settings: RecoverySettings, signal: AbortSignal,
  inbox: Inbox, pollMs: number, fence: () => Promise<PaseoAgent>, steps: {
    prepare: () => Promise<void>;
    submitting?: () => (() => void) | undefined;
    accepted?: () => Promise<void>;
    settling?: () => Promise<void>;
    absoluteCapMs?: number;
  },
) {
  if (!await bounded(session.commands(), signal)) throw new Stop("paused", "当前会话未提供 compact 命令");
  assertIdle(await fence());
  await steps.prepare();
  assertIdle(await fence());
  inbox.guard();
  if (signal.aborted) throw new Stop("paused", "自动压缩已取消");
  inbox.beginCompact();
  const finish = steps.submitting?.();
  try {
    await bounded(session.send("/compact", messageId), signal);
    await steps.accepted?.();
    const startedAt = Date.now();
    const baseDeadline = startedAt + settings.compactTimeoutMs;
    const absoluteDeadline = startedAt + Math.max(settings.compactTimeoutMs, steps.absoluteCapMs ?? COMPACT_ABSOLUTE_CAP_MS);
    let settling = false;
    while (true) {
      await fence();
      const ended = inbox.compactEndedAt;
      if (ended !== null) {
        if (!settling) { settling = true; await steps.settling?.(); }
        if (Date.now() - ended >= settings.settleWindowMs) {
          assertIdle(await fence());
          inbox.guard();
          return;
        }
      }
      const now = Date.now();
      const activeDeadline = inbox.compactStartedAt !== null || ended !== null ? absoluteDeadline : baseDeadline;
      const remaining = activeDeadline - now;
      if (remaining <= 0) {
        throw new Stop(
          "uncertain",
          inbox.compactStartedAt !== null && ended === null
            ? "压缩已开始但超过最长等待上限仍未完成，已暂停自动续执行"
            : "未在限定时间内确认压缩结束，已暂停自动续执行",
        );
      }
      const untilSettled = ended === null ? remaining : Math.max(1, ended + settings.settleWindowMs - now);
      await inbox.waitForChange(Math.min(pollMs, remaining, untilSettled), signal);
    }
  } finally { finish?.(); }
}

export async function runRecovery(
  session: Session, store: Store, record: Journal, inbox: Inbox,
  rule: RecoveryRule, readSettings: () => Promise<RecoverySettings>, signal: AbortSignal,
  options: { pollMs?: number; compactAbsoluteCapMs?: number; tryAcquireCompact?: (limit: number) => (() => void) | undefined; reserveNotification?: (limit: number) => Promise<boolean> } = {},
) {
  const pollMs = options.pollMs ?? 500;
  const scan = timelineScanner(session, inbox, signal);
  let unsubscribe: (() => void) | undefined;
  let finishStep: ReturnType<typeof startStepTimer> | undefined;
  const step = async (phase: Phase, reason = "") => {
    record.phase = phase; record.reason = reason; record.updatedAt = Date.now();
    await store.write(record);
    // Status UI failures never cause the command itself to be retried.
    void session.publish(record).catch(() => {});
  };
  const read = <T>(promise: Promise<T>) => bounded(promise, signal);
  const checkSettings = async () => {
    if (signal.aborted) throw new Stop("paused", "自动恢复已取消");
    const settings = await readSettings();
    if (!settings.enabled) throw new Stop("paused", "自动恢复已关闭");
    const currentRule = settings.rules.find(value => value.id === rule.id);
    if (!currentRule?.enabled || (record.ruleConfigHash
      ? ruleVersion(currentRule, settings.actionLists) !== record.ruleConfigHash
      : stable(ruleBehavior(currentRule)) !== stable(ruleBehavior(rule)))) {
      throw new Stop("paused", "恢复规则发生变化，已停止后续自动动作");
    }
    if (signal.aborted) throw new Stop("paused", "自动恢复已取消");
    return settings;
  };
  const prepareSend = async (index: number, id: string) => {
    await store.rememberRecoveryMessage(session.id, id);
    const status = record.steps?.[index];
    if (status) {
      status.deliveryId = id;
      status.submission = "unknown";
      status.state = "提交结果待确认";
      await store.write(record);
    }
    try {
      await checkSettings();
      inbox.guard();
    } catch (error) {
      if (status) { status.state = "未提交"; delete status.submission; }
      throw error;
    }
  };
  const fence = async () => {
    inbox.guard();
    const settings = await checkSettings();
    const agent = await read(session.snapshot());
    assertUsable(agent, settings);
    if (rule.workspaceIds && !rule.workspaceIds.includes(agent.workspaceId ?? "")) throw new Stop("paused", "会话工作区发生变化");
    if (sessionConfigHash(agent) !== record.configHash) throw new Stop("paused", "会话配置发生变化，已暂停自动续执行");
    await scan(); inbox.guard();
    return agent;
  };
  const acquireCompact = async () => {
    while (options.tryAcquireCompact) {
      assertIdle(await fence());
      const settings = await checkSettings();
      const release = options.tryAcquireCompact(settings.maxConcurrentCompactions);
      if (release) return release;
      await inbox.waitForChange(pollMs, signal);
    }
    return () => {};
  };
  try {
    const invalidChain = chainIssue("failed", rule.actions);
    if (invalidChain) throw new Stop("paused", invalidChain);
    await step("checking");
    const observation = session.observe(event => inbox.live(event));
    unsubscribe = observation.close;
    await read(observation.ready);
    const initial = await read(session.page());
    if (initial.error || initial.epoch !== record.epoch || userSeq(initial.entries) !== record.userSeq) throw new Stop("paused", "失败后出现了新输入或时间线变化");
    inbox.armed = true;
    assertIdle(await fence());
    const settings = await readSettings();
    for (const [actionIndex, action] of rule.actions.entries()) {
      finishStep = undefined;
      if (isSessionUpdate(action)) {
        const agent = await fence();
        const current = await checkSettings();
        if (action.type === "notify" && action.maxPerHour !== undefined &&
            (!options.reserveNotification || !await options.reserveNotification(action.maxPerHour))) throw new Stop("paused", NOTIFY_QUOTA_EXCEEDED);
        const status = record.steps?.[actionIndex];
        const delivery = "tlr-feedback-" + record.incidentId + "-" + stepIdentity(action, actionIndex);
        if (status) { status.deliveryId = delivery; status.submission = "unknown"; status.state = "反馈提交结果待确认"; }
        await step("checking", "执行恢复链反馈");
        try {
          await fence();
          if (signal.aborted) throw new Stop("paused", "自动恢复已取消");
          finishStep = startStepTimer(status);
          await performSessionUpdate(action, {
            session, delivery, config: current, signal, event: "failed", agentId: session.id,
            workspaceId: agent.workspaceId ?? null, append: (id, text) => session.appendNote(id, text),
          });
          finishStep();
        } catch (error) {
          if (status) {
            status.state = error instanceof Error ? error.message : "反馈失败";
            if (!(error instanceof DeliveryUncertain)) delete status.submission;
            if (error instanceof ActionFailed) status.failed = true;
          }
          if (error instanceof DeliveryUncertain) throw new Stop("uncertain", error.message);
          throw error;
        }
        if (status) { status.submission = "accepted"; status.state = "已完成"; }
        await step("checking", "反馈已确认");
        continue;
      }
      const needsCompact = isCompactAction(action);
      inbox.compactStartedAt = null;
      inbox.compactEndedAt = null;
      inbox.compactError = false;
      record.resumeSentAt = null;
      record.resumeTurnId = null;
      record.resumeUserSeq = null;
      const stepRecord = record.steps?.[actionIndex];
      if (stepRecord?.stepId || actionIndex > 0) {
        record.compactMessageId = "tlr-compact-" + record.incidentId + "-" + (stepRecord?.stepId ?? actionIndex);
        record.resumeMessageId = "tlr-resume-" + record.incidentId + "-" + (stepRecord?.stepId ?? actionIndex);
      }
      if (needsCompact) {
        const releaseCompact = await acquireCompact();
        try {
          await executeCompact(session, record.compactMessageId, settings, signal, inbox, pollMs, fence, {
            prepare: async () => {
              record.compactSentAt = Date.now();
              await step("compact_dispatching");
              await prepareSend(actionIndex, record.compactMessageId);
            },
            submitting: () => startStepTimer(stepRecord),
            accepted: async () => {
              if (stepRecord) stepRecord.submission = "accepted";
              await step("compact_waiting");
            },
            settling: () => step("settling"),
            absoluteCapMs: options.compactAbsoluteCapMs,
          });
        } finally { releaseCompact(); }
      }
      if (needsCompact) { if (record.steps) record.steps[actionIndex].state = "已完成"; continue; }
      if (action.type !== "continue" && action.type !== "prompt") throw new Stop("paused", "不支持的动作类型");
      const continuation = action;
      let completed = false;
      record.resumeSentAt = Date.now();
      await step("resume_dispatching");
      inbox.guard();
      await checkSettings();
      inbox.guard();
      await prepareSend(actionIndex, record.resumeMessageId);
      finishStep = startStepTimer(stepRecord);
      await read(session.send(continuation.prompt, record.resumeMessageId));
      if (stepRecord) stepRecord.submission = "accepted";
      if (continuation.completion === "accepted") {
        finishStep();
        if (stepRecord) stepRecord.state = "SDK 已接收，未等待轮次结束";
        await step("accepted", "已达到此步骤的接收条件，轮次结果尚未确认");
        return;
      }
      await step("resume_waiting");
      const resumeDeadline = Date.now() + settings.resumeObservationTimeoutMs;
      while (Date.now() < resumeDeadline) {
        const agent = await fence();
        // Correlate terminal hooks with the actual submitted user row, not just the next turn.
        if (record.resumeTurnId) {
          const terminal = inbox.outcomes.find(value => value.turnId === record.resumeTurnId);
          if (terminal) {
            finishStep(terminal.observedAt);
            const { outcome } = terminal;
            if (stepRecord) stepRecord.observation = { epoch: record.epoch, baselineSeq: record.baselineSeq,
              inputSeq: record.resumeUserSeq ?? undefined, turnId: record.resumeTurnId, outcome: outcome.kind };
            if (outcome.kind === "completed") { completed = true; break; }
            if (stepRecord) {
              stepRecord.state = outcome.kind === "failed" ? "失败" : "已取消";
              if (outcome.kind === "failed") stepRecord.failed = true;
            }
            if (outcome.kind === "failed" && record.resumeUserSeq !== null) {
              record.lastFailure = {
                turnId: record.resumeTurnId, inputSeq: record.resumeUserSeq,
                messageHash: hash(outcome.error.message), code: outcome.error.code,
              };
            }
            if (outcome.kind === "failed") {
              const evidence = correlatedFailure(outcome.error, agent.lastError);
              const errorCandidates = evidence.candidates;
              const facts = failureFields({ ...agent, turnId: record.resumeTurnId,
                error: evidence.error });
              if (errorCandidates.some(candidate => matchesRuleError(rule, candidate, record.provider, facts))) {
                throw new Stop("tripped", "续执行仍命中此恢复规则，已停止自动循环");
              }
            }
            throw new Stop("paused", outcome.kind === "canceled" ? "续执行已被取消" : "续执行出现其他错误，未自动重试");
          }
        }
        const phase = agent.pendingPermissions.length ? "awaiting_permission" : "resume_waiting";
        if (record.phase !== phase) await step(phase);
        await inbox.waitForChange(pollMs, signal);
      }
      if (completed && record.steps) record.steps[actionIndex].state = "已完成";
      if (!completed) throw new Stop("uncertain", "未在限定时间内确认续执行结果，未重发提示");
      assertIdle(await fence());
    }
    await step("recovered");
  } catch (error) {
    finishStep?.();
    const unconfirmed = hasUnconfirmedSubmission(record);
    const abortedOrDisabled = signal.aborted || (error instanceof Stop && error.message === "自动恢复已关闭");
    const phase = error instanceof Stop
      ? (error.phase === "paused" && unconfirmed && abortedOrDisabled ? "uncertain" : error.phase)
      : (unconfirmed ? "uncertain" : "paused");
    const reason = error instanceof Stop
      ? (phase === "uncertain" && error.phase === "paused" ? "已停止自动续执行，但已提交的操作结果待确认，请核对原会话" : error.message)
      : "恢复操作无法确认完成，未自动重发；请检查插件日志和会话状态";
    await step(phase, reason);
    if (!(error instanceof Stop)) console.error("Recovery operation failed", { agentId: record.agentId, phase });
  } finally { unsubscribe?.(); }
}
