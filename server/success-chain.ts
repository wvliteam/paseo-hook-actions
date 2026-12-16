import { completionFor } from "../shared/action-bindings";
import type { RecoverySettings } from "../shared/contracts";
import { type Execution, type HookAction } from "../shared/hook-actions";
import { isCompactAction, isSessionUpdate } from "../shared/rules";
import { NOTIFY_QUOTA_EXCEEDED, NotificationNotSent, performSessionUpdate, prepareNotification, refundNotificationQuota, type NotificationQuota } from "./feedback";
import { isCompletePage, messageIds, type Model, PromptTracker } from "./prompt-tracker";
import { assertIdle, assertUsable, bounded, latestInput, sessionConfigHash } from "./recovery";
import type { Store } from "./store";
import { ActionFailed, DeliveryUncertain, type Session } from "./types";
import { recordPromptDuration, startStepTimer } from "./step-duration";

export type OwnedCompact = (session: Session, delivery: string, signal: AbortSignal, eligible: () => Promise<boolean>, startTimer?: () => () => void) => Promise<void>;

type SuccessContext = {
  session: Session;
  store: Store;
  tracker: PromptTracker;
  actions: HookAction[];
  workspace: string | null;
  sessionConfig: string;
  origin: { epoch: string; seq: number };
  current(): Promise<RecoverySettings | undefined>;
  save(row: Execution): Promise<void>;
  receipt(delivery: string): Promise<void>;
  append(id: string, text: string): Promise<void>;
  reserveNotify(limit: number): Promise<NotificationQuota | undefined>;
  compact?: OwnedCompact;
  runForAgent(run: (signal: AbortSignal) => Promise<void>): Promise<void>;
  background(work: Promise<void>): void;
  serial(run: () => Promise<void>): Promise<void>;
};

