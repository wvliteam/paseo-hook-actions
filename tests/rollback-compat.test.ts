import assert from "node:assert/strict";
import { access, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { z } from "zod";
import { DEFINITION_VERSION } from "../shared/catalog-version";
import { preferences, settingsSchema, viewRecovery } from "../shared/contracts";
import { actionTemplates, bindShortcut, resolveShortcutSettings, viewTemplates } from "../shared/action-templates";
import { snapshotContract } from "../shared/execution-contract";
import { versionedCatalog as v1Catalog } from "./fixtures/catalog-version-v1";
import { HistoryLedger } from "../server/history-ledger";
import { prepareLegacyRollback } from "../server/rollback-compat";
import { HookRunner } from "../server/hook-runner";
import { hash, Store, writeAtomic } from "../server/store";
import type { Session } from "../server/types";

// Pinned catalog splitter is the unmodified 8471ea1 implementation. These checks
// reproduce only the old validator differences relevant to the new capabilities.
const oldSettings = settingsSchema.superRefine((config, ctx) => {
  if (config.definitionVersion !== undefined && config.definitionVersion !== 1) ctx.addIssue({ code: "custom", message: "v1 document" });
  for (const rule of config.rules) {
    if (rule.definitionVersion !== undefined && rule.definitionVersion !== 1) ctx.addIssue({ code: "custom", message: "v1 entry" });
    for (const group of rule.conditions ?? []) for (const condition of group) {
      if (["provider", "error.code", "error.message"].includes(condition.field) && ["in", "exists", "not_exists"].includes(condition.op)) {
        ctx.addIssue({ code: "custom", message: "v1 legacy operator" });
      }
    }
  }
  for (const target of config.targets) {
    if (target.method && !["POST", "PUT", "PATCH"].includes(target.method) || target.bodyFormat !== undefined) {
      ctx.addIssue({ code: "custom", message: "v1 target" });
    }
  }
});
const oldCatalog = v1Catalog(oldSettings, [
  { name: "rules", key: "id", limit: 20 }, { name: "hookRules", key: "id", limit: 20 }, { name: "actionLists", key: "id", limit: 40 },
]);
const oldDedupSchema = z.record(z.string().min(1).max(256), z.strictObject({
  ruleId: z.string().min(1).max(128), event: z.string().min(1).max(64), at: z.number().finite().nonnegative(),
}));
const plainRule = { id: "plain", providers: ["*"], enabled: true, trigger: { errorCodes: ["limit"], messageContains: [] }, actions: [{ type: "note" as const, text: "plain" }] };

test("current catalog reads and saves v1 settings and templates without gratuitously raising their minimum version", () => {
  assert.equal(DEFINITION_VERSION, 2);
  const wire = preferences.schema.parse({ definitionVersion: 1, rules: [{ ...plainRule, definitionVersion: 1 }],
    targets: [{ id: "old-target", kind: "webhook", method: "PUT", url: "https://example.com", body: { content: "{{text}}" } }] });
  const current = viewRecovery(wire);
  assert.equal(current.frozen, undefined);
  assert.equal(current.values.rules[0].definitionVersion, 1);
  const saved = preferences.schema.parse(current.serialize(current.values));
  assert.deepEqual(saved, wire);
  assert.equal(oldCatalog.schema.safeParse(saved).success, true);
  const templates = actionTemplates.schema.parse({ definitionVersion: 1, templates: [{ definitionVersion: 1, id: "legacy-note", name: "note", action: { type: "note", text: "from v1" } }] });
  const library = viewTemplates(templates);
  assert.equal(library.frozen, undefined);
  const linked = settingsSchema.parse({ rules: [{ ...plainRule, actions: [bindShortcut(library.values.templates[0])] }] });
  assert.equal(resolveShortcutSettings(linked, library.values.templates).issues.length, 0);
  assert.deepEqual(actionTemplates.schema.parse(library.serialize(library.values)), templates);
});

test("new failure operators carry v2 per-entry while the v1 reader preserves them and can edit other entries", () => {
  for (const op of ["in", "exists", "not_exists"] as const) {
    const wire = preferences.schema.parse({ rules: [plainRule, { ...plainRule, id: "new", conditions: [[{ field: "error.code", op, ...(op === "in" && { value: ["limit"] }) }]] }] });
    assert.equal(wire.definitionVersion, 1);
    const entries = wire.rules as Array<Record<string, unknown>>;
    assert.equal(entries[0].definitionVersion, 1);
    assert.equal(entries[1].definitionVersion, 2);
    const oldWire = oldCatalog.schema.parse(wire);
    const old = oldCatalog.view(oldWire, { enabled: false, rules: [] });
    assert.equal(old.frozen, undefined);
    assert.deepEqual(old.values.rules.map(rule => rule.id), ["plain"]);
    assert.deepEqual(old.unavailable.map(entry => entry.key), ["new"]);
    old.values.rules[0].enabled = false;
    const roundTrip = oldCatalog.schema.parse(old.serialize(old.values));
    assert.deepEqual((roundTrip.rules as unknown[])[1], entries[1]);
    const restored = viewRecovery(preferences.schema.parse(roundTrip));
    assert.deepEqual(restored.values.rules.map(rule => rule.id), ["plain", "new"]);
    assert.equal(restored.values.rules[0].enabled, false);
    assert.equal(snapshotContract("failed", "a", "t", restored.values.rules[1], restored.values.rules[1].actions, {}).definitionVersion, 2);
  }
});

test("new Webhook capabilities version the document so an old reader freezes and preserves it whole", () => {
  for (const target of [
    { method: "GET" }, { method: "HEAD" }, { method: "DELETE" }, { method: "OPTIONS" },
    { bodyFormat: "json", body: { text: "{{text}}" } }, { bodyFormat: "text", body: "{{text}}" }, { bodyFormat: "form", body: { text: "{{text}}" } },
  ]) {
    const wire = preferences.schema.parse({ rules: [plainRule], targets: [{ id: "new-target", kind: "webhook", url: "https://example.com", ...target }] });
    assert.equal(wire.definitionVersion, 2);
    assert.equal(viewRecovery(wire).frozen, undefined);
    const oldWire = oldCatalog.schema.parse(wire);
    assert.deepEqual(oldWire, wire);
    const old = oldCatalog.view(oldWire, { enabled: false, rules: [] });
    assert.equal(old.frozen, 2);
    assert.equal(old.values.enabled, false);
    assert.deepEqual(old.values.rules, []);
    assert.deepEqual(old.serialize(old.values), wire);
    assert.equal(oldCatalog.schema.safeParse({ ...wire, definitionVersion: 1 }).success, false, "unmarked capability would invalidate the old schema");
  }
});

test("removing v2-only content safely restores a v1-compatible document and unknown v3 remains untouched", () => {
  const wire = preferences.schema.parse({ rules: [{ ...plainRule, conditions: [[{ field: "provider", op: "in", value: ["codex"] }]] }],
    targets: [{ id: "new", kind: "webhook", url: "https://example.com", method: "GET" }] });
  const current = viewRecovery(wire);
  current.values.targets = [];
  current.values.rules[0].conditions = [[{ field: "provider", op: "equal", value: "codex" }]];
  const saved = preferences.schema.parse(current.serialize(current.values));
  assert.equal(saved.definitionVersion, 1);
  assert.equal((saved.rules as Array<Record<string, unknown>>)[0].definitionVersion, 1);
  assert.equal(oldCatalog.schema.safeParse(saved).success, true);
  const future = { definitionVersion: 3, rules: "future syntax", untouched: true };
  assert.deepEqual(preferences.schema.parse(future), future);
  assert.equal(viewRecovery(future).frozen, 3);
});

test("rollback materializes v1 ledgers and automatic markers, preserves backups and survives re-upgrade", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-rollback-compat-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const agent = "rollback-agent";
  const agentDir = join(directory, "hooks", hash(agent));
  const automaticHash = hash("old-auto-turn");
  const original = { version: 2, executions: { retired: "winner" } };
  const automatic = { version: 1, turns: [automaticHash] };
  await writeAtomic(join(agentDir, "dedup.json"), original);
  await writeAtomic(join(agentDir, "automatic-turns-index.json"), automatic);
  assert.equal(oldDedupSchema.safeParse(original).success, false);
  const dry = await prepareLegacyRollback(directory);
  assert.equal(dry.applied, false);
  assert.equal(dry.agents[0].convertDedup, true);
  assert.equal(dry.agents[0].restoreMarkers, 1);
  await assert.rejects(access(join(agentDir, "automatic-turns", automaticHash + ".json")));
  await assert.rejects(prepareLegacyRollback(directory, { apply: true }), /daemonStopped/);
  const applied = await prepareLegacyRollback(directory, { apply: true, daemonStopped: true });
  const legacy = oldDedupSchema.parse(JSON.parse(await readFile(join(agentDir, "dedup.json"), "utf8")));
  assert.deepEqual(legacy, { retired: { ruleId: "winner", event: "compat.compacted", at: 0 } });
  assert.deepEqual(JSON.parse(await readFile(applied.agents[0].backup!, "utf8")), original);
  assert.equal(Boolean(JSON.parse(await readFile(join(agentDir, "automatic-turns", automaticHash + ".json"), "utf8"))), true, "v1 HookRunner uses the marker's truthiness to suppress replay");
  assert.deepEqual(JSON.parse(await readFile(join(agentDir, "automatic-turns-index.json"), "utf8")), automatic);
  const again = await prepareLegacyRollback(directory, { apply: true, daemonStopped: true });
  assert.equal(again.agents[0].convertDedup, false);
  assert.equal(again.agents[0].restoreMarkers, 0);
  assert.equal((await readdir(join(agentDir, "rollback-backups"))).length, 1);
  await writeAtomic(join(agentDir, "dedup.json"), { ...legacy, duringRollback: { ruleId: "old-winner", event: "started", at: 100 } });
  const ledger = new HistoryLedger();
  await ledger.compactDedup(agentDir);
  assert.deepEqual({ ...await ledger.readDedup(agentDir) }, { retired: { ruleId: "winner" }, duringRollback: { ruleId: "old-winner" } });
  assert.equal(await ledger.isAutomatic(agentDir, "old-auto-turn"), true);
  const config = settingsSchema.parse({ rules: [] });
  const runner = new HookRunner(new Store(directory), async () => config, () => false);
  t.after(() => runner.stop());
  const hookAgent = { id: agent, provider: "codex", workspaceId: null, title: null, cwd: "/", parentAgentId: null, background: false, metadata: {} };
  const session = { id: agent, page: async () => { throw new Error("must suppress before timeline read"); } } as unknown as Session;
  assert.equal(await runner.turn({ agent: hookAgent, turnId: "old-auto-turn", outcome: { kind: "completed" } }, session, async () => {}), true);
});

