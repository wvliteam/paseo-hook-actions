import assert from "node:assert/strict";
import test from "node:test";
import { editableShortcutSettings, validateRuleSettings, validateShortcutChange } from "../client/shortcut-settings";
import { bindShortcut, type ActionTemplate } from "../shared/action-templates";
import { settingsSchema } from "../shared/contracts";
import { resolveFailure } from "../shared/hook-actions";

const note: ActionTemplate = { id: "note", name: "写备注", action: { type: "note", text: "原文" } };
const direct = (id: string) => ({ id, enabled: true, event: "started", providers: ["*"], actions: [bindShortcut(note, "keep")] });

test("a missing shortcut can be repaired one rule at a time without erasing other unresolved rules", () => {
  const saved = settingsSchema.parse({ rules: [], hookRules: [direct("A"), direct("B")] });
  const config = editableShortcutSettings(saved, []);
  assert.deepEqual(config, saved);
  config.hookRules[0] = { ...config.hookRules[0], actions: [{ type: "note", text: "修复" }] };
  const repaired = validateRuleSettings(config, [], saved);
  assert.ok(repaired.values);
  assert.deepEqual(repaired.values.hookRules[1], saved.hookRules[1]);
  const extra = settingsSchema.parse({ ...config, hookRules: [...config.hookRules, direct("C")] });
  assert.match(validateRuleSettings(extra, [], saved).error ?? "", /C/);
});

test("an incompatible shared shortcut stays editable from the original failure rule", () => {
  const original = settingsSchema.parse({ actionLists: [{ id: "L", name: "共享", revision: 1, actions: [bindShortcut(note, "keep")] }],
    rules: [{ id: "F", enabled: true, actionListId: "L", actions: [], providers: ["*"], trigger: { errorCodes: [], messageContains: [] },
      conditions: [[{ field: "provider", op: "equal", value: "codex" }]] }] });
  const updated: ActionTemplate = { ...note, action: { type: "instruction", text: "配置已变更" } };
  const draft = editableShortcutSettings(original, [updated]);
  assert.deepEqual(resolveFailure(draft.rules[0], draft.actionLists).actions, original.actionLists[0].actions);
  assert.match(validateShortcutChange(note, updated, [note], [original]) ?? "", /F/);
  assert.match(validateShortcutChange(note, undefined, [note], [original]) ?? "", /F.*共享/);
  const changed = { ...note, name: "新名称", action: { type: "note" as const, text: "新参数" } };
  assert.equal(validateShortcutChange(note, changed, [note], [original]), undefined);
  assert.deepEqual(validateRuleSettings(original, [changed], original).values?.actionLists[0].actions, [bindShortcut(changed, "keep")]);
});
