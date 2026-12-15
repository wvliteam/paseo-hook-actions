import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diagnosticJson } from "../client/history-diagnostics";
import { classifyExecutionRecord } from "../shared/execution-classification";
import { Controller } from "../server/controller";
import { Store, hash, type Journal } from "../server/store";
import type { Entry, Page, Session, TurnEvent } from "../server/types";
import { settingsSchema, type RecoveryStatus } from "../shared/contracts";
import { LIMIT_CODE } from "../shared/error";

function gate() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { open, wait };
}

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "recovery-journal-"));
  const settings = structuredClone(settingsSchema.parse({}));
  settings.settleWindowMs = 1;
  settings.resumeObservationTimeoutMs = 1000;
  const first = new Controller(new Store(directory), async () => settings, 2);
  const next = new Controller(new Store(directory), async () => settings, 2);
  t.after(async () => {
    await Promise.all([first.dispose(), next.dispose()]);
    await rm(directory, { recursive: true, force: true });
  });
  const agent = { id: "session", provider: "codex" as const, cwd: "/", workspaceId: "space", title: null,
    background: false, parentAgentId: null, metadata: {} };
  const failure = JSON.stringify({ error: { code: LIMIT_CODE } });
  const snapshot = { ...agent, status: "idle", activeTurn: null, pendingPermissions: [], lastError: failure } as unknown as NonNullable<Page["agent"]>;
  const entries: Entry[] = [], sent: string[] = [], statuses: RecoveryStatus[] = [];
  const add = (item: Entry["item"], turnId?: string) => {
    const seq = entries.length + 1;
    entries.push({ seqStart: seq, seqEnd: seq, item, turnId } as Entry);
  };
  const fail = (turnId: string): TurnEvent => {
    add({ type: "user_message", text: "task" }, turnId);
    add({ type: "error", message: failure }, turnId);
    return { agent, turnId, outcome: { kind: "failed", error: { message: failure } } };
  };
  const page = (seq: number) => ({ epoch: "e", window: { maxSeq: entries.length },
    entries: entries.filter(e => e.seqEnd > seq), hasNewer: false } as Page);
  const session: Session = {
    id: agent.id, snapshot: async () => snapshot, commands: async () => true,
    page: async () => page(0), after: async (_, seq) => page(seq),
    observe: () => ({ ready: Promise.resolve(), close() {} }),
    publish: async status => { statuses.push({ ...status }); }, appendNote: async () => {},
    send: async (text, clientMessageId) => {
      sent.push(text);
      const turnId = text === "/compact" ? undefined : "resume-" + sent.length;
      add({ type: "user_message", text, clientMessageId }, turnId);
      if (turnId) first.turn({ agent, turnId, outcome: { kind: "completed" } }, session);
      else add({ type: "compaction", trigger: "manual", status: "completed" });
    },
  };
  const connect = () => next.connect({} as Parameters<Controller["connect"]>[0], () => session);
  return { first, next, connect, session, sent, statuses, settings, fail, add, failure, directory };
}

test("F02: reload enumerates compact_dispatching, then takes the lock after recovery completed", async t => {
  const { first, next, connect, session, sent, statuses, fail } = await fixture(t);
  const dispatching = gate(), finish = gate();
  const send = session.send;
  session.send = async (text, id) => {
    if (text === "/compact") { dispatching.open(); await finish.wait; }
    await send(text, id);
  };
  first.turn(fail("a"), session);
  await dispatching.wait;
  const list = next.store.list.bind(next.store);
  let completed: Journal | null = null;
  next.store.list = async () => {
    const rows = await list();
    assert.equal(rows[0].phase, "compact_dispatching");
    finish.open();
    await first.waitIdle();
    completed = await first.store.read(session.id);
    assert.equal(completed?.phase, "recovered");
    assert.ok(completed.resumeSentAt);
    return rows;
  };
  try { await connect(); } finally { finish.open(); }
  assert.deepEqual(await next.store.read(session.id), completed);
  assert.equal(statuses.at(-1)?.phase, "recovered");
  assert.equal(sent.length, 2);
});