test("rollback validates every source before writes and preserves malformed ledgers or markers for inspection", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-rollback-invalid-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const good = join(directory, "hooks", "0".repeat(64));
  const bad = join(directory, "hooks", "f".repeat(64));
  const compact = { version: 2, executions: { keep: "rule" } };
  const automatic = { version: 1, turns: [hash("missing")] };
  await writeAtomic(join(good, "dedup.json"), compact);
  await writeAtomic(join(good, "automatic-turns-index.json"), automatic);
  for (const invalid of [{ version: 2, executions: { bad: 1 } }, { version: 3, executions: {} }]) {
    await writeAtomic(join(bad, "dedup.json"), invalid);
    await assert.rejects(prepareLegacyRollback(directory, { apply: true, daemonStopped: true }));
    assert.deepEqual(JSON.parse(await readFile(join(good, "dedup.json"), "utf8")), compact);
    await assert.rejects(access(join(good, "automatic-turns")));
    await assert.rejects(access(join(good, "rollback-backups")));
  }
  await writeAtomic(join(bad, "dedup.json"), {});
  await writeAtomic(join(bad, "automatic-turns-index.json"), { version: 1, turns: [hash("existing")] });
  await writeAtomic(join(bad, "automatic-turns", hash("existing") + ".json"), { malformed: true });
  await assert.rejects(prepareLegacyRollback(directory, { apply: true, daemonStopped: true }), /自动轮次标记无效/);
  assert.deepEqual(JSON.parse(await readFile(join(good, "dedup.json"), "utf8")), compact);
});
