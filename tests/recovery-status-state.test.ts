import assert from "node:assert/strict";
import test from "node:test";
import { mergeStatusMetadata, resolveStatusRpc } from "../client/recovery-status-state";
import type { RecoveryStatus } from "../shared/contracts";

function status(fields: Partial<RecoveryStatus> = {}): RecoveryStatus {
  return {
    agentId: "agent", incidentId: "incident", phase: "uncertain", updatedAt: 20, reason: "manual review",
    ...fields,
  };
}
const inspect = { inspect: true, previousProvisional: false };
const action = { inspect: false, previousProvisional: false };
const controls = status({ workflowId: "workflow", workflowKind: "recovery", hookActive: true });

test("same-snapshot metadata and inspect preserve both live content and RPC-only controls in either order", () => {
  const metadata = status({ reason: "real-time reason" });
  const start = status({ phase: "checking", updatedAt: 10 });
  const inspectFirst = mergeStatusMetadata(resolveStatusRpc(start, start, controls, inspect).status, metadata);
  const metadataFirst = resolveStatusRpc(metadata, start, controls, inspect).status;
  assert.deepEqual(inspectFirst, metadataFirst);
  assert.equal(inspectFirst.reason, "real-time reason");
  assert.equal(inspectFirst.workflowId, "workflow");
  assert.equal(inspectFirst.workflowKind, "recovery");
});

test("a fresh inspect can clear controls when work ownership has changed on the same journal snapshot", () => {
  assert.deepEqual(resolveStatusRpc(controls, controls, status(), inspect), { status: status(), accepted: true });
});

test("older metadata is ignored and newer metadata removes controls not proved for that newer snapshot", () => {
  const older = status({ updatedAt: 19, phase: "checking" });
  assert.equal(mergeStatusMetadata(controls, older), controls);
  const newer = status({ updatedAt: 21, phase: "paused" });
  assert.equal(mergeStatusMetadata(controls, newer), newer);
  assert.equal(resolveStatusRpc(newer, older, controls, inspect).status, newer);
});

test("a different incident or phase cannot inherit actions from a same-timestamp response", () => {
  const differentIncident = status({ incidentId: "new-incident" });
  const differentPhase = status({ phase: "paused" });
  const start = status({ updatedAt: 19 });
  for (const metadata of [differentIncident, differentPhase]) {
    assert.equal(mergeStatusMetadata(controls, metadata), metadata);
    assert.equal(resolveStatusRpc(metadata, start, controls, inspect).status, metadata);
  }
});

test("inspect can switch to an older incident only when the request has not lost a concurrent race", () => {
  const newer = status({ incidentId: "prompt", phase: "resume_waiting", updatedAt: 30 });
  const prior = status({ incidentId: "prior", phase: "paused", updatedAt: 19 });
  assert.equal(resolveStatusRpc(newer, newer, prior, inspect).status, prior);
  assert.equal(resolveStatusRpc(newer, undefined, prior, inspect).status, newer);
  assert.equal(resolveStatusRpc(newer, newer, prior, action).status, newer);
});

test("idle and retry acknowledgments never erase metadata received in flight", () => {
  const live = status({ phase: "compact_waiting", updatedAt: 21 });
  const start = status({ updatedAt: 19 });
  const idle = status({ incidentId: "", phase: "idle", updatedAt: 30 });
  const retry = status({ incidentId: "", phase: "checking", updatedAt: 30 });
  assert.equal(resolveStatusRpc(live, start, idle, action).status, live);
  assert.equal(resolveStatusRpc(live, start, retry, { ...action, retryAck: true }).status, live);
});

test("agent identity and each workflow's id/kind remain paired", () => {
  const live = status({ workflowId: "already-confirmed" });
  const wrongAgent = { ...controls, agentId: "other" };
  assert.equal(resolveStatusRpc(live, live, wrongAgent, inspect).status, live);
  assert.equal(resolveStatusRpc(live, undefined, controls, inspect).status.workflowKind, undefined);
});
