import type { PaseoApi } from "./sdk-types";
import { phaseLabels, STATUS_KEY, type Phase, type RecoveryStatus } from "../shared/contracts";
import type { Journal } from "./store";
import type { Session } from "./types";

const WARNING_PHASES = new Set<Phase>(["paused", "uncertain", "tripped"]);

export function recoveryStatusTimelineId(incidentId: string): string {
  return incidentId ? `recovery-status:${incidentId}` : "recovery-status";
}

export function recoveryWarningTimelineId(incidentId: string, updatedAt = 0): string {
  return incidentId ? `recovery-warning:${incidentId}` : `recovery-warning:${updatedAt}`;
}

export function formatRecoveryWarning(status: RecoveryStatus & Partial<Pick<Journal, "resumeSentAt" | "steps">>): string {
  const detail = (status.reason || phaseLabels[status.phase]).replace(/[。！？.!?]+$/, "");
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
    async publish(status: RecoveryStatus & Partial<Pick<Journal, "resumeSentAt" | "steps">>) {
      const { agentId, incidentId, phase, updatedAt, reason } = status;
      const data = { agentId, incidentId, phase, updatedAt, reason };
      const writes: Promise<unknown>[] = [
        agent.setMetadata({ [STATUS_KEY]: data }),
        agent.timeline.append({ type: "plugin", id: recoveryStatusTimelineId(incidentId), kind: "recovery-status", version: 1, data }),
      ];
      if (WARNING_PHASES.has(phase)) {
        writes.push(agent.timeline.append({
          type: "plugin",
          id: recoveryWarningTimelineId(incidentId, updatedAt),
          kind: "recovery-status",
          version: 1,
          data: { ...data, reason: formatRecoveryWarning(status) },
        }));
      }
      await Promise.allSettled(writes);
    },
  };
}
