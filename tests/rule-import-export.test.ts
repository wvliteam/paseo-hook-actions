import assert from "node:assert/strict";
import test from "node:test";
import { exportRulesConfigJson, parseImportedRulesConfig } from "../client/rule-import-export";
import { settingsSchema } from "../shared/contracts";
import type { ActionList, HookRule } from "../shared/hook-actions";
import { builtinMessage } from "../shared/i18n";
import type { RecoveryRule } from "../shared/rules";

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
