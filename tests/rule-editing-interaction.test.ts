import assert from "node:assert/strict";
import test from "node:test";
import type { ActionTemplate } from "../shared/action-templates";
import type { HookRule } from "../shared/hook-actions";
import { recoveryCatalog, settingsSchema, viewRecovery } from "../shared/contracts";
import {
  buildRulePresetDraft,
  deleteHookRuleEntry,
  detachShortcutStep,
  duplicateHookRuleEntry,
  filterHookRulesForEditor,
  hookRuleUndoHint,
  MAX_HOOK_RULES,
  parseProviderScope,
  recoveryRuleUndoHint,
  ruleIdCollisionError,
  undoDeletedHookRule,
  undoDeletedRecoveryRule,
} from "../client/hook-editor-state";
import { hookDraftIssues } from "../client/hook-draft";
import { rulePresets } from "../shared/rule-presets";
import { validateRuleSettings } from "../client/shortcut-settings";
import {
  applyEditedHookRuleToDraft,
  createHookRuleEditSession,
  hasNewRuleDraftChanges,
  inspectHookRuleEditConflict,
  type NewEventDraft,
  resolveHookEditTargetIndex,
} from "../client/rule-edit-session";
import { MAX_RECOVERY_RULES } from "../shared/rules";
import { clearPendingFields, pendingFieldId, removePendingCondition, type PendingRuleInputs } from "../client/modal-dirty-guard";

test("pending field drafts follow surviving condition slots and clearing a step leaves other scopes intact", () => {
  const failed = (group: number, row: number) => pendingFieldId(["condition", "failed", group, row]);
  const started = pendingFieldId(["condition", "started", 0, 0]);
  const a = pendingFieldId(["step", "failed", "s1", "text"]);
  const b = pendingFieldId(["step", "failed", "s10", "text"]);
  let fields = new Map([[failed(0, 0), "removed"], [failed(0, 1), "first survivor"],
    [failed(1, 0), "second group"], [started, "other timing"], [a, "other step"], [b, "keep step"]]);
  const pending: PendingRuleInputs = {
    get values() { return fields; },
    set(id, value) { if (value === undefined) fields.delete(id); else fields.set(id, value); },
    remap(mapKey) {
      fields = new Map([...fields].flatMap(([key, value]) => {
        const next = mapKey(key);
        return next === null ? [] : [[next, value] as const];
      }));
    },
  };
  removePendingCondition(pending, "failed", 0, 0, false);
  assert.equal(fields.get(failed(0, 0)), "first survivor");
  assert.ok(!fields.has(failed(0, 1)));
  removePendingCondition(pending, "failed", 0, 0, true);
  assert.equal(fields.get(failed(0, 0)), "second group");
  assert.ok(!fields.has(failed(1, 0)));
  clearPendingFields(pending, ["step", "failed", "s1"]);
  assert.equal(fields.get(started), "other timing");
  assert.equal(fields.get(b), "keep step");
  assert.ok(!fields.has(a));
});

function makeRule(overrides: Partial<HookRule> & { id: string }): HookRule {
  return {
    enabled: true,
    event: "permission",
    providers: ["*"],
    actions: [{ type: "note", text: "hello", stepId: "step-1" }],
    ...overrides,
  };
}

