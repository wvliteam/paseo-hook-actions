import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaseoAgent } from "@getpaseo/client";
import { Controller } from "../server/controller";
import { RESUME_PROMPT } from "../server/recovery";
import { Store } from "../server/store";
import { settingsSchema, STATUS_KEY, type RecoveryStatus } from "../shared/contracts";
import { LIMIT_CODE } from "../shared/error";
import type { Entry, Live, Page, Session, TurnEvent } from "../server/types";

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

async function retryFixture(t: TestContext, opts?: {
  onSnapshot?: (call: number) => Promise<void>;
  onSettings?: (call: number) => Promise<void>;
}) {
  const directory = await mkdtemp(join(tmpdir(), "paseo-retry-ownership-"));
  const store = new Store(directory);
  const settings = { ...settingsSchema.parse({}), compactTimeoutMs: 30, settleWindowMs: 5, resumeObservationTimeoutMs: 30 };
  let settingsCalls = 0;
  const controller = new Controller(store, async () => {
    settingsCalls++;
    await opts?.onSettings?.(settingsCalls);
    return settings;
  }, 2);
  t.after(async () => { await controller.dispose(); await rm(directory, { recursive: true, force: true }); });

  const limit = JSON.stringify({ error: { code: LIMIT_CODE, message: "limit" } });
  let agent = {
    id: "a", cwd: "/", workspaceId: "space", title: null, parentAgentId: null,
    provider: "codex" as const, background: false, metadata: {} as Record<string, unknown>,
    status: "error", activeTurn: null, pendingPermissions: [], lastError: limit,
    archivedAt: null, model: "test", currentModeId: null, persistence: null,
  } as unknown as PaseoAgent;
  const entries: Entry[] = [];
  const sent: string[] = [];
  const listeners = new Set<(event: Live) => void>();
  const add = (item: Entry["item"], turnId?: string) => {
    const seq = entries.length + 1;
    const entry = { seqStart: seq, seqEnd: seq, item, turnId, timestamp: new Date().toISOString(), provider: "codex", sourceSeqRanges: [], collapsed: [] } as Entry;
    entries.push(entry);
    for (const listener of listeners) {
      listener({ agentId: "a", seq, epoch: "epoch", timestamp: entry.timestamp, event: { type: "timeline", provider: "codex", item, turnId } } as Live);
    }
  };
  add({ type: "user_message", text: "task" }, "failed");
  add({ type: "error", message: limit }, "failed");
  const makePage = (from: number): Page => ({
    agentId: "a", agent, requestId: "r", direction: "tail", projection: "canonical",
    epoch: "epoch", reset: false, staleCursor: false, gap: false,
    entries: entries.filter(e => e.seqEnd > from),
    hasOlder: false, hasNewer: false,
    window: { minSeq: 1, maxSeq: entries.length, nextSeq: entries.length + 1 },
    startCursor: entries.length ? { epoch: "epoch", seq: entries[0].seqStart } : null,
    endCursor: entries.length ? { epoch: "epoch", seq: entries.at(-1)!.seqEnd } : null,
    error: null,
  } as Page);
  let snapshotCalls = 0;
  let resumeCount = 0;
  const metadataWrites: RecoveryStatus[] = [];
  const session: Session = {
    id: "a",
    async snapshot() {
      snapshotCalls++;
      await opts?.onSnapshot?.(snapshotCalls);
      return agent;
    },
    commands: async () => true,
    page: async () => makePage(0),
    after: async (_epoch, seq) => makePage(seq),
    observe: listener => {
      listeners.add(listener);
      return { ready: Promise.resolve(), close: () => { listeners.delete(listener); } };
    },
    async send(text, messageId) {
      sent.push(text);
      const turnId = text === "/compact" ? undefined : `resume-${++resumeCount}`;
      add({ type: "user_message", text, clientMessageId: messageId }, turnId);
      if (text === "/compact") {
        add({ type: "compaction", status: "completed", trigger: "manual" });
      } else {
        agent = { ...agent, status: "idle", lastError: undefined } as unknown as PaseoAgent;
        controller.turn({
          agent: { id: "a", workspaceId: "space", parentAgentId: null, provider: "codex", cwd: "/", title: null, background: false, metadata: {} },
          turnId: turnId!, outcome: { kind: "completed" },
        }, session);
      }
    },
    async setMetadata(patch) {
      agent = { ...agent, metadata: { ...agent.metadata, ...patch } } as unknown as PaseoAgent;
      const value = patch[STATUS_KEY] as RecoveryStatus | undefined;
      if (value) metadataWrites.push(value);
    },
    publish: async () => {},
    appendNote: async () => {},
  };
  return { controller, store, settings, session, sent, metadataWrites, getAgent: () => agent, setAgent: (next: PaseoAgent) => { agent = next; } };
}

