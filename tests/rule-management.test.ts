import assert from "node:assert/strict";
import test from "node:test";
import { settingsSchema } from "../shared/contracts";
import { ruleVersion } from "../server/recovery";
import { batchRules, draftChanges, emptyFacets, matchesFacets, ruleFacets, selectedBundle } from "../client/rule-management";
import { exportDependencyIds, exportRulesConfigJson, parseImportedRulesConfig } from "../client/rule-import-export";
import { ruleSearchHaystack } from "../client/rule-condition-summary";

const chain = { id: "notes", name: "Notes", revision: 1, actions: [{ type: "note" as const, text: "OK", stepId: "s" }] };
const base = settingsSchema.parse({
  actionLists: [chain, { ...chain, id: "spare" }],
  hookRules: [{ id: "complete", enabled: true, event: "completed", actionListId: "notes",
    workspaceIds: ["w1"], providers: ["codex"], actions: [] }],
});
const hook = base.hookRules[0];
const failure = base.rules[0];
const options = { mode: "merge" as const, currentRules: base.rules, currentHookRules: base.hookRules, currentActionLists: base.actionLists,
  autoRename: true, validation: { baseSettings: base, savedSettings: base, targets: [], templates: [] } };

test("selection export keeps only the selected rules and their bound chains in priority order", () => {
  const selected = selectedBundle(base, new Set([hook.id]));
  assert.deepEqual(selected.rules, []);
  assert.deepEqual(selected.hookRules, [hook]);
  assert.deepEqual(selected.actionLists.map(list => list.id), ["notes"]);
  assert.deepEqual(selectedBundle(base, new Set([failure.id])).actionLists, []);
  assert.equal("targets" in selected, false);
});

test("explicit provider and workspace facets combine with resolved action kinds", () => {
  const facets = ruleFacets(hook, base.actionLists);
  assert.ok(matchesFacets(facets, { provider: "codex", action: "note", workspace: "w1" }));
  assert.ok(!matchesFacets(facets, { ...emptyFacets, workspace: "w2" }));
  const fields = ruleFacets({ ...failure, providers: ["*"], conditions: [[
    { field: "provider", op: "in", value: ["codex", "other"] },
  ]] }, []);
  assert.deepEqual(fields.provider, ["codex", "other"]);
  assert.ok(fields.action.includes("command"));
});

test("batch operations are immutable and draft changes identify moves and removals", () => {
  const rules = [failure, { ...failure, id: "two" }, { ...failure, id: "three" }];
  const ids = new Set(["two", "three"]);
  const changed = batchRules(rules, ids, "disable");
  assert.deepEqual(changed.map(r => r.enabled), [true, false, false]);
  assert.deepEqual(batchRules(changed, ids, "enable"), rules);
  assert.deepEqual(batchRules(rules, ids, "delete"), [failure]);
  assert.equal(rules[1].enabled, true);
  assert.deepEqual(draftChanges({ ...base, rules }, { ...base, rules: [rules[1], rules[0]] }).map(x => x.kind),
    ["moved", "moved", "removed"]);
});

test("merge renames only incoming conflicts, remaps references, reserves suffixes and disables renamed rules", () => {
  const raw = exportRulesConfigJson({ rules: [], hookRules: [hook, { ...hook, id: "complete-2" }], actionLists: [chain] });
  const result = parseImportedRulesConfig(raw, { ...options, reservedRuleIds: ["complete-3"], reservedActionListIds: ["notes-2"] });
  assert.ok(result.ok);
  assert.deepEqual(result.hookRules.map(r => [r.id, r.actionListId, r.enabled]), [
    ["complete", "notes", true], ["complete-4", "notes-3", false], ["complete-2", "notes-3", true],
  ]);
  assert.equal(result.renamed.length, 2);
  assert.equal(parseImportedRulesConfig(raw, { ...options, autoRename: false }).ok, false);
  assert.equal(parseImportedRulesConfig(exportRulesConfigJson({ rules: [], hookRules: [hook, hook], actionLists: [chain] }), options).ok, false);
});

test("missing dependency report lists actionable identifiers without connection details", () => {
  const bundle = { rules: [], hookRules: [hook], actionLists: [{ ...chain, id: "other", actions: [
    { type: "note" as const, shortcutId: "template", text: "Notice" },
    { type: "notify" as const, target: "chat", text: "note" }, { type: "mcp" as const, target: "adapter" },
  ] }] };
  const raw = exportRulesConfigJson(bundle);
  const replace = parseImportedRulesConfig(raw, { ...options, mode: "replace" });
  assert.ok(!replace.ok);
  assert.deepEqual(replace.missing, ["actionList/notes", "shortcut/template", "webhook/chat", "mcp/adapter"]);
  const merge = parseImportedRulesConfig(raw, options);
  assert.ok(!merge.ok);
  assert.deepEqual(merge.missing, ["shortcut/template", "webhook/chat", "mcp/adapter"]);
});

