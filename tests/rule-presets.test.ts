import assert from "node:assert/strict";
import test from "node:test";
import { hookRuleSchema } from "../shared/hook-actions";
import { recoveryRuleSchema } from "../shared/rules";
import { rulePresets, uniqueRuleId } from "../shared/rule-presets";
import { hookDraftIssues } from "../client/hook-draft";
import { validateRuleSettings } from "../client/shortcut-settings";
import { settingsSchema } from "../shared/contracts";

const defaultSettings = settingsSchema.parse({});

test("uniqueRuleId appends incremental numeric suffixes without exceeding 64 chars", () => {
  assert.equal(uniqueRuleId("codex-turn-limit", []), "codex-turn-limit");
  assert.equal(uniqueRuleId("codex-turn-limit", ["codex-turn-limit"]), "codex-turn-limit-2");
  assert.equal(uniqueRuleId("codex-turn-limit", ["codex-turn-limit", "codex-turn-limit-2"]), "codex-turn-limit-3");

  const longId = "a".repeat(64);
  const deduped = uniqueRuleId(longId, [longId]);
  assert.equal(deduped.length, 64);
  assert.ok(deduped.endsWith("-2"));
});

test("every built-in rule preset produces a valid rule and independent stepIds", () => {
  const existingIds = new Set<string>(defaultSettings.rules.map(rule => rule.id));

  for (const preset of rulePresets) {
    const first = preset.build(existingIds);
    const second = preset.build(existingIds);

    assert.notEqual(first.rule.actions[0]?.stepId, second.rule.actions[0]?.stepId);
    assert.ok(!existingIds.has(first.rule.id), `preset ${preset.id} should not collide with existing IDs`);

    if (first.kind === "failed") {
      const parsed = recoveryRuleSchema.safeParse(first.rule);
      assert.equal(parsed.success, true, `failed preset ${preset.id} should pass recoveryRuleSchema`);
      const validated = validateRuleSettings(
        { ...defaultSettings, rules: [...defaultSettings.rules, parsed.data] },
        [],
        defaultSettings,
      );
      assert.ok(validated.values, `failed preset ${preset.id} should pass validateRuleSettings: ${validated.error}`);
    } else {
      const rule = preset.event === "create"
        ? { ...first.rule, workspaceIds: ["wks-demo"] }
        : first.rule;
      const parsed = hookRuleSchema.safeParse(rule);
      assert.equal(parsed.success, true, `event preset ${preset.id} should pass hookRuleSchema`);
      const issues = hookDraftIssues(parsed.data, []);
      assert.deepEqual(issues.all, [], `event preset ${preset.id} should have no draft issues`);
      const validated = validateRuleSettings(
        { ...defaultSettings, hookRules: [parsed.data] },
        [],
        defaultSettings,
      );
      assert.ok(validated.values, `event preset ${preset.id} should pass validateRuleSettings: ${validated.error}`);
    }

    existingIds.add(first.rule.id);
  }
});
