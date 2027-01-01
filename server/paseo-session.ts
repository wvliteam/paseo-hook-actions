import type { PaseoApi } from "./sdk-types";
import { phaseLabels, STATUS_KEY, type HookExecutionStatus, type Phase, type RecoveryStatus } from "../shared/contracts";
import type { Execution } from "../shared/hook-actions";
import { isSdkAcceptedOnlyStep, isUnknownSubmission } from "../shared/execution-classification";
import type { Journal } from "./store";
import type { Session } from "./types";

const WARNING_PHASES = new Set<Phase>(["paused", "uncertain", "tripped"]);
const SAFE_RECOVERY_REASONS = new Set([
  "未在限定时间内确认压缩结束，已暂停自动续执行",
  "压缩已开始但超过最长等待上限仍未完成，已暂停自动续执行",
]);
const hookExecutionAppends = new Map<string, Promise<void>>();

function safeRecoveryReason(status: RecoveryStatus): string {
  return SAFE_RECOVERY_REASONS.has(status.reason) ? status.reason : phaseLabels[status.phase];
}

export function recoveryStatusTimelineId(incidentId: string): string {
  return incidentId ? `recovery-status:${incidentId}` : "recovery-status";
}

export function recoveryWarningTimelineId(incidentId: string, updatedAt = 0): string {
  return incidentId ? `recovery-warning:${incidentId}` : `recovery-warning:${updatedAt}`;
}

export function hookExecutionTimelineId(executionId: string): string {
  return recoveryStatusTimelineId(executionId);
}

function stepLabel(type: string): string {
  if (type === "command" || type === "compact") return "压缩上下文";
  if (type === "prompt" || type === "continue") return "接续提示";
  if (type === "permission") return "权限请求";
  if (type === "note") return "会话备注";
  if (type === "notify") return "通知";
  if (type === "metadata.set") return "会话状态更新";
  if (type === "instruction") return "启动提示";
  if (type === "wrap") return "启动包装程序";
  if (type === "env") return "环境变量";
  if (type === "tool") return "工具";
  if (type === "mcp") return "MCP 工具";
  return "自动动作";
}

export function hookExecutionStatusForRecord(
  record: Pick<Execution, "id" | "state" | "updatedAt" | "steps">,
  stateOverride?: HookExecutionStatus["state"],
): HookExecutionStatus {
  const unknown = record.steps.some(isUnknownSubmission);
  const waiting = record.state === "pending" && record.steps.some(step => step.submission === "accepted");
  const acceptedOnly = record.state === "confirmed" && record.steps.some(isSdkAcceptedOnlyStep);
  const state: HookExecutionStatus["state"] = stateOverride ?? (record.state === "uncertain" || unknown ? "uncertain"
    : waiting ? "waiting"
    : acceptedOnly ? "settled"
    : record.state === "pending" ? "running"
    : record.state);
  const current = record.steps.find(step => isUnknownSubmission(step) || step.state === "提交结果待确认" ||
    step.state === "已提交，等待轮次结果" || step.state === "等待下一步" || step.state === "未提交");
  const step = current ? stepLabel(current.type) : undefined;
  const summary = state === "running" ? "自动规则正在执行" + (step ? "：" + step + "。" : "。")
    : state === "waiting" ? "已提交" + (step ? "：" + step : "自动动作") + "，正在等待结果。"
    : state === "confirmed" ? "自动规则已完成。"
    : state === "settled" ? "SDK 已接收动作请求，但未等待轮次结束。"
    : state === "skipped" ? "自动规则未执行；请查看规则执行状态面板。"
    : state === "paused" ? "自动规则已暂停；请查看规则执行状态面板。"
    : state === "failed" ? "自动规则执行失败；请查看规则执行状态面板。"
    : state === "canceled" ? "自动规则已取消；请核对已提交步骤的结果。"
    : "提交结果无法确认，未自动重发；请先核对原会话。";
  return { executionId: record.id, state, updatedAt: record.updatedAt, step, summary };
}

export function hookExecutionStatusForRecovery(status: RecoveryStatus & Partial<Pick<Journal, "steps">>): HookExecutionStatus {
  const unconfirmedSubmission = status.steps?.some(step => step.submission !== undefined && step.state !== "已完成") ?? false;
  const state: HookExecutionStatus["state"] = status.phase === "recovered" ? "confirmed"
    : status.phase === "accepted" || status.phase === "awaiting_permission" ? "waiting"
    : status.phase === "uncertain" ? "uncertain"
    : status.phase === "paused" ? unconfirmedSubmission ? "uncertain" : "paused"
    : status.phase === "tripped" ? "failed"
    : "running";
  const activeStep = status.steps?.find(step => step.submission === "unknown" || step.state === "提交结果待确认" || step.state === "未提交");
  const step = activeStep ? stepLabel(activeStep.type) : undefined;
  const summary = status.phase === "recovered" ? "自动压缩和接续已完成。"
    : status.phase === "accepted" ? "接续请求已被 SDK 接收，轮次结果尚未确认。"
    : status.phase === "awaiting_permission" ? "接续请求已提交，等待处理权限请求。"
    : status.phase === "uncertain" ? "提交结果无法确认，未自动重发；请先核对原会话。"
    : status.phase === "tripped" ? "自动恢复已停止，未继续循环。"
    : status.phase === "paused" ? unconfirmedSubmission ? "提交结果无法确认，未自动重发；请先核对原会话。" : "自动恢复已暂停；请查看规则执行状态面板。"
    : status.phase === "compact_dispatching" ? "正在提交上下文压缩。"
    : status.phase === "compact_waiting" ? "上下文压缩已提交，正在等待完成。"
    : status.phase === "settling" ? "正在核对压缩结果。"
    : status.phase === "resume_dispatching" ? "正在提交接续请求。"
    : status.phase === "resume_waiting" ? "接续请求已提交，正在等待轮次结果。"
    : "自动恢复正在检查会话状态。";
  return { executionId: status.incidentId, state, updatedAt: status.updatedAt, step, summary };
}