test("the external dependency list uses IDs and live saved-action targets without exposing parameters", () => {
  const bundle = {
    rules: [],
    hookRules: [hook],
    actionLists: [{
      ...chain,
      actions: [
        { type: "notify" as const, target: "old", shortcutId: "alert", text: "private snapshot" },
        { type: "notify" as const, target: "chat", text: "private inline text" },
        { type: "mcp" as const, target: "adapter" },
      ],
    }],
  };
  const templates = [{
    id: "alert",
    name: "Private name",
    action: { type: "notify" as const, target: "chat", text: "private definition" },
  }];
  assert.deepEqual(exportDependencyIds(bundle, templates), ["shortcut/alert", "webhook/chat", "mcp/adapter"]);
  const exported = JSON.parse(exportRulesConfigJson(bundle));
  assert.deepEqual(exported, { format: "paseo-hook-actions-rules", version: 1, ...bundle });
});

test("mapping resolves typed references in imported rules and renamed chains without rewriting local items", () => {
  const validation = {
    ...options.validation,
    targets: [
      { kind: "webhook" as const, id: "chat", url: "https://example.org/chat" },
      { kind: "mcp" as const, id: "adapter", url: "https://example.org/mcp" },
    ],
    templates: [
      { id: "local-note", name: "Local note", action: { type: "note" as const, text: "Current text" } },
      { id: "local-alert", name: "Local alert", action: { type: "notify" as const, target: "chat", text: "Alert" } },
    ],
  };
  const raw = JSON.stringify({
    rules: [{ ...failure, id: "alert", actions: [{ type: "notify", text: "Check", target: "remote" }] }],
    hookRules: [
      hook,
      { ...hook, id: "legacy", actionListId: "external" },
      { ...hook, id: "startup", event: "create", actionListId: undefined, actions: [{ type: "mcp", target: "remote" }] },
    ],
    actionLists: [{
      ...chain, actions: [{ type: "note", shortcutId: "saved", stepId: "step", text: "Old text" }],
    }],
  });
  const preview = parseImportedRulesConfig(raw, { ...options, validation });
  assert.ok(!preview.ok);
  assert.deepEqual(preview.missing, ["webhook/remote", "actionList/external", "mcp/remote", "shortcut/saved"]);
  const mappings = new Map([
    ["webhook/remote", "chat"],
    ["mcp/remote", "adapter"],
    ["actionList/external", "spare"],
    ["shortcut/saved", "local-note"],
  ]);
  const result = parseImportedRulesConfig(raw, { ...options, validation, mappings });
  assert.ok(result.ok, result.ok ? undefined : result.error);
  assert.equal(result.hookRules.find(item => item.id === "complete-2")?.actionListId, "notes-2");
  assert.equal(result.hookRules.find(item => item.id === "legacy")?.actionListId, "spare");
  assert.deepEqual(result.rules.find(item => item.id === "alert")?.actions, [{ type: "notify", text: "Check", target: "chat" }]);
  assert.deepEqual(result.hookRules.find(item => item.id === "startup")?.actions, [{ type: "mcp", target: "adapter" }]);
  assert.deepEqual(result.actionLists.find(item => item.id === "notes-2")?.actions,
    [{ type: "note", text: "Current text", shortcutId: "local-note", stepId: "step" }]);
  assert.deepEqual(result.actionLists.find(item => item.id === "notes"), chain);

  mappings.set("webhook/remote", "adapter");
  const wrongTarget = parseImportedRulesConfig(raw, { ...options, validation, mappings });
  assert.ok(!wrongTarget.ok);
  assert.deepEqual(wrongTarget.missing, ["webhook/adapter"]);
  mappings.set("webhook/remote", "chat");
  mappings.set("shortcut/saved", "local-alert");
  const wrongAction = parseImportedRulesConfig(raw, { ...options, validation, mappings });
  assert.ok(!wrongAction.ok);
  assert.deepEqual(wrongAction.missing, ["shortcut/local-alert"]);
});