test("manual retry holds journal and workflow locks continuously across start handoff with zero TOCTOU gap", async t => {
  let releaseWorkerGate!: () => void;
  const workerGate = new Promise<void>(resolve => { releaseWorkerGate = resolve; });
  let enteredExecute!: () => void;
  const executeEntered = new Promise<void>(resolve => { enteredExecute = resolve; });
  const f = await retryFixture(t, {
    async onSnapshot(call) {
      if (call === 2) {
        enteredExecute();
        await workerGate;
      }
    },
  });

  const ack = await f.controller.retry(f.session);
  assert.equal(ack.phase, "checking");
  // Immediately after retry() resolves (before execute() finishes), both locks must already be held.
  await assert.rejects(f.controller.compact(f.session, "c1", new AbortController().signal, async () => true), /持有会话锁/);
  await assert.rejects(f.store.claimWorkflow("a", "prompt"), /持有会话锁/);
  await assert.rejects(f.store.acquire("a"), /持有会话锁/);

  await executeEntered;
  // Re-entering retry() while the worker is active returns inspect() without starting a duplicate worker.
  const duplicate = await f.controller.retry(f.session);
  assert.equal(duplicate.phase, "idle");
  assert.equal(f.sent.length, 0);

  releaseWorkerGate();
  await f.controller.waitIdle();
  assert.equal((await f.store.read("a"))?.phase, "recovered");
  assert.deepEqual(f.sent, ["/compact", RESUME_PROMPT]);
  const releaseAfter = await f.store.claimWorkflow("a", "prompt");
  await releaseAfter();
});

test("manual retry rejects cleanly without spawning a stranded worker when workflow lock is already held", async t => {
  const f = await retryFixture(t);
  const releaseWorkflow = await f.store.claimWorkflow("a", "compact");
  try {
    await assert.rejects(f.controller.retry(f.session), /持有会话锁/);
    assert.equal(f.controller.busy("a"), false);
    assert.deepEqual(f.sent, []);
    // Journal lock must be released when claimWorkflow fails inside retry().
    const releaseJournal = await f.store.acquire("a");
    await releaseJournal();
  } finally {
    await releaseWorkflow();
  }

  // Once the workflow lock is released, normal manual retry succeeds end-to-end.
  const ack = await f.controller.retry(f.session);
  assert.equal(ack.phase, "checking");
  await f.controller.waitIdle();
  assert.equal((await f.store.read("a"))?.phase, "recovered");
  assert.deepEqual(f.sent, ["/compact", RESUME_PROMPT]);
});

