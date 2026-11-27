import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaseoAgent } from "@getpaseo/client";
import { Controller } from "../server/controller";
import { Store } from "../server/store";
import { settingsSchema } from "../shared/contracts";
import { LIMIT_CODE } from "../shared/error";
import type { Entry, Page, Session, TurnEvent } from "../server/types";

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "paseo-ownership-"));
  const store = new Store(directory);
  const config = settingsSchema.parse({ hookRules: [{ id: "prompt", event: "completed", providers: ["*"],
    workspaceIds: ["space"], enabled: true, actions: [{ type: "prompt", prompt: "continue" }] }] });
  config.settleWindowMs = 1;
  const controllers: Controller[] = [];
  const reload = () => {
    const controller = new Controller(new Store(directory), async () => config, 1);
    controllers.push(controller);
    return controller;
  };
  t.after(async () => { await Promise.all(controllers.map(c => c.dispose())); await rm(directory, { recursive: true, force: true }); });
  const controller = reload();
  const limit = JSON.stringify({ error: { code: LIMIT_CODE } });
  const agent = { id: "a", cwd: "/", workspaceId: "space", title: null, parentAgentId: null, provider: "codex" as const,
    background: false, metadata: {} };
  const snapshot = { ...agent, status: "idle", activeTurn: null, pendingPermissions: [], lastError: limit } as unknown as PaseoAgent;
  const entries: Entry[] = [], sent: string[] = [];
  const add = (item: Entry["item"], turnId?: string) => {
    const seq = entries.length + 1;
    entries.push({ seqStart: seq, seqEnd: seq, item, turnId } as Entry);
  };
  const page = (from: number) => ({ epoch: "epoch", window: { maxSeq: entries.length }, entries: entries.filter(e => e.seqEnd > from),
    hasNewer: false, endCursor: entries.length ? { epoch: "epoch", seq: entries.length } : null } as Page);
  const session: Session = { id: agent.id, snapshot: async () => snapshot, commands: async () => true,
    page: async () => page(0), after: async (_epoch, seq) => page(seq), observe: () => ({ ready: Promise.resolve(), close() {} }),
    send: async text => { sent.push(text); throw new Error("lost acknowledgment"); }, publish: async () => {}, appendNote: async () => {} };
  const user = async (turn: string) => { add({ type: "user_message", text: "task", clientMessageId: await controller.hooks.userInput(agent.id) }, turn); };
  const fail: TurnEvent = { agent, turnId: "failed", outcome: { kind: "failed", error: { message: limit, code: LIMIT_CODE } } };
  return { controller, reload, store, agent, snapshot, session, sent, user, add, fail, limit };
}

test("a pending automatic prompt blocks real threshold, failed-turn recovery and manual retry after reload", async t => {
  const f = await fixture(t);
  await f.user("first");
  await f.controller.hooks.turn({ agent: f.agent, turnId: "first", outcome: { kind: "completed" } }, f.session, f.session.appendNote);
  assert.deepEqual(f.sent, ["continue"]);
  await f.controller.dispose();
  const next = f.reload();
  await assert.rejects(next.compact(f.session, "compact", new AbortController().signal, async () => true), /提示结果待确认/);
  f.add({ type: "user_message", text: "new" }, "failed");
  f.add({ type: "error", message: f.limit }, "failed");
  next.turn(f.fail, f.session);
  await next.waitIdle();
  assert.equal(await f.store.read(f.agent.id), null);
  await assert.rejects(next.retry(f.session), /提示结果待确认/);
  assert.deepEqual(f.sent, ["continue"]);
  const release = await next.store.claimWorkflow("another-agent", "compact");
  await release();
});

test("unknown threshold submission protects every model workflow across reload and releases only with evidence", async t => {
  const f = await fixture(t);
  await assert.rejects(f.controller.compact(f.session, "threshold-id", new AbortController().signal, async () => true), /lost acknowledgment/);
  const next = f.reload();
  for (const path of ["compact", "prompt", "recovery"] as const) {
    await assert.rejects(next.store.claimWorkflow(f.agent.id, path), /阈值压缩结果待确认/);
  }
  assert.equal((await next.thresholdStatus(f.agent.id))?.incidentId, "threshold-id");
  assert.equal(await next.releaseThreshold(f.session, "stale-id"), false);
  f.add({ type: "compaction", trigger: "auto", status: "completed" });
  await assert.rejects(next.releaseThreshold(f.session, "threshold-id"), /尚未找到/);
  await f.user("new-user");
  f.add({ type: "assistant_message", text: "ok" }, "new-user");
  f.snapshot.status = "running";
  await assert.rejects(next.releaseThreshold(f.session, "threshold-id"), /运行请求/);
  f.snapshot.status = "idle";
  assert.equal(await next.releaseThreshold(f.session, "threshold-id"), true);
  assert.equal(await next.thresholdStatus(f.agent.id), null);
  assert.deepEqual(f.sent, ["/compact"]);
  const release = await next.store.claimWorkflow(f.agent.id, "prompt");
  await release();
});

test("the workflow lock excludes concurrent same-agent claims across controllers without occupying other agents", async t => {
  const f = await fixture(t);
  const next = f.reload();
  const release = await f.store.claimWorkflow(f.agent.id, "prompt");
  try {
    await assert.rejects(next.compact(f.session, "blocked", new AbortController().signal, async () => true), /持有会话锁/);
    const independent = await next.store.claimWorkflow("another", "prompt");
    await independent();
    assert.deepEqual(f.sent, []);
  } finally { await release(); }
  // A definitive pre-submission error relinquishes both forms of ownership.
  await assert.rejects(next.compact(f.session, "unused", new AbortController().signal, async () => false), /条件已发生变化/);
  assert.equal(await next.thresholdStatus(f.agent.id), null);
  const after = await f.store.claimWorkflow(f.agent.id, "prompt");
  await after();
});


test("an uncertain recovery incident blocks the success prompt and threshold executor", async t => {
  const f = await fixture(t);
  await f.user("failed");
  f.add({ type: "error", message: f.limit }, "failed");
  f.controller.turn(f.fail, f.session);
  await f.controller.waitIdle();
  assert.equal((await f.store.read(f.agent.id))?.phase, "uncertain");
  assert.deepEqual(f.sent, ["/compact"]);
  await f.controller.dispose();
  const next = f.reload();
  await assert.rejects(next.compact(f.session, "another-command", new AbortController().signal, async () => true), /未完成的恢复任务/);
  await f.user("new-user");
  await next.hooks.turn({ agent: f.agent, turnId: "new-user", outcome: { kind: "completed" } }, f.session, f.session.appendNote);
  assert.deepEqual(f.sent, ["/compact"]);
});