test("mapping a saved action checks its live target without redirecting the saved definition", () => {
  const validation = {
    ...options.validation,
    targets: [{ kind: "webhook" as const, id: "chat", url: "https://example.org/chat" }],
    templates: [{ id: "notify", name: "Notify", action: { type: "notify" as const, target: "deleted", text: "Alert" } }],
  };
  const raw = JSON.stringify({ hookRules: [{
    ...hook, id: "new", actionListId: undefined,
    actions: [{ type: "notify", text: "Old", shortcutId: "remote", target: "old" }],
  }] });
  const mappings = new Map([["shortcut/remote", "notify"], ["webhook/deleted", "chat"]]);
  const result = parseImportedRulesConfig(raw, { ...options, validation, mappings });
  assert.ok(!result.ok);
  assert.deepEqual(result.missing, ["webhook/deleted"]);
  assert.equal(validation.templates[0].action.target, "deleted");
});

test("replace cannot borrow chains scheduled for removal, and merge checks mapped chains against the event", () => {
  const raw = exportRulesConfigJson({
    rules: [],
    hookRules: [{ ...hook, id: "create", event: "create", actionListId: "external" }],
    actionLists: [],
  });
  const mappings = new Map([["actionList/external", "notes"]]);
  const merge = parseImportedRulesConfig(raw, { ...options, mappings });
  assert.ok(!merge.ok);
  assert.match(merge.error, /此事件不支持/);
  const replace = parseImportedRulesConfig(raw, { ...options, mappings, mode: "replace" });
  assert.ok(!replace.ok);
  assert.deepEqual(replace.missing, ["actionList/notes"]);
});

test("merge reports missing dependencies inside an existing chain used by imported rules", () => {
  const currentActionLists = [
    { ...chain, actions: [
      { type: "notify" as const, target: "chat", text: "Done", stepId: "notify" },
      { type: "note" as const, shortcutId: "deleted", text: "Done", stepId: "deleted" },
      { type: "notify" as const, shortcutId: "alert", target: "old-target", text: "Done", stepId: "alert" },
    ] },
    { ...chain, id: "startup", actions: [{ type: "mcp" as const, target: "adapter" }] },
    { ...chain, id: "unrelated", actions: [{ type: "note" as const, shortcutId: "unrelated", text: "Done" }] },
  ];
  const raw = JSON.stringify({ hookRules: [
    { ...hook, id: "imported" }, { ...hook, id: "also-imported" },
    { ...hook, id: "create", event: "create", actionListId: "startup" },
  ] });
  const result = parseImportedRulesConfig(raw, { ...options, currentActionLists, validation: {
    ...options.validation,
    templates: [{ id: "alert", name: "Alert", action: { type: "notify", target: "live-target", text: "Done" } }],
  } });
  assert.ok(!result.ok);
  assert.deepEqual(result.missing, ["webhook/chat", "shortcut/deleted", "webhook/live-target", "mcp/adapter"], result.error);
});

test("merge checks the incoming chain when auto-renaming it away from a same-ID existing chain", () => {
  const currentActionLists = [{ ...chain, actions: [{ type: "note" as const, shortcutId: "existing-only", text: "Done" }] }];
  const raw = exportRulesConfigJson({ rules: [], hookRules: [{ ...hook, id: "imported" }], actionLists: [
    { ...chain, actions: [{ type: "notify", target: "incoming-only", text: "Done" }] },
  ] });
  const result = parseImportedRulesConfig(raw, { ...options, currentActionLists });
  assert.ok(!result.ok);
  assert.deepEqual(result.missing, ["webhook/incoming-only"], result.error);
});

test("rule labels survive import and search without invalidating live executions", () => {
  const named = { ...failure, displayName: "Nightly", description: "A scheduled task" };
  const result = parseImportedRulesConfig(exportRulesConfigJson({ rules: [named], hookRules: [], actionLists: [] }), { ...options, mode: "replace" });
  assert.ok(result.ok);
  assert.equal(result.rules[0].displayName, "Nightly");
  assert.match(ruleSearchHaystack(result.rules[0], { all: "", conditional: "", unconfigured: "" }, []), /nightly a scheduled task/);
  assert.equal(ruleVersion(named, []), ruleVersion(failure, []));
  assert.notEqual(ruleVersion(named, []), ruleVersion({ ...named, actionListId: chain.id }, [chain]));
  assert.equal(ruleVersion(hook, [chain]), ruleVersion({ ...hook, description: "updated" }, [chain]));
});

test("adding or deleting the first rule does not count surviving rules as moved", () => {
  const added = { ...failure, id: "new-first" };
  const expanded = { ...base, rules: [added, ...base.rules] };
  assert.deepEqual(draftChanges(base, expanded), [
    { group: "rules", id: added.id, kind: "added" },
  ]);
  assert.deepEqual(draftChanges(expanded, base), [
    { group: "rules", id: added.id, kind: "removed" },
  ]);
});
