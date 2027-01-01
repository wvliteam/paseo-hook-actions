import assert from "node:assert/strict";
import test from "node:test";
import { fieldDefinition, fieldKeys, isWorkspaceEvent, readField, projectFields, testPredicate, requestFieldKeys } from "../shared/event-catalog";
import { eventFields, failureFields, renderActions, selectHookRule, workspaceEventFields, hookMatches, type HookRule } from "../shared/hook-actions";
import { recoveryRuleSchema } from "../shared/rules";
import { matchRecoveryRule } from "../server/recovery";
import { CUSTOM_METADATA_PREFIX, CUSTOM_STATUS_KEY } from "../shared/plugin-id";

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

test("create and message fields project the SDK payload for rule matching", () => {
  const creation = {
    config: { provider: "codex", cwd: "/work", title: "Review", model: "requested-model" },
    workspaceId: "work", metadata: { [CUSTOM_STATUS_KEY]: "ready" }, env: { SECRET: "private" },
  };
  assert.deepEqual(projectFields(creation, fieldKeys("creating"), "creating"), {
    provider: "codex", "workspace.id": "work", "agent.title": "Review", "agent.cwd": "/work",
    "metadata.customStatus": "ready", "config.model": "requested-model",
  });
  assert.equal(readField("creating", "agent.id", creation).status, "unavailable");
  assert.equal(readField("creating", "config.thinkingOptionId", creation).status, "missing");
  assert.equal(readField("create", "config.model", creation).status, "unavailable");

  const request = {
    agent: { id: "review", provider: "codex", workspaceId: "work", title: null, cwd: "/work" },
    text: "Review the changes", source: "queue", activeTurnBehavior: "queue", messageId: "queued-review",
  };
  const facts = projectFields({ request }, fieldKeys("message"), "message");
  assert.deepEqual(facts, {
    provider: "codex", "workspace.id": "work", "agent.title": null, "agent.id": "review", "agent.cwd": "/work",
    "message.text": "Review the changes", "message.source": "queue", "message.activeTurnBehavior": "queue", "message.messageId": "queued-review",
  });
  assert.equal(testPredicate({ field: "message.text", op: "contains", value: "review" }, facts, "message"), true);
  assert.equal(testPredicate({ field: "message.source", op: "equal", value: "queue" }, facts, "message"), true);
  assert.equal(readField("message", "metadata.customStatus", facts).status, "unavailable");
  assert.equal(readField("created", "message.text", facts).status, "unavailable");
});

test("workspace projection exposes event-specific values and scoped metadata without agent fields", () => {
  const name = "release.owner";
  const ownerField = "metadata.custom.string." + name;
  const payload = { workspace: {
    id: "release", name: "Release", cwd: "/projects/release", projectId: null, archivedAt: null, untrusted: false,
    sourceKind: "directory" as const, hasRunningAgents: false, hasPendingPermissions: true,
    metadata: { [CUSTOM_STATUS_KEY]: "ready", [CUSTOM_METADATA_PREFIX + name]: "maintainer", internal: "private" },
  } };
  assert.equal(isWorkspaceEvent("workspaceCreating"), true);
  assert.equal(isWorkspaceEvent("creating"), false);
  const beforeCreate = workspaceEventFields("workspaceCreating", payload);
  assert.deepEqual(fieldKeys("workspaceCreating"), ["workspace.name", "workspace.cwd", "workspace.projectId", "workspace.sourceKind", "metadata.customStatus"]);
  assert.equal(beforeCreate["workspace.sourceKind"], "directory");
  assert.equal(beforeCreate["workspace.cwd"], "/projects/release");
  assert.equal(beforeCreate["workspace.projectId"], null);
  assert.equal(beforeCreate["metadata.customStatus"], "ready");
  assert.equal(beforeCreate[ownerField], "maintainer");
  assert.equal(readField("workspaceCreating", "workspace.id", beforeCreate).status, "unavailable");
  assert.ok(!JSON.stringify(beforeCreate).includes("private"));

  const beforeArchive = workspaceEventFields("workspaceArchiving", payload);
  assert.equal(beforeArchive["workspace.id"], "release");
  assert.equal(beforeArchive["workspace.archivedAt"], null);
  assert.equal(beforeArchive["workspace.untrusted"], false);
  assert.equal(beforeArchive["workspace.hasRunningAgents"], false);
  assert.equal(beforeArchive["workspace.hasPendingPermissions"], true);
  assert.equal(beforeArchive["workspace.sourceKind"], undefined);
  assert.equal(readField("workspaceArchiving", "agent.id", beforeArchive).status, "unavailable");
  assert.equal(readField("workspaceArchived", "workspace.hasPendingPermissions", beforeArchive).status, "unavailable");
  assert.deepEqual(fieldDefinition("workspaceArchived", ownerField)?.pathSegments, ["workspace", "metadata", CUSTOM_METADATA_PREFIX + name]);

  const warningRule: HookRule = {
    id: "warn-release", event: "workspaceArchiving", enabled: true, providers: ["*"], workspaceIds: ["release"],
    actions: [{ type: "workspaceWarning", text: "A request is pending" }],
    tests: [[{ field: "workspace.hasPendingPermissions", op: "equal", value: true }, { field: ownerField, op: "equal", value: "maintainer" }]],
  };
  const matched = selectHookRule([warningRule], "workspaceArchiving", undefined, undefined, beforeArchive);
  assert.equal(matched.status, "matched");
  assert.equal(selectHookRule([warningRule], "workspaceArchiving", undefined, "other", beforeArchive).status, "unmatched");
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
