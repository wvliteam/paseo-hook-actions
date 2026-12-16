import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { settingsSchema } from "../shared/contracts";
import type { Execution } from "../shared/hook-actions";
import { createBuiltinTools } from "../server/builtin-tools";
import { HistoryReader } from "../server/history-reader";
import { hash, Store, writeAtomic } from "../server/store";

test("hook_status distinguishes missing, unreadable and partial sources without exposing errors", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-hook-status-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new Store(directory);
  const agent = { id: "a", workspaceId: "s", provider: "codex" as const, parentAgentId: null, cwd: "/", title: "a", background: false, metadata: {} };
  const context = { agent, paseo: {} as never, notifications: {} as never, signal: new AbortController().signal };
  const history = new HistoryReader(store, context.signal, new Set(), async path => {
    if (path.endsWith("/unreadable.json")) throw new Error("private read error");
    return JSON.parse(await readFile(path, "utf8"));
  });
  let failHistory = false;
  const tool = createBuiltinTools({
    store,
    settings: async () => settingsSchema.parse({}),
    history: async () => { throw new Error("legacy reader was used"); },
    async historyPage(agentId) {
      if (failHistory) throw new Error("private page error");
      return history.page(agentId, { limit: 10 });
    },
    reserveNotification: async () => false,
  })("hook_status");

  const read = async () => {
    const result = await tool.execute({}, context);
    assert.ok("structuredContent" in result && result.structuredContent);
    return result.structuredContent as {
      recoveryReadStatus: string; historyReadStatus: string;
      recovery: unknown; recentExecutions: Array<{ id: string }>;
    };
  };
  const empty = await read();
  assert.equal(empty.recoveryReadStatus, "missing");
  assert.equal(empty.historyReadStatus, "ok");
  assert.equal(empty.recovery, null);
  assert.deepEqual(empty.recentExecutions, []);

  const entry: Execution = {
    schemaVersion: 2, id: "visible", event: "failed", source: "unknown", turnId: null,
    ruleId: "r", configHash: "h", startedAt: 1, updatedAt: 1, state: "failed", reason: "safe summary", steps: [],
  };
  const rows = join(directory, "history", hash(agent.id));
  await writeAtomic(join(rows, "visible.json"), entry);
  await writeAtomic(join(rows, "unreadable.json"), { ...entry, id: "unreadable" });
  const partial = await read();
  assert.equal(partial.recoveryReadStatus, "missing");
  assert.equal(partial.historyReadStatus, "partial");
  assert.deepEqual(partial.recentExecutions.map(row => row.id), ["visible"]);

  await writeFile(join(directory, hash(agent.id) + ".json"), "{{ corrupt");
  failHistory = true;
  const failed = await read();
  assert.equal(failed.recoveryReadStatus, "unavailable");
  assert.equal(failed.historyReadStatus, "unavailable");
  assert.equal(failed.recovery, null);
  assert.deepEqual(failed.recentExecutions, []);
  assert.doesNotMatch(JSON.stringify([partial, failed]), /private (page|read) error|corrupt/);
});
