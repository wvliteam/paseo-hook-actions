import assert from "node:assert/strict";
import fsPromises from "node:fs/promises";
import { access, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PluginHookAgent } from "@getpaseo/plugin/server";
import { historyPageRpc, settingsSchema } from "../shared/contracts";
import type { Execution } from "../shared/hook-actions";
import { DedupLedgerError, HookRunner } from "../server/hook-runner";
import { HistoryLedger } from "../server/history-ledger";
import { HistoryReader } from "../server/history-reader";
import { hash, Store, writeAtomic } from "../server/store";
import type { Session } from "../server/types";

const config = settingsSchema.parse({ enabled: true, hookRules: [{ id: "completed", event: "completed", enabled: true, providers: ["*"], actions: [{ type: "note", text: "completed" }] }] });
const record = (id: string, startedAt: number): Execution => ({ schemaVersion: 3, id, ruleId: "completed", event: "completed", source: "event", turnId: null, configHash: "h", state: "uncertain", reason: "awaiting confirmation", startedAt, updatedAt: startedAt, steps: [] });
const agent = (id: string): PluginHookAgent => ({ id, workspaceId: "ws", title: "test", provider: "codex", cwd: "/tmp", background: false, metadata: {}, parentAgentId: null });

test("paging retries transient reads, flags persistent gaps and resumes from the same cursor after recovery", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-history-gap-"));
  const store = new Store(directory);
  const agent = "gap";
  const runs = join(directory, "hooks", hash(agent), "runs");
  const history = join(directory, "history", hash(agent));
  const signal = new AbortController().signal;
  let failures = 1;
  let fault = "4.json";
  let attempts = 0;
  const create = () => new HistoryReader(store, signal, new Set(), async path => {
    if (path.endsWith(fault)) {
      attempts++;
      if (failures-- > 0) throw Object.assign(new Error("temporary failure"), { code: "EIO" });
    }
    return JSON.parse(await readFile(path, "utf8"));
  });
  try {
    for (let i = 1; i <= 4; i++) await writeAtomic(join(i % 2 ? history : runs, i + ".json"), record(String(i), i));
    const first = await create().page(agent, { limit: 2 });
    assert.deepEqual(first.records.map(r => r.id), ["4", "3"]);
    assert.equal(attempts, 2);
    assert.ok(first.nextCursor);
    const options = { limit: 2, cursor: first.nextCursor };
    fault = "2.json";
    failures = Infinity;
    attempts = 0;
    const reader = create(); // Hydrate from disk index.
    const partial = await reader.page(agent, options);
    assert.equal(attempts, 2);
    assert.equal(historyPageRpc.output.parse(partial).partial, true);
    assert.equal(partial.nextCursor, null);
    assert.deepEqual(partial.records.map(r => r.id), ["1"]);
    const cold = await reader.page(agent, { limit: 1, rebuild: true });
    assert.equal(cold.partial, true);
    assert.equal(cold.nextCursor, null);
    failures = 0;
    const recovered = await reader.page(agent, options);
    assert.deepEqual(recovered.records.map(r => r.id), ["2", "1"]);
    assert.ok(!recovered.partial);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("stat errors cannot advance the history cursor, concurrent deletion and invalid JSON are skipped", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-history-stat-"));
  const reader = new HistoryReader(new Store(directory), new AbortController().signal, new Set());
  const agent = "stat";
  const runs = join(directory, "hooks", hash(agent), "runs");
  const target = join(runs, "3.json");
  const original = fsPromises.stat;
  let calls = 0;
  try {
    for (const i of [1, 2, 3]) await writeAtomic(join(runs, i + ".json"), record(String(i), i));
    await writeFile(join(runs, "invalid.json"), "{");
    fsPromises.stat = (async (...args: Parameters<typeof original>) => {
      if (args[0] === target) {
        calls++;
        throw Object.assign(new Error("stat failed"), { code: calls <= 2 ? "EIO" : "ENOENT" });
      }
      return original(...args);
    }) as typeof original;
    syncBuiltinESMExports();
    const page = await reader.page(agent, { limit: 1 });
    assert.equal(page.partial, true);
    assert.equal(page.nextCursor, null);
    assert.equal(calls, 2);
    const retry = await reader.page(agent, { limit: 1 });
    assert.ok(!retry.partial);
    assert.ok(retry.nextCursor);
    assert.deepEqual(retry.records.map(r => r.id), ["2"]);
  } finally {
    fsPromises.stat = original;
    syncBuiltinESMExports();
    await rm(directory, { recursive: true, force: true });
  }
});

test("history invalidation tracks only active reads and releases state on completion", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-history-active-reads-"));
  const lifetime = new AbortController();
  const reader = new HistoryReader(new Store(directory), lifetime.signal, new Set());
  try {
    for (let i = 0; i < 2000; i++) reader.invalidate(join(directory, String(i)));
    assert.equal(reader["activeReads"].size, 0, "maintenance of idle directories must not retain invalidation state");

    const reads = Array.from({ length: 50 }, (_, i) => reader.history(`missing-${i}`));
    await Promise.all(reads);
    assert.equal(reader["activeReads"].size, 0, "completed empty reads must release their tracking state");

    await writeFile(join(directory, "blocked"), "not a directory");
    await assert.rejects(reader["records"](join(directory, "blocked")), { code: "ENOTDIR" });
    assert.equal(reader["activeReads"].size, 0, "failed reads must also release their tracking state");
  } finally {
    lifetime.abort();
    await rm(directory, { recursive: true, force: true });
  }
});

