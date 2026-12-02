import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginHookAgent } from "@getpaseo/plugin/server";
import { Controller } from "../server/controller";
import { EventRuntime } from "../server/event-runtime";
import { Store } from "../server/store";
import { settingsSchema } from "../shared/contracts";

const agent: PluginHookAgent = { id: "a", provider: "codex", workspaceId: "w", title: "test", parentAgentId: null, cwd: "/", metadata: {}, background: false };
function latch() {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  return { waiting, release };
}

for (const stop of ["close", "archive", "cancel"]) {
  test(`${stop} stops the active hook chain and older queued events while preserving delivered steps`, async t => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-hook-cancel-"));
    const hook = (event: string, ...notes: string[]) => ({ id: event, event, enabled: true, providers: ["*"],
      actions: notes.map(text => ({ type: "note", text })) });
    const config = settingsSchema.parse({ rules: [], hookRules: [
      hook("canceled", "first", "second"), hook("closed", "closed"), hook("archived", "archived"),
    ] });
    const settings = async () => config;
    const controller = new Controller(new Store(dir), settings);
    const runtime = new EventRuntime(join(dir, "events"), controller.hooks, controller, settings);
    const entered = latch(), ack = latch();
    const notes: string[] = [];
    runtime.connect({ agents: { ref: () => ({ timeline: { append: async (row: { kind: string; data: { text?: string } }) => {
      if (row.kind !== "hook-note" || typeof row.data.text !== "string") return;
      notes.push(row.data.text);
      if (notes.length === 1) { entered.release(); await ack.waiting; }
    } } }) } } as unknown as PaseoApi);
    t.after(async () => {
      ack.release();
      await Promise.all([runtime.stop(), controller.dispose()]);
      await rm(dir, { recursive: true, force: true });
    });
    const ended = (turnId: string) => runtime.ended({ agent, turnId, outcome: { kind: "canceled", reason: "test" } });
    const active = ended("one");
    await entered.waiting;
    assert.equal((await controller.inspect(agent.id)).hookActive, true);
    const queued = ended("two");
    const stopping = stop === "cancel" ? controller.cancel(agent.id) : runtime.closed(agent, stop === "archive" ? "2026-11-26" : undefined);
    ack.release();
    await Promise.all([active, queued, stopping]);
    const terminal = stop === "close" ? ["closed"] : stop === "archive" ? ["archived"] : [];
    assert.deepEqual(notes, ["first", ...terminal]);
    const row = (await controller.hooks.history(agent.id)).find(r => r.turnId === "one")!;
    assert.equal(row.state, "canceled");
    assert.equal(row.steps[0].state, "备注已写入");
    assert.equal(row.steps[1].state, "未提交");
    assert.equal((await controller.inspect(agent.id)).hookActive, undefined);
    runtime.opened(agent.id);
    await ended("three");
    assert.deepEqual(notes, ["first", ...terminal, "first", "second"]);
  });
}
