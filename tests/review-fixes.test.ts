import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir, uptime } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { migratePreferences, preferences, settingsSchema, viewRecovery } from "../shared/contracts";
import { matchConditions } from "../shared/conditions";
import { fieldForKey, fieldKeys, projectFields, requestFieldKeys, testPredicate } from "../shared/event-catalog";
import { customFieldKeysFromConfig, eventFields, hookMatches, renderActions } from "../shared/hook-actions";
import { CUSTOM_METADATA_PREFIX } from "../shared/plugin-id";
import { createBuiltinTools } from "../server/builtin-tools";
import { Controller } from "../server/controller";
import { deliverFeedback } from "../server/feedback";
import { HookRunner } from "../server/hook-runner";
import { hash, Store } from "../server/store";
import { ActionFailed, type Session, type TurnEvent } from "../server/types";

test("Q1: fieldForKey does not mutate exported fields or pollute fieldKeys/eventFields", () => {
  const customKey = "metadata.custom.string.review_q1_isolated";
  const beforeKeys = fieldKeys("completed");
  const beforeArchived = fieldKeys("archived");
  const agent = { id: "a1", provider: "codex", workspaceId: "w1", metadata: {} };
  assert.equal(customKey in eventFields(agent), false);

  const def = fieldForKey(customKey);
  assert.ok(def);

  assert.deepEqual(fieldKeys("completed"), beforeKeys);
  assert.deepEqual(fieldKeys("archived"), beforeArchived);
  assert.equal(customKey in eventFields(agent), false);

  // When agent actually has that custom metadata key, eventFields projects it cleanly
  const agentWithMeta = { ...agent, metadata: { [CUSTOM_METADATA_PREFIX + "review_q1_isolated"]: "ok" } };
  assert.equal(eventFields(agentWithMeta)[customKey], "ok");
});

test("P2: oversized direct request fields are marked invalid and block auto permission approval", () => {
  const longDesc = "a".repeat(70000);
  const longTitle = "b".repeat(200000);
  const facts = projectFields(
    {
      request: {
        id: "req-1",
        kind: "tool",
        provider: "codex",
        name: "Bash",
        title: longTitle,
        description: longDesc,
      },
    },
    requestFieldKeys,
  );
  assert.deepEqual(facts["request.description"], { invalid: true });
  assert.deepEqual(facts["request.title"], { invalid: true });

  const allowRule = settingsSchema.parse({
    hookRules: [{
      id: "auto-allow",
      enabled: true,
      event: "permission",
      providers: ["*"],
      tests: [[{ field: "request.description", op: "regex", value: "^[a-z]*$" }]],
      actions: [{ type: "permission", decision: "allow" }],
    }],
  }).hookRules[0];
  assert.equal(hookMatches(allowRule, "permission", "codex", "w1", facts), false);
});

test("P2: regex predicate does not silently truncate non-request strings at 65536", () => {
  const huge = "a".repeat(65536) + "Z";
  assert.equal(
    testPredicate({ field: "error.message", op: "regex", value: "^a+$" }, { "error.message": huge }, "failed"),
    false,
  );
  assert.equal(
    testPredicate({ field: "error.message", op: "regex", value: "Z$" }, { "error.message": huge }, "failed"),
    true,
  );
});

test("E1: failure rule wildcard matching runs in linear time without catastrophic backtracking", () => {
  const start = Date.now();
  const text = "a".repeat(2000);
  const matched = matchConditions(
    [[{ field: "error.message", op: "wildcard", value: "*a*a*a*b" }]],
    "codex",
    text,
    [],
  );
  const elapsed = Date.now() - start;
  assert.equal(matched, false);
  assert.ok(elapsed < 200, `expected <200ms, took ${elapsed}ms`);

  assert.equal(
    matchConditions([[{ field: "error.message", op: "wildcard", value: "*error*timeout*" }]], "codex", "some error then timeout!", []),
    true,
  );
});

test("E3: wait.minutes formats cleanly in notification templates without long decimals", () => {
  const rendered = renderActions(
    [{ type: "notify", target: "ops", text: "已等待 {{wait.minutes}} 分钟", substitute: true }],
    { "wait.minutes": 5.000216666666667 },
    "slowRequest",
  );
  assert.equal(rendered[0].text, "已等待 5 分钟");

  const subMinute = renderActions(
    [{ type: "notify", target: "ops", text: "已等待 {{wait.minutes}} 分钟", substitute: true }],
    { "wait.minutes": 0.5 },
    "slowRequest",
  );
  assert.equal(subMinute[0].text, "已等待 0.5 分钟");
});