test("an invalidated directory listing cannot evict a newer cache or index", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-stale-listing-"));
  const runs = join(directory, "hooks", hash("agent"), "runs");
  const original = fsPromises.readdir;
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const reader = new HistoryReader(new Store(directory), new AbortController().signal, new Set());
  try {
    await writeAtomic(join(runs, "record.json"), record("new", 2));
    fsPromises.readdir = (async () => { entered(); await gate; return []; }) as unknown as typeof original;
    syncBuiltinESMExports();
    const stale = reader["records"](runs);
    await started;
    fsPromises.readdir = original;
    syncBuiltinESMExports();
    reader.invalidate(runs);
    await reader.history("agent");
    release();
    await stale;
    assert.ok(reader["recordCache"].get(runs)?.has("record.json"));
    await access(reader.historyIndexPath(runs));
  } finally {
    release();
    fsPromises.readdir = original;
    syncBuiltinESMExports();
    await rm(directory, { recursive: true, force: true });
  }
});

test("an invalidated read cannot overwrite a newer read's cache or release its tracking state", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-history-inflight-"));
  const id = "inflight-agent";
  const runs = join(directory, "hooks", hash(id), "runs");
  const path = join(runs, "execution.json");
  const lifetime = new AbortController();
  let releaseOld!: () => void;
  let releaseNew!: () => void;
  let oldEntered!: () => void;
  let newEntered!: () => void;
  const oldGate = new Promise<void>(resolve => { releaseOld = resolve; });
  const newGate = new Promise<void>(resolve => { releaseNew = resolve; });
  const oldStarted = new Promise<void>(resolve => { oldEntered = resolve; });
  const newStarted = new Promise<void>(resolve => { newEntered = resolve; });
  let reads = 0;
  const reader = new HistoryReader(new Store(directory), lifetime.signal, new Set(), async file => {
    const value = JSON.parse(await readFile(file, "utf8"));
    const count = ++reads;
    if (count === 1) { oldEntered(); await oldGate; }
    if (count === 2) { newEntered(); await newGate; }
    return value;
  });
  const pending: Promise<unknown>[] = [];
  try {
    await writeAtomic(path, record("old", 1));
    const oldRead = reader.history(id);
    pending.push(oldRead);
    await oldStarted;
    reader.invalidate(runs);
    await writeAtomic(path, record("new", 2));
    const newRead = reader.history(id);
    pending.push(newRead);
    await newStarted;
    const currentGroup = reader["activeReads"].get(runs);

    releaseOld();
    assert.equal((await oldRead)[0].id, "old");
    assert.equal(reader["activeReads"].get(runs), currentGroup);
    await assert.rejects(access(reader.historyIndexPath(runs)), { code: "ENOENT" });

    releaseNew();
    assert.equal((await newRead)[0].id, "new");
    assert.equal(reader["activeReads"].size, 0);
    assert.equal((await reader.history(id))[0].id, "new");
    assert.equal(reads, 2, "a stale read must not replace the current cached record");
  } finally {
    releaseOld();
    releaseNew();
    await Promise.allSettled(pending);
    lifetime.abort();
    await rm(directory, { recursive: true, force: true });
  }
});

