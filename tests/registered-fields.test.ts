import assert from "node:assert/strict";
import test from "node:test";
import { fieldDefinition, fieldKeys, readField, projectFields, testPredicate, requestFieldKeys } from "../shared/event-catalog";
import { eventFields, failureFields, renderActions, hookMatches } from "../shared/hook-actions";
import { recoveryRuleSchema } from "../shared/rules";
import { matchRecoveryRule } from "../server/recovery";
import { CUSTOM_STATUS_KEY } from "../shared/plugin-id";

test("registered hook paths handle literal metadata keys, branches and fixed indices", () => {
  const payload = { agent: { id: "a", metadata: { [CUSTOM_STATUS_KEY]: "reviewed", other: "private" }, background: false, workspaceId: null },
    request: { id: "r", kind: "tool", actions: [{ id: "once" }], input: { secret: "never copy" } } };
  assert.deepEqual(fieldDefinition("permission", "metadata.customStatus")?.pathSegments, ["agent", "metadata", CUSTOM_STATUS_KEY]);
  assert.deepEqual(readField("permission", "metadata.customStatus", payload), { status: "value", value: "reviewed" });
  assert.deepEqual(readField("permission", "request.firstActionId", payload), { status: "value", value: "once" });
  assert.deepEqual(readField("permission", "agent.background", payload), { status: "value", value: false });
  assert.deepEqual(readField("permission", "workspace.id", payload), { status: "value", value: null });
  assert.equal(readField("permission", "agent.background", payload, "parameter").status, "unavailable");
  assert.equal(fieldKeys("permission", "parameter").includes("agent.background"), false);
  assert.equal(readField("permission", "request.input.secret", payload).status, "unavailable");
  assert.equal(readField("permission", "agent.metadata.other", payload).status, "unavailable");
  assert.equal(readField("permission", "__proto__", payload).status, "unavailable");
  assert.equal(readField("permission", "request.firstActionId", { request: { actions: [] } }).status, "missing");
  assert.equal(readField("permission", "request.firstActionId", { request: { actions: { "0": { id: "not array" } } } }).status, "invalid");
  assert.equal(readField("permission", "request.title", { request: Object.create({ title: "inherited" }) }).status, "missing");
  const getter = Object.defineProperty({}, "title", { get() { throw new Error("should never invoke getters"); } });
  assert.equal(readField("permission", "request.title", { request: getter }).status, "invalid");
  const facts = projectFields(payload, requestFieldKeys);
  assert.ok(!JSON.stringify(facts).includes("never copy"));
  assert.equal(testPredicate({ field: "request.firstActionId", op: "equal", value: "once" }, facts, "permission"), true);
  const action = renderActions([{ type: "note", text: "{{request.firstActionId}}", substitute: true }], facts, "permission")[0];
  assert.equal(action.text, "once");
});

test("resolution fields distinguish unavailable branches and older incomplete joins", () => {
  assert.equal(fieldDefinition("resolved", "request.title")?.resolverId, "joinedRequest");
  assert.equal(readField("resolved", "resolution.message", { resolution: { behavior: "allow", message: "ignored" } }).status, "unavailable");
  assert.equal(readField("resolved", "resolution.message", { resolution: { behavior: "deny" } }).status, "missing");
  assert.deepEqual(readField("resolved", "resolution.interrupt", { resolution: { behavior: "deny", interrupt: false } }), { status: "value", value: false });
  assert.deepEqual(readField("resolved", "request.id", { requestId: "r" }), { status: "value", value: "r" });
  assert.equal(readField("resolved", "request.title", { "request.kind": "tool" }).status, "unavailable");
  assert.equal(readField("resolved", "request.title", { "request.kind": "tool", "$requestFieldsVersion": 1 }).status, "missing");
  assert.equal(readField("failed", "error.message", { outcome: { kind: "completed" } }).status, "unavailable");
  assert.deepEqual(readField("create", "agent.cwd", { request: { cwd: "/work" } }), { status: "value", value: "/work" });
});

test("failure filters and action arguments use the trigger agent and preserve normalized error codes", () => {
  const sample = { provider: "codex", cwd: "/project", background: false, metadata: { [CUSTOM_STATUS_KEY]: "waiting" },
    error: { message: '{"error":{"code":"inner"}}' }, turnId: "t" };
  const facts = failureFields(sample);
  const rule = recoveryRuleSchema.parse({ id: "filtered", enabled: true, providers: ["*"], trigger: {},
    actions: [{ type: "note", text: "needed" }], conditions: [[{ field: "error.code", op: "equal", value: "inner" },
      { field: "metadata.customStatus", op: "equal", value: "waiting" }, { field: "agent.cwd", op: "equal", value: "/project" }]] });
  assert.equal(matchRecoveryRule([rule], "codex", sample.error, undefined, facts), rule);
  assert.equal(matchRecoveryRule([rule], "codex", sample.error, undefined, { ...facts, "agent.cwd": "/other" }), undefined);
  assert.equal(readField("failed", "outcome.error.code", facts).status, "missing");
  assert.deepEqual(readField("failed", "error.code", facts), { status: "value", value: "inner" });
  const turn = { id: "status", event: "started" as const, enabled: true, providers: ["*"], actions: [],
    tests: [[{field: "metadata.customStatus", op: "equal" as const, value: "waiting"}]] };
  assert.equal(hookMatches(turn, "started", "codex", undefined, eventFields(sample)), true);
});
