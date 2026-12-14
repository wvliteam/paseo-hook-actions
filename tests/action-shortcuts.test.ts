import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HookRunner } from "../server/hook-runner";
import { Store } from "../server/store";
import { bindShortcut, resolveShortcutSettings, shortcutIdFor, shortcutIssue, templateCatalog, templateLibrarySchema, viewTemplates, type ActionTemplate } from "../shared/action-templates";
import { type HookAction, type HookRule } from "../shared/hook-actions";
import { settingsSchema, viewRecovery, preferences } from "../shared/contracts";
import { editableActions, type RecoveryRule } from "../shared/rules";

const preset: ActionTemplate = { id: "named-note", name: "动作", action: { type: "note", text: "original" } };
const started = (id: string, actions: HookAction[]): HookRule => ({ id, event: "started", providers: ["*"], enabled: true, actions });
const noteText = (a: HookAction) => a.type === "note" ? a.text : undefined;

test("a rule always resolves current independently owned parameters through its stable identity", () => {
  const clone = bindShortcut(preset, "my-step");
  const config = settingsSchema.parse({ rules: [], hookRules: [started("linked", [clone])] });
  const renamed = { ...preset, name: "新名称", action: { type: "note" as const, text: "current" } };
  const live = resolveShortcutSettings(config, [renamed]);
  assert.deepEqual(live.issues, []);
  assert.equal(noteText(live.values.hookRules[0].actions[0]), "current");
  assert.equal(live.values.hookRules[0].actions[0].stepId, "my-step");
  assert.equal(live.values.hookRules[0].actions[0].shortcutId, preset.id);
  assert.equal(noteText(config.hookRules[0].actions[0]), "original");

  const partial: ActionTemplate = { name: "通知预设", action: { type: "notify", text: "", target: "" } };
  assert.ok(templateLibrarySchema.safeParse({ templates: [partial, preset] }).success);
  assert.equal(templateLibrarySchema.safeParse({ templates: [{ ...partial, id: "new-action" }] }).success, false);
  assert.ok(shortcutIssue(partial, []));
  assert.equal(shortcutIdFor({ ...partial, id: shortcutIdFor(partial), name: "renamed" }), shortcutIdFor(partial));
  assert.equal(templateLibrarySchema.safeParse({ templates: [preset, { ...preset, name: "duplicate" }] }).success, false);
  assert.equal(templateLibrarySchema.safeParse({ templates: [{ ...preset, action: clone }] }).success, false);
});

test("missing, changed, unsupported and future definitions isolate only affected consumers, including shared chains", () => {
  const shared = { id: "list", name: "链", revision: 7, actions: [bindShortcut(preset, "kept")] };
  const config = settingsSchema.parse({ rules: [], actionLists: [shared], hookRules: [
    { ...started("shared", []), actionListId: shared.id }, started("direct", [bindShortcut(preset)]),
    started("inline", [{ type: "note", text: "still valid" }]),
  ] });
  const replacement: ActionTemplate = { ...preset, action: { type: "note", text: "replacement" } };
  const valid = resolveShortcutSettings(config, [replacement]);
  assert.equal(valid.values.actionLists[0].revision, 7);
  assert.deepEqual(valid.values.actionLists[0].actions, [bindShortcut(replacement, "kept")]);
  assert.equal(valid.values.hookRules[0].actionListId, "list");
  for (const source of [[], [{ ...preset, action: { type: "prompt", prompt: "incompatible" } } as ActionTemplate],
    viewTemplates({ templates: [{ ...preset, definitionVersion: 40, action: { type: "future" } }] }).values.templates]) {
    const { values, issues } = resolveShortcutSettings(config, source);
    assert.deepEqual(values.hookRules.map(r => r.id), ["inline"]);
    assert.deepEqual(issues.map(i => i.ruleId).sort(), ["direct", "shared"]);
    assert.ok(issues.every(i => i.shortcutId === preset.id));
  }
});

test("stale targets in a stored reference never invalidate unrelated settings or replace a valid live target", () => {
  const old: ActionTemplate = { id: "notify", name: "N", action: { type: "notify", text: "message", target: "retired" } };
  const activeTarget = { id: "live", kind: "webhook" as const, url: "https://example.org" };
  const raw = preferences.schema.parse({ rules: [], targets: [activeTarget], hookRules: [started("notify", [bindShortcut(old)])] });
  const config = viewRecovery(raw).values;
  const newAction: ActionTemplate = { ...old, action: { type: "notify", text: "new", target: "live" } };
  assert.deepEqual(resolveShortcutSettings(config, [newAction]).values.hookRules[0].actions, [bindShortcut(newAction)]);
  assert.equal(resolveShortcutSettings(config, [old]).issues[0].ruleId, "notify");
});