test("P4: 3xx webhook redirect is treated as definite failure rather than DeliveryUncertain", async () => {
  const config = settingsSchema.parse({
    enabled: true,
    targets: [{ id: "ops", kind: "webhook", url: "https://example.invalid/hook" }],
  });
  const originalFetch = globalThis.fetch;
  let redirectMode: string | undefined;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    redirectMode = init?.redirect;
    return new Response(null, { status: 302, headers: { location: "https://other.invalid" } });
  }) as typeof fetch;
  try {
    await assert.rejects(
      () => deliverFeedback(
        { type: "notify", target: "ops", text: "hello" },
        "del-1",
        config,
        new AbortController().signal,
        "failed",
        "agent-1",
        async () => {},
      ),
      (error: Error) => {
        assert.ok(error instanceof ActionFailed);
        assert.match(error.message, /302/);
        return true;
      },
    );
    assert.equal(redirectMode, "manual");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P3 & Q2: hook_notify uses per-session budget across targets and sends tool.hook_notify event", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-review-p3-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const config = settingsSchema.parse({
    enabled: true,
    targets: [
      { id: "t1", kind: "webhook", url: "https://example.invalid/1" },
      { id: "t2", kind: "webhook", url: "https://example.invalid/2" },
    ],
  });
  const runner = new HookRunner(store, async () => config, () => false);
  t.after(() => runner.stop());

  const getTool = createBuiltinTools({
    store,
    settings: async () => config,
    history: async () => [],
    reserveNotification: (agentId, ruleId, limit) => runner.reserveNotification(agentId, ruleId, limit),
  });
  const notify = getTool("hook_notify");
  const context = {
    agent: { id: "agent-1", provider: "codex", workspaceId: "w1", parentAgentId: null, cwd: "/tmp", title: "t", background: false, metadata: {} },
    paseo: {} as never,
    notifications: {} as never,
    signal: new AbortController().signal,
  };

  const originalFetch = globalThis.fetch;
  const events: string[] = [];
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? "{}"));
    events.push(parsed.event);
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  try {
    for (let i = 0; i < 20; i++) {
      const target = i % 2 === 0 ? "t1" : "t2";
      const res = await notify.execute({ target, text: `msg ${i}` }, context);
      assert.equal(res.isError, undefined);
    }
    // 21st call across targets must be blocked by shared per-session budget
    const blocked = await notify.execute({ target: "t2", text: "msg 21" }, context);
    assert.equal(blocked.isError, true);
    assert.equal(events.length, 20);
    assert.ok(events.every(e => e === "tool.hook_notify"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("R1/U1, R3/U4, R5, U7: uncertain recovery can be released, cancel preserves paused, EPERM lock is cleaned, history localizes phase", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-review-r-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(dir);

  // R5: PID 1 (other user -> EPERM on macOS/Linux) stale lock is cleaned
  await store.write({
    schemaVersion: 1,
    agentId: "agent-r1",
    provider: "codex",
    incidentId: "inc-1",
    phase: "uncertain",
    failedTurnId: "t1",
    epoch: "ep-1",
    baselineSeq: 5,
    userSeq: 1,
    configHash: "cfg",
    compactMessageId: "c1",
    resumeMessageId: "r1",
    resumeTurnId: null,
    resumeUserSeq: null,
    compactSentAt: Date.now() - 1000,
    resumeSentAt: null,
    attempts: [Date.now()],
    processed: ["k1"],
    startedAt: Date.now() - 2000,
    updatedAt: Date.now() - 1000,
    reason: "观察超时",
  });
  await writeFile(join(dir, `${hash("agent-r1")}.json.lock`), "999999");
  const originalKill = process.kill;
  process.kill = ((pid: number, signal?: string | number) => {
    if (pid === 999999 && signal === 0) {
      const err = new Error("EPERM") as NodeJS.ErrnoException;
      err.code = "EPERM";
      throw err;
    }
    if (pid === 999998 && signal === 0) return true;
    return originalKill.call(process, pid, signal as never);
  }) as typeof process.kill;
  try {
    const releaseLock = await store.acquire("agent-r1");
    await releaseLock();
    // Pre-boot stale lock with a live same-user PID is also cleaned via startedAt
    await writeFile(join(dir, `${hash("agent-r1")}.json.lock`), JSON.stringify({ pid: 999998, startedAt: 1000 }));
    const releasePreBoot = await store.acquire("agent-r1");
    await releasePreBoot();
  } finally {
    process.kill = originalKill;
  }

  const controller = new Controller(store, async () => settingsSchema.parse({ enabled: true }), 5);
  t.after(() => controller.dispose());

  // R1/U1/N6: inspect exposes workflowId and workflowKind for uncertain recovery record
  const status = await controller.inspect("agent-r1");
  assert.equal(status.phase, "uncertain");
  assert.equal(status.workflowId, "inc-1");
  assert.equal(status.workflowKind, "recovery");

  // Workflow block is active while uncertain
  assert.ok(await store.workflowBlock("agent-r1", "compact"));

  const fakeSession: Session = {
    id: "agent-r1",
    snapshot: async () => ({
      id: "agent-r1",
      provider: "codex",
      cwd: "/tmp",
      title: "test",
      status: "idle",
      activeTurn: null,
      pendingPermissions: [],
      archivedAt: null,
      workspaceId: "w1",
      background: false,
      metadata: {},
    } as never),
    commands: async () => true,
    page: async () => ({ epoch: "ep-2", entries: [], window: { minSeq: 0, maxSeq: 0 }, hasNewer: false } as never),
    after: async () => ({ epoch: "ep-2", entries: [], window: { minSeq: 0, maxSeq: 0 }, hasNewer: false } as never),
    observe: () => ({ ready: Promise.resolve(), close: () => {} }),
    send: async () => {},
    appendNote: async () => {},
    publish: async () => {},
  };

  // R1: releaseWorkflow succeeds even across epoch replacement when session is idle
  const released = await controller.releaseWorkflow(fakeSession, "inc-1");
  assert.equal(released.phase, "paused");
  assert.equal(await store.workflowBlock("agent-r1", "compact"), undefined);

  // R3/U4: cancelling when idle does not turn terminal paused back into uncertain
  const afterCancel = await controller.cancel("agent-r1", fakeSession);
  assert.equal(afterCancel.phase, "paused");
  assert.equal(await store.workflowBlock("agent-r1", "compact"), undefined);

  // U7: archiving a recovered record with empty reason stores localized Chinese label
  const rec = (await store.read("agent-r1"))!;
  rec.phase = "recovered";
  rec.reason = "";
  rec.steps = [{ stepId: "s1", type: "continue", state: "已完成" }];
  await store.write(rec);
  const history = await controller.hooks.history("agent-r1");
  assert.equal(history[0]?.reason, "已恢复并继续执行");
});

test("R4: queued failure event arriving before worker inbox is armed is drained instead of dropped", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-review-r4-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const config = settingsSchema.parse({
    enabled: true,
    rules: [{
      id: "r-note",
      enabled: true,
      providers: ["codex"],
      trigger: { errorCodes: [], messageContains: [] },
      conditions: [[{ field: "error.code", op: "equal", value: "session_turn_limit_exceeded" }]],
      actions: [{ type: "continue", prompt: "continue" }],
    }],
  });
  const controller = new Controller(store, async () => config, 5);
  t.after(() => controller.dispose());

  let markFirstSnapshot!: () => void;
  const firstSnapshotReached = new Promise<void>(r => { markFirstSnapshot = r; });
  let releaseFirstSnapshot!: () => void;
  let markSent!: () => void;
  const sentPrompt = new Promise<void>(r => { markSent = r; });
  let snapshotCalls = 0;
  const sent: string[] = [];
  const session: Session = {
    id: "agent-r4",
    snapshot: async () => {
      snapshotCalls++;
      if (snapshotCalls === 1) {
        markFirstSnapshot();
        await new Promise<void>(r => { releaseFirstSnapshot = r; });
      }
      return {
        id: "agent-r4",
        provider: "codex",
        cwd: "/tmp",
        title: "t",
        status: "idle",
        activeTurn: null,
        pendingPermissions: [],
        archivedAt: null,
        workspaceId: "w1",
        background: false,
        lastError: "session_turn_limit_exceeded",
        metadata: {},
      } as never;
    },
    commands: async () => true,
    page: async () => ({
      epoch: "ep-1",
      entries: [
        { seqStart: 1, seqEnd: 1, turnId: "turn-B", item: { type: "user_message", text: "B" } },
        { seqStart: 2, seqEnd: 2, turnId: "turn-B", item: { type: "error", message: "session_turn_limit_exceeded" } },
      ],
      window: { minSeq: 1, maxSeq: 2 },
      hasNewer: false,
    } as never),
    after: async () => ({ epoch: "ep-1", entries: [], window: { minSeq: 1, maxSeq: 2 }, hasNewer: false } as never),
    observe: () => ({ ready: Promise.resolve(), close: () => {} }),
    send: async text => { sent.push(text); markSent(); },
    appendNote: async () => {},
    publish: async () => {},
  };

  const makeEvent = (turnId: string): TurnEvent => ({
    agent: { id: "agent-r4", workspaceId: "w1", parentAgentId: null, provider: "codex", cwd: "/tmp", title: "t", background: false, metadata: {} },
    turnId,
    outcome: { kind: "failed", error: { message: "session_turn_limit_exceeded", code: "session_turn_limit_exceeded" } },
  });

  // Event A starts worker (pauses at snapshot); Event B arrives while worker has no inbox yet
  controller.turn(makeEvent("turn-A"), session);
  await firstSnapshotReached;
  controller.turn(makeEvent("turn-B"), session);
  releaseFirstSnapshot();

  await Promise.race([sentPrompt, new Promise((_, reject) => setTimeout(() => reject(new Error("timed out waiting for turn-B send")), 2000))]);
  controller.stopAgent("agent-r4");
  await controller.waitIdle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0], "continue");
});

