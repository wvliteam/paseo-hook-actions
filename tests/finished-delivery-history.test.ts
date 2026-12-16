import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { settingsSchema } from "../shared/contracts";
import { executionSchema, type Execution } from "../shared/hook-actions";
import { HookRunner } from "../server/hook-runner";
import { hash, Store, writeAtomic } from "../server/store";
import { DeliveryUncertain } from "../server/types";

const agent = { id: "agent", workspaceId: null, title: "Test", provider: "codex", cwd: "/tmp", background: false, metadata: {}, parentAgentId: null };
const ruleId = "note-on-start";
const config = settingsSchema.parse({ hookRules: [{
  id: ruleId, enabled: true, event: "started", providers: ["*"], actions: [{ type: "note", text: "test note" }],
}] });
const reason = "备注写入结果待确认";

function legacy(id: string, extra: Partial<Execution> = {}): Execution {
  return {
    id, ruleId, event: "started", source: "event", turnId: "turn", configHash: "config",
    state: "pending", reason, startedAt: 0, updatedAt: 0,
    steps: [{ type: "note", completion: "acknowledged", state: reason, submission: "unknown" }],
    ...extra,
  };
}

test("stopped ordinary feedback is uncertain, prunable and deduplicated across runner restarts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-finished-delivery-"));
  const runner = new HookRunner(new Store(dir), async () => config, () => false);
  let attempts = 0;
  const perform = async () => { attempts++; throw new DeliveryUncertain(reason); };
  try {
    await runner.dispatch("started", agent, "run", {}, perform);
    const id = hash(JSON.stringify([agent.id, "started", "run"]));
    const path = join(dir, "hooks", hash(agent.id), "runs", hash(id) + ".json");
    const stored = JSON.parse(await readFile(path, "utf8"));
    assert.equal(stored.state, "uncertain");
    assert.equal(stored.deliveryFinishedUnconfirmed, true);
    assert.equal(stored.steps[0].submission, "unknown");
    const history = await runner.historyPage(agent.id, { filter: { state: "uncertain" } });
    assert.equal(history.records.find(row => row.id === id)?.state, "uncertain");
    assert.equal((await runner.pruneHistory(agent.id, { maxRecords: 0 })).runs, 1);
    await assert.rejects(readFile(path), { code: "ENOENT" });
    await runner.stop();
    const restarted = new HookRunner(new Store(dir), async () => config, () => false);
    try { await restarted.dispatch("started", agent, "run", {}, perform); }
    finally { await restarted.stop(); }
    assert.equal(attempts, 1);
  } finally {
    await runner.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("legacy pending records normalize narrowly and retention leaves ambiguous or active ownership intact", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-legacy-finished-delivery-"));
  const runner = new HookRunner(new Store(dir), async () => config, () => false);
  const runDir = join(dir, "hooks", hash(agent.id), "runs");
  try {
    const old = legacy("plain");
    const protectedRows = [
      legacy("permission", { event: "permission" }),
      legacy("threshold", { event: "contextHigh" }),
      legacy("recovery", { event: "failed" }),
      legacy("unowned", { source: "unknown" }),
      legacy("unknown-reason", { reason: "unknown ownership" }),
      legacy("model", { steps: [...old.steps, { type: "prompt", state: "未提交" }] }),
      legacy("active", { steps: [{ type: "note", state: "提交结果待确认" }] }),
    ];
    const modelOwner = legacy("model-owner");
    const liveReceipt = legacy("live-receipt");
    for (const row of [old, modelOwner, liveReceipt, ...protectedRows]) await writeAtomic(join(runDir, row.id + ".json"), row);
    await writeAtomic(join(runDir, "..", "model.json"), { pending: modelOwner.id, attempts: [] });
    await writeAtomic(join(runDir, "..", "messages", "live.json"), { execution: liveReceipt.id });
    assert.equal(executionSchema.parse(old).state, "uncertain");
    for (const row of protectedRows) assert.equal(executionSchema.parse(row).state, "pending");
    assert.equal((await runner.pruneHistory(agent.id, { maxRecords: 0 })).runs, 1);
    await assert.rejects(readFile(join(runDir, old.id + ".json")), { code: "ENOENT" });
    for (const row of [modelOwner, liveReceipt, ...protectedRows]) await readFile(join(runDir, row.id + ".json"));
  } finally {
    await runner.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
