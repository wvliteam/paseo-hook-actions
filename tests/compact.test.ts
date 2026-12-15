import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { PaseoAgent } from "@getpaseo/client";
import { Controller } from "../server/controller";
import { Store } from "../server/store";
import { Inbox } from "../server/recovery";
import { settingsSchema } from "../shared/contracts";
import type { Entry, Live, Page, Session } from "../server/types";

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "paseo-compact-"));
  const config = { ...settingsSchema.parse({ rules: [] }), compactTimeoutMs: 100, settleWindowMs: 15 };
  const controller = new Controller(new Store(dir), async () => config, 1);
  const agent = { id: "compact-agent", provider: "codex", cwd: "/tmp", workspaceId: "workspace", status: "idle", activeTurn: null,
    pendingPermissions: [], archivedAt: null, background: false } as unknown as PaseoAgent;
  const rows: Entry[] = [];
  const listeners = new Set<(event: Live) => void>();
  const sent: string[] = [];
  const page = (entries: Entry[]): Page => ({ epoch: "e", window: { maxSeq: rows.length }, entries, hasNewer: false,
    endCursor: entries.length ? { epoch: "e", seq: entries.at(-1)!.seqEnd } : null } as Page);
  const emit = (event: Live["event"]) => {
    for (const listener of listeners) listener({ agentId: agent.id, event, timestamp: new Date().toISOString() } as Live);
  };
  const add = (item: Entry["item"]) => {
    const seq = rows.length + 1;
    rows.push({ seqStart: seq, seqEnd: seq, item } as Entry);
    for (const listener of listeners) listener({ agentId: agent.id, epoch: "e", seq, event: { type: "timeline", provider: "codex", item } } as Live);
  };
  let onSend = () => { add({ type: "compaction", trigger: "manual", status: "completed" }); };
  const session: Session = { id: agent.id, snapshot: async () => ({ ...agent }), commands: async () => true,
    page: async () => page(rows), after: async (_epoch, seq) => page(rows.filter(row => row.seqEnd > seq)),
    observe: listener => { listeners.add(listener); return { ready: Promise.resolve(), close: () => { listeners.delete(listener); } }; },
    send: async text => { sent.push(text); onSend(); }, appendNote: async () => {}, publish: async () => {} };
  t.after(async () => { await controller.dispose(); await rm(dir, { recursive: true, force: true }); });
  return { controller, config, agent, rows, listeners, session, sent, add, emit, onSend: (fn: () => void) => { onSend = fn; },
    run: (signal = new AbortController().signal) => controller.compact(session, "compact-message", signal, async () => true) };
}

test("threshold compact requires non-automatic completion", async t => {
  const f = await fixture(t);
  f.onSend(() => f.add({ type: "compaction", trigger: "auto", status: "completed" }));
  await assert.rejects(f.run(), /确认|压缩/);
  assert.deepEqual(f.sent, ["/compact"]);
});

for (const mode of ["same-page-error", "foreign-agent", "turn-canceled", "stream-reset", "final-busy", "final-config"] as const) {
  test(`threshold compact cannot confirm after ${mode}`, async t => {
    const f = await fixture(t);
    f.onSend(() => {
      f.add({ type: "compaction", trigger: "manual", status: "completed" });
      if (mode === "same-page-error") f.add({ type: "error", message: "compact failed" });
      if (mode === "foreign-agent") f.add({ type: "tool_call", callId: "paseo-agent-message:foreign", name: "agent_message", status: "completed",
        error: null, detail: { type: "plain_text", text: "new task" }, agentMessage: { event: "message", sender: { id: "foreign" }, text: "new task" } });
      if (mode === "turn-canceled") f.emit({ type: "turn_canceled", provider: "codex", reason: "stop" });
      if (mode === "stream-reset") f.emit({ type: "replacement", epoch: "new" });
      if (mode === "final-busy") f.agent.status = "running";
      if (mode === "final-config") f.agent.cwd = "/different";
    });
    await assert.rejects(f.run());
    assert.equal(f.sent.length, 1);
    assert.equal(f.listeners.size, 0);
  });
}

test("threshold compact rejects an error injected at the first wait after completion", async t => {
  const f = await fixture(t);
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  let settlementWaits = 0;
  t.mock.method(Inbox.prototype, "waitForChange", async function (this: Inbox) {
    assert.equal(this.compactEndedAt, now);
    assert.equal(++settlementWaits, 1);
    f.add({ type: "error", message: "compact failed while settling" });
  });
  await assert.rejects(f.run(), /压缩期间出现错误或取消/);
  assert.equal(settlementWaits, 1);
  assert.deepEqual(f.sent, ["/compact"]);
  assert.equal(f.listeners.size, 0);
});

test("threshold compact waits for settlement and releases its subscription", async t => {
  const f = await fixture(t);
  const started = Date.now();
  await f.run();
  assert.ok(Date.now() - started >= f.config.settleWindowMs);
  assert.deepEqual(f.sent, ["/compact"]);
  assert.equal(f.listeners.size, 0);
});

test("threshold compact cancellation during settlement never confirms", async t => {
  const f = await fixture(t);
  const abort = new AbortController();
  f.onSend(() => { f.add({ type: "compaction", trigger: "manual", status: "completed" }); abort.abort(); });
  await assert.rejects(f.run(abort.signal));
});

test("a completion observed before dispatch cannot settle a later compact", async t => {
  const f = await fixture(t);
  f.session.commands = async () => { f.add({ type: "compaction", trigger: "manual", status: "completed" }); return true; };
  f.onSend(() => {});
  await assert.rejects(f.run(), /限定时间/);
  assert.equal(f.sent.length, 1);
});

test("unlabelled compaction requires the current command's input receipt", async t => {
  const f = await fixture(t);
  f.onSend(() => { f.add({ type: "compaction", status: "completed" }); });
  await assert.rejects(f.run(), /限定时间/);
  const correlated = await fixture(t);
  correlated.onSend(() => {
    correlated.add({ type: "user_message", clientMessageId: "compact-message", text: "/compact" });
    correlated.add({ type: "compaction", status: "completed" });
  });
  await correlated.run();
});

test("a gap in the confirmation page invalidates an observed completion", async t => {
  const f = await fixture(t);
  const after = f.session.after;
  f.session.after = async (epoch, seq) => ({ ...await after(epoch, seq), gap: f.sent.length > 0 });
  await assert.rejects(f.run(), /窗口/);
});

test("an unattributed cancellation from the lifecycle hook stops a threshold compact", async t => {
  const f = await fixture(t);
  f.onSend(() => {
    f.add({ type: "compaction", trigger: "manual", status: "completed" });
    assert.equal(f.controller.observeTurn({ agent: { id: f.session.id }, turnId: null,
      outcome: { kind: "canceled", reason: "canceled" } } as Parameters<Controller["observeTurn"]>[0]), true);
  });
  await assert.rejects(f.run(), /取消/);
});

test("threshold compact extends past compactTimeoutMs while compaction loading is in progress", async t => {
  const f = await fixture(t);
  f.config.compactTimeoutMs = 35;
  let timer: ReturnType<typeof setTimeout> | undefined;
  t.after(() => { if (timer) clearTimeout(timer); });
  f.onSend(() => {
    f.add({ type: "compaction", trigger: "manual", status: "loading" });
    timer = setTimeout(() => {
      f.add({ type: "compaction", trigger: "manual", status: "completed" });
    }, 70);
  });
  await f.run();
  assert.deepEqual(f.sent, ["/compact"]);
});
