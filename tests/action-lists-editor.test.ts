import assert from "node:assert/strict";
import test from "node:test";
import { bindShortcut, resolveShortcutSettings, type ActionTemplate } from "../shared/action-templates";
import { recoveryCatalog, settingsSchema, viewRecovery } from "../shared/contracts";
import { resolveFailure, hookActions, type ActionList, type HookConfig, type HookRule } from "../shared/hook-actions";
import type { RecoveryRule } from "../shared/rules";
import { actionListBindingIssue, actionListCopy, actionListEditingTiming, actionListReferences, bindRuleActionList, deleteActionListDraft, detachRuleActionList, newActionList, saveActionListDraft } from "../client/action-list-state";
import { catalogState } from "../client/catalog-state";
import { validateRuleSettings } from "../client/shortcut-settings";

const list = (overrides: Partial<ActionList> = {}): ActionList => ({
  id: "shared-notes", name: "共享备注", revision: 1, actions: [{ type: "note", text: "one", stepId: "first" }], ...overrides,
});
const failure = (id = "failure"): RecoveryRule => ({
  ...settingsSchema.parse({}).rules[0], id, providers: ["*"],
  conditions: [[{ field: "error.message", op: "contains", value: "error" }]],
  actions: [{ type: "note", text: "inline", stepId: "inline-step" }],
});
const hook = (overrides: Partial<HookRule> = {}): HookRule => ({
  id: "started-note", enabled: true, event: "started", providers: ["*"],
  actions: [{ type: "note", text: "inline", stepId: "inline-step" }], ...overrides,
});
const config = (overrides: Partial<HookConfig> = {}): HookConfig => ({ rules: [], hookRules: [], actionLists: [], targets: [], ...overrides });

test("creating and editing a shared list updates every bound rule with a new revision without changing inline rules or input drafts", () => {
  const empty = config();
  const draft = { ...newActionList([], ["shared-actions"]), name: "失败与启动备注" };
  assert.equal(draft.id, "shared-actions-2");
  const created = saveActionListDraft(empty, [], draft);
  assert.ok(created.values);
  assert.equal(empty.actionLists.length, 0);
  assert.equal(created.values[0].revision, 1);

  const shared = created.values[0];
  const first = bindRuleActionList(failure(), shared, [], []).values!;
  const second = bindRuleActionList(hook(), shared, [], []).values!;
  assert.deepEqual(first.actions, []);
  assert.deepEqual(second.actions, []);
  const independent = failure("independent");
  const before = config({ rules: [first, independent], hookRules: [second], actionLists: created.values });
  const original = structuredClone(before);
  const edit = { ...shared, name: "统一备注", actions: [{ type: "note" as const, text: "changed", stepId: "stable-step" }] };
  const updated = saveActionListDraft(before, [], edit, shared.id);
  assert.ok(updated.values);
  assert.equal(updated.values[0].revision, 2);
  assert.deepEqual(resolveFailure(first, updated.values).actions, edit.actions);
  assert.deepEqual(hookActions(second, updated.values), edit.actions);
  assert.equal(before.rules[1], independent);
  assert.deepEqual(before, original);
  assert.equal(edit.revision, 1);
  assert.ok(validateRuleSettings({ ...settingsSchema.parse({ rules: [] }), ...before, actionLists: updated.values }, [], settingsSchema.parse({ rules: [] })).values);
});

test("binding validates event and workspace compatibility while leaving unrelated unfinished form fields editable", () => {
  const notes = list();
  const unfinished = { ...failure(), id: "", conditions: [[{ field: "error.message" as const, op: "contains" as const, value: "" }]] };
  assert.ok(bindRuleActionList(unfinished, notes, [], []).values);
  const permission = list({ actions: [{ type: "permission", decision: "deny", stepId: "deny" }] });
  assert.ok(actionListBindingIssue(failure(), permission, [], []));
  assert.equal(actionListBindingIssue(hook({ event: "permission" }), permission, [], []), undefined);
  const prompt = list({ actions: [{ type: "prompt", prompt: "continue task", stepId: "prompt" }] });
  assert.ok(actionListBindingIssue(hook({ event: "completed" }), prompt, [], []));
  assert.equal(actionListBindingIssue(hook({ event: "completed", workspaceIds: ["workspace"] }), prompt, [], []), undefined);
  const startup = list({ actions: [{ type: "tool", name: "session_context", stepId: "tool" }] });
  assert.ok(actionListBindingIssue(hook(), startup, [], []));
  assert.equal(actionListBindingIssue(hook({ event: "create", workspaceIds: ["workspace"] }), startup, [], []), undefined);
});

