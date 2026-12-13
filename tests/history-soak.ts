import assert from "node:assert/strict";
import { mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { settingsSchema } from "../shared/contracts";
import { HookRunner } from "../server/hook-runner";
import { HistoryLedger } from "../server/history-ledger";
import { hash, Store, writeAtomic } from "../server/store";

const cycles = Number(process.env.SOAK_CYCLES ?? 100);
assert.ok(Number.isSafeInteger(cycles) && cycles >= 1 && cycles <= 10000, "SOAK_CYCLES must be 1..10000");
const config = settingsSchema.parse({ rules: [], hookRules: [] });
const root = await mkdtemp(join(tmpdir(), "paseo-history-soak-"));
const now = Date.now();
const old = new Date(now - 120 * 86400000);
const start = () => new HookRunner(new Store(root), async () => config, () => false);
let runner = start();

async function exercise(agent: string, cycle: number) {
  const dir = join(root, "hooks", hash(agent));
  const runs = join(dir, "runs");
  const turn = hash(agent + "-" + cycle);
  const marker = join(dir, "automatic-turns", turn + ".json");
  const row = { schemaVersion: 3, steps: [], ruleId: agent, event: "completed", source: "event", turnId: null, configHash: "h",
    reason: "soak", startedAt: now + cycle, updatedAt: now + cycle };
  if (!cycle) {
    for (const state of ["pending", "uncertain"]) {
      await writeAtomic(join(runs, state + ".json"), { ...row, state, id: state, startedAt: 1, updatedAt: 1 });
    }
  }
  await writeAtomic(join(runs, cycle + ".json"), { ...row, state: "confirmed", id: String(cycle) });
  await writeAtomic(marker, "retired-" + cycle);
  await utimes(marker, old, old);
  assert.equal((await runner.pruneHistory(agent, { now: now + cycle, maxRecords: 3 })).automaticTurns, 1);
  const first = await runner.historyPage(agent, { limit: 2, rebuild: cycle % 17 === 0 });
  assert.ok(first.nextCursor && !first.partial);
  const rest = await runner.historyPage(agent, { cursor: first.nextCursor });
  assert.ok(!rest.partial && !rest.nextCursor);
  const records = [...first.records, ...rest.records];
  assert.ok(records.every(record => record.ruleId === agent));
  const expected = Array.from({ length: Math.min(cycle + 1, 3) }, (_, i) => String(cycle - i));
  assert.deepEqual(records.map(record => record.id), [...expected, "pending", "uncertain"]);
}

const agents = ["alpha", "beta"];
try {
  for (let cycle = 0; cycle < cycles; cycle++) {
    // Finish both agents before teardown, including on a failed assertion.
    const results = await Promise.allSettled(agents.map(agent => exercise(agent, cycle)));
    for (const result of results) if (result.status === "rejected") throw result.reason;
    if ((cycle + 1) % 25 === 0) {
      await runner.stop();
      runner = start();
      console.log(JSON.stringify({ completed: cycle + 1, heapUsed: process.memoryUsage().heapUsed }));
    }
  }
  const fresh = new HistoryLedger();
  for (const agent of agents) {
    const dir = join(root, "hooks", hash(agent));
    const winners = await fresh.readDedup(dir);
    assert.equal(Object.keys(winners).length, Math.max(0, cycles - 3));
    for (let i = 0; i < cycles - 3; i++) assert.equal(winners[i].ruleId, agent);
    assert.deepEqual(await fresh.readAutomatic(dir), new Set(Array.from({ length: cycles }, (_, i) => hash(agent + "-" + i))));
  }
  console.log("PASS: history maintenance, restart, protected records and ledger attribution", { cycles, agents: agents.length });
} finally {
  await runner.stop();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
