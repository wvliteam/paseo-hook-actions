import type { PaseoApi } from "@getpaseo/client";
import { STATUS_KEY, type RecoveryStatus } from "../shared/contracts";
import type { Session } from "./types";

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
    async publish(status: RecoveryStatus) {
      const { agentId, incidentId, phase, updatedAt, reason } = status;
      const data = { agentId, incidentId, phase, updatedAt, reason };
      await Promise.allSettled([
        agent.setMetadata({ [STATUS_KEY]: data }),
        agent.timeline.append({ type: "plugin", id: "recovery-status", kind: "recovery-status", version: 1, data }),
      ]);
    },
  };
}
