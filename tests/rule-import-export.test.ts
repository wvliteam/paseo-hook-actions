import assert from "node:assert/strict";
import test from "node:test";
import { exportRulesConfigJson, parseImportedRulesConfig, importChanges } from "../client/rule-import-export";
import { settingsSchema } from "../shared/contracts";
import { validateRuleSettings } from "../client/shortcut-settings";
import { bindShortcut, newShortcutId, templateLibrarySchema } from "../shared/action-templates";
import type { ActionList, HookRule } from "../shared/hook-actions";
import { builtinMessage } from "../shared/i18n";
import type { RecoveryRule } from "../shared/rules";
import { templateSpec } from "../shared/value-spec";

const sampleRule = (id: string): RecoveryRule => ({
  id,
  enabled: true,
  providers: ["codex"],
  trigger: { errorCodes: ["session_turn_limit_exceeded"], messageContains: [] },
  actions: [{ type: "continue", prompt: "resume", stepId: "s1" }],
});

const sampleHook = (id: string): HookRule => ({
  id,
  enabled: false,
  event: "completed",
  providers: ["*"],
  actions: [{ type: "note", text: "done", stepId: "h1" }],
});

const sampleList = (id: string): ActionList => ({
  id,
  name: "Shared",
  revision: 1,
  actions: [{ type: "note", text: "shared", stepId: "l1" }],
});

test("exportRulesConfigJson exports rules and actionLists without targets or credentials", () => {
  const json = exportRulesConfigJson({
    rules: [sampleRule("r1")],
    hookRules: [sampleHook("h1")],
    actionLists: [sampleList("a1")],
  });
  const parsed = JSON.parse(json);
  assert.equal(parsed.format, "paseo-hook-actions-rules");
  assert.equal(parsed.version, 1);
  assert.equal(parsed.rules.length, 1);
  assert.equal(parsed.hookRules.length, 1);
  assert.equal(parsed.actionLists.length, 1);
  assert.equal("targets" in parsed, false);
});

test("creation and message rules round-trip with their conditions and decisions", () => {
  const creating: HookRule = {
    ...sampleHook("creation"), event: "creating", workspaceIds: ["project"],
    tests: [[{ field: "config.model", op: "not_exists", value: "" }]],
    actions: [{ type: "config", key: "model", value: "configured-model" }],
  };
  const created: HookRule = { ...sampleHook("created"), event: "created" };
  const message: HookRule = {
    ...sampleHook("message"), event: "message",
    tests: [[{ field: "message.source", op: "equal", value: "queue" }]],
    actions: [{ type: "message", decision: "deny", reason: "Submit a new message" }],
  };
  const hookRules = [creating, created, message];
  const exported = exportRulesConfigJson({ rules: [], hookRules, actionLists: [] });
  const base = settingsSchema.parse({ rules: [] });
  const result = parseImportedRulesConfig(exported, {
    currentRules: [], currentHookRules: [], currentActionLists: [], mode: "replace",
    validation: { baseSettings: base, savedSettings: base, templates: [], targets: [] },
  });
  assert.ok(result.ok);
  assert.deepEqual(result.hookRules, hookRules);
});

test("workspace rules round-trip text bindings, multiple warnings and notification limits", () => {
  const create: HookRule = {
    ...sampleHook("workspace-create"), event: "workspaceCreating",
    actions: [{ type: "workspaceTitle", text: "", params: { text: templateSpec("Release from {{workspace.sourceKind}}") } }],
  };
  const notify = { type: "notify", text: "Workspace changed", target: "change-alert", maxPerHour: 1 } as const;
  const hookRules: HookRule[] = [create,
    { ...sampleHook("workspace-created"), event: "workspaceCreated", actions: [notify] },
    { ...sampleHook("workspace-archive"), event: "workspaceArchiving", workspaceIds: ["release"], actions: [
      { type: "workspaceWarning", text: "Check pending requests" }, { type: "workspaceWarning", text: "Check recovery" },
    ] },
    { ...sampleHook("workspace-archived"), event: "workspaceArchived", actions: [notify] },
  ];
  const targets = [{ id: "change-alert", kind: "webhook" as const, url: "https://example.com/" }];
  const base = settingsSchema.parse({ rules: [], targets });
  const options = {
    currentRules: [], currentHookRules: [], currentActionLists: [], mode: "replace" as const,
    validation: { baseSettings: base, savedSettings: base, templates: [], targets: base.targets },
  };
  const exported = exportRulesConfigJson({ rules: [], hookRules, actionLists: [] });
  const result = parseImportedRulesConfig(exported, options);
  assert.ok(result.ok);
  assert.deepEqual(result.hookRules, hookRules);

  const invalid = exportRulesConfigJson({ rules: [], hookRules: [{ ...create, workspaceIds: ["release"] }], actionLists: [] });
  assert.equal(parseImportedRulesConfig(invalid, options).ok, false);
});

