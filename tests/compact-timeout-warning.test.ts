import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaseoAgent } from "@getpaseo/client";
import { Controller } from "../server/controller";
import { sessionFor, recoveryStatusTimelineId, recoveryWarningTimelineId } from "../server/paseo-session";
import { RESUME_PROMPT } from "../server/recovery";
import type { PaseoApi } from "../server/sdk-types";
import { Store } from "../server/store";
import type { Entry, Live, Page, TurnEvent } from "../server/types";
import {
  COMPACT_TIMEOUT_MAX_MS,
  COMPACT_TIMEOUT_MIN_MS,
  parseCompactTimeoutSeconds,
  settingsSchema,
  type RecoverySettings,
} from "../shared/contracts";
import { LIMIT_CODE } from "../shared/error";

const failure = JSON.stringify({ error: { code: LIMIT_CODE, message: "limit" } });

type PluginTimelineRow = {
  type: "plugin";
  id: string;
  kind: string;
  version: number;
  data: Record<string, unknown>;
};

type RecordedRow =
  | { kind: "entry"; entry: Entry }
  | { kind: "plugin"; item: PluginTimelineRow };

function createPaseoTimelineFixture(agentId = "agent-issue-1") {
  let agent = {
    id: agentId,
    provider: "codex",
    cwd: "/tmp",
    workspaceId: "workspace",
    model: "test",
    currentModeId: null,
    persistence: null,
    status: "error",
    activeTurn: null,
    pendingPermissions: [],
    lastError: failure,
    archivedAt: null,
    background: false,
    metadata: {},
  } as unknown as PaseoAgent;

  const entries: Entry[] = [];
  const timelineOrder: RecordedRow[] = [];
  const listeners = new Set<(event: Live) => void>();
  const sent: Array<{ text: string; messageId?: string }> = [];
  let resumeCount = 0;
  let controller!: Controller;
  let onCompact: (ctx: { add: (item: Entry["item"], turnId?: string) => Entry }) => void = () => {};

  const add = (item: Entry["item"], turnId?: string) => {
    const seq = entries.length + 1;
    const entry = {
      item,
      turnId,
      seqStart: seq,
      seqEnd: seq,
      timestamp: new Date().toISOString(),
      provider: "codex",
      sourceSeqRanges: [],
      collapsed: [],
    } as Entry;
    entries.push(entry);
    timelineOrder.push({ kind: "entry", entry });
    for (const listener of listeners) {
      listener({
        agentId,
        seq,
        epoch: "epoch",
        timestamp: entry.timestamp,
        event: { type: "timeline", provider: "codex", item, turnId },
      });
    }
    return entry;
  };

  const makePage = (rows: Entry[]): Page => ({
    agentId,
    agent,
    requestId: "r",
    direction: "tail",
    projection: "canonical",
    epoch: "epoch",
    reset: false,
    staleCursor: false,
    gap: false,
    entries: rows,
    hasOlder: false,
    hasNewer: false,
    window: { minSeq: 1, maxSeq: entries.length, nextSeq: entries.length + 1 },
    startCursor: rows.length ? { epoch: "epoch", seq: rows[0].seqStart } : null,
    endCursor: rows.length ? { epoch: "epoch", seq: rows.at(-1)!.seqEnd } : null,
    error: null,
  });

  const paseo = {
    agents: {
      ref: () => ({
        refresh: async () => ({ agent }),
        commands: async () => ({ error: null, commands: [{ name: "compact" }] }),
        setMetadata: async (patch: Record<string, unknown>) => {
          agent = { ...agent, metadata: { ...(agent.metadata ?? {}), ...patch } } as unknown as PaseoAgent;
        },
        send: async (text: string, options?: { messageId?: string }) => {
          sent.push({ text, messageId: options?.messageId });
          const turnId = text === "/compact" ? undefined : `resume-${++resumeCount}`;
          add({ type: "user_message", text, clientMessageId: options?.messageId }, turnId);
          if (text === "/compact") {
            onCompact({ add });
          } else {
            agent = { ...agent, status: "idle", lastError: undefined };
            controller.turn(makeTurnEvent(turnId!, { kind: "completed" }), session);
          }
        },
        timeline: {
          refetch: async (options: { direction: string; cursor?: { seq: number } }) => {
            if (options.direction === "after" && options.cursor) {
              return makePage(entries.filter(row => row.seqEnd > options.cursor!.seq));
            }
            return makePage(entries);
          },
          subscribe: (listener: (event: Live) => void) => {
            listeners.add(listener);
            const off = () => { listeners.delete(listener); };
            return Object.assign(off, { ready: Promise.resolve() });
          },
          // Mirrors Paseo's real behavior: appending a plugin row with an existing id updates it in place.
          append: async (item: PluginTimelineRow) => {
            const copy = structuredClone(item);
            const existingIndex = timelineOrder.findIndex(row => row.kind === "plugin" && row.item.id === copy.id);
            if (existingIndex >= 0) {
              timelineOrder[existingIndex] = { kind: "plugin", item: copy };
            } else {
              timelineOrder.push({ kind: "plugin", item: copy });
            }
          },
        },
      }),
    },
  } as unknown as PaseoApi;

  const session = sessionFor(paseo, agentId);

  const makeTurnEvent = (
    turnId: string | null = "failed-1",
    outcome: TurnEvent["outcome"] = { kind: "failed", error: { message: failure } },
  ): TurnEvent => ({
    agent: {
      id: agentId,
      workspaceId: "workspace",
      provider: "codex",
      parentAgentId: null,
      cwd: "/tmp",
      title: null,
      background: false,
      metadata: {},
    },
    turnId,
    outcome,
  });

  add({ type: "user_message", text: "finish task" }, "failed-1");
  add({ type: "error", message: failure }, "failed-1");

  return {
    agentId,
    session,
    sent,
    entries,
    timelineOrder,
    add,
    makeTurnEvent,
    setController(next: Controller) { controller = next; },
    setOnCompact(fn: typeof onCompact) { onCompact = fn; },
    setFailed(turnId: string, promptText: string) {
      agent = { ...agent, status: "error", lastError: failure };
      add({ type: "user_message", text: promptText }, turnId);
      add({ type: "error", message: failure }, turnId);
    },
  };
}

