import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { Execution } from "../shared/hook-actions";
import { metadataNoteDelivered, stopOnClose } from "./smoke-helpers";

const run = (id: string, turnId: string, deliveryId: string, source: Execution["source"] = "user"): Execution => ({
  id, turnId, ruleId: "read-custom-state", event: "completed", source, configHash: "fixture",
  state: "confirmed", reason: "done", startedAt: 0, updatedAt: 0,
  steps: [{ stepId: "note", type: "note", state: "done", submission: "accepted", deliveryId }],
});
const note = (id: string) => ({ item: { type: "plugin", kind: "hook-note", id, data: { text: "ready-for-review" } } });

test("daemon smoke requires the second user turn's own note, exactly once", () => {
  const first = run("old", "turn-1", "note-1", "unknown");
  const second = run("new", "turn-2", "note-2");
  assert.equal(metadataNoteDelivered([first], [note("note-1")], first), false);
  assert.equal(metadataNoteDelivered([first, second], [note("note-1")], first), false);
  assert.equal(metadataNoteDelivered([first, { ...second, source: "unknown" }], [note("note-1"), note("note-2")], first), false);
  assert.equal(metadataNoteDelivered([first, { ...second, turnId: "turn-1" }], [note("note-1"), note("note-2")], first), false);
  assert.equal(metadataNoteDelivered([first, second], [note("note-1"), note("note-2")], first), true);
  assert.equal(metadataNoteDelivered([first, second], [note("note-1"), note("note-2"), note("note-2")], first), false);
});

class FakeChild extends EventEmitter {
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  signals: NodeJS.Signals[] = [];
  kill(signal: NodeJS.Signals) { this.signals.push(signal); return true; }
}

test("smoke cleanup does not signal a child whose streams already closed", async () => {
  const child = new FakeChild();
  const stop = stopOnClose(child);
  child.exitCode = 0; child.emit("exit"); child.emit("close");
  await stop(1);
  assert.deepEqual(child.signals, []);
});
test("smoke cleanup waits for close after a graceful exit", async () => {
  const child = new FakeChild();
  const stop = stopOnClose(child);
  let finished = false;
  const stopping = stop(20).then(() => { finished = true; });
  child.exitCode = 0; child.emit("exit");
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.equal(finished, false);
  child.emit("close");
  await stopping;
  assert.deepEqual(child.signals, ["SIGTERM"]);
});
test("smoke cleanup escalates and still waits for streams to close", async () => {
  const child = new FakeChild();
  const stop = stopOnClose(child);
  let forced!: () => void;
  const signaled = new Promise<void>(resolve => { forced = resolve; });
  const kill = child.kill.bind(child);
  child.kill = signal => { const ok = kill(signal); if (signal === "SIGKILL") forced(); return ok; };
  const stopping = stop(5);
  await signaled;
  assert.deepEqual(child.signals, ["SIGTERM", "SIGKILL"]);
  let finished = false;
  void stopping.then(() => { finished = true; });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(finished, false);
  child.signalCode = "SIGKILL"; child.emit("close");
  await stopping;
});
test("smoke cleanup reports an unconfirmed shutdown instead of allowing directory removal", async () => {
  const child = new FakeChild();
  const stop = stopOnClose(child);
  await assert.rejects(stop(1), /未确认退出/);
});
