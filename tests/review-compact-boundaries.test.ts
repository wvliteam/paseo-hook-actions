import assert from "node:assert/strict";
import { test } from "node:test";
import { Controller } from "../server/controller";
import { executeCompact, Inbox } from "../server/recovery";
import type { Session } from "../server/types";
import { settingsSchema } from "../shared/contracts";

function gate<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function compactFixture() {
  const settings = { ...settingsSchema.parse({}), compactTimeoutMs: 10, settleWindowMs: 2 };
  const inbox = new Inbox({ epoch: "one", baselineSeq: 0, failedTurnId: null, compactMessageId: "compact",
    resumeMessageId: "", resumeSentAt: null, resumeTurnId: null, resumeUserSeq: null }, { actions: [{ type: "command", command: "compact" }] });
  inbox.armed = true;
  const idle = { pendingPermissions: [], activeTurn: null, status: "idle" } as unknown as Awaited<ReturnType<Session["snapshot"]>>;
  return { settings, inbox, idle };
}

test("an ACK received after the compact absolute deadline cannot advance the journal", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const { settings, inbox, idle } = compactFixture();
  const sending = gate();
  const ack = gate();
  let accepted = false, released = 0;
  const session = { commands: async () => true, send: () => { sending.resolve(); return ack.promise; } } as unknown as Session;
  const completed = assert.rejects(executeCompact(session, "compact", settings, new AbortController().signal, inbox, 1,
    async () => idle, { absoluteCapMs: 40, prepare: async () => {}, submitting: () => () => { released++; },
      accepted: async () => { accepted = true; } }), /未在限定时间/);
  await sending.promise;
  t.mock.timers.tick(41);
  await completed;
  ack.resolve();
  await Promise.resolve();
  assert.equal(accepted, false);
  assert.equal(released, 1);
});

test("completion before the hard deadline does not bypass a stalled final timeline fence", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const { settings, inbox, idle } = compactFixture();
  const checking = gate();
  const lastFence = gate<typeof idle>();
  const session = { commands: async () => true, send: async () => {
    inbox.item({ type: "compaction", status: "completed", trigger: "manual" }, 1);
    t.mock.timers.tick(2);
  } } as unknown as Session;
  let checks = 0;
  const completed = assert.rejects(executeCompact(session, "compact", settings, new AbortController().signal, inbox, 1,
    async () => {
      if (++checks !== 4) return idle;
      checking.resolve();
      return lastFence.promise;
    }, { absoluteCapMs: 40, prepare: async () => {} }), /未在限定时间/);
  await checking.promise;
  t.mock.timers.tick(39);
  await completed;
  lastFence.resolve(idle);
});

test("compact capacity releases once and wakes subscribed threshold waiters", async () => {
  const settings = settingsSchema.parse({});
  const controller = new Controller({ directory: "." } as Controller["store"], async () => settings);
  let wakes = 0;
  const stop = controller.onCompactCapacityReleased(() => { wakes++; });
  const slot = controller.reserveThresholdCompact(1);
  assert.ok(slot);
  assert.equal(controller.reserveThresholdCompact(1), undefined);
  slot(); slot();
  assert.equal(wakes, 1);
  const next = controller.reserveThresholdCompact(1);
  assert.ok(next);
  stop();
  next();
  assert.equal(wakes, 1);
  await controller.dispose();
  assert.equal(controller.reserveThresholdCompact(1), undefined);
});