test("history keyset pages reach every protected record beyond 200 without shifts from new rows or status updates", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-history-pages-"));
  const runner = new HookRunner(new Store(directory), async () => config, () => false);
  try {
    const id = "pages-agent";
    const roots = [join(directory, "hooks", hash(id), "runs"), join(directory, "history", hash(id))];
    const rows = [];
    for (let i = 0; i < 435; i++) {
      const row = record(`row-${String(i).padStart(4, "0")}`, 1700000000000 - Math.floor(i / 3));
      const source = i % 2;
      const path = join(roots[source], row.id + ".json");
      await writeAtomic(path, row);
      rows.push({ row, path, key: `${source}/${row.id}.json` });
    }
    rows.sort((a, b) => b.row.startedAt - a.row.startedAt || a.key.localeCompare(b.key));
    await runner.pruneHistory(id);
    const first = await runner.historyPage(id, { limit: 37 });
    assert.equal(first.records.length, 37);
    assert.ok(first.nextCursor);
    await writeAtomic(rows[5].path, { ...rows[5].row, updatedAt: Date.now(), state: "pending" });
    await writeAtomic(rows[52].path, { ...rows[52].row, updatedAt: Date.now() });
    await writeAtomic(join(roots[0], "newest.json"), record("newest", 1800000000000));
    await rm(rows[100].path);
    const ids = first.records.map(row => row.id);
    let cursor: string | null = first.nextCursor;
    let pages = 1;
    while (cursor) {
      const page = await runner.historyPage(id, { limit: 37, cursor });
      ids.push(...page.records.map(row => row.id));
      cursor = page.nextCursor;
      assert.ok(++pages < 30, "pagination must terminate");
    }
    assert.equal(ids.length, 434);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(ids, rows.filter((_, i) => i !== 100).map(entry => entry.row.id));
    assert.equal((await runner.history(id)).length, 20, "legacy callers retain the default array interface");
    assert.equal((await runner.history(id, 500)).length, 200);
    await assert.rejects(runner.historyPage("other-agent", { cursor: first.nextCursor! }), /游标无效/);
    await assert.rejects(runner.historyPage(id, { cursor: "not-a-cursor" }), /游标无效/);
    assert.equal(historyPageRpc.input.safeParse({ agentId: id, cursor: first.nextCursor, limit: 200 }).success, true);
    assert.equal(historyPageRpc.input.safeParse({ agentId: id, limit: 201 }).success, false);
  } finally { await runner.stop(); await rm(directory, { recursive: true, force: true }); }
});