test("concurrent turn during retry validation queues cleanly without colliding on the journal lock", async t => {
  let releaseValidationGate!: () => void;
  const validationGate = new Promise<void>(resolve => { releaseValidationGate = resolve; });
  let enteredValidation!: () => void;
  const validationEntered = new Promise<void>(resolve => { enteredValidation = resolve; });
  const f = await retryFixture(t, {
    async onSnapshot(call) {
      if (call === 1) {
        enteredValidation();
        await validationGate;
      }
    },
  });

  const retryPromise = f.controller.retry(f.session);
  await validationEntered;
  assert.equal(f.controller.busy("a"), true);

  // Concurrent failed turn arrives while retry() is awaiting snapshot().
  const turnEvent: TurnEvent = {
    agent: { id: "a", workspaceId: "space", parentAgentId: null, provider: "codex", cwd: "/", title: null, background: false, metadata: {} },
    turnId: "failed",
    outcome: { kind: "failed", error: { message: JSON.stringify({ error: { code: LIMIT_CODE, message: "limit" } }) } },
  };
  f.controller.turn(turnEvent, f.session);

  // Make retry() fail validation (busy agent), so the queued turn runs cleanly after retry() releases its lock.
  f.setAgent({ ...f.getAgent(), status: "running" } as unknown as PaseoAgent);
  releaseValidationGate();
  await assert.rejects(retryPromise, /运行请求/);

  f.setAgent({ ...f.getAgent(), status: "error" } as unknown as PaseoAgent);
  await f.controller.waitIdle();
  assert.equal((await f.store.read("a"))?.phase, "recovered");
  assert.deepEqual(f.sent, ["/compact", RESUME_PROMPT]);
});

test("manual retry stopping silently before dispatch clears provisional checking status without overwriting prior journal", async t => {
  let releaseExecuteSettings!: () => void;
  const executeSettingsGate = new Promise<void>(resolve => { releaseExecuteSettings = resolve; });
  let enteredExecuteSettings!: () => void;
  const executeSettingsEntered = new Promise<void>(resolve => { enteredExecuteSettings = resolve; });
  const f = await retryFixture(t, {
    async onSettings(call) {
      if (call === 2) {
        enteredExecuteSettings();
        await executeSettingsGate;
      }
    },
  });

  await f.store.write({
    schemaVersion: 1, agentId: "a", provider: "codex", incidentId: "prev-inc", phase: "recovered",
    failedTurnId: "t0", epoch: "epoch", baselineSeq: 2, userSeq: 1, configHash: "cfg",
    compactMessageId: "c0", resumeMessageId: "r0", resumeTurnId: "r-turn", resumeUserSeq: 3,
    compactSentAt: null, resumeSentAt: 1000, attempts: [1000], processed: ["k0"],
    startedAt: 900, updatedAt: 1000, reason: "",
    steps: [{ stepId: "s1", type: "continue", state: "已完成" }],
  });

  const ack = await f.controller.retry(f.session);
  assert.equal(ack.phase, "checking");
  await executeSettingsEntered;
  // Disabling settings causes assertUsable() to throw a silent Stop inside execute().
  f.settings.enabled = false;
  releaseExecuteSettings();
  await f.controller.waitIdle();

  assert.equal((await f.store.read("a"))?.phase, "recovered");
  const latestPublished = f.metadataWrites.at(-1);
  assert.ok(latestPublished, "expected fallback STATUS_KEY update after pre-dispatch silent Stop");
  assert.equal(latestPublished.phase, "recovered");
  assert.ok(latestPublished.updatedAt >= ack.updatedAt);

  const releaseAfter = await f.store.claimWorkflow("a", "prompt");
  await releaseAfter();
});