test("unsafe Webhook targets pause named and shared notifications only in the runtime projection", () => {
  const legacyTarget = { id: "legacy", kind: "webhook", url: "http://notifications.internal/hook" };
  const notify: ActionTemplate = {
    id: "notify-legacy",
    name: "Notify",
    action: { type: "notify", text: "Notify operations", target: legacyTarget.id },
  };
  const mixed = [bindShortcut(preset), notify.action];
  const shared = { id: "notifications", name: "Notifications", revision: 1, actions: mixed };
  const raw = preferences.schema.parse({
    rules: [],
    targets: [legacyTarget],
    actionLists: [shared],
    hookRules: [
      started("named-notify", [bindShortcut(notify)]),
      { ...started("shared-notify", []), actionListId: shared.id },
      started("mixed-notify", mixed),
      started("unrelated-note", [bindShortcut(preset)]),
    ],
  });
  const config = viewRecovery(raw).values;
  const live = resolveShortcutSettings(config, [notify, preset]);

  assert.deepEqual(live.values.hookRules.map(rule => rule.id), ["unrelated-note"]);
  assert.deepEqual(live.issues.map(issue => issue.ruleId), ["named-notify", "shared-notify", "mixed-notify"]);
  assert.equal(live.issues.find(issue => issue.ruleId === "named-notify")?.shortcutId, notify.id);
  const sharedIssue = live.issues.find(issue => issue.ruleId === "shared-notify");
  assert.equal(sharedIssue?.targetId, legacyTarget.id);
  assert.equal(sharedIssue?.actionListId, shared.id);
  assert.ok(config.hookRules.every(rule => rule.enabled));
  assert.deepEqual(config.targets, [legacyTarget]);
  config.targets = [{ ...legacyTarget, kind: "webhook", allowPrivateNetwork: true }];
  const repaired = resolveShortcutSettings(config, [notify, preset]);
  assert.deepEqual(repaired.values.hookRules, config.hookRules);
});

test("changed definitions recheck ordered action chain, workspace and dynamic field bindings", () => {
  const rule: HookRule = { ...started("after", [bindShortcut(preset), { type: "note", text: "tail" }]), event: "completed", workspaceIds: ["W"] };
  const config = settingsSchema.parse({ rules: [], hookRules: [rule] });
  const asPrompt: ActionTemplate = { ...preset, action: { type: "prompt", prompt: "read", completion: "accepted" } };
  assert.match(resolveShortcutSettings(config, [asPrompt]).issues[0].reason, /最后一步/);
  const only = { ...rule, actions: [bindShortcut(preset)], workspaceIds: undefined };
  assert.match(resolveShortcutSettings({ ...config, hookRules: [only] }, [asPrompt]).issues[0].reason, /工作区/);
  const onError: ActionTemplate = { ...preset, action: { type: "note", text: "{{error.message}}", substitute: true } };
  assert.match(resolveShortcutSettings(config, [onError]).issues[0].reason, /字段/);
  const failed: RecoveryRule = { id: "failed", enabled: true, providers: ["*"], conditions: [[{ field: "provider", op: "equal", value: "codex" }]],
    trigger: { errorCodes: [], messageContains: [] }, actions: [{ type: "note", text: "original", shortcutId: preset.id }] };
  assert.equal(resolveShortcutSettings({ ...config, rules: [failed] }, [onError]).values.rules[0].actions[0].shortcutId, preset.id);
  assert.equal(editableActions([{ type: "compact", shortcutId: "c" }])[0].shortcutId, "c");
});

test("incomplete, unrelated form drafts pass through resolution intact", () => {
  const draft = started("draft", []);
  const config = { hookRules: [draft, draft], rules: [], actionLists: [] };
  const result = resolveShortcutSettings(config, []);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.values, config);
});

test("a future entry reserves its explicit or legacy identity without hiding independent actions", () => {
  for (const id of ["explicit", "legacy:future"]) {
    const hidden = { ...(id === "explicit" && { id }), name: "future", definitionVersion: 3, futureAction: {} };
    const conflict = { ...preset, id, name: "other" };
    const wire = templateCatalog.schema.parse({ templates: [conflict, hidden, preset] });
    const view = viewTemplates(wire);
    assert.deepEqual(view.values.templates.map(t=>t.name), [preset.name]);
    const config = settingsSchema.parse({ rules: [], hookRules: [started("blocked", [bindShortcut(conflict)]), started("active", [bindShortcut(preset)])] });
    assert.deepEqual(resolveShortcutSettings(config, view.values.templates).values.hookRules.map(r=>r.id), ["active"]);
    assert.deepEqual(view.serialize(view.values).templates, wire.templates);
  }
});


for (const referenced of [true, false]) test(`a change to a ${referenced ? "referenced" : "different"} action during a chain rechecks the correct definition`, async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-named-actions-"));
  const extra = { ...preset, id: "another", name: "other" };
  let library = [preset, extra];
  const config = settingsSchema.parse({ rules: [], hookRules: [started("chain", [bindShortcut(preset, "first"), bindShortcut(preset, "second")])] });
  const runner = new HookRunner(new Store(dir), async () => resolveShortcutSettings(config, library).values, () => false);
  t.after(async () => { await runner.stop(); await rm(dir, { recursive: true, force: true }); });
  const deliveries: string[] = [];
  const agent = { id: "a", provider: "codex" as const, parentAgentId: null, background: false, workspaceId: null, cwd: "/", title: null, metadata: {} };
  await runner.dispatch("started", agent, "turn", { "turn.id": "turn" }, async action => {
    deliveries.push(action.type === "note" ? action.text : "");
    library = library.map(entry => entry.id === (referenced ? preset.id : extra.id) ?
      { ...entry, action: { type: "note", text: "edited" } } : entry);
    return "备注已写入";
  });
  assert.deepEqual(deliveries, referenced ? ["original"] : ["original", "original"]);
  assert.equal((await runner.history(agent.id))[0].contract?.actions[0].shortcutId, preset.id);
});
