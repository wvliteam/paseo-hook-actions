import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseIntegerRange, settingsSchema } from "../shared/contracts";
import type { Execution } from "../shared/hook-actions";
import { testWebhookTarget } from "../server/feedback";
import { HookRunner } from "../server/hook-runner";
import { hash, Store, writeAtomic } from "../server/store";

test("parseIntegerRange validates boundaries and rejects malformed inputs", () => {
  assert.deepEqual(parseIntegerRange("1", 1, 20, "上限", "次"), { value: 1 });
  assert.deepEqual(parseIntegerRange(" 20 ", 1, 20, "上限", "次"), { value: 20 });
  assert.ok(parseIntegerRange("0", 1, 20, "上限", "次").error);
  assert.ok(parseIntegerRange("21", 1, 20, "上限", "次").error);
  assert.ok(parseIntegerRange("3.5", 1, 20, "上限", "次").error);
  assert.ok(parseIntegerRange("-1", 1, 20, "上限", "次").error);
  assert.ok(parseIntegerRange("", 1, 20, "上限", "次").error);
});

test("testWebhookTarget validates target kind, env references, redirects, errors, and success", async () => {
  const nonWebhook = await testWebhookTarget({ id: "mcp-1", kind: "mcp", url: "https://example.com/mcp" });
  assert.equal(nonWebhook.ok, false);
  assert.match(nonWebhook.message, /仅支持对 Webhook/);

  const missingEnv = await testWebhookTarget({
    id: "wh-env",
    kind: "webhook",
    url: "https://example.com/hook",
    headers: { Authorization: { env: "PASEO_TEST_MISSING_SECRET_999" } },
  });
  assert.equal(missingEnv.ok, false);
  assert.match(missingEnv.message, /环境变量不可用/);

  const originalFetch = globalThis.fetch;
  try {
    let seenMethod = "";
    let seenHeaders: Record<string, string> = {};
    let seenBody: Record<string, unknown> = {};
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      seenMethod = init?.method ?? "";
      seenHeaders = (init?.headers as Record<string, string>) ?? {};
      seenBody = JSON.parse(String(init?.body ?? "{}"));
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const ok = await testWebhookTarget({
      id: "wh-ok",
      kind: "webhook",
      url: "https://example.com/hook",
      method: "PUT",
      headers: { "X-Custom": "alpha" },
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.status, 200);
    assert.equal(seenMethod, "PUT");
    assert.equal(seenHeaders["x-custom"], "alpha");
    assert.match(seenHeaders["idempotency-key"], /^test-/);
    assert.equal(seenBody.event, "test");
    assert.equal(seenBody.agentId, "test");

    globalThis.fetch = (async () => new Response("", { status: 302, headers: { location: "https://evil.example" } })) as typeof fetch;
    const redirect = await testWebhookTarget({ id: "wh-redir", kind: "webhook", url: "https://example.com/hook" });
    assert.equal(redirect.ok, false);
    assert.equal(redirect.status, 302);
    assert.match(redirect.message, /重定向/);

    globalThis.fetch = (async () => new Response("err", { status: 503 })) as typeof fetch;
    const failure = await testWebhookTarget({ id: "wh-503", kind: "webhook", url: "https://example.com/hook" });
    assert.equal(failure.ok, false);
    assert.equal(failure.status, 503);
    assert.match(failure.message, /503/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HookRunner.pruneHistory prunes excess/expired terminal records while preserving pending and uncertain runs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-prune-test-"));
  try {
    const store = new Store(dir);
    const runner = new HookRunner(store, async () => settingsSchema.parse({}), () => false);
    const agent = "agent-prune-1";
    const now = 1_800_000_000_000;
    const runsDir = join(dir, "hooks", hash(agent), "runs");
    const messagesDir = join(dir, "hooks", hash(agent), "messages");

    const makeExec = (id: string, state: Execution["state"], startedAt: number, updatedAt = startedAt): Execution => ({
      schemaVersion: 3,
      id,
      ruleId: "r1",
      event: "started",
      source: "event",
      turnId: null,
      configHash: "h1",
      state,
      reason: "test",
      startedAt,
      updatedAt,
      steps: [],
    });

    // 3 recent confirmed runs (maxRecords=2 will drop the oldest of these)
    await writeAtomic(join(runsDir, "c1.json"), makeExec("c1", "confirmed", now - 3000));
    await writeAtomic(join(runsDir, "c2.json"), makeExec("c2", "confirmed", now - 2000));
    await writeAtomic(join(runsDir, "c3.json"), makeExec("c3", "confirmed", now - 1000));
    // 1 expired confirmed run
    await writeAtomic(join(runsDir, "old.json"), makeExec("old", "confirmed", now - 40 * 86400000));
    // 2 very old non-terminal runs that MUST be preserved
    await writeAtomic(join(runsDir, "pending.json"), makeExec("pending", "pending", now - 60 * 86400000));
    await writeAtomic(join(runsDir, "uncertain.json"), makeExec("uncertain", "uncertain", now - 60 * 86400000));

    // Message receipts: 1 old, 1 recent
    const oldMsg = join(messagesDir, "old-msg.json");
    const newMsg = join(messagesDir, "new-msg.json");
    await writeAtomic(oldMsg, { user: true });
    await writeAtomic(newMsg, { user: true });
    const oldDate = new Date(now - 10 * 86400000);
    const newDate = new Date(now - 1000);
    await utimes(oldMsg, oldDate, oldDate);
    await utimes(newMsg, newDate, newDate);

    const pruned = await runner.pruneHistory(agent, {
      maxRecords: 2,
      retentionMs: 30 * 86400000,
      receiptRetentionMs: 7 * 86400000,
      now,
    });
    assert.equal(pruned.runs, 2);
    assert.equal(pruned.messages, 1);

    const remainingRuns = (await readdir(runsDir)).sort();
    assert.deepEqual(remainingRuns, ["c2.json", "c3.json", "pending.json", "uncertain.json"]);
    const remainingMsgs = (await readdir(messagesDir)).sort();
    assert.deepEqual(remainingMsgs, ["new-msg.json"]);
    await runner.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
