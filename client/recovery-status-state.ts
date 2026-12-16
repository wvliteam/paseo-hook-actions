import type { RecoveryStatus } from "../shared/contracts";

/** RPC-only controls describe this exact journal snapshot, not the entire agent. */
function sameSnapshot(a: RecoveryStatus, b: RecoveryStatus) {
  return a.agentId === b.agentId && a.incidentId === b.incidentId &&
    a.phase === b.phase && a.updatedAt === b.updatedAt;
}

export function mergeStatusMetadata(live: RecoveryStatus | undefined, metadata: RecoveryStatus): RecoveryStatus {
  if (!live || live.agentId !== metadata.agentId) return metadata;
  if (metadata.updatedAt < live.updatedAt) return live;
  if (!sameSnapshot(live, metadata)) return metadata;
  const { workflowId, workflowKind } = metadata.workflowId ? metadata : live;
  const hookActive = metadata.hookActive ?? live.hookActive;
  if (live.reason === metadata.reason && live.workflowId === workflowId &&
      live.workflowKind === workflowKind && live.hookActive === hookActive) return live;
  return { ...metadata, workflowId, workflowKind, hookActive };
}

export function resolveStatusRpc(
  live: RecoveryStatus | undefined,
  statusAtStart: RecoveryStatus | undefined,
  value: RecoveryStatus,
  options: { inspect: boolean; previousProvisional: boolean; retryAck?: boolean },
): { status: RecoveryStatus; accepted: boolean } {
  if (!live) return { status: value, accepted: true };
  if (live.agentId !== value.agentId) return { status: live, accepted: false };

  if (sameSnapshot(live, value)) {
    if (live === statusAtStart) return { status: value, accepted: true };
    // Keep content already refreshed in this request's window. A late RPC can
    // fill controls that raw metadata cannot describe, but cannot clear them.
    const { workflowId, workflowKind } = live.workflowId ? live : value;
    const hookActive = live.hookActive ?? value.hookActive;
    if (workflowId === live.workflowId && workflowKind === live.workflowKind && hookActive === live.hookActive) {
      return { status: live, accepted: false };
    }
    return { status: { ...live, workflowId, workflowKind, hookActive }, accepted: false };
  }
  if (live !== statusAtStart && (value.phase === "idle" || options.retryAck || value.updatedAt === live.updatedAt)) {
    return { status: live, accepted: false };
  }

  // An authoritative inspect can fall back from a completed prompt to an
  // older incident. An idle RPC also has a synthetic timestamp.
  const authoritative = live === statusAtStart && (!!value.workflowId ||
    (options.inspect && (options.previousProvisional || live.incidentId !== value.incidentId)));
  if (!authoritative && value.updatedAt < live.updatedAt) return { status: live, accepted: false };
  return { status: value, accepted: true };
}