async function setupController(
  t: TestContext,
  patch: Partial<RecoverySettings> = {},
  compactAbsoluteCapMs?: number,
) {
  const dir = await mkdtemp(join(tmpdir(), "paseo-issue1-test-"));
  const store = new Store(dir);
  const settings: RecoverySettings = {
    ...structuredClone(settingsSchema.parse({})),
    compactTimeoutMs: 40,
    settleWindowMs: 5,
    resumeObservationTimeoutMs: 100,
    ...patch,
  };
  const controller = new Controller(store, async () => settings, 5, compactAbsoluteCapMs);
  t.after(async () => {
    await controller.dispose();
    await rm(dir, { recursive: true, force: true });
  });
  return { store, settings, controller };
}

test("parseCompactTimeoutSeconds validates 30s-600s bounds and rejects invalid input", () => {
  assert.deepEqual(parseCompactTimeoutSeconds("30"), { ms: COMPACT_TIMEOUT_MIN_MS });
  assert.deepEqual(parseCompactTimeoutSeconds("120"), { ms: 120000 });
  assert.deepEqual(parseCompactTimeoutSeconds("600"), { ms: COMPACT_TIMEOUT_MAX_MS });
  assert.deepEqual(parseCompactTimeoutSeconds(" 300 "), { ms: 300000 });

  for (const bad of ["", "   ", "0", "29", "601", "-10", "30.5", "120s", "abc"]) {
    const result = parseCompactTimeoutSeconds(bad);
    assert.equal(result.ms, undefined, `expected ${JSON.stringify(bad)} to be rejected`);
    assert.ok(result.error && result.error.length > 0, `expected error message for ${JSON.stringify(bad)}`);
  }
});