test("N1: definite HTTP 500/302 notify failure in failure rule chain results in paused, not uncertain", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-review-n1-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const config = settingsSchema.parse({
    enabled: true,
    targets: [{ id: "ops", kind: "webhook", url: "https://example.invalid/hook" }],
    rules: [{
      id: "notify-then-continue",
      enabled: true,
      providers: ["codex"],
      trigger: { errorCodes: ["session_turn_limit_exceeded"], messageContains: [] },
      actions: [
        { type: "notify", target: "ops", text: "failed" },
        { type: "continue", prompt: "continue" },
      ],
    }],
  });
  const controller = new Controller(store, async () => config, 5);
  t.after(() => controller.dispose());
  const session: Session = {
    id: "agent-n1",
    snapshot: async () => ({
      id: "agent-n1", provider: "codex", cwd: "/tmp", title: "t", status: "idle",
      activeTurn: null, pendingPermissions: [], archivedAt: null, workspaceId: "w1",
      background: false, lastError: "session_turn_limit_exceeded", metadata: {},
    } as never),
    commands: async () => true,
    page: async () => ({
      epoch: "ep-1",
      entries: [
        { seqStart: 1, seqEnd: 1, turnId: "t1", item: { type: "user_message", text: "hi" } },
        { seqStart: 2, seqEnd: 2, turnId: "t1", item: { type: "error", message: "session_turn_limit_exceeded" } },
      ],
      window: { minSeq: 1, maxSeq: 2 },
      hasNewer: false,
    } as never),
    after: async () => ({ epoch: "ep-1", entries: [], window: { minSeq: 1, maxSeq: 2 }, hasNewer: false } as never),
    observe: () => ({ ready: Promise.resolve(), close: () => {} }),
    send: async () => {},
    appendNote: async () => {},
    publish: async () => {},
  };
  const originalFetch = globalThis.fetch;
  try {
    for (const [idx, status] of [500, 302].entries()) {
      globalThis.fetch = (async () => new Response(status === 302 ? null : "err", { status, headers: status === 302 ? { location: "https://other.invalid" } : undefined })) as typeof fetch;
      controller.turn({
        agent: { id: "agent-n1", workspaceId: "w1", parentAgentId: null, provider: "codex", cwd: "/tmp", title: "t", background: false, metadata: {} },
        turnId: `t1-${idx}`,
        outcome: { kind: "failed", error: { message: "session_turn_limit_exceeded", code: "session_turn_limit_exceeded" } },
      }, {
        ...session,
        page: async () => ({
          epoch: "ep-1",
          entries: [
            { seqStart: 1, seqEnd: 1, turnId: `t1-${idx}`, item: { type: "user_message", text: "hi" } },
            { seqStart: 2, seqEnd: 2, turnId: `t1-${idx}`, item: { type: "error", message: "session_turn_limit_exceeded" } },
          ],
          window: { minSeq: 1, maxSeq: 2 },
          hasNewer: false,
        } as never),
      });
      await controller.waitIdle();
      const rec = await store.read("agent-n1");
      assert.equal(rec?.phase, "paused");
      assert.equal(await store.workflowBlock("agent-n1", "prompt"), undefined);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("N2: manual retry worker failing before dispatch does not overwrite prior recovered journal or history", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-review-n2-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  await store.write({
    schemaVersion: 1, agentId: "agent-n2", provider: "codex", incidentId: "prev-inc", phase: "recovered",
    failedTurnId: "t0", epoch: "ep-1", baselineSeq: 2, userSeq: 1, configHash: "cfg",
    compactMessageId: "c0", resumeMessageId: "r0", resumeTurnId: "r-turn", resumeUserSeq: 3,
    compactSentAt: null, resumeSentAt: Date.now() - 5000, attempts: [Date.now() - 5000], processed: ["k0"],
    startedAt: Date.now() - 6000, updatedAt: Date.now() - 4000, reason: "",
    steps: [{ stepId: "s1", type: "continue", state: "已完成" }],
  });
  const controller = new Controller(store, async () => settingsSchema.parse({ enabled: true }), 5);
  t.after(() => controller.dispose());
  let calls = 0;
  const session: Session = {
    id: "agent-n2",
    snapshot: async () => {
      calls++;
      if (calls > 1) throw new Error("snapshot transport closed");
      return {
        id: "agent-n2", provider: "codex", cwd: "/tmp", title: "t", status: "idle",
        activeTurn: null, pendingPermissions: [], archivedAt: null, workspaceId: "w1",
        background: false, lastError: "session_turn_limit_exceeded", metadata: {},
      } as never;
    },
    commands: async () => true,
    page: async () => ({ epoch: "ep-1", entries: [], window: { minSeq: 0, maxSeq: 0 }, hasNewer: false } as never),
    after: async () => ({ epoch: "ep-1", entries: [], window: { minSeq: 0, maxSeq: 0 }, hasNewer: false } as never),
    observe: () => ({ ready: Promise.resolve(), close: () => {} }),
    send: async () => {},
    appendNote: async () => {},
    publish: async () => {},
  };
  await controller.retry(session);
  await controller.waitIdle();
  const rec = await store.read("agent-n2");
  assert.equal(rec?.phase, "recovered");
  const history = await controller.hooks.history("agent-n2");
  assert.equal(history[0]?.state, "confirmed");
});

test("N3 & E2: customFieldKeysFromConfig extracts custom keys cleanly and 20 active + 1 future rule parses", () => {
  const parsed = settingsSchema.parse({
    hookRules: [{
      id: "r-custom",
      enabled: true,
      event: "started",
      providers: ["*"],
      tests: [[{ field: "metadata.custom.string.stage", op: "equal", value: "qa" }]],
      actions: [{ type: "note", text: "stage={{metadata.custom.string.stage}}", substitute: true }],
    }],
  });
  assert.deepEqual(customFieldKeysFromConfig(parsed), ["metadata.custom.string.stage"]);

  const twentyActive = Array.from({ length: 20 }, (_, i) => ({
    id: `r-${i}`,
    enabled: true,
    providers: ["codex"],
    trigger: { errorCodes: ["session_turn_limit_exceeded"], messageContains: [] },
    actions: [{ type: "continue", prompt: "continue" }],
  }));
  const withFuture = preferences.schema.safeParse({
    rules: [...twentyActive, { id: "future-rule", definitionVersion: 3, unknownField: true }],
  });
  assert.equal(withFuture.success, true);
});

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;

async function createLockFixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "paseo-lock-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const agentId = "lock-owner";
  const lockPath = join(directory, `${hash(agentId)}.json.lock`);
  return { store: new Store(directory), agentId, lockPath };
}

test("new locks retain legacy start evidence and prefer Linux kernel identity over wall time", async t => {
  const { store, agentId, lockPath } = await createLockFixture(t);
  const release = await store.acquire(agentId);
  const lock = JSON.parse(await readFile(lockPath, "utf8"));
  await release();
  assert.ok(Number.isFinite(lock.processStartedAt));
  await writeFile(lockPath, JSON.stringify(lock));
  await assert.rejects(store.acquire(agentId), /持有会话锁/);
  if (process.platform !== "linux") return;
  assert.match(lock.processStartId, /^\d+$/);
  const beforeBoot = Date.now() - uptime() * SECOND_MS - MINUTE_MS;
  await writeFile(lockPath, JSON.stringify({ ...lock, startedAt: beforeBoot, processStartedAt: beforeBoot }));
  await assert.rejects(store.acquire(agentId), /持有会话锁/);
  const differentStartTick = String(BigInt(lock.processStartId) + 1n);
  await writeFile(lockPath, JSON.stringify({ ...lock, processStartId: differentStartTick }));
  const reacquired = await store.acquire(agentId);
  await reacquired();
});

test("a live PID lock with an unreadable kernel identity survives conflicting wall times", async t => {
  const { store, agentId, lockPath } = await createLockFixture(t);
  // Simulate a successful liveness probe for a PID with no /proc entry.
  const { pid } = spawnSync(process.execPath, ["--version"]);
  t.mock.method(process, "kill", () => true);
  const beforeBoot = Date.now() - uptime() * SECOND_MS - MINUTE_MS;
  const lock = JSON.stringify({ pid, processStartId: "0", startedAt: beforeBoot });
  await writeFile(lockPath, lock);
  await assert.rejects(store.acquire(agentId), /持有会话锁/);
  assert.equal(await readFile(lockPath, "utf8"), lock);
});

test("a legacy self-PID lock survives a clock rollback", async t => {
  const { store, agentId, lockPath } = await createLockFixture(t);
  const beforeRollback = Date.now() + MINUTE_MS;
  const lock = { pid: process.pid, startedAt: beforeRollback, processStartedAt: beforeRollback };
  await writeFile(lockPath, JSON.stringify(lock));
  await assert.rejects(store.acquire(agentId), /持有会话锁/);
});

test("a live legacy lock survives an apparent boot time after acquisition", async t => {
  const { store, agentId, lockPath } = await createLockFixture(t);
  const startedAt = Date.now();
  const processStartedAt = startedAt - process.uptime() * SECOND_MS;
  await writeFile(lockPath, JSON.stringify({ pid: process.pid, startedAt, processStartedAt }));
  const advancedClock = startedAt + uptime() * SECOND_MS + MINUTE_MS;
  t.mock.method(Date, "now", () => advancedClock);
  await assert.rejects(store.acquire(agentId), /持有会话锁/);
});

test("a live lock survives an unfamiliar process name, but not PID reuse", { skip: process.platform === "win32" }, async t => {
  const { store, agentId, lockPath } = await createLockFixture(t);
  // Use a non-runtime comm to simulate a renamed Node main thread.
  const startedAt = Date.now();
  const owner = spawn("sleep", ["60"]);
  const closed = once(owner, "close");
  t.after(async () => {
    owner.kill();
    await closed;
  });
  await once(owner, "spawn");
  const pid = owner.pid;
  await writeFile(lockPath, JSON.stringify({ pid, startedAt, processStartedAt: startedAt }));
  await assert.rejects(store.acquire(agentId), /另一个恢复任务持有会话锁/);

  const previousStart = startedAt - MINUTE_MS;
  await writeFile(lockPath, JSON.stringify({ pid, startedAt: previousStart, processStartedAt: previousStart }));
  const release = await store.acquire(agentId);
  await release();

  await writeFile(lockPath, String(pid));
  await assert.rejects(store.acquire(agentId), /持有会话锁/);
  const previousLockTime = new Date(previousStart);
  await utimes(lockPath, previousLockTime, previousLockTime);
  const releaseLegacy = await store.acquire(agentId);
  await releaseLegacy();

  // A long-running owner can take a new lock after its wall clock changed.
  const activeLock = JSON.stringify({ pid, startedAt, processStartedAt: previousStart });
  await writeFile(lockPath, activeLock);
  await assert.rejects(store.acquire(agentId), /持有会话锁/);
  assert.equal(await readFile(lockPath, "utf8"), activeLock);
});

test("R5 self-PID stale lock: same PID with earlier processStartedAt or old legacy mtime is cleaned", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-review-selfpid-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const lockPath = join(dir, `${hash("agent-self")}.json.lock`);

  // JSON lock from an earlier process that happened to have the same PID
  const tenMinutesAgo = Date.now() - 600000;
  await writeFile(lockPath, JSON.stringify({ pid: process.pid, startedAt: tenMinutesAgo, processStartedAt: tenMinutesAgo }));
  const rel1 = await store.acquire("agent-self");
  await rel1();

  // Legacy plain-PID lock whose mtime predates this process start
  await writeFile(lockPath, String(process.pid));
  const oldDate = new Date(Date.now() - Math.ceil(process.uptime() * 1000) - 600000);
  await utimes(lockPath, oldDate, oldDate);
  const rel2 = await store.acquire("agent-self");
  await rel2();
});

