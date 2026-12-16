import { chainIssue } from "../shared/action-bindings";
import type { Facts } from "../shared/event-catalog";
import { boundList, failureFields, type ActionList } from "../shared/hook-actions";
import { evaluateRecoveryRule, selectRecoveryRule, isCompactAction, isSessionUpdate, stepIdentity, type RecoveryRule, type RuleError } from "../shared/rules";
import { NOTIFY_QUOTA_EXCEEDED, NotificationNotSent, performSessionUpdate, prepareNotification, refundNotificationQuota, type NotificationQuota } from "./feedback";
import { isCompletePage, messageIds, rememberAutomaticTurn } from "./prompt-tracker";
import { DeliveryUncertain } from "./types";
import type { PaseoAgent } from "./sdk-types";
import { COMPACT_ABSOLUTE_CAP_MS, type Phase, type RecoverySettings } from "../shared/contracts";
import { hash, type Journal, type Store } from "./store";
import { ActionFailed, type Entry, type Live, type Session, type TurnEvent } from "./types";
import { correlatedFailure } from "../shared/error";
import { REGEX_BUDGET_REASON } from "../shared/safe-regex";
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
  const selection = selectRecoveryRule(rules, provider, errors, workspaceId, facts ?? { "workspace.id": workspaceId, "outcome.kind": "failed", "outcome.error.code": errors[0]?.code });
  return selection.status === "matched" ? selection.rule : undefined;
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
  get currentSeq() { return Math.max(this.record.baselineSeq, this.latestSeq); }
  private compactAfterSeq = Infinity;
  private compactInputSeq: number | null = null;
  beginCompact() {
    this.compactStartedAt = null;
    this.compactEndedAt = null;
    this.compactInputSeq = null;
    this.compactAfterSeq = this.currentSeq;
  }
  compactError = false;
  foreignInput = false;
  private readonly outcomes = new Map<string, { outcome: TurnEvent["outcome"]; observedAt: number }>();
  private readonly finishedTurns = new Set<string>();
  private resume?: { afterSeq: number; candidate?: string; ambiguous?: boolean };

  beginResume() {
    // Start the correlation window at the SDK call, not at the earlier journal write.
    this.outcomes.clear();
    this.resume = { afterSeq: this.currentSeq };
  }
  private observeOutcome(turnId: string | null, outcome: TurnEvent["outcome"]) {
    if (!this.resume || !turnId || turnId === this.record.failedTurnId || this.finishedTurns.has(turnId)) return;
    const prior = this.outcomes.get(turnId);
    if (prior) {
      if (prior.outcome.kind !== outcome.kind) this.lost = true;
    } else if (this.outcomes.size >= 64) this.lost = true;
    else this.outcomes.set(turnId, { outcome, observedAt: performance.now() });
  }
  resumeOwner() {
    const { resumeUserSeq, resumeTurnId } = this.record;
    if (!this.resume || this.foreignInput || this.lost || resumeUserSeq === null) return;
    const turnId = resumeTurnId ?? (this.resume.ambiguous ? undefined : this.resume.candidate);
    if (!turnId || turnId === this.record.failedTurnId || this.finishedTurns.has(turnId)) return;
    if (!resumeTurnId && !this.outcomes.has(turnId)) return;
    return { turnId, baselineSeq: this.resume.afterSeq, inputSeq: resumeUserSeq };
  }
  resumeTerminal() {
    const owner = this.resumeOwner();
    if (!owner) return;
    const terminal = this.outcomes.get(owner.turnId);
    if (!terminal) return;
    this.record.resumeTurnId = owner.turnId;
    this.finishedTurns.add(owner.turnId);
    this.resume = undefined;
    return { ...terminal, ...owner };
  }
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
    this.observeOutcome(event.turnId, event.outcome);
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
      if (e.turnId) this.observeOutcome(e.turnId, outcome);
      this.changed();
    }
    if (this.resume && e.type === "turn_started" && e.turnId &&
        e.turnId !== this.record.failedTurnId && !this.finishedTurns.has(e.turnId)) {
      // Agent message projections may lack a turn id. Only an unambiguous start
      // AFTER our input can supply one; an explicit input id always wins.
      const { candidate } = this.resume;
      if (this.record.resumeUserSeq === null || (candidate ? candidate !== e.turnId : this.outcomes.has(e.turnId))) {
        this.resume.ambiguous = true;
      } else this.resume.candidate = e.turnId;
    }
    if (e.type === "timeline" && "seq" in event && typeof event.seq === "number") {
      if (!Number.isSafeInteger(event.seq) || event.epoch && event.epoch !== this.record.epoch) {
        this.lost = true; this.changed(); return;
      }
      this.item(e.item, event.seq, e.turnId, event.epoch === this.record.epoch);
    }
  }
  item(item: Entry["item"], seq: number, turnId?: string, sameEpoch = true) {
    if (!this.armed || seq <= this.record.baselineSeq) return;
    this.latestSeq = Math.max(this.latestSeq, seq);
    if (item.type === "user_message" || item.type === "tool_call" && item.agentMessage?.event === "message") {
      const ids = messageIds({ item });
      if (ids.includes(this.record.compactMessageId)) this.compactInputSeq = seq;
      else if (!ids.includes(this.record.resumeMessageId) || (!this.resume && seq !== this.record.resumeUserSeq)) this.foreignInput = true;
      else if (sameEpoch && this.resume && seq > this.resume.afterSeq) {
        if ((this.record.resumeUserSeq !== null && this.record.resumeUserSeq !== seq) ||
            (turnId && this.record.resumeTurnId && this.record.resumeTurnId !== turnId)) this.lost = true;
        else {
          this.record.resumeUserSeq = seq;
          if (turnId) this.record.resumeTurnId = turnId;
        }
      }
      this.changed();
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
      if (!isCompletePage(page, { allowNewer: true }) || page.epoch !== epoch || (page.agentId && page.agentId !== session.id) ||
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
      if (!page.hasNewer) {
        // A canonical projection can acquire its turn id later without advancing seq.
        const { resumeUserSeq, resumeTurnId } = inbox.record;
        if (resumeUserSeq !== null && !resumeTurnId) cursor = Math.min(cursor, resumeUserSeq - 1);
        return;
      }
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
  const startedAt = Date.now();
  const baseDeadline = startedAt + settings.compactTimeoutMs;
  const absoluteDeadline = startedAt + Math.max(settings.compactTimeoutMs, steps.absoluteCapMs ?? COMPACT_ABSOLUTE_CAP_MS);
  const timeout = () => new Stop(
    "uncertain",
    inbox.compactStartedAt !== null && (inbox.compactEndedAt === null || inbox.compactEndedAt >= absoluteDeadline)
      ? "压缩已开始但超过最长等待上限仍未完成，已暂停自动续执行"
      : "未在限定时间内确认压缩结束，已暂停自动续执行",
  );
  const assertTime = () => {
    if (Date.now() >= absoluteDeadline) throw timeout();
  };
  const compactRead = async <T>(read: () => Promise<T>): Promise<T> => {
    const remaining = absoluteDeadline - Date.now();
    if (remaining <= 0) throw timeout();
    if (signal.aborted) throw new Stop("paused", "自动续执行已取消；已提交的操作可能继续运行");
    try {
      const result = await bounded(read(), signal, Math.min(15000, remaining));
      assertTime();
      return result;
    } catch (error) {
      if (!signal.aborted && Date.now() >= absoluteDeadline) throw timeout();
      throw error;
    }
  };
  try {
    await compactRead(() => session.send("/compact", messageId));
    // Do not race journal writes against the deadline: their result must not
    // arrive later and overwrite the timeout. Recheck before continuing.
    await steps.accepted?.();
    assertTime();
    let settling = false;
    while (true) {
      await compactRead(fence);
      const ended = inbox.compactEndedAt;
      const beganInTime = inbox.compactStartedAt !== null && inbox.compactStartedAt <= baseDeadline;
      const endedInTime = ended !== null && ended <= baseDeadline;
      const activeDeadline = beganInTime || endedInTime ? absoluteDeadline : baseDeadline;
      if (Date.now() >= activeDeadline) throw timeout();
      if (ended !== null && ended < absoluteDeadline) {
        if (!settling) { settling = true; await steps.settling?.(); assertTime(); }
        if (Date.now() - ended >= settings.settleWindowMs) {
          assertIdle(await compactRead(fence));
          inbox.guard();
          assertTime();
          return;
        }
      }
      const now = Date.now();
      const remaining = activeDeadline - now;
      if (remaining <= 0) throw timeout();
      const untilSettled = ended === null ? remaining : Math.max(1, ended + settings.settleWindowMs - now);
      await inbox.waitForChange(Math.min(pollMs, remaining, untilSettled), signal);
    }
  } finally { finish?.(); }
}

export async function runRecovery(
  session: Session, store: Store, record: Journal, inbox: Inbox,
  rule: RecoveryRule, readSettings: () => Promise<RecoverySettings>, signal: AbortSignal,
  options: { selectRule: (settings: RecoverySettings) => RecoveryRule | undefined; pollMs?: number; compactAbsoluteCapMs?: number; tryAcquireCompact?: (limit: number) => (() => void) | undefined; reserveNotification?: (limit: number) => Promise<NotificationQuota | undefined> },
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
    const currentRule = options.selectRule(settings);
    if (!currentRule?.enabled || currentRule.id !== rule.id || (record.ruleConfigHash
      ? ruleVersion(currentRule, settings.actionLists) !== record.ruleConfigHash
      : stable(ruleBehavior(currentRule)) !== stable(ruleBehavior(rule)))) {
      throw new Stop("paused", "恢复规则发生变化，已停止后续自动动作");
    }
    if (signal.aborted) throw new Stop("paused", "自动恢复已取消");
    return settings;
  };
  let awaitingResume = false;
  const fence = async () => {
    inbox.guard();
    const settings = await checkSettings();
    const agent = await read(session.snapshot());
    assertUsable(agent, settings);
    if (agent.id !== session.id || agent.id !== record.agentId) throw new Stop("paused", "会话身份发生变化");
    if ((record.contract && (record.contract.workspaceId ?? null) !== (agent.workspaceId ?? null)) ||
        (rule.workspaceIds && !rule.workspaceIds.includes(agent.workspaceId ?? ""))) throw new Stop("paused", "会话工作区发生变化");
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
    const observation = session.observe(event => { if (event.agentId === session.id) inbox.live(event); });
    unsubscribe = observation.close;
    await read(observation.ready);
    const initial = await read(session.page());
    if (!isCompletePage(initial, { allowNewer: true }) || initial.epoch !== record.epoch ||
        userSeq(initial.entries) !== record.userSeq) throw new Stop("paused", "失败后出现了新输入或时间线变化");
    inbox.armed = true;
    assertIdle(await fence());
    const settings = await readSettings();
    for (const [actionIndex, action] of rule.actions.entries()) {
      finishStep = undefined;
      if (isSessionUpdate(action)) {
        const status = record.steps?.[actionIndex];
        const delivery = "tlr-feedback-" + record.incidentId + "-" + stepIdentity(action, actionIndex);
        let quota: NotificationQuota | undefined;
        let invoked = false;
        try {
          await fence();
          if (action.type === "notify") {
            prepareNotification(action, delivery, await checkSettings(), "failed", session.id);
            if (action.maxPerHour !== undefined) {
              quota = await options.reserveNotification?.(action.maxPerHour);
              if (!quota) throw new Stop("paused", NOTIFY_QUOTA_EXCEEDED);
            }
          }
          if (status) { status.deliveryId = delivery; status.submission = "unknown"; status.state = "反馈提交结果待确认"; }
          await step("checking", "执行恢复链反馈");
          const agent = await fence();
          const current = await checkSettings();
          inbox.guard();
          if (signal.aborted) throw new Stop("paused", "自动恢复已取消");
          finishStep = startStepTimer(status);
          invoked = true;
          await performSessionUpdate(action, {
            session, delivery, config: current, signal, event: "failed", agentId: session.id,
            workspaceId: agent.workspaceId ?? null, append: (id, text) => session.appendNote(id, text),
          });
          finishStep();
        } catch (error) {
          if (error instanceof NotificationNotSent) invoked = false;
          if (status) {
            status.state = error instanceof Error ? error.message : "反馈失败";
            if (!(error instanceof DeliveryUncertain)) delete status.submission;
            if (error instanceof ActionFailed) status.failed = true;
          }
          if (error instanceof DeliveryUncertain) throw new Stop("uncertain", error.message);
          if (error instanceof NotificationNotSent) throw new Stop("paused", error.message);
          throw error;
        } finally {
          if (!invoked) await refundNotificationQuota(quota);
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
      const stamp = needsCompact ? "compactSentAt" : "resumeSentAt";
      const previousStamp = record[stamp];
      const id = needsCompact ? record.compactMessageId : record.resumeMessageId;
      const prepare = async () => {
        record[stamp] = Date.now();
        await step(needsCompact ? "compact_dispatching" : "resume_dispatching");
        await store.rememberRecoveryMessage(session.id, id);
        if (stepRecord) {
          stepRecord.deliveryId = id;
          stepRecord.submission = "unknown";
          stepRecord.state = "提交结果待确认";
          stepRecord.observation = { epoch: record.epoch, baselineSeq: inbox.currentSeq };
          await store.write(record);
        }
      };
      let submitted = false;
      const submitting = () => {
        submitted = true;
        return startStepTimer(stepRecord);
      };
      try {
        if (needsCompact) {
          const releaseCompact = await acquireCompact();
          try {
            await executeCompact(session, id, settings, signal, inbox, pollMs, fence, {
              prepare, submitting,
              accepted: async () => {
                if (stepRecord) stepRecord.submission = "accepted";
                await step("compact_waiting");
              },
              settling: () => step("settling"),
              absoluteCapMs: options.compactAbsoluteCapMs,
            });
          } finally { releaseCompact(); }
          if (stepRecord) stepRecord.state = "已完成";
          continue;
        }
        if (action.type !== "continue" && action.type !== "prompt") throw new Stop("paused", "不支持的动作类型");
        await prepare();
        // The SDK queues on busy sessions. Revalidate after every durable write,
        // then leave no asynchronous preparation between the guard and send.
        assertIdle(await fence());
        inbox.guard();
        if (signal.aborted) throw new Stop("paused", "自动恢复已取消");
      } catch (error) {
        // A persisted reservation is not proof of an SDK call. A crash, unlike
        // this local rejection, still leaves the conservative unknown marker.
        if (!submitted) {
          record[stamp] = previousStamp;
          if (stepRecord) {
            stepRecord.state = "未提交";
            delete stepRecord.submission;
            delete stepRecord.deliveryId;
            delete stepRecord.observation;
          }
          if (error instanceof Stop && error.phase === "uncertain") throw new Stop("paused", error.message);
        }
        throw error;
      }
      let completed = false;
      finishStep = submitting();
      inbox.beginResume();
      awaitingResume = true;
      await read(session.send(action.prompt, id));
      if (stepRecord) stepRecord.submission = "accepted";
      if (action.completion === "accepted") {
        finishStep();
        // Do not wait for a turn, but retain any identity already verified at ACK.
        const owner = inbox.resumeOwner();
        if (owner) {
          record.resumeTurnId = owner.turnId;
          if (stepRecord) stepRecord.observation = { epoch: record.epoch, ...owner };
          await rememberAutomaticTurn(store.directory, session.id, owner.turnId, record.incidentId);
        }
        if (stepRecord) stepRecord.state = "SDK 已接收，未等待轮次结束";
        await step("accepted", "已达到此步骤的接收条件，轮次结果尚未确认");
        return;
      }
      await step("resume_waiting");
      const resumeDeadline = Date.now() + settings.resumeObservationTimeoutMs;
      while (Date.now() < resumeDeadline) {
        const agent = await fence();
        const terminal = inbox.resumeTerminal();
        if (terminal) {
          finishStep(terminal.observedAt);
          awaitingResume = false;
          const { outcome, baselineSeq, inputSeq, turnId } = terminal;
          if (stepRecord) stepRecord.observation = { epoch: record.epoch, baselineSeq, inputSeq, turnId, outcome: outcome.kind };
          await rememberAutomaticTurn(store.directory, session.id, turnId, record.incidentId);
          if (outcome.kind === "completed") { completed = true; break; }
          if (stepRecord) {
            stepRecord.state = outcome.kind === "failed" ? "失败" : "已取消";
            if (outcome.kind === "failed") stepRecord.failed = true;
          }
          if (outcome.kind === "failed") {
            record.lastFailure = {
              turnId, inputSeq,
              messageHash: hash(outcome.error.message), code: outcome.error.code,
            };
            const evidence = correlatedFailure(outcome.error, agent.lastError);
            const errorCandidates = evidence.candidates;
            const facts = failureFields({ ...agent, turnId,
              error: evidence.error });
            const evaluation = evaluateRecoveryRule(rule, record.provider, errorCandidates, agent.workspaceId, facts);
            if (evaluation.budgetExhausted) throw new Stop("paused", REGEX_BUDGET_REASON);
            if (evaluation.matches) {
              throw new Stop("tripped", "续执行仍命中此恢复规则，已停止自动循环");
            }
          }
          throw new Stop("paused", outcome.kind === "canceled" ? "续执行已被取消" : "续执行出现其他错误，未自动重试");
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
      ? (error.phase === "paused" && unconfirmed && (awaitingResume || abortedOrDisabled) ? "uncertain" : error.phase)
      : (unconfirmed ? "uncertain" : "paused");
    const reason = error instanceof Stop
      ? (phase === "uncertain" && error.phase === "paused" ? "已停止自动续执行，但已提交的操作结果待确认，请核对原会话" : error.message)
      : "恢复操作无法确认完成，未自动重发；请检查插件日志和会话状态";
    await step(phase, reason);
    if (!(error instanceof Stop)) console.error("Recovery operation failed", { agentId: record.agentId, phase });
  } finally { unsubscribe?.(); }
}