test("updating compactTimeoutMs in settings takes effect on the next recovery", async t => {
  const { store, settings, controller } = await setupController(t, { compactTimeoutMs: 25 }, 25);
  const fixture = createPaseoTimelineFixture();
  fixture.setController(controller);

  // First recovery: compact never starts, times out quickly under 25ms.
  fixture.setOnCompact(() => {});
  controller.turn(fixture.makeTurnEvent("failed-1"), fixture.session);
  await controller.waitIdle();
  assert.equal((await store.read(fixture.agentId))?.phase, "uncertain");
  assert.deepEqual(fixture.sent.map(item => item.text), ["/compact"]);

  // Update saved setting to a longer timeout and verify next recovery waits long enough to succeed.
  settings.compactTimeoutMs = 150;
  let timer: ReturnType<typeof setTimeout> | undefined;
  t.after(() => { if (timer) clearTimeout(timer); });
  fixture.setFailed("failed-2", "second task");
  fixture.setOnCompact(({ add }) => {
    timer = setTimeout(() => {
      add({ type: "compaction", status: "completed", trigger: "manual" });
    }, 55);
  });
  controller.turn(fixture.makeTurnEvent("failed-2"), fixture.session);
  await controller.waitIdle();
  assert.equal((await store.read(fixture.agentId))?.phase, "recovered");
  assert.deepEqual(fixture.sent.map(item => item.text), ["/compact", "/compact", RESUME_PROMPT]);
});

test("in-progress compaction (loading) extends past compactTimeoutMs and recovers once completed", async t => {
  const { store, controller } = await setupController(t, { compactTimeoutMs: 40 }, 400);
  const fixture = createPaseoTimelineFixture();
  fixture.setController(controller);

  let timer: ReturnType<typeof setTimeout> | undefined;
  t.after(() => { if (timer) clearTimeout(timer); });
  fixture.setOnCompact(({ add }) => {
    add({ type: "compaction", status: "loading", trigger: "manual" });
    timer = setTimeout(() => {
      add({ type: "compaction", status: "completed", trigger: "manual" });
    }, 90);
  });

  controller.turn(fixture.makeTurnEvent("failed-1"), fixture.session);
  await controller.waitIdle();

  assert.equal((await store.read(fixture.agentId))?.phase, "recovered");
  assert.deepEqual(fixture.sent.map(item => item.text), ["/compact", RESUME_PROMPT]);
  const warnings = fixture.timelineOrder.filter(row => row.kind === "plugin" && row.item.id.startsWith("recovery-warning:"));
  assert.equal(warnings.length, 0);
});

test("auto compaction loading does not extend manual compact timeout", async t => {
  const { store, controller } = await setupController(t, { compactTimeoutMs: 40 }, 2000);
  const fixture = createPaseoTimelineFixture();
  fixture.setController(controller);

  fixture.setOnCompact(({ add }) => {
    add({ type: "compaction", status: "loading", trigger: "auto" });
  });

  const started = Date.now();
  controller.turn(fixture.makeTurnEvent("failed-1"), fixture.session);
  await controller.waitIdle();

  assert.ok(Date.now() - started < 1000, "auto compaction loading should not extend to absolute cap");
  assert.equal((await store.read(fixture.agentId))?.phase, "uncertain");
  assert.deepEqual(fixture.sent.map(item => item.text), ["/compact"]);
});

test("compaction never starting times out in uncertain, never resends /compact, and appends bottom warning", async t => {
  const { store, controller } = await setupController(t, { compactTimeoutMs: 40 }, 400);
  const fixture = createPaseoTimelineFixture();
  fixture.setController(controller);
  fixture.setOnCompact(() => {});

  controller.turn(fixture.makeTurnEvent("failed-1"), fixture.session);
  await controller.waitIdle();

  const record = await store.read(fixture.agentId);
  assert.equal(record?.phase, "uncertain");
  assert.deepEqual(fixture.sent.map(item => item.text), ["/compact"]);

  const lastRow = fixture.timelineOrder.at(-1);
  assert.equal(lastRow?.kind, "plugin");
  if (lastRow?.kind === "plugin") {
    assert.equal(lastRow.item.id, recoveryWarningTimelineId(record!.incidentId));
    assert.equal(lastRow.item.data.phase, "uncertain");
    assert.match(String(lastRow.item.data.reason), /未在限定时间内确认压缩结束/);
    assert.match(String(lastRow.item.data.reason), /续执行提示未发出/);
    assert.match(String(lastRow.item.data.reason), /规则执行状态/);
  }
});

