import assert from "node:assert/strict";
import test from "node:test";
import type { ActionTemplate } from "../shared/action-templates";
import type { HookRule } from "../shared/hook-actions";
import { recoveryCatalog, settingsSchema, viewRecovery } from "../shared/contracts";
import { detachShortcutStep, duplicateHookRuleEntry, filterHookRulesForEditor } from "../client/hook-editor-state";
import { validateRuleSettings } from "../client/shortcut-settings";

function makeRule(overrides: Partial<HookRule> & { id: string }): HookRule {
  return {
    enabled: true,
    event: "permission",
    providers: ["*"],
    actions: [{ type: "note", text: "hello", stepId: "step-1" }],
    ...overrides,
  };
}

test("filterHookRulesForEditor keeps the actively edited rule visible even when its event, id, or enabled state stops matching filters", () => {
  const rules: HookRule[] = [
    makeRule({ id: "rule-alpha", event: "permission", enabled: true }),
    makeRule({ id: "rule-beta", event: "started", enabled: false }),
  ];

  // User filtered by event="permission", status="enabled", search="alpha", and opened editing on index 0.
  // Now user changes index 0's event to "started", id to "renamed", enabled to false.
  const edited: HookRule[] = [
    makeRule({ id: "renamed", event: "started", enabled: false }),
    rules[1],
  ];
  const visible = filterHookRulesForEditor(edited, {
    searchQuery: "alpha",
    statusFilter: "enabled",
    eventFilter: "permission",
    editing: 0,
  });
  assert.deepEqual(visible.map(row => row.index), [0]);
  assert.equal(visible[0].rule.id, "renamed");
});

test("duplicateHookRuleEntry under enabled filter creates unique disabled deep copy and switches filter to all", () => {
  const source = makeRule({
    id: "guard-push",
    enabled: true,
    event: "permission",
    actions: [{ type: "permission", decision: "deny", reason: "no push", stepId: "s1" }],
  });
  const result = duplicateHookRuleEntry([source], [{ id: "guard-push-copy" }], 0, "enabled");
  assert.ok(result);
  assert.equal(result.hookRules.length, 2);
  assert.equal(result.nextEditing, 1);
  assert.equal(result.nextStatusFilter, "all");

  const copy = result.hookRules[1];
  assert.equal(copy.id, "guard-push-copy-2");
  assert.equal(copy.enabled, false);

  // Mutating copy action params must not mutate source.
  (copy.actions[0] as { reason?: string }).reason = "changed reason";
  assert.equal((source.actions[0] as { reason?: string }).reason, "no push");

  // Copy is visible under the updated filter.
  const visible = filterHookRulesForEditor(result.hookRules, {
    searchQuery: "",
    statusFilter: result.nextStatusFilter,
    eventFilter: "all",
    editing: result.nextEditing,
  });
  assert.equal(visible.length, 2);
});

test("duplicated hook rules save without shadowing preserved future rules in either collection", () => {
  const source = makeRule({
    id: "guard-push",
    tests: [[{ field: "request.kind", op: "equal", value: "tool" }]],
  });
  const futureRecovery = {
    id: "guard-push-copy", definitionVersion: 2, enabled: true,
    futureRecovery: { actions: ["keep-original-recovery"] },
  };
  const futureHook = {
    id: "guard-push-copy-2", definitionVersion: 2, event: "future-hook",
    futureHook: { predicate: ["keep-original-hook"] },
  };
  const futureRecoveryText = JSON.stringify(futureRecovery);
  const futureHookText = JSON.stringify(futureHook);
  const catalog = viewRecovery({
    ...settingsSchema.parse({ rules: [], hookRules: [source] }),
    rules: [futureRecovery],
    hookRules: [source, futureHook],
  });
  const reservedRuleIds = catalog.unavailable
    .filter(entry => entry.collection === "rules" || entry.collection === "hookRules")
    .map(entry => entry.key);
  const result = duplicateHookRuleEntry(catalog.values.hookRules, catalog.values.rules, 0, "enabled", reservedRuleIds);
  assert.ok(result);
  const copy = result.hookRules[1];
  const wire = JSON.parse(JSON.stringify(catalog.serialize({ ...catalog.values, hookRules: result.hookRules })));
  const saved = recoveryCatalog.schema.safeParse(wire);
  assert.ok(saved.success, saved.success ? undefined : JSON.stringify(saved.error.issues));
  assert.equal(copy.id, "guard-push-copy-3");
  assert.equal(copy.enabled, false);
  assert.equal(result.nextStatusFilter, "all");
  assert.equal(JSON.stringify(wire.rules[0]), futureRecoveryText);
  assert.equal(JSON.stringify(wire.hookRules[1]), futureHookText);
  assert.equal(JSON.stringify(saved.data.rules), `[${futureRecoveryText}]`);
  const savedHookRules = saved.data.hookRules;
  assert.ok(Array.isArray(savedHookRules));
  assert.equal(JSON.stringify(savedHookRules[1]), futureHookText);

  copy.tests![0][0].value = "question";
  assert.equal(catalog.values.hookRules[0].tests![0][0].value, "tool");
  assert.equal(source.tests![0][0].value, "tool");
});

test("detachShortcutStep creates an independent inline copy and validateRuleSettings validates inline edits and event switches", () => {
  const template: ActionTemplate = {
    id: "tpl-note-1",
    name: "提示备注",
    action: { type: "note", text: "模板原文" },
  };
  const bound = { ...template.action, shortcutId: template.id, stepId: "step-a" };
  const detached = detachShortcutStep(bound, "step-a");

  assert.equal(detached.shortcutId, undefined);
  assert.equal(detached.stepId, "step-a");
  assert.equal(detached.type, "note");
  (detached as { text: string }).text = "规则内联修改后的文本";
  assert.equal((template.action as { text: string }).text, "模板原文");

  const base = settingsSchema.parse({});
  const validInline = validateRuleSettings(
    {
      ...base,
      hookRules: [{
        id: "inline-note-rule",
        enabled: true,
        event: "started",
        providers: ["*"],
        actions: [detached],
      }],
    },
    [template],
    base,
  );
  assert.ok(validInline.values);

  // Switching event to startup ("create") with a "note" action must be rejected by validation.
  const invalidSwitch = validateRuleSettings(
    {
      ...base,
      hookRules: [{
        id: "inline-note-rule",
        enabled: true,
        event: "create",
        providers: ["*"],
        workspaceIds: ["ws-1"],
        actions: [detached],
      }],
    },
    [template],
    base,
  );
  assert.equal(invalidSwitch.values, undefined);
  assert.ok(invalidSwitch.error);
});