function journal(patch: Partial<Journal> = {}): Journal {
  return { schemaVersion: 1, agentId: "session", provider: "codex", incidentId: "incident", phase: "checking",
    failedTurnId: "a", epoch: "e", baselineSeq: 2, userSeq: 1, configHash: "config",
    compactMessageId: "compact", resumeMessageId: "resume", resumeTurnId: null, resumeUserSeq: null,
    compactSentAt: null, resumeSentAt: null, attempts: [], processed: [], startedAt: Date.now(),
    updatedAt: Date.now(), reason: "", ...patch };
}

for (const change of ["deleted", "replaced", "submitted", "stopped", "interrupted"] as const) {
  test("F02: reload rechecks the incident under lock: " + change, async t => {
    const { first, next, connect, session, sent, statuses, directory } = await fixture(t);
    const before = journal();
    await first.store.write(before);
    const acquire = next.store.acquire.bind(next.store);
    next.store.acquire = async id => {
      if (change === "deleted") await unlink(join(directory, hash(id) + ".json"));
      if (change === "replaced") await first.store.write({ ...before, incidentId: "replacement" });
      if (change === "submitted") await first.store.write({ ...before, phase: "resume_dispatching", resumeSentAt: 123,
        steps: [{ type: "continue", submission: "unknown", state: "提交结果待确认", deliveryId: "resume" }] });
      if (change === "stopped") void next.dispose();
      return acquire(id);
    };
    await connect();
    const current = await first.store.read(session.id);
    if (change === "deleted") assert.equal(current, null);
    if (change === "replaced") assert.deepEqual(current, { ...before, incidentId: "replacement" });
    if (change === "stopped") assert.deepEqual(current, before);
    if (change === "interrupted") assert.equal(current?.phase, "paused");
    if (change === "submitted") {
      assert.equal(current?.phase, "uncertain");
      assert.equal(current.resumeSentAt, 123);
      assert.equal(current.steps?.[0].submission, "unknown");
      await assert.rejects(first.store.claimWorkflow(session.id, "compact"), /未完成/);
    }
    assert.equal(statuses.length, change === "submitted" || change === "interrupted" ? 1 : 0);
    assert.deepEqual(sent, []);
    await (await first.store.acquire(session.id))();
  });
}

for (const change of ["locked", "refreshed", "replaced", "expired"] as const) {
  test("F02: expiration must recheck terminal state and incident under lock: " + change, async t => {
    const { first, next, connect, session, statuses } = await fixture(t);
    const expired = journal({ phase: "accepted", updatedAt: Date.now() - 31 * 86400000 });
    await first.store.write(expired);
    const latest = change === "refreshed" ? { ...expired, updatedAt: Date.now() }
      : change === "replaced" ? { ...expired, incidentId: "replacement" } : expired;
    const release = change === "locked" ? await first.store.acquire(session.id) : undefined;
    const acquire = next.store.acquire.bind(next.store);
    next.store.acquire = async id => {
      if (latest !== expired) await first.store.write(latest);
      return acquire(id);
    };
    try { await connect(); } finally { await release?.(); }
    assert.deepEqual(await first.store.read(session.id), change === "expired" ? null : latest);
    assert.deepEqual(statuses, []);
  });
}

test("F02: a concurrent cancel cannot pause the other controller's active journal", async t => {
  const { first, next, session, statuses } = await fixture(t);
  const active = journal({ phase: "checking" });
  const release = await first.store.acquire(session.id);
  try {
    await first.store.write(active);
    await assert.rejects(next.cancel(session.id, session), /会话锁/);
    assert.deepEqual(await first.store.read(session.id), active);
    assert.deepEqual(statuses, []);
  } finally { await release(); }
});