test("in-progress compaction exceeding absolute cap stops in uncertain without resending /compact and appends bottom warning", async t => {
  const { store, controller } = await setupController(t, { compactTimeoutMs: 30 }, 85);
  const fixture = createPaseoTimelineFixture();
  fixture.setController(controller);
  fixture.setOnCompact(({ add }) => {
    add({ type: "compaction", status: "loading", trigger: "manual" });
  });

  const started = Date.now();
  controller.turn(fixture.makeTurnEvent("failed-1"), fixture.session);
  await controller.waitIdle();

  assert.ok(Date.now() - started >= 80, "should wait until absolute cap when loading is observed");
  const record = await store.read(fixture.agentId);
  assert.equal(record?.phase, "uncertain");
  assert.deepEqual(fixture.sent.map(item => item.text), ["/compact"]);

  const lastRow = fixture.timelineOrder.at(-1);
  assert.equal(lastRow?.kind, "plugin");
  if (lastRow?.kind === "plugin") {
    assert.equal(lastRow.item.id, recoveryWarningTimelineId(record!.incidentId));
    assert.equal(lastRow.item.data.phase, "uncertain");
    assert.match(String(lastRow.item.data.reason), /最长等待上限/);
    assert.match(String(lastRow.item.data.reason), /续执行提示未发出/);
    assert.match(String(lastRow.item.data.reason), /继续/);
  }
});

test("two recoveries on the same agent keep distinct per-incident status rows and place the second warning at the bottom", async t => {
  const { store, controller } = await setupController(t, { compactTimeoutMs: 35 }, 100);
  const fixture = createPaseoTimelineFixture();
  fixture.setController(controller);

  // Recovery 1 succeeds.
  fixture.setOnCompact(({ add }) => {
    add({ type: "compaction", status: "loading", trigger: "manual" });
    add({ type: "compaction", status: "completed", trigger: "manual" });
  });
  controller.turn(fixture.makeTurnEvent("failed-1"), fixture.session);
  await controller.waitIdle();

  const firstRecord = await store.read(fixture.agentId);
  assert.equal(firstRecord?.phase, "recovered");
  const firstStatusId = recoveryStatusTimelineId(firstRecord!.incidentId);
  const firstStatusIndex = fixture.timelineOrder.findIndex(row => row.kind === "plugin" && row.item.id === firstStatusId);
  assert.ok(firstStatusIndex >= 0, "first recovery status row should exist");

  // Recovery 2 fails with compact timeout.
  fixture.setFailed("failed-2", "second task after first recovery");
  const secondTurnMarkerIndex = fixture.timelineOrder.length - 1;
  fixture.setOnCompact(() => {});
  controller.turn(fixture.makeTurnEvent("failed-2"), fixture.session);
  await controller.waitIdle();

  const secondRecord = await store.read(fixture.agentId);
  assert.equal(secondRecord?.phase, "uncertain");
  assert.notEqual(secondRecord!.incidentId, firstRecord!.incidentId);

  // First recovery row was NOT overwritten or moved.
  const preservedFirst = fixture.timelineOrder[firstStatusIndex];
  assert.equal(preservedFirst?.kind, "plugin");
  if (preservedFirst?.kind === "plugin") {
    assert.equal(preservedFirst.item.id, firstStatusId);
    assert.equal(preservedFirst.item.data.phase, "recovered");
    assert.equal(preservedFirst.item.data.incidentId, firstRecord!.incidentId);
  }

  // Second recovery status and warning appear after the second failure, with the warning at the bottom.
  const secondStatusId = recoveryStatusTimelineId(secondRecord!.incidentId);
  const secondWarningId = recoveryWarningTimelineId(secondRecord!.incidentId);
  const secondStatusIndex = fixture.timelineOrder.findIndex(row => row.kind === "plugin" && row.item.id === secondStatusId);
  const secondWarningIndex = fixture.timelineOrder.findIndex(row => row.kind === "plugin" && row.item.id === secondWarningId);

  assert.ok(secondStatusIndex > secondTurnMarkerIndex, "second status row should appear after the second failure");
  assert.equal(secondWarningIndex, fixture.timelineOrder.length - 1, "second warning row should appear at the bottom");
  const warningRow = fixture.timelineOrder[secondWarningIndex];
  assert.equal(warningRow?.kind, "plugin");
  if (warningRow?.kind === "plugin") {
    assert.equal(warningRow.item.data.phase, "uncertain");
    assert.match(String(warningRow.item.data.reason), /续执行提示未发出/);
  }
});