test("launch rules retain named action field bindings and separate wrapper arguments on import", () => {
  const catalog = templateLibrarySchema.parse({ templates: [{
    id: newShortcutId(), name: "Set placement", action: {
      type: "worktreeSet", key: "path", params: { value: templateSpec("/worktrees/{{request.slug}}") },
    },
  }] });
  const hookRules: HookRule[] = [
    {
      ...sampleHook("worktree-create"), event: "worktreeCreating",
      tests: [[{ field: "request.kind", op: "in", value: ["branch-off", "checkout-branch"] }]],
      actions: [bindShortcut(catalog.templates[0], "placement")],
    },
    {
      ...sampleHook("command-launch"), event: "commandRunning",
      tests: [[{ field: "workspace.id", op: "is_null", value: null }]],
      actions: [{ type: "wrap", executable: "/opt/bin/launcher", args: ["--profile", "read only", ""] }],
    },
  ];
  const base = settingsSchema.parse({ rules: [] });
  const options = {
    currentRules: [], currentHookRules: [], currentActionLists: [], mode: "replace" as const,
    validation: { baseSettings: base, savedSettings: base, templates: catalog.templates, targets: [] },
  };
  const bundle = { rules: [], hookRules, actionLists: [] };
  const exported = exportRulesConfigJson(bundle);
  const imported = parseImportedRulesConfig(exported, options);
  assert.ok(imported.ok);
  assert.deepEqual(imported.hookRules, hookRules);

  const [worktreeRule, commandRule] = hookRules;
  const incompatible = exportRulesConfigJson({ ...bundle, hookRules: [{ ...worktreeRule, event: commandRule.event }] });
  assert.equal(parseImportedRulesConfig(incompatible, options).ok, false);
});

test("replace accepts only complete v1 bundles, including explicit empty exports", () => {
  const base = settingsSchema.parse({ rules: [sampleRule("old")] });
  const options = {
    currentRules: base.rules, currentHookRules: [sampleHook("old-hook")], currentActionLists: [sampleList("old-list")],
    mode: "replace" as const, validation: { baseSettings: base, savedSettings: base, templates: [], targets: [] },
  };
  const valid = JSON.parse(exportRulesConfigJson({ rules: [], hookRules: [sampleHook("new")], actionLists: [] }));
  for (const patch of [{ version: 999 }, { version: "1" }, { version: undefined }, { format: undefined },
    { rules: undefined }, { hookRules: undefined }, { actionLists: undefined }, { extra: [] }]) {
    const result = parseImportedRulesConfig(JSON.stringify({ ...valid, ...patch }), options);
    assert.equal(result.ok, false, Object.keys(patch).join());
    if (!result.ok) assert.doesNotMatch(builtinMessage(result.error, "en"), /[\u3400-\u9fff]/u);
  }
  const merge = { ...options, mode: "merge" as const };
  assert.equal(parseImportedRulesConfig(JSON.stringify({ ...valid, version: 2 }), merge).ok, false);
  assert.equal(parseImportedRulesConfig(JSON.stringify({ hookRules: valid.hookRules }), merge).ok, true);
  const empty = { rules: [], hookRules: [], actionLists: [] };
  const result = parseImportedRulesConfig(exportRulesConfigJson(empty), options);
  assert.ok(result.ok);
  assert.deepEqual([result.rules, result.hookRules, result.actionLists], [[], [], []]);
});

test("replacement and final save preserve chains used by unavailable rules", () => {
  const base = settingsSchema.parse({ rules: [], actionLists: [sampleList("protected")] });
  const validation = { baseSettings: base, savedSettings: base, templates: [], targets: [], protectedActionListIds: ["protected"] };
  for (const actionLists of [[], [{ ...sampleList("protected"), name: "changed" }], base.actionLists]) {
    const text = exportRulesConfigJson({ rules: [], hookRules: [sampleHook("new")], actionLists });
    const result = parseImportedRulesConfig(text, {
      currentRules: [], currentHookRules: [], currentActionLists: base.actionLists, mode: "replace", validation,
    });
    assert.equal(result.ok, actionLists === base.actionLists);
    const saved = validateRuleSettings({ ...base, actionLists }, [], base, [], validation.protectedActionListIds);
    assert.equal(!!saved.values, result.ok);
  }
});