test("N9: concurrent callers racing on a stale lock never both enter the critical section", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-review-n9-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const a = new Store(dir);
  const b = new Store(dir);
  const lockPath = join(dir, `${hash("agent-n9")}.json.lock`);
  const deadPid = spawnSync(process.execPath, ["-e", ""]).pid!;

  for (let i = 0; i < 50; i++) {
    await writeFile(lockPath, String(deadPid));
    const results = await Promise.allSettled([a.acquire("agent-n9"), b.acquire("agent-n9")]);
    const acquired = results.filter((r): r is PromiseFulfilledResult<() => Promise<void>> => r.status === "fulfilled");
    assert.equal(acquired.length, 1, `round ${i}: expected exactly 1 winner, got ${acquired.length}`);
    await acquired[0].value();
  }

  // Cross-process claim: active generation-0 reap claim blocks another caller from taking over
  const staleRaw = String(deadPid);
  const claimPath0 = `${lockPath}.reap.${hash(staleRaw).slice(0, 16)}.0`;
  await writeFile(lockPath, staleRaw);
  await writeFile(claimPath0, JSON.stringify({ pid: process.pid, startedAt: Date.now(), processStartedAt: Math.round(Date.now() - process.uptime() * 1000), token: "active-reaper" }));
  await assert.rejects(() => a.acquire("agent-n9"), /另一个恢复任务持有会话锁/);
  await rm(claimPath0, { force: true });
  const rel = await a.acquire("agent-n9");
  await rel();
});

