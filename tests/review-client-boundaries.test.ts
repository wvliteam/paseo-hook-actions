import assert from "node:assert/strict";
import test from "node:test";
import { reservedShortcutEditIssue } from "../client/catalog-state";
import { editableFailureConditions, editFailureActions } from "../client/rule-legacy-edit";
import { parseImportedRulesConfig } from "../client/rule-import-export";
import { MAX_RULE_IMPORT_BYTES, RULE_IMPORT_TOO_DEEP, RULE_IMPORT_TOO_LARGE, ruleImportFits } from "../client/rule-import-budget";
import { advancedDraftFromSettings, createAdvancedGuardDraftState, editAdvancedDraftField, parseResumeObservationMilliseconds, syncAdvancedDraftWithRemote } from "../client/settings-draft";
import { settingsSchema, viewRecovery } from "../shared/contracts";
import { evaluateRecoveryRule, recoveryRuleSchema } from "../shared/rules";

test("unavailable consumers do not allow deleting or redefining a named action from the downgraded editor", () => {
  const action = { type: "note", text: "notice" };
  const unavailable = viewRecovery({ rules: [
    { id: "future", definitionVersion: 99, actions: [{ ...action, shortcutId: "named" }] },
  ] }).unavailable;
  assert.equal(unavailable.length, 1);
  assert.ok(reservedShortcutEditIssue(unavailable, { action }));
  assert.ok(reservedShortcutEditIssue(unavailable, { action }, { action: { ...action, text: "changed" } }));
  assert.equal(reservedShortcutEditIssue(unavailable, { action }, { action: { ...action } }), undefined);
  assert.equal(reservedShortcutEditIssue([], { action }), undefined);
});

test("big valid legacy rule can edit actions without migration and migrate compactly if needed", () => {
  const rule = recoveryRuleSchema.parse({
    id: "old", providers: ["codex", "claude"], trigger: {
      errorCodes: Array.from({ length: 16 }, (_, i) => "code_" + i),
      messageContains: Array.from({ length: 16 }, (_, i) => "fragment_" + i),
    }, actions: [{ type: "continue", prompt: "next" }],
  });
  const changed = [{ type: "continue", prompt: "new" }] as const;
  const keeping = { ...rule, ...editFailureActions(rule, [...changed]) };
  assert.equal(keeping.conditions, undefined);
  assert.ok(recoveryRuleSchema.safeParse(keeping).success);
  const replacing = { ...rule, ...editFailureActions(rule, [{ type: "prompt", prompt: "different" }]) };
  assert.equal(editableFailureConditions(rule).length, 16);
  assert.equal(replacing.conditions?.length, 16);
  assert.ok(recoveryRuleSchema.safeParse(replacing).success);
  for (const provider of ["codex", "claude", "other"]) {
    for (const message of ["wrapped code_1 FRAGMENT_15", "code_5", "missing fragment_4", "code_123 fragment_1"]) {
      assert.equal(evaluateRecoveryRule(replacing, provider, [{ message }]).matches,
        evaluateRecoveryRule(rule, provider, [{ message }]).matches);
    }
  }
});

test("repeated legacy alternatives are not expanded beyond the condition-group limit", () => {
  const rule = recoveryRuleSchema.parse({
    id: "repeated", providers: ["codex", "codex", "claude"], trigger: {
      errorCodes: Array(16).fill("code_repeat"), messageContains: Array(16).fill("ordinary text"),
    }, actions: [{ type: "continue", prompt: "next" }],
  });
  const migrated = { ...rule, ...editFailureActions(rule, [{ type: "prompt", prompt: "different" }]) };
  assert.equal(migrated.conditions?.length, 2);
  assert.ok(recoveryRuleSchema.safeParse(migrated).success);
  assert.equal(evaluateRecoveryRule(migrated, "claude", [{ message: "code_repeat ordinary text" }]).matches, true);
});

test("millisecond precision survives unchanged inputs and participates in conflict detection", () => {
  const values = settingsSchema.parse({ resumeObservationTimeoutMs: 300101 });
  const remote = advancedDraftFromSettings(values);
  assert.equal(remote.resumeObservationTimeoutSec, "300.101");
  assert.equal(parseResumeObservationMilliseconds(remote.resumeObservationTimeoutSec), 300101);
  assert.equal(parseResumeObservationMilliseconds("300.1009"), undefined);
  assert.equal(parseResumeObservationMilliseconds("29.999"), undefined);
  assert.equal(parseResumeObservationMilliseconds("3600.001"), undefined);
  assert.equal(parseResumeObservationMilliseconds("30.001"), 30001);
  const opened = syncAdvancedDraftWithRemote(createAdvancedGuardDraftState(remote), remote);
  const changed = editAdvancedDraftField(opened, "resumeObservationTimeoutSec", "300.102");
  const remote2 = advancedDraftFromSettings({ ...values, resumeObservationTimeoutMs: 300103 });
  const conflict = syncAdvancedDraftWithRemote(changed, remote2);
  assert.deepEqual(conflict.conflicts, ["resumeObservationTimeoutSec"]);
  assert.equal(conflict.base.resumeObservationTimeoutSec, "300.101");
  assert.equal(conflict.draft.resumeObservationTimeoutSec, "300.102");
});

test("import budget measures bytes including multibyte text before parsing", () => {
  assert.equal(ruleImportFits("x".repeat(MAX_RULE_IMPORT_BYTES)), true);
  assert.equal(ruleImportFits("x".repeat(MAX_RULE_IMPORT_BYTES + 1)), false);
  assert.equal(ruleImportFits("🍀".repeat(MAX_RULE_IMPORT_BYTES / 4)), true);
  assert.equal(ruleImportFits("🍀".repeat(MAX_RULE_IMPORT_BYTES / 4) + "x"), false);
});

test("parser rejects over-budget bytes, nesting, and raw collections before schema validation", () => {
  const options = { mode: "merge" as const, currentRules: [], currentHookRules: [], currentActionLists: [] };
  assert.deepEqual(parseImportedRulesConfig(" ".repeat(MAX_RULE_IMPORT_BYTES + 1), options),
    { ok: false, error: RULE_IMPORT_TOO_LARGE });
  assert.deepEqual(parseImportedRulesConfig('{"rules":' + "[".repeat(65) + "0" + "]".repeat(65) + "}", options),
    { ok: false, error: RULE_IMPORT_TOO_DEEP });
  assert.deepEqual(parseImportedRulesConfig(JSON.stringify({ rules: Array(21).fill(null) }), options),
    { ok: false, error: "恢复规则数量已达上限" });
});
