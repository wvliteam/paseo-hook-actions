import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_RECOVERY_RULES, recoveryRuleSchema } from "../shared/rules";
import { matchRecoveryRule } from "../server/recovery";
import { blankRecoveryFromEvent, eventFromRecovery, hookDraftIssues, recoveryDraftActions, recoveryFromEvent } from "../client/hook-draft";
import type { ActionList, HookRule } from "../shared/hook-actions";
import { builtinMessage } from "../shared/i18n";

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
  const messages = blocked.join("\n");
  assert.match(messages, /request.kind.*tool.*question/);
  assert.match(messages, /步骤 1.*permission/);
  assert.match(messages, /共享动作链 legacy · 修订 3/);
  const english = blocked.map(issue => builtinMessage(issue, "en")).join("\n");
  assert.match(english, /Shared chain legacy · Revision 3/);
  assert.equal(list.actions[0].stepId, "reply");
});

test("switching an untouched event to failure keeps identity, enablement and executable scope", () => {
  let blank = DEFAULT_RECOVERY_RULES[0];
  for (const providers of [["claude"], ["codex", "claude"], ["*"], []]) {
    const source = { ...event, enabled: false, id: "scoped", providers };
    blank = blankRecoveryFromEvent(source, blank);
    assert.equal(blank.enabled, false);
    assert.equal(blank.id, "scoped");
    assert.equal(blank.actionListId, undefined);
    const completed = { ...blank, conditions: blank.conditions!.map(group => group.map(test =>
      test.field === "error.code" ? { ...test, value: "busy" } : test)) };
    if (!providers.length) {
      assert.equal(recoveryRuleSchema.safeParse(completed).success, false);
      assert.equal(recoveryRuleSchema.safeParse(recoveryFromEvent(source, [shared]).rule).success, false);
      continue;
    }
    const saved = recoveryRuleSchema.parse(completed);
    const error = { code: "busy", message: "retry" };
    assert.equal(matchRecoveryRule([saved], "claude", error, "w"), undefined);
    const active = { ...saved, enabled: true };
    assert.equal(matchRecoveryRule([active], "claude", error, "elsewhere"), undefined);
    for (const provider of ["codex", "claude", "other"]) {
      const expected = providers.includes("*") || providers.includes(provider);
      assert.equal(matchRecoveryRule([active], provider, error, "w")?.id, expected ? "scoped" : undefined);
    }
  }
});
