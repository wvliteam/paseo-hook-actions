import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { catalogState } from "../client/catalog-state";
import { preferences, settingsSchema, viewRecovery } from "../shared/contracts";
import { actionTemplates, viewTemplates } from "../shared/action-templates";
import { CUSTOM_STATUS_KEY } from "../shared/plugin-id";
import { executionSchema } from "../shared/hook-actions";
import { DeliveryUncertain } from "../server/types";
import { HookRunner } from "../server/hook-runner";
import { Store } from "../server/store";

const note = { id: "current", event: "started", providers: ["*"], enabled: true, actions: [{ type: "note", text: "private body" }] };

test("desktop settings saves omit cleared optional properties in templates, rules and shared steps", () => {
  const library = viewTemplates(actionTemplates.schema.parse({}));
  const boundLimit = { kind: "field" as const, fieldId: "wait.minutes" };
  const templates = [
    { name: "继续", action: { type: "prompt" as const, prompt: "继续", params: undefined } },
    { name: "通知", action: { type: "notify" as const, text: "提醒", target: "", maxPerHour: undefined, params: { maxPerHour: boundLimit } } },
  ];
  const saved = actionTemplates.schema.parse(library.serialize({ templates }));
  assert.deepEqual(z.json().parse(saved), { definitionVersion: 1, templates: [
    { definitionVersion: 1, name: "继续", action: { type: "prompt", prompt: "继续" } },
    { definitionVersion: 1, name: "通知", action: { type: "notify", text: "提醒", target: "", params: { maxPerHour: boundLimit } } },
  ] });

  const config = viewRecovery(preferences.schema.parse({}));
  config.values.rules[0].workspaceIds = undefined;
  config.values.hookRules.push({ id: "inline", enabled: false, providers: ["*"], event: "started",
    actionListId: undefined, actions: [{ type: "note", text: "记录", params: undefined }] });
  config.values.actionLists.push({ id: "list", name: "list", revision: 1, actions: [{ type: "permission", decision: "deny", reason: undefined }] });
  const wire = preferences.schema.parse(config.serialize(config.values));
  z.json().parse(wire);
  const loaded = viewRecovery(wire).values;
  assert.ok(!Object.hasOwn(loaded.rules[0], "workspaceIds"));
  assert.ok(!Object.hasOwn(loaded.hookRules[0], "actionListId"));
  assert.deepEqual(loaded.hookRules[0].actions, [{ type: "note", text: "记录" }]);
  assert.deepEqual(loaded.actionLists[0].actions, [{ type: "permission", decision: "deny" }]);
});

test("saving optional settings preserves JSON literals and still validates their contents", () => {
  const library = (value: unknown) => ({ templates: [{ name: "元数据", action: { type: "metadata.set", stepId: undefined,
    patch: { [CUSTOM_STATUS_KEY]: { kind: "literal", value } } } }] });
  for (const value of [null, { nested: [null, false, 0, ""] }]) {
    const saved = actionTemplates.schema.parse(library(value));
    assert.deepEqual(z.json().parse(saved), { definitionVersion: 1, templates: [{ definitionVersion: 1, name: "元数据",
      action: { type: "metadata.set", patch: { [CUSTOM_STATUS_KEY]: { kind: "literal", value } } } }] });
  }
  for (const value of [{ nested: undefined }, [undefined], NaN]) {
    assert.equal(actionTemplates.schema.safeParse(library(value)).success, false);
  }
});

test("legacy rules and templates acquire a catalog version independently of settings revisions", () => {
  const wire = preferences.schema.parse({ rules: [], hookRules: [note] });
  assert.equal(wire.definitionVersion, 1);
  assert.equal(viewRecovery(wire).values.hookRules[0].definitionVersion, 1);
  const library = actionTemplates.schema.parse({ templates: [{ name: "T", action: { type: "note", text: "sample" } }] });
  assert.equal(viewTemplates(library).values.templates[0].definitionVersion, 1);
});