test("import counts distinguish changed, added and removed entries across collections", () => {
  const before = { rules: [sampleRule("a"), sampleRule("b")], hookRules: [sampleHook("old")], actionLists: [sampleList("list")] };
  const after = { rules: [sampleRule("b"), sampleRule("a")], hookRules: [sampleHook("new")], actionLists: [{ ...sampleList("list"), name: "edited" }] };
  assert.deepEqual(importChanges(before, after), { added: 1, changed: 3, removed: 1 });
});

test("parseImportedRulesConfig merges and replaces valid bundles", () => {
  const exported = exportRulesConfigJson({
    rules: [sampleRule("r2")],
    hookRules: [sampleHook("h2")],
    actionLists: [sampleList("a2")],
  });

  const merged = parseImportedRulesConfig(exported, {
    currentRules: [sampleRule("r1")],
    currentHookRules: [sampleHook("h1")],
    currentActionLists: [sampleList("a1")],
    mode: "merge",
  });
  assert.equal(merged.ok, true);
  if (merged.ok) {
    assert.deepEqual(merged.rules.map(r => r.id), ["r1", "r2"]);
    assert.deepEqual(merged.hookRules.map(r => r.id), ["h1", "h2"]);
    assert.deepEqual(merged.actionLists.map(l => l.id), ["a1", "a2"]);
  }

  const replaced = parseImportedRulesConfig(exported, {
    currentRules: [sampleRule("r1")],
    currentHookRules: [sampleHook("h1")],
    currentActionLists: [sampleList("a1")],
    mode: "replace",
  });
  assert.equal(replaced.ok, true);
  if (replaced.ok) {
    assert.deepEqual(replaced.rules.map(r => r.id), ["r2"]);
    assert.deepEqual(replaced.hookRules.map(r => r.id), ["h2"]);
    assert.deepEqual(replaced.actionLists.map(l => l.id), ["a2"]);
  }
});

test("parseImportedRulesConfig rejects malformed JSON, duplicate IDs, and reserved IDs", () => {
  const badJson = parseImportedRulesConfig("{bad", {
    currentRules: [],
    currentHookRules: [],
    currentActionLists: [],
    mode: "merge",
  });
  assert.equal(badJson.ok, false);

  const dup = parseImportedRulesConfig(exportRulesConfigJson({
    rules: [sampleRule("r1")],
    hookRules: [],
    actionLists: [],
  }), {
    currentRules: [sampleRule("r1")],
    currentHookRules: [],
    currentActionLists: [],
    mode: "merge",
  });
  assert.equal(dup.ok, false);

  const reserved = parseImportedRulesConfig(exportRulesConfigJson({
    rules: [sampleRule("future-id")],
    hookRules: [],
    actionLists: [],
  }), {
    currentRules: [],
    currentHookRules: [],
    currentActionLists: [],
    reservedRuleIds: ["future-id"],
    mode: "replace",
  });
  assert.equal(reserved.ok, false);
});

