import assert from "node:assert/strict";
import test from "node:test";
import { eventFromRecovery, hookDraftIssues, recoveryDraftActions, recoveryFromEvent } from "../client/hook-draft";
import type { ActionList, HookRule } from "../shared/hook-actions";

const shared: ActionList = { id: "legacy", revision: 3, name: "旧链", definitionVersion: 1,
  actions: [{ type: "note", stepId: "keep", text: "原参数" }] };
const event: HookRule = { id: "scope", enabled: true, event: "completed", definitionVersion: 1,
  workspaceIds: ["w"], providers: ["*"], actionListId: shared.id, actions: [], tests: [[
    { field: "agent.background", op: "equal", value: false },
    { field: "workspace.id", op: "is_null", value: null },
  ]] };

test("failed and event forms retain the shared revision, step identity and typed condition semantics", () => {
  const failure = recoveryFromEvent(event, [shared]);
  assert.deepEqual(failure.blocked, []);
  assert.equal(failure.rule.definitionVersion, 1);
  assert.equal(failure.rule.actionListId, "legacy");
  assert.deepEqual(failure.rule.actions, []);
  assert.equal(recoveryDraftActions(failure.rule, [shared])[0].stepId, "keep");
  assert.equal(failure.rule.conditions[0][0].value, false);
  assert.equal(failure.rule.conditions[0][1].value, null);
  const restored = eventFromRecovery(failure.rule, "completed");
  assert.equal(restored.tests[0][0].value, false);
  assert.deepEqual(restored.tests[0][1], event.tests![0][1]);
  assert.equal(restored.actionListId, event.actionListId);
  assert.deepEqual(hookDraftIssues(restored, [shared]).all, []);
  assert.equal(shared.revision, 3);
});

test("incompatible condition operands and shared steps require explicit removal in the other form", () => {
  const request: HookRule = { ...event, event: "permission", tests: [[{ field: "request.kind", op: "in", value: ["tool", "question"] }]] };
  const list: ActionList = { ...shared, actions: [{ type: "permission", stepId: "reply", decision: "deny" }] };
  const { rule, blocked } = recoveryFromEvent(request, [list]);
  assert.equal(rule.actionListId, undefined);
  assert.deepEqual(rule.actions, []);
  assert.equal(blocked.length, 3);
  assert.match(blocked[0], /request.kind.*tool.*question/);
  assert.match(blocked[1], /步骤 1.*permission/);
  assert.match(blocked[2], /共享动作链 legacy · 修订 3/);
  assert.equal(list.actions[0].stepId, "reply");
});