export async function runSuccessChain(c: SuccessContext, model: Model, row: Execution, index: number, signal: AbortSignal, owned?: () => Promise<void>) {
  const { session, tracker, store } = c;
  const agent = session.id;
  const guard = async () => {
    const current = await c.current();
    if (signal.aborted || !current?.enabled) throw new Error("会话、预算或规则已变更");
    const snapshot = await bounded(session.snapshot(), signal);
    assertUsable(snapshot, current); assertIdle(snapshot);
    if (snapshot.id !== agent || sessionConfigHash(snapshot) !== c.sessionConfig || (snapshot.workspaceId ?? null) !== c.workspace) throw new Error("会话或工作区已变更");
    const page = await bounded(session.page(), signal);
    const prior = new Set(row.steps.slice(0, index).map(step => step.deliveryId));
    if (!isCompletePage(page) || page.epoch !== c.origin.epoch ||
        !page.entries.some(entry => entry.seqEnd === c.origin.seq && latestInput([entry])) ||
        page.entries.some(entry => entry.seqEnd > c.origin.seq && latestInput([entry]) && !messageIds(entry).some(id => prior.has(id)))) {
      throw new Error("已出现新的外部输入或时间线变化");
    }
    // Never wait on settings *after* the final snapshot and timeline fence.
    if (signal.aborted) throw new Error("会话、预算或规则已变更");
    return { page, current };
  };

  let release = owned;
  let keepPending = false;
  let step = row.steps[index];
  let finishStep: ReturnType<typeof startStepTimer> | undefined;
  const stop = async (error: unknown) => {
    finishStep?.();
    if (step.submission === "accepted") {
      // A failed write cannot undo a confirmed side effect. Don't let the
      // compact worker write over a continuation that already owns this row.
      if (row.deliveryId !== step.deliveryId) return;
      const done = index + 1 === c.actions.length;
      row.state = done ? "confirmed" : "settled";
      row.reason = done ? step.state : "当前动作已完成，已停止后续步骤";
      tracker.cancelFor(agent, row);
      // Retry storage, not delivery. If storage is still unavailable, leave
      // the pre-dispatch record (or an already-renamed result) intact.
      await c.save(row).catch(() => console.error("Unable to persist completed success action", { executionId: row.id, stepId: step.stepId }));
      return;
    }
    row.state = error instanceof DeliveryUncertain ? "uncertain"
      : error instanceof ActionFailed ? "failed" : signal.aborted ? "canceled" : "skipped";
    row.reason = error instanceof Error ? error.message : "成功规则执行中止";
    if (error instanceof DeliveryUncertain) step.submission = "unknown";
    else delete step.submission;
    if (error instanceof ActionFailed) step.failed = true;
    step.state = error instanceof DeliveryUncertain || error instanceof ActionFailed ? row.reason : "未提交";
    tracker.cancelFor(agent, row);
    await c.save(row);
  };
  try {
    if (!c.workspace) throw new Error("模型动作需要明确绑定工作区");
    release ??= await store.claimWorkflow(agent, "prompt", index ? row.id : undefined);
    // The previous model turn is settled. The workflow lock now fences the
    // transition until the next message reserves its own durable pointer.
    if (model.pending === row.id) { model.pending = null; await tracker.saveModel(agent, model); }
    for (; index < c.actions.length; index++) {
      const action = c.actions[index];
      step = row.steps[index];
      finishStep = undefined;
      const delivery = "hook-" + row.id + "-" + step.stepId;
      step.deliveryId = row.deliveryId = delivery;
      delete row.prompt;
      const { current, page } = await guard();
      if (action.type === "notify") prepareNotification(action, delivery, current, "completed", agent);
      step.state = row.reason = "提交结果待确认"; row.state = "pending";
      await c.save(row);
      if (signal.aborted) throw new Error("已停止尚未提交的自动动作");

      if (action.type === "prompt" || action.type === "continue") {
        model.attempts = model.attempts.filter(a => Date.now() - a.at < 3600000);
        if (model.attempts.filter(a => a.rule === row.ruleId).length >= current.maxHookTurnsPerHour) {
          throw new Error("本规则已达到每小时模型轮次上限");
        }
        const acceptedOnly = completionFor(action) === "accepted";
        if (acceptedOnly && index < c.actions.length - 1) throw new Error("按接收完成的消息只能作为最后一步");
        step.observation = { epoch: page.epoch, baselineSeq: page.window.maxSeq };
        row.prompt = { deadlineAt: Date.now() + current.resumeObservationTimeoutMs, epoch: page.epoch, baselineSeq: page.window.maxSeq };
        await c.receipt(delivery);
        const reservation = { at: Date.now(), rule: row.ruleId, execution: row.id, stepId: step.stepId };
        model.attempts.push(reservation); model.pending = row.id;
        await tracker.saveModel(agent, model);
        try {
          step.submission = "unknown"; await c.save(row);
          await tracker.watch(session, row);
          const latest = await guard();
          if (latest.current.maxHookTurnsPerHour !== current.maxHookTurnsPerHour || signal.aborted) throw new Error("会话、预算或规则已变更");
        } catch (error) {
          model.attempts = model.attempts.filter(a => a !== reservation);
          delete step.submission;
          tracker.close(agent, row.id, delivery);
          throw error;
        }
        if (index + 1 < c.actions.length) {
          const next = index + 1;
          tracker.continueAfter(agent, row.id, delivery, (m, r) => c.runForAgent(s => runSuccessChain(c, m, r, next, s)));
        }
        keepPending = true;
        row.prompt.submittedAt = Date.now();
        try { await bounded(session.send(action.prompt, delivery), signal, Math.min(15000, current.resumeObservationTimeoutMs)); }
        catch { row.reason = step.state = "提交结果待确认"; await c.save(row); return; }
        step.submission = "accepted";
        if (!acceptedOnly) {
          row.reason = step.state = "已提交，等待轮次结果";
          await c.save(row); return;
        }
        recordPromptDuration(row, step);
        step.state = "SDK 已接收，未等待轮次结束";
      } else if (isCompactAction(action)) {
        const compact = c.compact;
        if (!compact) throw new Error("当前运行环境无法执行压缩");
        // Completion may be delivered by another daemon hook. Keep the workflow
        // reservation, but release the triggering hook and the model journal queue.
        let compactOwner: (() => Promise<void>) | undefined = release;
        release = undefined;
        c.background(c.runForAgent(async activeSignal => {
          try {
            await compact(session, delivery, activeSignal, async () => {
              const { page } = await guard();
              step.observation = { epoch: page.epoch, baselineSeq: page.window.maxSeq };
              step.submission = "unknown"; await c.save(row);
              return !activeSignal.aborted && !!await c.current();
            }, () => startStepTimer(step));
            step.submission = "accepted"; step.state = row.reason = "压缩已完成";
            row.state = index + 1 === c.actions.length ? "confirmed" : "pending";
            await c.save(row);
            if (index + 1 < c.actions.length) {
              await c.serial(async () => {
                const nextModel = await tracker.model(agent);
                const owner = compactOwner;
                compactOwner = undefined;
                await runSuccessChain(c, nextModel, row, index + 1, activeSignal, owner);
              });
            }
          } catch (error) { await stop(error); }
          finally { await compactOwner?.(); }
        }));
        return;
      } else if (isSessionUpdate(action)) {
        let quota: NotificationQuota | undefined;
        try {
          if (action.type === "notify" && action.maxPerHour !== undefined) {
            quota = await c.reserveNotify(action.maxPerHour);
            if (!quota) throw new Error(NOTIFY_QUOTA_EXCEEDED);
          }
          // As with compact, a process can stop after invoking the host or
          // Webhook but before saving its result. Record uncertainty before I/O.
          step.submission = "unknown";
          await c.save(row);
          if (signal.aborted) throw new Error("已停止尚未提交的自动动作");
          const latest = await c.current();
          if (!latest || signal.aborted) throw new Error("已停止尚未提交的自动动作");
          if (action.type === "notify") prepareNotification(action, delivery, latest, "completed", agent);
          finishStep = startStepTimer(step);
          try {
            step.state = await performSessionUpdate(action, {
              session, delivery, config: latest, signal, event: "completed", agentId: agent,
              workspaceId: c.workspace, append: c.append,
            });
            quota = undefined;
          } catch (error) {
            if (!(error instanceof NotificationNotSent)) quota = undefined;
            throw error;
          }
          finishStep();
          step.submission = "accepted";
        } finally { await refundNotificationQuota(quota); }
      } else throw new Error("成功事件的动作无效");

      row.reason = step.state;
      row.state = index === c.actions.length - 1 ? "confirmed" : "pending";
      await c.save(row);
      if (keepPending) {
        // Only the final accepted-only prompt reaches here. Release after durable ACK.
        keepPending = false;
        tracker.close(agent, row.id, delivery);
      }
    }
  } catch (error) {
    if (keepPending) {
      // The SDK was invoked. A failed journal write does not undo delivery. Keep the
      // reservation and watcher; if this write fails too, the pre-send "unknown" stands.
      row.state = "pending";
      row.reason = step.state = "提交结果保存失败，等待轮次核对";
      await c.save(row).catch(() => {});
    } else await stop(error);
  } finally {
    try {
      if (!keepPending && model.pending === row.id) { model.pending = null; await tracker.saveModel(agent, model); }
    } finally { await release?.(); }
  }
}