test("parseImportedRulesConfig runs validateRuleSettings pre-check when validation context is provided", () => {
  const base = settingsSchema.parse({ rules: [], hookRules: [], actionLists: [], targets: [] });
  const validation = { baseSettings: base, savedSettings: base, templates: [], targets: [] };

  // Broken actionListId reference must fail on import.
  const brokenListRef = parseImportedRulesConfig(exportRulesConfigJson({
    rules: [{ ...sampleRule("bad-list-ref"), actionListId: "missing-chain", actions: [] }],
    hookRules: [],
    actionLists: [],
  }), {
    currentRules: [],
    currentHookRules: [],
    currentActionLists: [],
    mode: "replace",
    validation,
  });
  assert.equal(brokenListRef.ok, false);

  // Broken shortcutId reference must fail on import.
  const brokenShortcut = parseImportedRulesConfig(exportRulesConfigJson({
    rules: [{ ...sampleRule("bad-shortcut"), actions: [{ type: "continue", prompt: "go", shortcutId: "missing-tpl", stepId: "s1" }] }],
    hookRules: [],
    actionLists: [],
  }), {
    currentRules: [],
    currentHookRules: [],
    currentActionLists: [],
    mode: "replace",
    validation,
  });
  assert.equal(brokenShortcut.ok, false);

  // Unregistered webhook target must fail on import.
  const missingTarget = parseImportedRulesConfig(exportRulesConfigJson({
    rules: [],
    hookRules: [{
      id: "notify-missing",
      enabled: true,
      event: "started",
      providers: ["*"],
      actions: [{ type: "notify", target: "unregistered-hook", text: "ping", stepId: "n1" }],
    }],
    actionLists: [],
  }), {
    currentRules: [],
    currentHookRules: [],
    currentActionLists: [],
    mode: "replace",
    validation,
  });
  assert.equal(missingTarget.ok, false);

  // Completed event with model action requires workspaceIds.
  const missingWorkspace = parseImportedRulesConfig(exportRulesConfigJson({
    rules: [],
    hookRules: [{
      id: "completed-no-ws",
      enabled: true,
      event: "completed",
      providers: ["*"],
      actions: [{ type: "continue", prompt: "next", stepId: "c1" }],
    }],
    actionLists: [],
  }), {
    currentRules: [],
    currentHookRules: [],
    currentActionLists: [],
    mode: "replace",
    validation,
  });
  assert.equal(missingWorkspace.ok, false);

  // Valid bundle passes full validation.
  const valid = parseImportedRulesConfig(exportRulesConfigJson({
    rules: [sampleRule("valid-r1")],
    hookRules: [sampleHook("valid-h1")],
    actionLists: [sampleList("valid-a1")],
  }), {
    currentRules: [],
    currentHookRules: [],
    currentActionLists: [],
    mode: "replace",
    validation,
  });
  assert.equal(valid.ok, true);
});

test("all parseImportedRulesConfig error messages translate cleanly to English via builtinMessage", () => {
  const cases = [
    parseImportedRulesConfig("   ", { currentRules: [], currentHookRules: [], currentActionLists: [], mode: "merge" }),
    parseImportedRulesConfig("{bad", { currentRules: [], currentHookRules: [], currentActionLists: [], mode: "merge" }),
    parseImportedRulesConfig("[]", { currentRules: [], currentHookRules: [], currentActionLists: [], mode: "merge" }),
    parseImportedRulesConfig("{}", { currentRules: [], currentHookRules: [], currentActionLists: [], mode: "merge" }),
    parseImportedRulesConfig(exportRulesConfigJson({ rules: [sampleRule("r1")], hookRules: [], actionLists: [] }), {
      currentRules: [sampleRule("r1")], currentHookRules: [], currentActionLists: [], mode: "merge",
    }),
    parseImportedRulesConfig(exportRulesConfigJson({ rules: [sampleRule("res-r")], hookRules: [], actionLists: [] }), {
      currentRules: [], currentHookRules: [], currentActionLists: [], reservedRuleIds: ["res-r"], mode: "replace",
    }),
    parseImportedRulesConfig(exportRulesConfigJson({ rules: [], hookRules: [], actionLists: [sampleList("l1")] }), {
      currentRules: [], currentHookRules: [], currentActionLists: [sampleList("l1")], mode: "merge",
    }),
    parseImportedRulesConfig(exportRulesConfigJson({ rules: [], hookRules: [], actionLists: [sampleList("res-l")] }), {
      currentRules: [], currentHookRules: [], currentActionLists: [], reservedActionListIds: ["res-l"], mode: "replace",
    }),
    parseImportedRulesConfig(exportRulesConfigJson({
      rules: [],
      hookRules: Array.from({ length: 21 }, (_, i) => sampleHook(`h-${i}`)),
      actionLists: [],
    }), {
      currentRules: [], currentHookRules: [], currentActionLists: [], mode: "replace",
    }),
    parseImportedRulesConfig(exportRulesConfigJson({
      rules: [],
      hookRules: [],
      actionLists: Array.from({ length: 41 }, (_, i) => sampleList(`l-${i}`)),
    }), {
      currentRules: [], currentHookRules: [], currentActionLists: [], mode: "replace",
    }),
  ];

  for (const res of cases) {
    assert.equal(res.ok, false);
    if (!res.ok) {
      const english = builtinMessage(res.error, "en");
      assert.doesNotMatch(english, /[\u3400-\u9fff]/u, `Untranslated Chinese in English import error: ${english}`);
    }
  }
});