test("cancel() waits for in-flight retry cleanup and discards queued failed turns", async t => {
  let enteredValidation!: () => void;
  const validationEntered = new Promise<void>(resolve => { enteredValidation = resolve; });
  const validationGate = new Promise<void>(() => {});
  const f = await retryFixture(t, {
    async onSnapshot(call) {
      if (call === 1) {
        enteredValidation();
        await validationGate;
      }
    },
  });

  await f.store.write({
    schemaVersion: 1, agentId: "a", provider: "codex", incidentId: "inc-1", phase: "checking",
    failedTurnId: "failed", epoch: "epoch", baselineSeq: 2, userSeq: 1, configHash: "cfg",
    compactMessageId: "c1", resumeMessageId: "r1", resumeTurnId: null, resumeUserSeq: null,
    compactSentAt: null, resumeSentAt: null, attempts: [], processed: [],
    startedAt: 900, updatedAt: 1000, reason: "checking",
    steps: [{ stepId: "s1", type: "compact", state: "待执行" }],
  });

  let releaseRetryGate!: () => void;
  const releaseGate = new Promise<void>(resolve => { releaseRetryGate = resolve; });
  let gatedFirstRelease = false;
  let lockReleased = false;
  const originalAcquire = f.store.acquire.bind(f.store);
  f.store.acquire = async (agentId: string) => {
    const release = await originalAcquire(agentId);
    if (agentId === "a" && !gatedFirstRelease) {
      gatedFirstRelease = true;
      return async () => {
        await releaseGate;
        await release();
        lockReleased = true;
      };
    }
    return release;
  };

  let readCalls = 0;
  const originalRead = f.store.read.bind(f.store);
  f.store.read = async (agentId: string) => {
    readCalls++;
    return originalRead(agentId);
  };

  const published: RecoveryStatus[] = [];
  const cancelSession: Session = {
    ...f.session,
    async publish(status) { published.push(status); },
  };

  const retryPromise = f.controller.retry(f.session);
  const retryRejection = assert.rejects(retryPromise, /已取消/);
  await validationEntered;

  const queuedTurn: TurnEvent = {
    agent: { id: "a", workspaceId: "space", parentAgentId: null, provider: "codex", cwd: "/", title: null, background: false, metadata: {} },
    turnId: "failed-queued",
    outcome: { kind: "failed", error: { message: JSON.stringify({ error: { code: LIMIT_CODE, message: "limit" } }) } },
  };
  f.controller.turn(queuedTurn, f.session);

  const readsBeforeCancel = readCalls;
  let cancelSettled = false;
  const cancelPromise = f.controller.cancel("a", cancelSession).then(status => {
    cancelSettled = true;
    return status;
  });

  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(lockReleased, false);
  assert.equal(cancelSettled, false);
  assert.equal(readCalls, readsBeforeCancel);
  assert.equal(published.length, 0);

  releaseRetryGate();
  const status = await cancelPromise;
  await retryRejection;

  assert.equal(lockReleased, true);
  assert.equal(status.phase, "paused");
  assert.equal(published.length, 1);
  assert.equal(published[0].phase, "paused");
  assert.equal(f.controller.busy("a"), false);

  await f.controller.waitIdle();
  assert.deepEqual(f.sent, []);

  const journalRelease = await f.store.acquire("a");
  await journalRelease();
  const workflowRelease = await f.store.claimWorkflow("a", "prompt");
  await workflowRelease();
});

test("stopAgent() and disable() discard queued failed turns during retry validation", async t => {
  for (const stopKind of ["stopAgent", "disable"] as const) {
    let enteredSettings!: () => void;
    const settingsEntered = new Promise<void>(resolve => { enteredSettings = resolve; });
    let releaseSettings!: () => void;
    const settingsGate = new Promise<void>(resolve => { releaseSettings = resolve; });
    const f = await retryFixture(t, {
      async onSettings(call) {
        if (call === 1) {
          enteredSettings();
          await settingsGate;
        }
      },
    });

    const retryPromise = f.controller.retry(f.session);
    await settingsEntered;

    const queuedTurn: TurnEvent = {
      agent: { id: "a", workspaceId: "space", parentAgentId: null, provider: "codex", cwd: "/", title: null, background: false, metadata: {} },
      turnId: "failed-queued",
      outcome: { kind: "failed", error: { message: JSON.stringify({ error: { code: LIMIT_CODE, message: "limit" } }) } },
    };
    f.controller.turn(queuedTurn, f.session);

    if (stopKind === "stopAgent") {
      f.controller.stopAgent("a");
    } else {
      f.controller.disable();
    }
    releaseSettings();

    await assert.rejects(retryPromise, /已取消/);
    await f.controller.waitIdle();
    assert.equal(f.controller.busy("a"), false);
    assert.deepEqual(f.sent, []);
  }
});