test("N9 & N12: cross-process stale-reaper race preserves mutual exclusion and recovers from 0-byte orphan claims", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-review-n9-n12-"));
  const children: { child: ReturnType<typeof spawn>; closed: Promise<unknown> }[] = [];
  t.after(async () => {
    for (const { child } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
    await Promise.allSettled(children.map(({ closed }) => closed));
    await rm(dir, { recursive: true, force: true });
  });
  const store = new Store(dir);
  const agentId = "agent-n12";
  const lockPath = join(dir, `${hash(agentId)}.json.lock`);
  const deadPid = spawnSync(process.execPath, ["-e", ""]).pid!;
  const staleRaw = String(deadPid);
  const fp = hash(staleRaw).slice(0, 16);

  // N12: an orphaned 0-byte claim file does not permanently block lock acquisition
  const emptyClaim0 = `${lockPath}.reap.${fp}.0`;
  await writeFile(lockPath, staleRaw);
  await writeFile(emptyClaim0, "");
  const release = await store.acquire(agentId);
  await release();
  const remaining = (await readdir(dir)).filter(name => name.includes(".reap."));
  assert.deepEqual(remaining, []);

  // N9: two real child processes racing on a stale lock + stale gen-0 reap claim yield strictly 1 winner
  const staleClaim0 = `${lockPath}.reap.${fp}.0`;
  await writeFile(lockPath, staleRaw);
  await writeFile(staleClaim0, JSON.stringify({ pid: deadPid, startedAt: 1, processStartedAt: 1, token: "crashed-reaper" }));
  const workerScript = `
    import { Store } from "./server/store.ts";
    const store = new Store(process.env.LOCK_DIR);
    const waitFor = command => new Promise((resolve, reject) => {
      process.once("message", message => message === command
        ? resolve()
        : reject(new Error("Unexpected worker command: " + message)));
    });
    const starting = waitFor("start");
    process.send({ type: "ready" });
    await starting;
    let release;
    try {
      release = await store.acquire(process.env.AGENT_ID);
    } catch (err) {
      process.send({ type: "result", outcome: "rejected", message: err?.message ?? String(err) });
    }
    if (release) {
      const releasing = waitFor("release");
      process.send({ type: "result", outcome: "acquired" });
      await releasing;
      await release();
      process.send({ type: "released" });
    }
    process.disconnect();
  `;
  type WorkerMessage = { type: string; outcome?: string; message?: string };
  const runWorker = () => {
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", workerScript], {
      cwd: process.cwd(),
      env: { ...process.env, LOCK_DIR: dir, AGENT_ID: agentId },
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    let stderr = "";
    child.stderr?.on("data", data => { stderr += String(data); });
    const closed = once(child, "close");
    children.push({ child, closed });
    const exitedBeforeMessage = closed.then(([code, signal]) => {
      throw new Error("Worker exited before its next message (" + (code ?? signal) + "): " + stderr);
    });
    // A worker may close while we are checking another worker's result.
    void exitedBeforeMessage.catch(() => {});
    const deadline = new AbortController();
    const timeout = setTimeout(() => deadline.abort(), 30000);
    void closed.then(() => clearTimeout(timeout), () => clearTimeout(timeout));
    const waitForMessage = async (): Promise<WorkerMessage> => {
      const [message] = await Promise.race([
        once(child, "message", { signal: deadline.signal }),
        exitedBeforeMessage,
      ]);
      return message as WorkerMessage;
    };
    return { child, closed, waitForMessage, ready: waitForMessage() };
  };
  const workers = [runWorker(), runWorker()];
  const ready = await Promise.all(workers.map(worker => worker.ready));
  assert.ok(ready.every(message => message.type === "ready"));
  const pendingResults = Promise.all(workers.map(worker => worker.waitForMessage()));
  for (const worker of workers) worker.child.send("start");
  const results = await pendingResults;
  assert.ok(results.every(message => message.type === "result"));
  const winners = results.filter(message => message.outcome === "acquired");
  const losers = results.filter(message => message.outcome === "rejected");
  assert.equal(winners.length, 1, "expected 1 winner, got: " + JSON.stringify(results));
  assert.equal(losers.length, 1, "expected 1 loser, got: " + JSON.stringify(results));
  assert.match(losers[0].message ?? "", /另一个恢复任务持有会话锁/);
  // Keep the owner alive until the contender has finished, regardless of startup speed.
  const winner = workers[results.findIndex(message => message.outcome === "acquired")];
  const released = winner.waitForMessage();
  winner.child.send("release");
  assert.equal((await released).type, "released");
  for (const worker of workers) {
    const [code, signal] = await worker.closed;
    assert.equal(code, 0);
    assert.equal(signal, null);
  }
  const reacquired = await store.acquire(agentId);
  await reacquired();
});