test("F04: a completed compact cannot vouch for a notify whose acknowledgement was lost", async t => {
  const { first, session, settings, sent, fail } = await fixture(t);
  settings.rules[0].actions = [{ type: "compact" }, { type: "notify", text: "checkpoint", target: "ops" },
    { type: "continue", prompt: "resume" }];
  settings.targets = [{ id: "ops", kind: "webhook", url: "https://example.invalid/notify" }];
  let deliveries = 0;
  t.mock.method(globalThis, "fetch", async () => { deliveries++; throw new Error("lost acknowledgement"); });
  first.turn(fail("a"), session);
  await first.waitIdle();
  const before = await first.store.read(session.id);
  assert.equal(before?.phase, "uncertain");
  assert.equal(before.steps?.[1].submission, "unknown");
  await assert.rejects(first.retry(session), /不能重复提交/);
  await first.waitIdle();
  assert.deepEqual(await first.store.read(session.id), before);
  assert.equal(deliveries, 1);
  assert.deepEqual(sent, ["/compact"]);
});

for (const proof of ["first only", "foreign input", "automatic", "wrong cursor", "own"] as const) {
  test("F04: second compact requires its own input and end: " + proof, async t => {
    const { first, session, settings, sent, fail, add } = await fixture(t);
    settings.rules[0].conditions = [[{ field: "error.code", op: "equal", value: LIMIT_CODE }]];
    settings.rules[0].actions = [{ type: "command", command: "compact" }, { type: "command", command: "compact" }];
    fail("a");
    const compact = (id: string) => add({ type: "tool_call", callId: "paseo-agent-message:" + id, name: "agent_message",
      status: "completed", error: null, detail: { type: "plain_text", text: "/compact" },
      agentMessage: { event: "message", sender: { id: session.id }, text: "/compact" } });
    compact("first");
    add({ type: "compaction", trigger: "manual", status: "completed" });
    compact("second");
    if (proof === "foreign input") add({ type: "user_message", text: "/compact" }, "other");
    if (proof !== "first only") add({ type: "compaction", trigger: proof === "automatic" ? "auto" : "manual", status: "completed" });
    const old = journal({ phase: "uncertain", compactSentAt: 123, compactMessageId: "second", rule: settings.rules[0],
      steps: [
        { type: "command", submission: "accepted", state: "已完成", deliveryId: "first" },
        { type: "command", submission: "unknown", state: "待核对", deliveryId: "second",
          observation: { epoch: "e", baselineSeq: proof === "wrong cursor" ? 5 : 4 } },
      ] });
    await first.store.write(old);
    if (proof !== "own") {
      await assert.rejects(first.retry(session), /不能重复提交/);
      assert.deepEqual(sent, []);
      assert.deepEqual(await first.store.read(session.id), old);
      return;
    }
    await first.retry(session);
    await first.waitIdle();
    assert.deepEqual(sent, ["/compact", "/compact"]);
    assert.equal((await first.store.read(session.id))?.phase, "recovered");
  });
}

for (const proof of ["foreign error", "wrong delivery", "own", "legacy"] as const) {
  test("F04: retry after a prompt requires the matching delivery and failed turn: " + proof, async t => {
    const { first, session, settings, fail, add, sent, failure } = await fixture(t);
    settings.rules[0].actions = [{ type: "continue", prompt: "retry" }];
    fail("a");
    add({ type: "user_message", text: "continue", clientMessageId: proof === "wrong delivery" ? "other" : "resume" }, "resumed");
    add({ type: "error", message: failure }, proof === "foreign error" ? "foreign" : "resumed");
    const old = journal({ phase: "uncertain", resumeSentAt: 123, resumeUserSeq: 3, resumeTurnId: "resumed",
      steps: proof === "legacy" ? undefined : [{ type: "continue", submission: "accepted", state: "待核对", deliveryId: "resume" }] });
    await first.store.write(old);
    if (proof === "foreign error" || proof === "wrong delivery") {
      await assert.rejects(first.retry(session), /不能重复提交/);
      assert.deepEqual(sent, []);
      return;
    }
    await first.retry(session);
    await first.waitIdle();
    assert.deepEqual(sent, ["retry"]);
    assert.equal((await first.store.read(session.id))?.phase, "recovered");
  });
}