test("history index checksum rebuilds accidental semantic damage and explicit rebuild ignores even a recomputed checksum", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-history-integrity-"));
  const id = "integrity-agent";
  const runs = join(directory, "hooks", hash(id), "runs");
  let runner = new HookRunner(new Store(directory), async () => config, () => false);
  try {
    for (let i = 1; i <= 25; i++) await writeAtomic(join(runs, `row-${i}.json`), record(`row-${i}`, i));
    assert.equal((await runner.history(id, 5))[0].id, "row-25");
    await runner.stop();
    const indexPath = join(directory, ".history-index", hash(runs) + ".json");
    const original = JSON.parse(await readFile(indexPath, "utf8"));
    original.entries["row-25.json"].valid = false;
    original.entries["row-24.json"].startedAt = -100;
    await writeAtomic(indexPath, original);
    let reads = 0;
    runner = new HookRunner(new Store(directory), async () => config, () => false, undefined, { readRecordFile: async path => { reads++; return JSON.parse(await readFile(path, "utf8")); } });
    assert.equal((await runner.history(id, 5))[0].id, "row-25");
    assert.equal(reads, 25, "schema-valid metadata damage must invalidate the entire derived index");
    await runner.stop();

    // Someone able to rewrite both data and checksum remains inside the cache's trust boundary.
    const forged = JSON.parse(await readFile(indexPath, "utf8"));
    forged.entries["row-25.json"].valid = false;
    forged.checksum = hash(JSON.stringify(forged.entries));
    await writeAtomic(indexPath, forged);
    runner = new HookRunner(new Store(directory), async () => config, () => false);
    const rebuilt = await runner.historyPage(id, { limit: 5, rebuild: true });
    assert.equal(rebuilt.records[0].id, "row-25");
    assert.equal((await runner.history(id, 5))[0].id, "row-25");
    const repaired = JSON.parse(await readFile(indexPath, "utf8"));
    assert.equal(repaired.entries["row-25.json"].valid, true);
    assert.equal(repaired.checksum, hash(JSON.stringify(repaired.entries)));
  } finally { await runner.stop(); await rm(directory, { recursive: true, force: true }); }
});

test("automatic completion replay is suppressed after old marker compaction, restart, and later compactions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-automatic-compaction-"));
  const id = "automatic-agent";
  const agentDir = join(directory, "hooks", hash(id));
  const markerDir = join(agentDir, "automatic-turns");
  let runner = new HookRunner(new Store(directory), async () => config, () => false);
  try {
    const now = Date.now();
    const marker = join(markerDir, hash("automatic-turn") + ".json");
    await writeAtomic(marker, "retired-execution");
    const old = new Date(now - 120 * 86400000);
    await utimes(marker, old, old);
    assert.equal((await runner.pruneHistory(id, { now })).automaticTurns, 1);
    await assert.rejects(access(marker));
    await runner.stop();
    runner = new HookRunner(new Store(directory), async () => config, () => false);
    let pageReads = 0;
    const session = { id, page: async () => { pageReads++; throw new Error("automatic replay must stop before timeline lookup"); } } as unknown as Session;
    assert.equal(await runner.turn({ agent: agent(id), turnId: "automatic-turn", outcome: { kind: "completed" } }, session, async () => { assert.fail("replay cannot append a note"); }), true);
    assert.equal(pageReads, 0);
    await writeAtomic(join(markerDir, hash("second-turn") + ".json"), "second-execution");
    await utimes(join(markerDir, hash("second-turn") + ".json"), old, old);
    const otherRunner = new HookRunner(new Store(directory), async () => config, () => false);
    try { assert.equal((await otherRunner.pruneHistory(id, { now })).automaticTurns, 1); }
    finally { await otherRunner.stop(); }
    assert.equal(await runner.turn({ agent: agent(id), turnId: "automatic-turn", outcome: { kind: "completed" } }, session, async () => {}), true);
    assert.equal(await runner.turn({ agent: agent(id), turnId: "second-turn", outcome: { kind: "completed" } }, session, async () => {}), true);
    const facts = JSON.parse(await readFile(join(agentDir, "automatic-turns-index.json"), "utf8"));
    assert.deepEqual(facts.turns, [hash("automatic-turn"), hash("second-turn")].sort());
    assert.equal((await readdir(markerDir)).length, 0);
    await writeFile(join(agentDir, "automatic-turns-index.json"), "{corrupt", "utf8");
    await assert.rejects(runner.turn({ agent: agent(id), turnId: "automatic-turn", outcome: { kind: "completed" } }, session, async () => {}), DedupLedgerError);
    await assert.rejects(runner.pruneHistory(id, { now }), DedupLedgerError);
  } finally { await runner.stop(); await rm(directory, { recursive: true, force: true }); }
});