test("new rule dirty check keeps inactive timing edits without treating timing visits as edits", () => {
  const failure = settingsSchema.parse({}).rules[0];
  const a = makeRule({ id: failure.id, event: "completed" });
  const b = makeRule({ id: failure.id, event: "started" });
  const cached = new Map<HookRule["event"], NewEventDraft>([
    ["completed", { rule: a, initial: a, blocked: [] }],
    ["started", { rule: b, initial: b, blocked: [] }],
  ]);
  const dirty = (activeHook: HookRule | null, extra: Partial<Parameters<typeof hasNewRuleDraftChanges>[0]> = {}) =>
    hasNewRuleDraftChanges({
      failureRule: failure, initialFailure: failure, activeHook, eventDrafts: cached,
      hasPreset: false, hasBlockedItems: false, ...extra,
    });

  assert.equal(dirty(a), false);
  assert.equal(dirty(b), false);
  assert.equal(dirty(null), false);
  const editedB = { ...b, displayName: "Edited on B" };
  assert.equal(dirty(editedB), true);
  cached.set("started", { rule: editedB, initial: b, blocked: [] });
  assert.equal(dirty(a), true);
  assert.equal(dirty(b), false, "the live form can revert its stale cached value");
  cached.set("started", { rule: b, initial: b, blocked: [] });
  assert.equal(dirty(a), false);
  assert.equal(dirty(a, { failureRule: { ...failure, description: "Edited in failure form" } }), true);
  assert.equal(dirty(a, { hasPreset: true }), true);
  assert.equal(dirty(a, { hasBlockedItems: true }), true);
});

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
    id: "guard-push-copy", definitionVersion: 3, enabled: true,
    futureRecovery: { actions: ["keep-original-recovery"] },
  };
  const futureHook = {
    id: "guard-push-copy-2", definitionVersion: 3, event: "future-hook",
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

test("buildRulePresetDraft avoids reservedRuleIds alongside active recovery and hook rule ids", () => {
  const recoveryPreset = rulePresets.find(preset => preset.id === "codex-turn-limit")!;
  const eventPreset = rulePresets.find(preset => preset.id === "context-high-compact")!;
  assert.ok(recoveryPreset);
  assert.ok(eventPreset);

  const recoveryDraft = buildRulePresetDraft(
    recoveryPreset,
    [{ id: "codex-turn-limit" }],
    [],
    ["codex-turn-limit-2"],
  );
  assert.equal(recoveryDraft.kind, "failed");
  assert.equal(recoveryDraft.rule.id, "codex-turn-limit-3");

  const eventDraft = buildRulePresetDraft(
    eventPreset,
    [],
    [{ id: "context-high-compact" }],
    ["context-high-compact-2"],
  );
  assert.equal(eventDraft.kind, "event");
  assert.equal(eventDraft.rule.id, "context-high-compact-3");
});

test("parseProviderScope trims tokens and ignores trailing/empty commas while hookDraftIssues flags empty providers", () => {
  assert.deepEqual(parseProviderScope("*"), ["*"]);
  assert.deepEqual(parseProviderScope("codex, claude, "), ["codex", "claude"]);
  assert.deepEqual(parseProviderScope(" , , "), []);
  assert.deepEqual(parseProviderScope(""), []);

  const emptyProviders = makeRule({ id: "empty-providers", providers: [] });
  const issues = hookDraftIssues(emptyProviders, []);
  assert.ok(issues.form.includes("请填写会话引擎范围（填写 * 表示全部）。"));
  assert.ok(issues.all.includes("请填写会话引擎范围（填写 * 表示全部）。"));

  const validProviders = makeRule({ id: "valid-providers", providers: ["codex"] });
  assert.deepEqual(hookDraftIssues(validProviders, []).form, []);
});

test("event-rule delete and undo helpers manage editing index, 20-rule cap, and cross-collection ID conflicts", () => {
  const r0 = makeRule({ id: "r0" });
  const r1 = makeRule({ id: "r1" });
  const r2 = makeRule({ id: "r2" });

  // Deleting the currently open rule clears editing.
  const delOpen = deleteHookRuleEntry([r0, r1, r2], 1, 1);
  assert.ok(delOpen);
  assert.deepEqual(delOpen.hookRules.map(r => r.id), ["r0", "r2"]);
  assert.equal(delOpen.nextEditing, null);
  assert.equal(delOpen.deleted.index, 1);

  // Deleting an earlier rule while a later rule is open decrements editing.
  const delEarlier = deleteHookRuleEntry([r0, r1, r2], 0, 2);
  assert.ok(delEarlier);
  assert.equal(delEarlier.nextEditing, 1);

  // Undoing restores at original index and shifts open editing if inserted before/at it.
  const restored = undoDeletedHookRule([delOpen.deleted], delOpen.hookRules, [], 1, []);
  assert.ok(restored);
  assert.deepEqual(restored.hookRules.map(r => r.id), ["r0", "r1", "r2"]);
  assert.equal(restored.deletedRules.length, 0);
  assert.equal(restored.nextEditing, 2);

  // 20-rule limit blocks undo.
  const full = Array.from({ length: MAX_HOOK_RULES }, (_, i) => makeRule({ id: `full-${i}` }));
  assert.ok(hookRuleUndoHint(delOpen.deleted, full, [], []).includes("20"));
  assert.equal(undoDeletedHookRule([delOpen.deleted], full, [], null, []), null);

  // ID collisions across hookRules, recovery rules, and reservedRuleIds block undo.
  assert.ok(hookRuleUndoHint(delOpen.deleted, [r0, makeRule({ id: "r1" })], [], []));
  assert.ok(hookRuleUndoHint(delOpen.deleted, [r0], [{ id: "r1" }], []));
  assert.ok(hookRuleUndoHint(delOpen.deleted, [r0], [], ["r1"]));
  assert.equal(undoDeletedHookRule([delOpen.deleted], [r0], [{ id: "r1" }], null, []), null);
  assert.equal(undoDeletedHookRule([delOpen.deleted], [r0], [], null, ["r1"]), null);
});

test("failure-rule undo rechecks current event-rule IDs and preserves the deleted draft when its ID was reused", () => {
  const original = settingsSchema.parse({}).rules[0];
  const deleted = { rule: { ...original, id: "reused-rule", enabled: false }, index: 0 };
  const deletedRules = [deleted];
  const currentRules = [{ ...original, id: "other-failure" }];
  assert.equal(recoveryRuleUndoHint(deleted, currentRules, []), "");

  // An event rule reuses the ID after the failure rule was deleted.
  const currentHooks = [makeRule({ id: deleted.rule.id, enabled: false })];
  assert.ok(recoveryRuleUndoHint(deleted, currentRules, currentHooks));
  assert.equal(undoDeletedRecoveryRule(deletedRules, currentRules, currentHooks), null);
  assert.deepEqual(deletedRules, [deleted]);
  assert.deepEqual(currentRules.map(rule => rule.id), ["other-failure"]);

  // Removing the conflict makes the same undo item usable again.
  const restored = undoDeletedRecoveryRule(deletedRules, currentRules, []);
  assert.ok(restored);
  assert.equal(restored.rules[0], deleted.rule);
  assert.equal(restored.rules[0].enabled, false);
  assert.equal(restored.deletedRules.length, 0);
});

test("failure-rule undo observes newly reserved future IDs received while editing", () => {
  const saved = settingsSchema.parse({});
  const deleted = { rule: saved.rules[0], index: 0 };
  const deletedRules = [deleted];
  assert.equal(recoveryRuleUndoHint(deleted, [], [], []), "");

  // The remote revision replaces this deleted rule with an unsupported definition.
  const remote = viewRecovery(recoveryCatalog.schema.parse({
    ...saved,
    rules: [{ ...deleted.rule, definitionVersion: 3, futureData: { keep: true } }],
  }));
  const reservedRuleIds = remote.unavailable
    .filter(entry => entry.collection === "rules" || entry.collection === "hookRules")
    .map(entry => entry.key);
  assert.deepEqual(reservedRuleIds, [deleted.rule.id]);
  assert.ok(recoveryRuleUndoHint(deleted, [], [], reservedRuleIds));
  assert.equal(undoDeletedRecoveryRule(deletedRules, [], [], reservedRuleIds), null);
  assert.deepEqual(deletedRules, [deleted]);
  assert.equal(undoDeletedRecoveryRule(deletedRules, [], [], [])?.rules[0], deleted.rule);
});

test("failure-rule undo retains original ordering, stack entries, collision checks, and rule limit", () => {
  const template = settingsSchema.parse({}).rules[0];
  const first = { ...template, id: "first" };
  const middle = { ...template, id: "middle" };
  const last = { ...template, id: "last" };
  const earlierDeleted = { rule: { ...template, id: "earlier-delete" }, index: 0 };
  const deleted = { rule: middle, index: 1 };
  const stack = [earlierDeleted, deleted];
  const current = [first, last];
  const restored = undoDeletedRecoveryRule(stack, current, []);
  assert.ok(restored);
  assert.deepEqual(restored.rules, [first, middle, last]);
  assert.deepEqual(restored.deletedRules, [earlierDeleted]);
  assert.deepEqual(current, [first, last]);
  assert.deepEqual(stack, [earlierDeleted, deleted]);

  assert.deepEqual(undoDeletedRecoveryRule([{ ...deleted, index: 10 }], current, [])?.rules, [first, last, middle]);
  assert.equal(undoDeletedRecoveryRule([], current, []), null);
  assert.ok(recoveryRuleUndoHint(deleted, [middle], []));
  assert.equal(undoDeletedRecoveryRule(stack, [middle], []), null);

  const full = Array.from({ length: MAX_RECOVERY_RULES }, (_, i) => ({ ...template, id: `full-${i}` }));
  assert.ok(recoveryRuleUndoHint(deleted, full, []).includes(String(MAX_RECOVERY_RULES)));
  assert.equal(undoDeletedRecoveryRule(stack, full, []), null);
  assert.equal(undoDeletedRecoveryRule(stack, full.slice(1), [])?.rules.length, MAX_RECOVERY_RULES);
});

test("ruleIdCollisionError and hookDraftIssues detect reserved, failure-rule, and event-rule ID collisions while ignoring self index", () => {
  const failureRules = [{ id: "failed-1" }, { id: "failed-2" }];
  const hookRules = [
    makeRule({ id: "hook-1" }),
    makeRule({ id: "hook-2" }),
  ];
  const reservedRuleIds = ["future-v10-rule"];

  // Empty ID is deferred to schema validation on submit.
  assert.equal(ruleIdCollisionError("", { rules: failureRules, hookRules, reservedRuleIds }), undefined);

  // Reserved higher-version IDs are rejected across both manual failure and event rule edits.
  assert.equal(
    ruleIdCollisionError("future-v10-rule", { rules: failureRules, hookRules, reservedRuleIds }),
    "该规则标识已被高版本保留规则占用，请换用其他标识。",
  );

  // Cross-collection and same-collection duplicates are rejected unless editing own unchanged index.
  assert.equal(
    ruleIdCollisionError("failed-1", { rules: failureRules, hookRules, reservedRuleIds }),
    "规则标识必须唯一",
  );
  assert.equal(
    ruleIdCollisionError("failed-1", { rules: failureRules, hookRules, reservedRuleIds, excludeRuleIndex: 0 }),
    undefined,
  );
  assert.equal(
    ruleIdCollisionError("hook-1", { rules: failureRules, hookRules, reservedRuleIds, excludeRuleIndex: 0 }),
    "规则标识必须唯一",
  );

  // hookDraftIssues surfaces idIssue in both idIssue and all, while ignoring currentHookIndex.
  const ownUnchanged = hookDraftIssues(hookRules[0], [], {
    rules: failureRules,
    hookRules,
    reservedRuleIds,
    currentHookIndex: 0,
  });
  assert.equal(ownUnchanged.idIssue, undefined);
  assert.deepEqual(ownUnchanged.all, []);

  const collidesFailure = hookDraftIssues(makeRule({ id: "failed-2" }), [], {
    rules: failureRules,
    hookRules,
    reservedRuleIds,
    currentHookIndex: 0,
  });
  assert.equal(collidesFailure.idIssue, "规则标识必须唯一");
  assert.ok(collidesFailure.all.includes("规则标识必须唯一"));

  const collidesHook = hookDraftIssues(makeRule({ id: "hook-2" }), [], {
    rules: failureRules,
    hookRules,
    reservedRuleIds,
    currentHookIndex: 0,
  });
  assert.equal(collidesHook.idIssue, "规则标识必须唯一");
  assert.ok(collidesHook.all.includes("规则标识必须唯一"));

  const collidesReserved = hookDraftIssues(makeRule({ id: "future-v10-rule" }), [], {
    rules: failureRules,
    hookRules,
    reservedRuleIds,
  });
  assert.equal(collidesReserved.idIssue, "该规则标识已被高版本保留规则占用，请换用其他标识。");
  assert.ok(collidesReserved.all.includes("该规则标识已被高版本保留规则占用，请换用其他标识。"));
});

test("event-rule edit session preserves read-only view open, detects external conflicts, and updates draft by originalId", () => {
  const hookA = makeRule({ id: "hook-a", event: "started" });
  const hookB = makeRule({ id: "hook-b", event: "completed" });
  const baseValues = settingsSchema.parse({ rules: [], hookRules: [hookA, hookB] });

  const viewSession = createHookRuleEditSession({
    hookRules: baseValues.hookRules,
    index: 0,
    isEditing: false,
    draftBase: null,
    latestValues: baseValues,
    latestRevision: "rev-1",
  });
  assert.ok(viewSession);
  assert.equal(viewSession.openedFromView, true);
  assert.equal(viewSession.originalId, "hook-a");
  assert.equal(viewSession.openedBase.revision, "rev-1");

  // Mutating session copy does not mutate draft source.
  viewSession.rule.enabled = false;
  assert.equal(baseValues.hookRules[0].enabled, true);

  // Same revision -> no conflict.
  assert.deepEqual(inspectHookRuleEditConflict(viewSession, baseValues, "rev-1"), {
    hasConflict: false,
    kind: "none",
    remoteIndex: 0,
  });

  // External modification at same index.
  assert.deepEqual(inspectHookRuleEditConflict(viewSession, baseValues, "rev-2"), {
    hasConflict: true,
    kind: "modified",
    remoteIndex: 0,
  });

  // External reorder.
  const reorderedValues = settingsSchema.parse({ rules: [], hookRules: [hookB, hookA] });
  assert.deepEqual(inspectHookRuleEditConflict(viewSession, reorderedValues, "rev-3"), {
    hasConflict: true,
    kind: "reordered",
    remoteIndex: 1,
  });

  // External deletion.
  const deletedValues = settingsSchema.parse({ rules: [], hookRules: [hookB] });
  assert.deepEqual(inspectHookRuleEditConflict(viewSession, deletedValues, "rev-4"), {
    hasConflict: true,
    kind: "deleted",
    remoteIndex: -1,
  });

  // Applying edit targets by originalId even after draft reorder.
  assert.equal(resolveHookEditTargetIndex([hookB, hookA], viewSession), 1);
  const renamed: HookRule = { ...viewSession.rule, id: "hook-a-renamed" };
  const applied = applyEditedHookRuleToDraft([hookB, hookA], viewSession, renamed);
  assert.equal(applied.targetIndex, 1);
  assert.deepEqual(applied.nextHookRules.map(rule => rule.id), ["hook-b", "hook-a-renamed"]);
});