test("F08: an hourly trip owns one incident and never rewrites the previous recovery", async t => {
  const { first, next, connect, session, settings, sent, statuses, fail } = await fixture(t);
  settings.maxRecoveriesPerHourPerAgent = 1;
  first.turn(fail("first"), session);
  await first.waitIdle();
  const [success] = await first.hooks.history(session.id);
  assert.equal(success.state, "confirmed");
  const previous = await first.store.read(session.id);
  assert.equal(previous?.phase, "recovered");
  assert.equal(previous.attempts.length, 1);

  const blocked = fail("second");
  first.turn(blocked, session);
  first.turn(blocked, session);
  await first.waitIdle();
  await connect();
  next.turn(blocked, session);
  await next.waitIdle();
  const trip = await next.store.read(session.id);
  assert.equal(trip?.phase, "tripped");
  assert.notEqual(trip.incidentId, success.id);
  assert.equal(trip.failedTurnId, "second");
  assert.equal(trip.resumeSentAt, null);
  assert.equal(trip.compactSentAt, null);
  assert.deepEqual(trip.attempts, previous.attempts);
  assert.equal(trip.processed.length, 2);
  assert.equal(statuses.filter(s => s.phase === "tripped").length, 1);
  assert.equal(sent.length, 2);

  const history = await next.hooks.history(session.id);
  assert.equal(history.length, 2);
  assert.deepEqual(history.find(row => row.id === success.id), success);
  const limited = history.find(row => row.id === trip.incidentId);
  assert.equal(limited?.state, "failed");
  assert.equal(limited.turnId, "second");
  assert.ok(limited.steps.every(s => s.submission === undefined && s.deliveryId === undefined));
  next.turn(fail("third"), session);
  await next.waitIdle();
  assert.deepEqual(await next.store.read(session.id), trip);
  assert.equal(sent.length, 2);
});

test("F20: stopped unconfirmed recovery is uncertain, not a still-pending archive", async t => {
  const { first, session, fail } = await fixture(t);
  const { hooks } = first;
  const waiting = journal({ incidentId: "waiting", phase: "resume_waiting", startedAt: 1,
    steps: [{ type: "continue", state: "提交结果待确认", submission: "accepted" }], resumeSentAt: 1 });
  await first.store.write(waiting);
  const [active] = await hooks.history(session.id);
  assert.equal(active.state, "pending");
  assert.equal(classifyExecutionRecord(active).label, "进行中");
  // Keep the existing archive as-is while a distinct incident loses its acknowledgement.
  await unlink(join(first.store.directory, hash(session.id) + ".json"));
  session.send = async () => { throw new Error("lost acknowledgement"); };
  first.turn(fail("lost"), session);
  await first.waitIdle();
  const current = await first.inspect(session.id);
  assert.equal(current.phase, "uncertain");

  await hooks.pruneHistory(session.id, { maxRecords: 0, retentionMs: 0 });
  const options = { limit: 1, filter: { state: "uncertain" as const } };
  const page = await hooks.historyPage(session.id, options);
  const [stopped] = page.records;
  assert.equal(stopped.id, current.incidentId);
  assert.equal(stopped.state, "uncertain");
  assert.equal(classifyExecutionRecord(stopped).label, "待核对");
  assert.ok(page.nextCursor);
  const second = await hooks.historyPage(session.id, { ...options, cursor: page.nextCursor });
  assert.deepEqual(second.records, [active]);
  const summary = JSON.parse(diagnosticJson([stopped, active], false, false));
  assert.equal(summary.records[0].state, "uncertain");
  assert.equal(summary.records[1].state, "pending");
});