test("failed automatic-turn compaction write preserves the original suppression marker", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-automatic-write-failure-"));
  const id = "automatic-failure-agent";
  const agentDir = join(directory, "hooks", hash(id));
  const indexPath = join(agentDir, "automatic-turns-index.json");
  const marker = join(agentDir, "automatic-turns", hash("automatic-turn") + ".json");
  const runner = new HookRunner(new Store(directory), async () => config, () => false);
  const originalRename = fsPromises.rename;
  try {
    const now = Date.now();
    await writeAtomic(marker, "execution");
    const old = new Date(now - 120 * 86400000);
    await utimes(marker, old, old);
    fsPromises.rename = async (source, destination) => {
      if (destination === indexPath) throw Object.assign(new Error("compaction disk failure"), { code: "EIO" });
      return originalRename(source, destination);
    };
    syncBuiltinESMExports();
    await assert.rejects(runner.pruneHistory(id, { now }), /compaction disk failure/);
    assert.equal(JSON.parse(await readFile(marker, "utf8")), "execution");
    await assert.rejects(access(indexPath));
  } finally {
    fsPromises.rename = originalRename;
    syncBuiltinESMExports();
    await runner.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test("legacy dedup is migrated to compact permanent membership without changing winning rule attribution", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-dedup-compact-"));
  try {
    const path = join(directory, "dedup.json");
    const original = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [hash(String(i)), { ruleId: "shared-rule", event: "started", at: 1700000000000 + i }]));
    await writeAtomic(path, original);
    const before = (await readFile(path)).length;
    const ledger = new HistoryLedger();
    assert.equal((await ledger.readDedup(directory))[hash("7")].ruleId, "shared-rule");
    await ledger.recordDedup(directory, [{ id: hash("new"), ruleId: "new-rule", event: "started", at: Date.now() }]);
    const compact = JSON.parse(await readFile(path, "utf8"));
    assert.equal(compact.version, 2);
    assert.equal(Object.keys(compact.executions).length, 1001);
    assert.ok((await readFile(path)).length < before * 0.75, "remove unused event/timestamp metadata from every permanent tombstone");
    const restarted = new HistoryLedger();
    const loaded = await restarted.readDedup(directory);
    for (const id of Object.keys(original)) assert.equal(loaded[id].ruleId, "shared-rule");
    assert.equal(loaded[hash("new")].ruleId, "new-rule");
    await restarted.recordDedup(directory, [{ id: hash("7"), ruleId: "wrong-rule", event: "changed", at: Date.now() }]);
    assert.equal((await restarted.readDedup(directory))[hash("7")].ruleId, "shared-rule");
    const maintainedDirectory = join(directory, "hooks", hash("legacy-maintained"));
    await writeAtomic(join(maintainedDirectory, "dedup.json"), original);
    const runner = new HookRunner(new Store(directory), async () => config, () => false);
    try { await runner.pruneHistory("legacy-maintained"); } finally { await runner.stop(); }
    assert.equal(JSON.parse(await readFile(join(maintainedDirectory, "dedup.json"), "utf8")).version, 2, "maintenance migrates legacy ledgers even without another terminal execution");
    assert.equal(Object.keys(await restarted.readDedup(maintainedDirectory)).length, 1000);
    await writeFile(path, JSON.stringify({ version: 2, executions: { id: 123 } }));
    await assert.rejects(restarted.readDedup(directory), DedupLedgerError);
    await writeFile(path, '{"version":2,"executions":{"__proto__":"rule"}}');
    await assert.rejects(restarted.readDedup(directory), DedupLedgerError);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