test("N11: v8 compactTimeoutMs migration preserves frozen higher-version documents untouched", () => {
  const frozenInput = {
    definitionVersion: 20,
    enabled: true,
    compactTimeoutMs: 120000,
    rules: [{ id: "future", futureSyntax: { nested: true } }],
  };
  const migrated = migratePreferences(frozenInput, 7);
  const parsed = preferences.schema.parse(migrated);
  assert.equal(parsed.compactTimeoutMs, 120000);
  assert.equal(parsed.definitionVersion, 20);
  assert.deepEqual(parsed.rules, frozenInput.rules);
  const viewed = viewRecovery(parsed);
  assert.equal(viewed.frozen, 20);

  // Current-version v7 default timeout (120000) still upgrades to 600000
  const currentDefault = preferences.schema.parse(migratePreferences({ enabled: true, compactTimeoutMs: 120000 }, 7));
  assert.equal(currentDefault.compactTimeoutMs, 600000);

  // Current-version v7 custom non-default timeout stays as chosen
  const currentCustom = preferences.schema.parse(migratePreferences({ enabled: true, compactTimeoutMs: 180000 }, 7));
  assert.equal(currentCustom.compactTimeoutMs, 180000);
});

test("N3 metadata.set: customFieldKeysFromConfig extracts custom fields from metadata.set field and template specs", () => {
  const parsed = settingsSchema.parse({
    hookRules: [{
      id: "r-meta-copy",
      enabled: true,
      event: "started",
      providers: ["*"],
      actions: [{
        type: "metadata.set",
        patch: {
          [CUSTOM_METADATA_PREFIX + "copied"]: { kind: "field", fieldId: "metadata.custom.string.sourceStage" },
          [CUSTOM_METADATA_PREFIX + "summary"]: {
            kind: "template",
            parts: [
              { kind: "text", value: "v=" },
              { kind: "field", fieldId: "metadata.custom.number.retryCount" },
            ],
          },
        },
      }],
    }],
  });
  const keys = customFieldKeysFromConfig(parsed).sort();
  assert.deepEqual(keys, ["metadata.custom.number.retryCount", "metadata.custom.string.sourceStage"]);
});

test("N13: stale lock acquisition succeeds and cleans up even after 16+ dead reap claim generations", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-review-n13-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const agentId = "agent-n13";
  const lockPath = join(dir, `${hash(agentId)}.json.lock`);
  const deadPid = spawnSync(process.execPath, ["-e", ""]).pid!;
  const staleRaw = String(deadPid);
  const fp = hash(staleRaw).slice(0, 16);

  await writeFile(lockPath, staleRaw);
  for (let gen = 0; gen < 20; gen++) {
    await writeFile(
      `${lockPath}.reap.${fp}.${gen}`,
      JSON.stringify({ pid: deadPid, startedAt: 1, processStartedAt: 1, token: `dead-${gen}` }),
    );
  }

  const release = await store.acquire(agentId);
  await release();
  const remaining = (await readdir(dir)).filter(name => name.includes(".reap."));
  assert.deepEqual(remaining, []);
});