test("future v3 rules, lists, dependent rules and templates survive editing other entries verbatim", () => {
  const future = { id: "future", definitionVersion: 3, event: "nextHook", actions: [{ type: "nextAction", args: { retained: true } }] };
  const futureList = { id: "futureList", definitionVersion: 3, steps: { future: 42 } };
  const dependent = { ...note, id: "bound", actions: [], actionListId: "futureList" };
  const saved = preferences.schema.parse({ rules: [], hookRules: [future, note, dependent], actionLists: [futureList] });
  const view = viewRecovery(saved);
  assert.deepEqual(view.values.hookRules.map(x => x.id), ["current"]);
  assert.deepEqual(view.values.actionLists, []);
  assert.deepEqual(view.unavailable.map(x => x.key), ["future", "bound", "futureList"]);
  view.values.hookRules[0].enabled = false;
  const raw = preferences.schema.parse(view.serialize(view.values));
  assert.deepEqual(raw.hookRules, [future, { ...note, definitionVersion: 1, enabled: false }, dependent]);
  assert.deepEqual(raw.actionLists, [futureList]);
  assert.equal(preferences.schema.safeParse({ hookRules: [future, { ...note, id: "future" }] }).success, false);
  const unknown = { definitionVersion: 3, name: "future-template", action: { type: "new" }, options: ["keep"] };
  const templates = viewTemplates(actionTemplates.schema.parse({ templates: [unknown] }));
  assert.deepEqual(templates.values.templates, []);
  assert.deepEqual(templates.serialize(templates.values).templates, [unknown]);
});

test("an unknown document contract is preserved whole and has no executable defaults", () => {
  const raw = { definitionVersion: 20, enabled: true, rules: "future syntax", extra: { original: 123 } };
  const view = viewRecovery(preferences.schema.parse(raw));
  assert.equal(view.frozen, 20);
  assert.equal(view.values.enabled, false);
  assert.deepEqual(view.values.rules, []);
  assert.deepEqual(view.serialize(settingsSchema.parse({})), raw);
});

test("read-only notices show the supported document version for each catalog", () => {
  const state = {
    status: "ready" as const,
    values: { definitionVersion: 4 },
    revision: "future",
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
  };
  const recovery = catalogState(state, viewRecovery);
  assert.equal(recovery.status, "invalid");
  assert.match(recovery.error, /支持的 v3/);
  const templates = catalogState(state, viewTemplates);
  assert.equal(templates.status, "invalid");
  assert.match(templates.error, /支持的 v2/);
});

test("execution history stores the selected contract and separates SDK acknowledgement from an uncertain delivery", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-contract-"));
  const config = settingsSchema.parse({ rules: [], hookRules: [{ ...note, tests: [[{ field: "agent.title", op: "equal", value: "sensitive title" }]] }] });
  const runner = new HookRunner(new Store(dir), async () => config, () => false);
  t.after(async () => { await runner.stop(); await rm(dir, { recursive: true, force: true }); });
  const agent = { id: "agent", provider: "codex" as const, parentAgentId: null, background: false, workspaceId: null,
    cwd: "/private/path", title: "sensitive title", metadata: {} };
  await runner.dispatch("started", agent, "confirmed-turn", { "turn.id": "confirmed-turn" }, async () => "备注已写入");
  await runner.dispatch("started", agent, "uncertain-turn", { "turn.id": "uncertain-turn" }, async () => { throw new DeliveryUncertain("回执缺失"); });
  config.hookRules[0].providers = ["another-provider"];
  const history = await runner.history(agent.id);
  assert.equal(history.length, 2);
  for (const row of history) {
    assert.equal(row.schemaVersion, 3);
    assert.equal(row.contract?.definitionVersion, 1);
    assert.equal(row.contract?.hook, "agent.turn.before");
    assert.equal(row.contract?.eventId, row.turnId);
    assert.deepEqual(row.contract?.providers, ["*"]);
    assert.deepEqual(row.contract?.conditions, [[{ field: "agent.title", op: "equal" }]]);
    assert.equal(row.contract?.actions[0].completion, "acknowledged");
    assert.equal(row.steps[0].completion, "acknowledged");
    assert.equal(row.steps[0].submission, row.turnId === "confirmed-turn" ? "accepted" : "unknown");
    assert.doesNotMatch(JSON.stringify(row), /private body|sensitive title|private\/path/);
    for (const schemaVersion of [1, 2]) {
      const { contract, cursor, ...legacy } = row;
      const decoded = executionSchema.parse({ ...legacy, schemaVersion });
      assert.equal(decoded.contract, undefined);
    }
  }
});