export function publishHookExecutionSafely(session: Session, status: HookExecutionStatus): void {
  if (!session.publishHookExecution) return;
  const failed = () => console.error("Unable to publish hook execution reminder", { agentId: session.id, executionId: status.executionId });
  try { void Promise.resolve(session.publishHookExecution(status)).catch(failed); }
  catch { failed(); }
}

export function formatRecoveryWarning(status: RecoveryStatus & Partial<Pick<Journal, "resumeSentAt" | "steps">>): string {
  const detail = safeRecoveryReason(status).replace(/[。！？.!?]+$/, "");
  const continuationSubmitted = status.steps?.length
    ? status.steps.some(step => (step.type === "continue" || step.type === "prompt") && step.submission !== undefined)
    : Boolean(status.resumeSentAt);
  const continuationNote = !continuationSubmitted
    ? "续执行提示未发出"
    : status.phase === "tripped"
      ? "续执行提示已发送但再次触发规则限制，已停止自动循环"
      : status.phase === "uncertain"
        ? "续执行提示已提交但结果尚未确认，未自动重发"
        : "已停止后续自动动作";
  const nextStep = status.phase === "uncertain"
    ? "请先核对原会话进度，可手动发送「继续」，或打开「规则执行状态」面板检查状态并解除占用。"
    : status.phase === "tripped"
      ? "请检查原会话后手动发送「继续」，或打开「规则执行状态」面板查看详情。"
      : "可手动发送「继续」，或打开「规则执行状态」面板查看原因并按需重试。";
  return `${detail}。${continuationNote}。${nextStep}`;
}

export function sessionFor(paseo: PaseoApi, id: string): Session {
  const agent = paseo.agents.ref(id);
  const appendHookExecution = (status: HookExecutionStatus, data: HookExecutionStatus = status) => {
    const key = id + ":" + status.executionId;
    const previous = hookExecutionAppends.get(key) ?? Promise.resolve();
    const write = previous.catch(() => {}).then(() => agent.timeline.append({
      type: "plugin", id: hookExecutionTimelineId(status.executionId), kind: "recovery-status", version: 1, data,
    })).then(() => undefined);
    const safe = write.catch(() => {
      console.error("Unable to publish hook execution reminder", { agentId: id, executionId: status.executionId });
    });
    hookExecutionAppends.set(key, safe);
    void safe.finally(() => { if (hookExecutionAppends.get(key) === safe) hookExecutionAppends.delete(key); }).catch(() => {});
    return safe;
  };
  const publishHookExecution = async (status: HookExecutionStatus) => { await appendHookExecution(status); };
  return {
    id,
    async snapshot() {
      const result = await agent.refresh();
      if (!result) throw new Error("会话不存在");
      return result.agent;
    },
    async commands() {
      const result = await agent.commands();
      return !result.error && result.commands.some(command => command.name === "compact");
    },
    page: () => agent.timeline.refetch({ direction: "tail", limit: 200, wholeTurns: true, projection: "canonical" }),
    after: (epoch, seq) => agent.timeline.refetch({ direction: "after", cursor: { epoch, seq }, limit: 500, projection: "canonical" }),
    observe(listener) {
      const off = agent.timeline.subscribe(listener);
      return { ready: off.ready, close: off };
    },
    send: (text, messageId) => agent.send(text, { messageId, sourceAgentId: id, activeTurnBehavior: "queue" }),
    setMetadata: typeof agent.setMetadata === "function" ? patch => agent.setMetadata(patch) : undefined,
    async appendNote(id, text) {
      await agent.timeline.append({ type: "plugin", id, kind: "hook-note", version: 1, data: { text } });
    },
    publishHookExecution,
    async publish(status: RecoveryStatus & Partial<Pick<Journal, "resumeSentAt" | "steps">>) {
      const { agentId, incidentId, phase, updatedAt, reason } = status;
      const data = { agentId, incidentId, phase, updatedAt, reason };
      const timelineData = { ...data, reason: safeRecoveryReason(status) };
      const writes: Promise<unknown>[] = [
        agent.setMetadata({ [STATUS_KEY]: data }),
      ];
      if (incidentId) {
        const execution = hookExecutionStatusForRecovery(status);
        // Preserve recovery fields for legacy readers; the status schema strips unknown fields.
        writes.push(appendHookExecution(execution, { ...timelineData, ...execution }));
      } else writes.push(agent.timeline.append({ type: "plugin", id: recoveryStatusTimelineId(incidentId), kind: "recovery-status", version: 1, data: timelineData }));
      if (WARNING_PHASES.has(phase)) {
        writes.push(agent.timeline.append({
          type: "plugin",
          id: recoveryWarningTimelineId(incidentId, updatedAt),
          kind: "recovery-status",
          version: 1,
          data: { ...timelineData, reason: formatRecoveryWarning(status) },
        }));
      }
      await Promise.allSettled(writes);
    },
  };
}