test("detaching clones the ordered steps and named-action bindings so inline edits cannot mutate the shared list", () => {
  const template: ActionTemplate = { id: "named-note", name: "命名备注", action: { type: "note", text: "template text" } };
  const shared = list({ actions: [bindShortcut(template, "named-step"), { type: "note", text: "last", stepId: "last-step" }] });
  const bound = bindRuleActionList(failure(), shared, [template], []).values!;
  const detached = detachRuleActionList(bound, [shared]).values!;
  assert.equal(detached.actionListId, undefined);
  assert.deepEqual(detached.actions.map(step => step.stepId), ["named-step", "last-step"]);
  assert.equal(detached.actions[0].shortcutId, template.id);
  assert.notEqual(detached.actions, shared.actions);
  if (detached.actions[1].type === "note") detached.actions[1].text = "independent edit";
  assert.equal(shared.actions[1].type === "note" && shared.actions[1].text, "last");
  assert.ok(detachRuleActionList({ ...bound, actionListId: "missing" }, [shared]).error);
});

test("deleting a list is blocked by enabled or disabled consumers until both rule collections release the reference", () => {
  const shared = list();
  const boundFailure = bindRuleActionList({ ...failure(), enabled: false }, shared, [], []).values!;
  const boundHook = bindRuleActionList(hook(), shared, [], []).values!;
  const before = config({ rules: [boundFailure], hookRules: [boundHook], actionLists: [shared] });
  assert.deepEqual(actionListReferences(before, shared.id).map(rule => rule.id), [boundFailure.id, boundHook.id]);
  const rejected = deleteActionListDraft(before, shared.id);
  assert.equal(rejected.values, undefined);
  assert.match(rejected.error ?? "", /failure.*started-note/);
  assert.equal(before.actionLists[0], shared);
  const released = { ...before, rules: [detachRuleActionList(boundFailure, [shared]).values!], hookRules: [detachRuleActionList(boundHook, [shared]).values!] };
  assert.deepEqual(deleteActionListDraft(released, shared.id).values, []);
});

test("editing rejects changes incompatible with any existing shared consumer and retains the rejected draft", () => {
  const shared = list();
  const first = bindRuleActionList(failure(), shared, [], []).values!;
  const second = bindRuleActionList(hook({ event: "permission", enabled: false }), shared, [], []).values!;
  const before = config({ rules: [first], hookRules: [second], actionLists: [shared] });
  const draft = { ...shared, actions: [{ type: "permission" as const, decision: "deny" as const, stepId: "deny" }] };
  const snapshot = structuredClone(draft);
  const rejected = saveActionListDraft(before, [], draft, shared.id);
  assert.equal(rejected.values, undefined);
  assert.match(rejected.error ?? "", /failure/);
  assert.deepEqual(draft, snapshot);
  assert.equal(before.actionLists[0].revision, 1);
  const onlyPermission = config({ hookRules: [second], actionLists: [shared] });
  assert.ok(saveActionListDraft(onlyPermission, [], draft, shared.id).values);
});

