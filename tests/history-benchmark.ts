import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HistoryReader } from "../server/history-reader";
import { HistoryLedger } from "../server/history-ledger";
import { hash, Store } from "../server/store";

async function benchmark(size: number) {
  const root = await mkdtemp(join(tmpdir(), "paseo-bench-"));
  const store = new Store(root);
  const reader = () => new HistoryReader(store, new AbortController().signal, new Set());
  const agents = ["a", "b"];
  const folder = (agent: string) => join(root, "hooks", hash(agent));
  const samples: Record<string, number> = {};
  async function measure<T>(key: string, run: () => Promise<T>, count = 1) {
    const times: number[] = [];
    let result: T;
    for (let i = 0; i < count; i++) {
      const start = performance.now();
      result = await run();
      times.push(performance.now() - start);
    }
    samples[key] = Number(times.sort((a, b) => a - b)[Math.floor(count / 2)].toFixed(2));
    return result!;
  }
  try {
    // Split between Hook and recovery files. All records are protected pending outcomes.
    for (const agent of agents) {
      const dirs = [join(folder(agent), "runs"), join(root, "history", hash(agent))];
      for (const dir of dirs) await mkdir(dir, { recursive: true });
      for (let i = 0; i < size; i += 32) {
        await Promise.all(Array.from({ length: Math.min(32, size - i) }, (_, j) => {
          const id = i + j;
          return writeFile(join(dirs[id % 2], id + ".json"), JSON.stringify({
            id: String(id), ruleId: id ? "common" : "rare", startedAt: id, updatedAt: id,
            event: id % 2 ? "failed" : "completed", state: "uncertain", source: "event",
            configHash: "h", turnId: null, reason: "x".repeat(1024), steps: [],
          }));
        }));
      }
    }
    const hot = reader();
    global.gc?.();
    const before = process.memoryUsage().heapUsed;
    const page = await measure("coldMs", () => hot.page("a"));
    assert.equal(page.records[0].id, String(size - 1));
    global.gc?.();
    const heapDelta = global.gc ? process.memoryUsage().heapUsed - before : null;
    assert.equal((await measure("warmMs", () => hot.page("a"), 5)).records.length, 20);
    assert.ok(page.nextCursor);
    assert.equal((await measure("firstNextMs", () => hot.page("a", { cursor: page.nextCursor! }))).records[0].id, String(size - 21));
    assert.equal((await measure("nextMs", () => hot.page("a", { cursor: page.nextCursor! }), 5)).records[0].id, String(size - 21));
    assert.equal((await measure("filteredMs", () => hot.page("a", { filter: { ruleId: "rare" } }), 5)).records[0].id, "0");
    assert.equal((await measure("diskIndexMs", () => reader().page("a"))).records.length, 20);
    await hot.page("b");
    const both = await measure("parallelMs", () => Promise.all(agents.map(agent => hot.page(agent))), 5);
    assert.ok(both.every(p => !p.partial && p.records.length === 20));
    // A 200-row page exceeds the body cache together with its neighbour.
    if (size >= 400) {
      const first = await hot.page("a", { limit: 200 });
      assert.ok(first.nextCursor);
      await measure("roundTrip200Ms", async () => {
        const second = await hot.page("a", { limit: 200, cursor: first.nextCursor! });
        const back = await hot.page("a", { limit: 200 });
        assert.equal(second.records[0].id, String(size - 201));
        assert.equal(back.records[0].id, String(size - 1));
        assert.ok(!second.partial && !back.partial);
      }, 5);
    }
    const ledger = new HistoryLedger();
    const entries = Array.from({ length: size }, (_, i) => ({ id: hash(String(i)), ruleId: "common", event: "completed", at: i }));
    await measure("ledgerWriteMs", () => ledger.recordDedup(folder("a"), entries));
    await measure("ledgerAppendMs", () => ledger.recordDedup(folder("a"), [{ ...entries[0], id: "extra" }]));
    assert.equal(Object.keys(await ledger.readDedup(folder("a"))).length, size + 1);
    const ledgerBytes = (await stat(join(folder("a"), "dedup.json"))).size;
    console.log(JSON.stringify({ size, ...samples, heapDelta, ledgerBytes }));
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

for (const size of [100, 1000, 10000]) await benchmark(size);