test("shared list edits resolve current named actions, reject missing shortcuts, and do not let unrelated broken rules block repairs", () => {
  const template: ActionTemplate = { id: "named-note", name: "命名备注", action: { type: "note", text: "current template" } };
  const shared = list({ actions: [bindShortcut(template, "named-step")] });
  const bound = bindRuleActionList(failure(), shared, [template], []).values!;
  const broken = { ...failure("unrelated-disabled"), enabled: false, actions: [{ type: "note" as const, text: "old", shortcutId: "missing-shortcut" }] };
  const before = config({ rules: [bound, broken], actionLists: [shared] });
  const edited = saveActionListDraft(before, [template], { ...shared, name: "new label" }, shared.id);
  assert.ok(edited.values);
  const resolved = resolveShortcutSettings({ ...before, actionLists: edited.values }, [template]);
  assert.equal(resolved.values.actionLists[0].actions[0].type === "note" && resolved.values.actionLists[0].actions[0].text, "current template");
  assert.equal(edited.values[0].actions[0].shortcutId, template.id);
  assert.ok(saveActionListDraft(before, [], shared, shared.id).error);
  const incompatible: ActionTemplate = { ...template, action: { type: "permission", decision: "deny" } };
  assert.ok(saveActionListDraft(before, [incompatible], shared, shared.id).error);
});

test("higher-version list IDs and rule references are protected while unrelated future entries survive serialization", () => {
  const shared = list();
  const future = { id: "future-consumer", definitionVersion: 9, actionListId: shared.id, futureRule: { original: true } };
  const futureList = { id: "future-chain", definitionVersion: 9, futureList: { original: true } };
  const wire = recoveryCatalog.schema.parse({ rules: [future], hookRules: [], actionLists: [shared, futureList] });
  const view = viewRecovery(wire);
  const state = catalogState<typeof settingsSchema>({ status: "ready", values: wire, revision: "r1", saving: false, saveError: null, save: async () => true, reset: async () => true, reload: async () => {} }, viewRecovery);
  assert.deepEqual(state.protectedActionListIds, [shared.id]);
  const protection = { reservedIds: view.unavailable.filter(entry => entry.collection === "actionLists").map(entry => entry.key), referencedIds: state.protectedActionListIds };
  assert.equal(saveActionListDraft(view.values, [], { ...shared, name: "changed" }, shared.id, protection).error, actionListCopy.protected);
  assert.equal(deleteActionListDraft(view.values, shared.id, protection).error, actionListCopy.protected);
  assert.equal(saveActionListDraft(view.values, [], list({ id: futureList.id }), undefined, protection).error, actionListCopy.reserved);
  const added = saveActionListDraft(view.values, [], list({ id: "separate" }), undefined, protection);
  assert.ok(added.values);
  const serialized = view.serialize({ ...view.values, actionLists: added.values });
  assert.deepEqual((serialized.rules as unknown[])[0], future);
  assert.deepEqual((serialized.actionLists as unknown[])[1], futureList);
});

test("list validation enforces stable IDs, unique steps, capacity, and a usable common event without mutating rejected inputs", () => {
  const shared = list();
  const before = config({ actionLists: [shared] });
  assert.equal(saveActionListDraft(before, [], { ...shared, id: "renamed" }, shared.id).error, actionListCopy.fixedId);
  assert.equal(saveActionListDraft({ ...before, actionLists: [{ ...shared, revision: 2 }] }, [], shared, shared.id).error, actionListCopy.stale);
  assert.equal(saveActionListDraft(before, [], shared).error, actionListCopy.duplicate);
  assert.ok(saveActionListDraft(before, [], { ...shared, id: "new", name: "" }).error);
  const duplicateSteps = { ...shared, actions: [...shared.actions, ...shared.actions] };
  assert.ok(saveActionListDraft(before, [], duplicateSteps, shared.id).error);
  assert.equal(duplicateSteps.actions.length, 2);
  const impossible = list({ actions: [{ type: "permission", decision: "deny" }, { type: "tool", name: "session_context" }] });
  assert.equal(saveActionListDraft(config(), [], impossible).error, actionListCopy.unsupported);
  const startup = list({ actions: [{ type: "tool", name: "session_context" }] });
  assert.ok(saveActionListDraft(config(), [], startup).values);
  assert.equal(actionListEditingTiming(startup, [], []), "create");
  const full = config({ actionLists: Array.from({ length: 40 }, (_, i) => list({ id: `list-${i}` })) });
  assert.equal(saveActionListDraft(full, [], list()).error, actionListCopy.limit);
});
