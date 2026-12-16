import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import fs, { mkdtemp, rm } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaseoAgent } from "@getpaseo/client";
import { failureCategory } from "../client/history-diagnostics";
import { HistoryReader } from "../server/history-reader";
import { Controller } from "../server/controller";
import { hookExecutionStatusForRecord } from "../server/paseo-session";
import { classifyExecutionRecord } from "../shared/execution-classification";
import { hash, Store, writeAtomic } from "../server/store";
import type { Entry, Live, Page, Session, TurnEvent } from "../server/types";
import { settingsSchema } from "../shared/contracts";

async function setup(t: TestContext, onSettingsRead?: () => void) {
  const dir = await mkdtemp(join(tmpdir(), "hook-prompt-"));
  const config = settingsSchema.parse({ rules: [], hookRules: [{ event: "completed", enabled: true, id: "next", providers: ["*"], workspaceIds: ["w"], actions: [{ type: "prompt", prompt: "next" }] }] });
  config.resumeObservationTimeoutMs = 2000;
  const store = new Store(dir);
  const start = () => new Controller(store, async () => { onSettingsRead?.(); return config; }, 2);
  let controller = start();
  const agent = { id: "a", workspaceId: "w", title: null, cwd: "/", metadata: {}, provider: "codex", parentAgentId: null, background: false };
  const snapshot = { ...agent, activeTurn: null, pendingPermissions: [], status: "idle" } as unknown as PaseoAgent;
  const entries: Entry[] = [], sent: string[] = [];
  const listeners = new Set<(event: Live) => void>();
  const page = () => ({ epoch: "e", window: { maxSeq: entries.length }, entries: [...entries] }) as Page;
  const session: Session = { id: agent.id, page: async () => page(), after: async () => page(), commands: async () => true,
    snapshot: async () => snapshot, appendNote: async () => {}, publish: async () => {},
    send: async (_text, id) => { sent.push(id); throw new Error("lost acknowledgement"); },
    observe: fn => { listeners.add(fn); return { ready: Promise.resolve(), close: () => { listeners.delete(fn); } }; } };
  const input = (id: string, turn: string) => entries.push({ seqStart: entries.length + 1, seqEnd: entries.length + 1, turnId: turn, item: { type: "user_message", clientMessageId: id, text: "go" } } as Entry);
  const turn = (turnId: string, kind: "completed" | "canceled" | "failed" = "completed") => controller.hooks.turn({
    agent, turnId, outcome: kind === "failed" ? { kind, error: { message: "failed" } } : { kind, reason: "user" },
  } as TurnEvent, session, session.appendNote);
  const user = async (id: string) => { input(await controller.hooks.userInput(agent.id), id); await turn(id); };
  const reload = async (api = {} as Parameters<Controller["connect"]>[0]) => {
    await controller.dispose(); controller = start(); await controller.connect(api, () => session);
  };
  t.after(async () => { await controller.dispose(); await rm(dir, { recursive: true, force: true }); });
  return { dir, config, get controller() { return controller; }, snapshot, sent, listeners, session, input, user, turn, reload };
}

test("a notification blocked by its hourly limit in a model chain has no action duration", async t => {
  const f = await setup(t);
  f.config.hookRules[0].actions.unshift({ type: "notify", target: "ops", text: "ready", maxPerHour: 1 });
  f.config.targets = [{ id: "ops", kind: "webhook", url: "https://notice.example.com/hooks" }];
  t.mock.method(globalThis, "fetch", async () => { assert.fail("quota-blocked notification must not send"); });
  assert.equal(await f.controller.hooks.reserveNotification("a", "next", 1), true);
  await f.user("source");
  const [record] = await f.controller.hooks.history("a");
  assert.match(record.reason, /每小时上限/);
  assert.equal(record.state, "skipped");
  assert.ok(record.steps.every(step => step.durationMs === undefined && step.failed === undefined));
  assert.deepEqual(f.sent, []);
});

test("lost prompt acknowledgement expires without replay; release needs matching evidence and the selected execution", async t => {
  const f = await setup(t);
  f.config.resumeObservationTimeoutMs = 15;
  await f.user("source");
  const until = Date.now() + 2000;
  while ((await f.controller.hooks.history("a"))[0]?.state === "pending" && Date.now() < until) await new Promise(r => setTimeout(r, 10));
  assert.equal((await f.controller.hooks.history("a"))[0].state, "uncertain");
  await f.reload();
  const status = await f.controller.inspect("a", f.session);
  assert.equal(status.phase, "uncertain");
  await assert.rejects(() => f.controller.releaseWorkflow(f.session, status.incidentId), /核对|证据/);
  await assert.rejects(() => f.controller.releaseWorkflow(f.session, "stale"));
  await f.user("later");
  assert.equal(f.sent.length, 1);
  await f.controller.releaseWorkflow(f.session, status.incidentId);
  assert.equal((await f.controller.hooks.history("a")).find(r => r.id === status.incidentId)?.state, "settled");
  await f.user("fresh");
  assert.equal(f.sent.length, 2);
});

test("a correlated live terminal settles a prompt with a lost SDK reply and no lifecycle callback", async t => {
  const f = await setup(t);
  await f.user("source");
  f.input(f.sent[0], "owned");
  const emit = (id: string) => { for (const listener of f.listeners) listener({ agentId: "a", event: { type: "turn_completed", provider: "codex", turnId: id } } as Live); };
  emit("stranger");
  assert.notEqual((await f.controller.hooks.history("a"))[0].state, "confirmed");
  emit("owned");
  const until = Date.now() + 2000;
  while ((await f.controller.hooks.history("a"))[0]?.state !== "confirmed" && Date.now() < until) await new Promise(r => setTimeout(r, 10));
  const result = (await f.controller.hooks.history("a"))[0];
  assert.equal(result.state, "confirmed");
  assert.equal(result.prompt?.observedTurnId, "owned");
  assert.equal(result.steps[0].submission, "accepted");
  assert.equal(result.steps[0].observation?.outcome, "completed");
  assert.equal(hookExecutionStatusForRecord(result).state, "confirmed");
  assert.equal(f.sent.length, 1);
  assert.equal(f.listeners.size, 0);
});

test("accepted-only prompts with only an SDK ACK retain their acceptance display", async t => {
  const f = await setup(t);
  f.config.hookRules[0].actions = [{ type: "prompt", prompt: "next", completion: "accepted" }];
  f.session.send = async (_text, id) => { f.sent.push(id); };
  await f.user("source");
  const [row] = await f.controller.hooks.history("a");
  assert.equal(row.steps[0].submission, "accepted");
  assert.equal(row.steps[0].observation?.outcome, undefined);
  assert.equal(hookExecutionStatusForRecord(row).state, "settled");
  assert.equal(classifyExecutionRecord(row).label, "SDK 已接收");
});

for (const outcome of ["completed", "failed", "canceled"] as const) {
  test(`accepted-only prompts report a correlated ${outcome} terminal even without the SDK ACK`, async t => {
    const f = await setup(t);
    f.config.hookRules[0].actions = [{ type: "prompt", prompt: "next", completion: "accepted" }];
    await f.user("source");
    assert.equal((await f.controller.hooks.history("a"))[0].steps[0].submission, "unknown");
    f.input(f.sent[0], "owned");
    await f.turn("owned", outcome);
    const [row] = await f.controller.hooks.history("a");
    const state = outcome === "completed" ? "confirmed" : outcome;
    assert.equal(row.state, state);
    assert.equal(row.steps[0].submission, "accepted");
    assert.equal(row.steps[0].observation?.outcome, outcome);
    assert.equal(hookExecutionStatusForRecord(row).state, state);
    assert.equal(classifyExecutionRecord(row).label, outcome === "completed" ? "已完成" : outcome === "failed" ? "失败" : "已取消");
  });
}

test("prompt duration uses the first terminal observation when the input is correlated after reload", async t => {
  const f = await setup(t);
  await f.user("source");
  await f.turn("owned");
  const read = async () => (await f.controller.hooks.history("a")).find(row => row.turnId === "source")!;
  const pending = await read();
  assert.equal(pending.state, "pending");
  const submittedAt = pending.prompt?.submittedAt;
  const observedAt = pending.prompt?.outcomes?.find(outcome => outcome.turnId === "owned")?.observedAt;
  assert.ok(submittedAt !== undefined && observedAt !== undefined);

  await f.reload();
  f.input(f.sent[0], "owned");
  await f.turn("owned");
  const settled = await read();
  assert.equal(settled.state, "confirmed");
  assert.equal(settled.steps[0].durationMs, observedAt - submittedAt);
});

test("restart and manual cancel preserve prompt ownership, and a late correlated lifecycle still settles it", async t => {
  const f = await setup(t);
  await f.user("source");
  f.input(f.sent[0], "owned");
  await f.reload();
  await f.controller.cancel("a", f.session);
  const status = await f.controller.inspect("a", f.session);
  assert.equal(status.phase, "uncertain");
  assert.ok(Number.isInteger((await f.controller.hooks.history("a"))[0].steps[0].durationMs));
  f.snapshot.activeTurn = { turnId: "owned", startedAt: null };
  await assert.rejects(() => f.controller.releaseWorkflow(f.session, status.incidentId));
  await f.turn("owned", "canceled");
  const [canceled] = await f.controller.hooks.history("a");
  assert.equal(canceled.state, "canceled");
  assert.equal(canceled.steps[0].failed, undefined);
  assert.equal(f.sent.length, 1);
});

test("a failed correlated prompt marks the failed step and leaves its successor unstarted", async t => {
  const f = await setup(t);
  f.config.hookRules[0].actions.push({ type: "continue", prompt: "never sent" });
  await f.user("source");
  f.input(f.sent[0], "owned");
  await f.turn("owned", "failed");
  const [row] = await f.controller.hooks.history("a");
  assert.equal(row.state, "failed");
  assert.deepEqual(row.steps.map(step => step.failed), [true, undefined]);
  assert.equal(f.sent.length, 1);
});

test("on restart a pre-upgrade pending journal is matched to its daemon agent without a deadline or raw agent ID", async t => {
  const f = await setup(t);
  await f.user("source");
  const [row] = await f.controller.hooks.history("a");
  await f.controller.dispose();
  const directory = join(f.dir, "hooks", hash("a"));
  delete row.prompt;
  row.startedAt = Date.now() - 3600000;
  await writeAtomic(join(directory, "runs", hash(row.id) + ".json"), row);
  await writeAtomic(join(directory, "model.json"), { pending: row.id, attempts: [{ at: row.startedAt, rule: "next" }] });
  await f.reload({ agents: { list: async () => ({ entries: [{ agent: f.snapshot }], pageInfo: {} }) } } as unknown as Parameters<Controller["connect"]>[0]);
  assert.equal((await f.controller.hooks.history("a"))[0].state, "uncertain");
  f.input(f.sent[0], "owned");
  await f.turn("owned");
  const [settled] = await f.controller.hooks.history("a");
  assert.equal(settled.state, "confirmed");
  assert.equal(settled.steps[0].durationMs, undefined);
  assert.equal(f.sent.length, 1);
});

test("an accepted prompt without a terminal callback keeps its acceptance evidence after an explicit release", async t => {
  const f = await setup(t);
  f.session.send = async (_text, id) => { f.sent.push(id); f.input(id, "owned"); };
  await f.user("source");
  const status = await f.controller.cancel("a", f.session);
  assert.equal(status.phase, "uncertain");
  await f.controller.releaseWorkflow(f.session, status.incidentId);
  const [row] = await f.controller.hooks.history("a");
  assert.equal(row.state, "settled");
  assert.equal(row.steps[0].submission, "accepted");
  assert.equal(f.sent.length, 1);
});

test("success chain waits for its own terminal turn, accepts its final prompt and consumes both automatic outcomes", async t => {
  const f = await setup(t);
  f.config.hookRules[0].actions = [
    { stepId: "one", type: "prompt", prompt: "first", completion: "turn_finished" },
    { stepId: "two", type: "note", text: "after first" },
    { stepId: "three", type: "continue", prompt: "last", completion: "accepted" },
  ];
  const notes: string[] = [];
  f.session.appendNote = async (_id, text) => { notes.push(text); };
  let sdkDelayMs = 0;
  f.session.send = async (_text, id) => {
    f.sent.push(id); f.input(id, "auto-" + f.sent.length);
    if (f.sent.length === 2) {
      const sentAt = Date.now();
      await new Promise(resolve => setTimeout(resolve, 10));
      sdkDelayMs = Date.now() - sentAt;
    }
  };
  await f.user("source");
  assert.equal(f.sent.length, 1);
  const [pending] = await f.controller.hooks.history("a");
  assert.deepEqual(pending.steps.map(step => step.durationMs), [undefined, undefined, undefined]);
  const waitingAt = Date.now();
  await f.turn("unrelated");
  assert.equal(f.sent.length, 1);
  assert.deepEqual(notes, []);
  await new Promise(resolve => setTimeout(resolve, 10));
  const terminalAt = Date.now();
  await f.turn("auto-1");
  assert.deepEqual(notes, ["after first"]);
  assert.equal(f.sent.length, 2);
  const accepted = (await f.controller.hooks.history("a")).find(r => r.turnId === "source")?.steps[2].durationMs;
  assert.ok(accepted !== undefined && accepted >= sdkDelayMs);
  assert.equal(await f.turn("auto-1"), true);
  assert.equal(await f.turn("auto-2"), true);
  const row = (await f.controller.hooks.history("a")).find(r => r.turnId === "source")!;
  assert.equal(row.state, "confirmed");
  assert.equal(row.steps[0].state, "自动轮次已完成");
  assert.ok(row.steps[0].durationMs !== undefined && row.steps[0].durationMs >= terminalAt - waitingAt);
  assert.ok(Number.isInteger(row.steps[1].durationMs));
  assert.equal(row.steps[2].durationMs, accepted);
  assert.equal(row.steps[2].state, "SDK 已接收，未等待轮次结束");
  assert.equal(row.steps[2].submission, "accepted");
  assert.equal(await f.controller.hooks.prompts.pending("a"), undefined);
  assert.equal(f.sent.length, 2);
});

for (const cause of ["budget", "edit", "cancel", "reload", "foreign-input"] as const) {
  test(`success chain suppresses its remaining message after ${cause}`, async t => {
    const f = await setup(t);
    const actions = [
      { stepId: "one", type: "prompt" as const, prompt: "first" },
      { stepId: "two", type: "prompt" as const, prompt: "second" },
    ];
    f.config.actionLists = [{ id: "shared", revision: 1, name: "shared", actions }];
    Object.assign(f.config.hookRules[0], { actionListId: "shared", actions: [] });
    if (cause === "budget") f.config.maxHookTurnsPerHour = 1;
    f.session.send = async (_text, id) => { f.sent.push(id); f.input(id, "auto-1"); };
    await f.user("source");
    assert.equal(f.sent.length, 1);
    if (cause === "edit") f.config.actionLists[0].revision++;
    if (cause === "reload") await f.reload();
    if (cause === "cancel") await f.controller.cancel("a", f.session);
    if (cause === "foreign-input") f.input("external", "external-turn");
    await f.turn("auto-1");
    await f.turn("auto-1");
    const row = (await f.controller.hooks.history("a")).find(r => r.turnId === "source")!;
    assert.equal(f.sent.length, 1);
    assert.equal(row.steps[0].state, "自动轮次已完成");
    assert.equal(row.steps[1].submission, undefined);
    assert.equal(row.state === "skipped" || row.state === "settled", true);
    assert.equal(await f.controller.hooks.prompts.pending("a"), undefined);
  });
}

test("a completed user turn may compact before sending one model prompt", async t => {
  const f = await setup(t);
  f.config.hookRules[0].actions = [{ type: "compact" }, { type: "prompt", prompt: "resume", completion: "accepted" }];
  f.config.settleWindowMs = 1;
  const commands: string[] = [];
  f.session.send = async (text, id) => {
    commands.push(text);
    if (text === "/compact") {
      f.input(id, "out-of-band");
      for (const listener of f.listeners) listener({ agentId: "a", epoch: "e", seq: 3, event: {
        type: "timeline", provider: "codex", item: { type: "compaction", status: "completed", trigger: "manual" },
      } } as Live);
    }
  };
  await f.user("source");
  const deadline = Date.now() + 3000;
  let [row] = await f.controller.hooks.history("a");
  while (row.state === "pending" && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 3));
    [row] = await f.controller.hooks.history("a");
  }
  assert.deepEqual(commands, ["/compact", "resume"], row.reason);
  assert.equal(row.state, "confirmed");
  assert.deepEqual(row.steps.map(step => step.submission), ["accepted", "accepted"]);
  assert.ok(row.steps.every(step => Number.isInteger(step.durationMs) && step.durationMs! >= 0));
});

test("a compact action with no command records no submission duration", async t => {
  const f = await setup(t);
  f.config.hookRules[0].actions = [{ type: "compact" }];
  f.session.commands = async () => false;
  await f.user("source");
  const deadline = Date.now() + 3000;
  let [row] = await f.controller.hooks.history("a");
  while (row.state === "pending" && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 3));
    [row] = await f.controller.hooks.history("a");
  }
  assert.match(row.reason, /未提供 compact 命令/);
  assert.equal(row.steps[0].durationMs, undefined);
  assert.equal(row.steps[0].failed, undefined);
  assert.deepEqual(f.sent, []);
});

for (const enabled of [true, false]) test(`accepted followup failures after a reload remain automatic with plugin enabled=${enabled}`, async t => {
  const f = await setup(t);
  f.config.hookRules[0].actions = [{ type: "prompt", prompt: "next", completion: "accepted" }];
  f.session.send = async (_text, id) => { f.sent.push(id); f.input(id, "automatic"); };
  await f.user("source");
  f.config.hookRules = [];
  f.config.enabled = enabled;
  await f.reload();
  assert.equal(await f.turn("automatic", "failed"), true);
  const [row] = await f.controller.hooks.history("a");
  assert.equal(row.state, "confirmed");
  assert.equal(row.steps[0].state, "SDK 已接收，未等待轮次结束");
  assert.equal(f.sent.length, 1);
});

test("the originating hook returns during compact observation and cancellation stops the next prompt", { timeout: 3000 }, async t => {
  const f = await setup(t);
  f.config.hookRules[0].actions = [{ type: "compact" }, { type: "prompt", prompt: "never" }];
  let submitted!: () => void;
  const started = new Promise<void>(resolve => { submitted = resolve; });
  f.session.send = async (text, id) => { f.sent.push(text); f.input(id, "compact"); submitted(); };
  await f.user("source");
  await started;
  await f.controller.cancel("a", f.session);
  const until = Date.now() + 1500;
  let [row] = await f.controller.hooks.history("a");
  while (row.state === "pending" && Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, 3));
    [row] = await f.controller.hooks.history("a");
  }
  assert.equal(row.state, "uncertain");
  assert.equal(row.steps[1].submission, undefined);
  assert.deepEqual(f.sent, ["/compact"]);
});

test("a rejected notification before continue appears in failed history with its measured duration", async t => {
  const f = await setup(t);
  f.config.targets = [{ id: "ops", kind: "webhook", url: "https://example.invalid/hook" }];
  f.config.hookRules[0].actions = [
    { type: "notify", target: "ops", text: "ready" },
    { type: "continue", prompt: "next" },
  ];
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 500 }));
  await f.user("source");
  const [row] = await f.controller.hooks.history("a");
  assert.equal(row.state, "failed");
  assert.match(row.reason, /HTTP 500/);
  const [notify, next] = row.steps;
  assert.equal(notify.failed, true);
  assert.equal(notify.state, row.reason);
  assert.ok(Number.isInteger(notify.durationMs) && notify.durationMs! >= 0);
  assert.equal(next.state, "未提交");
  assert.equal(next.durationMs, undefined);
  assert.deepEqual(f.sent, []);
  const reader = new HistoryReader(new Store(f.dir), new AbortController().signal, new Set());
  const page = await reader.page("a", { limit: 10, filter: { state: "failed" } });
  assert.deepEqual(page.records.map(record => record.id), [row.id]);
  assert.equal(failureCategory(page.records[0]), "notification");
});

for (const mode of ["ack", "lost-ack", "accepted-only"] as const) {
  test(`post-send journal failure retains the prompt reservation, evidence and budget: ${mode}`, async t => {
    const f = await setup(t);
    f.config.maxHookTurnsPerHour = 1;
    if (mode === "accepted-only") f.config.hookRules[0].actions = [{ type: "prompt", prompt: "next", completion: "accepted" }];
    f.session.send = async (_text, id) => {
      f.sent.push(id);
      if (mode === "lost-ack") throw new Error("ack lost");
    };
    const rename = fs.rename;
    let injected = false;
    try {
      fs.rename = async (from, to) => {
        if (f.sent.length && !injected && String(to).startsWith(join(f.dir, "hooks", hash("a"), "runs") + "/")) {
          injected = true;
          throw new Error("temporary journal failure");
        }
        return rename(from, to);
      };
      syncBuiltinESMExports();
      await f.user("source");
    } finally {
      fs.rename = rename;
      syncBuiltinESMExports();
    }
    assert.ok(injected);
    await f.reload();
    const tracker = f.controller.hooks.prompts;
    const row = await tracker.pending("a");
    assert.ok(row && (row.state === "pending" || row.state === "uncertain"));
    assert.ok(row.steps[0].submission === "unknown" || row.steps[0].submission === "accepted");
    assert.equal(row.steps[0].deliveryId, f.sent[0]);
    assert.deepEqual((await tracker.model("a")).attempts.map(a => a.execution), [row.id]);
    await assert.rejects(f.controller.store.claimWorkflow("a", "compact"), /提示结果待确认/);
    await f.turn("source");
    f.input(f.sent[0], "owned");
    assert.equal(await f.turn("owned"), true);
    await f.user("later");
    assert.equal((await tracker.model("a")).attempts.length, 1);
    assert.equal(f.sent.length, 1);
  });
}

for (const { kind, failures, only } of [
  { kind: "compact", failures: 1, only: false },
  { kind: "compact", failures: 2, only: false },
  { kind: "compact", failures: 1, only: true },
  { kind: "webhook", failures: 1, only: false },
  { kind: "webhook", failures: 2, only: false },
] as const) {
  test(`success ${kind}${only ? " as final step" : ""} retains submission when its result write fails ${failures} time(s)`, async t => {
    const f = await setup(t);
    f.config.settleWindowMs = 1;
    f.config.hookRules[0].actions = [
      kind === "compact" ? { type: "compact" } : { type: "notify", text: "fixture", target: "ops" },
      ...(!only ? [{ type: "prompt", prompt: "must not send", completion: "accepted" } as const] : []),
    ];
    f.config.targets = [{ kind: "webhook", id: "ops", url: "https://example.invalid" }];
    let effects = 0;
    let writes = 0;
    const modelMessages: string[] = [];
    const priorStates: unknown[] = [];
    if (kind === "webhook") t.mock.method(globalThis, "fetch", async () => {
      effects++;
      return new Response(null, { status: 204 });
    });
    f.session.send = async (text, id) => {
      if (text !== "/compact") { modelMessages.push(id); return; }
      assert.equal(kind, "compact");
      effects++;
      f.input(id, "out-of-band");
      for (const listener of f.listeners) listener({ agentId: "a", epoch: "e", seq: 3, event: {
        type: "timeline", provider: "codex", item: { type: "compaction", status: "completed", trigger: "manual" },
      } } as Live);
    };
    const rename = fs.rename;
    try {
      fs.rename = async (from, to) => {
        if (effects && writes < failures && String(to).startsWith(join(f.dir, "hooks", hash("a"), "runs") + "/")) {
          writes++;
          priorStates.push(JSON.parse(await fs.readFile(to, "utf8")).steps[0].submission);
          throw new Error("fixture write failure after the effect");
        }
        return rename(from, to);
      };
      syncBuiltinESMExports();
      await f.user("source");
      const deadline = Date.now() + 3000;
      while (f.controller.hooks.hasAgentWork("a") && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      assert.equal(f.controller.hooks.hasAgentWork("a"), false);
    } finally {
      fs.rename = rename;
      syncBuiltinESMExports();
    }
    const [row] = await f.controller.hooks.history("a");
    assert.equal(writes, failures);
    assert.deepEqual(priorStates, Array(failures).fill("unknown"));
    assert.equal(row.steps[0].submission, failures === 1 ? "accepted" : "unknown");
    assert.equal(row.state, failures === 1 ? only ? "confirmed" : "settled" : "pending");
    assert.equal(row.steps[1]?.submission, undefined);
    await f.reload();
    await f.turn("source");
    assert.equal(effects, 1);
    assert.deepEqual(modelMessages, []);
    assert.equal(await f.controller.hooks.prompts.pending("a"), undefined);
    assert.deepEqual((await f.controller.hooks.prompts.model("a")).attempts, []);
  });
}

for (const change of ["external-input", "active-turn", "permissions", "model"] as const) {
  test(`the last settings read cannot open a success send window for ${change}`, async t => {
    let reads = 0;
    let intervene: (() => void) | undefined;
    const f = await setup(t, () => { reads++; intervene?.(); });
    // Locate the last read before SDK invocation without prescribing guard internals.
    let lastRead = 0;
    f.session.send = async (_text, id) => { lastRead = reads; f.sent.push(id); f.input(id, "auto-first"); };
    await f.user("first");
    await f.turn("auto-first");
    assert.ok(lastRead > 0);
    reads = 0;
    let intervened = false;
    intervene = () => {
      if (reads !== lastRead) return;
      intervened = true;
      if (change === "external-input") f.input("other", "external");
      if (change === "active-turn") f.snapshot.activeTurn = { turnId: "other", startedAt: null };
      if (change === "permissions") Object.assign(f.snapshot, { pendingPermissions: [{ id: "permission" }] });
      if (change === "model") Object.assign(f.snapshot, { model: "changed" });
    };
    await f.user("second");
    assert.ok(intervened);
    assert.equal(f.sent.length, 1);
    const model = await f.controller.hooks.prompts.model("a");
    assert.equal(model.pending, null);
    assert.equal(model.attempts.length, 1);
  });
}

for (const kind of ["completed", "failed"] as const) {
  test(`a terminal ahead of the projected prompt input cannot escape to ordinary feedback: ${kind}`, async t => {
    const f = await setup(t);
    await f.user("source");
    const notes: string[] = [];
    f.session.appendNote = async (_id, text) => { notes.push(text); };
    f.config.hookRules[0].actions = [{ type: "note", text: "ordinary" }];
    await f.reload();
    assert.equal(await f.turn("late", kind), true);
    assert.deepEqual(notes, []);
    const tracker = f.controller.hooks.prompts;
    assert.equal((await tracker.pending("a"))?.prompt?.outcomes?.[0]?.turnId, "late");
    await assert.rejects(fs.access(tracker.terminalPath("a", "late")), { code: "ENOENT" });
    f.input("ordinary-client", "ordinary");
    assert.equal(await f.turn("ordinary"), false);
    assert.deepEqual(notes, ["ordinary"]);
    f.input(f.sent[0], "late");
    await f.controller.inspect("a", f.session);
    assert.equal(await tracker.pending("a"), undefined);
    assert.equal(await f.turn("late", kind), true);
    assert.deepEqual(notes, ["ordinary"]);
    const source = (await f.controller.hooks.history("a")).find(row => row.turnId === "source");
    assert.equal(source?.state, kind === "completed" ? "confirmed" : "failed");
    assert.equal(f.sent.length, 1);
  });
}

for (const owner of ["recovery", "accepted"] as const) {
  test(`${owner} ownership survives missing projection, disabled rules, receipt expiry and marker compaction`, async t => {
    const f = await setup(t);
    if (owner === "accepted") {
      f.config.hookRules[0].actions = [{ type: "prompt", prompt: "next", completion: "accepted" }];
      f.session.send = async (_text, id) => { f.sent.push(id); };
      await f.user("source");
    } else {
      await f.controller.store.rememberRecoveryMessage("a", "resume-1");
    }
    const id = f.sent[0] ?? "resume-1";
    f.config.hookRules[0].actions = [{ type: "note", text: "ordinary" }];
    const notes: string[] = [];
    f.session.appendNote = async (_id, text) => { notes.push(text); };
    await f.reload();
    assert.equal(await f.turn("autonomous"), true);
    assert.deepEqual(notes, []);
    f.input(id, "autonomous");
    f.config.enabled = false;
    assert.equal(await f.turn("autonomous"), true);
    const hooks = f.controller.hooks;
    await fs.access(hooks.prompts.terminalPath("a", "autonomous"));
    await hooks.pruneHistory("a", { now: Date.now() + 100 * 86400000, maxRecords: 0 });
    await assert.rejects(fs.access(join(hooks.prompts.dir("a"), "messages", hash(id) + ".json")), { code: "ENOENT" });
    await assert.rejects(fs.access(hooks.prompts.terminalPath("a", "autonomous")), { code: "ENOENT" });
    f.config.enabled = true;
    await f.reload();
    assert.equal(await f.turn("autonomous"), true);
    assert.equal(await f.turn("autonomous", "failed"), true);
    assert.deepEqual(notes, []);
    f.input("unrelated-message", "ordinary");
    assert.equal(await f.turn("ordinary"), false);
    assert.deepEqual(notes, ["ordinary"]);
  });
}

test("an old automatic receipt does not lose an ordinary terminal while input projection catches up", async t => {
  const f = await setup(t);
  await f.controller.store.rememberRecoveryMessage("a", "earlier-recovery");
  const notes: string[] = [];
  f.session.appendNote = async (_id, text) => { notes.push(text); };
  f.config.hookRules[0].actions = [{ type: "note", text: "ordinary" }];
  const page = f.session.page.bind(f.session);
  let reads = 0;
  f.session.page = async () => {
    if (++reads === 3) f.input("ordinary-client", "current");
    return page();
  };
  assert.equal(await f.turn("current"), false);
  assert.deepEqual(notes, ["ordinary"]);
  await assert.rejects(fs.access(f.controller.hooks.prompts.terminalPath("a", "current")), { code: "ENOENT" });
  await f.turn("current");
  assert.deepEqual(notes, ["ordinary"]);
});

test("a released prompt's late terminal leaves its successor's live continuation intact", async t => {
  const f = await setup(t);
  const notes: string[] = [];
  f.session.appendNote = async (_id, text) => { notes.push(text); };
  f.session.send = async (_text, id) => { f.sent.push(id); f.input(id, "auto-" + f.sent.length); };
  f.config.hookRules[0].actions.push({ type: "note", text: "after B" });
  await f.user("A");
  const status = await f.controller.cancel("a", f.session);
  await f.controller.releaseWorkflow(f.session, status.incidentId);
  await f.user("B");
  assert.equal(f.sent.length, 2);
  assert.equal(await f.turn("auto-1"), true);
  assert.deepEqual(notes, []);
  assert.equal((await f.controller.hooks.prompts.pending("a"))?.turnId, "B");
  assert.equal(await f.turn("auto-2"), true);
  assert.equal(await f.turn("auto-2"), true);
  assert.deepEqual(notes, ["after B"]);
  const row = (await f.controller.hooks.history("a")).find(row => row.turnId === "B");
  assert.equal(row?.steps[1].submission, "accepted");
});

test("a stopped runner ignores callbacks already captured by the old subscription", async t => {
  const f = await setup(t);
  await f.user("source");
  const [late] = f.listeners;
  const old = f.controller.hooks;
  await old.stop();
  assert.equal(f.listeners.size, 0);
  const model = t.mock.method(old.prompts, "model");
  late({ agentId: "a", event: { type: "turn_completed", provider: "codex", turnId: "late" } } as Live);
  await old.stop();
  assert.equal(model.mock.callCount(), 0);
});

test("pending ownership waits for message identity; a later ordinary replay remains eligible", async t => {
  const f = await setup(t);
  await f.user("source");
  const notes: string[] = [];
  f.config.hookRules[0].actions = [{ type: "note", text: "ordinary" }];
  f.session.appendNote = async (_id, text) => { notes.push(text); };
  f.input("", "delayed");
  const entry = (await f.session.page()).entries.at(-1)!;
  assert.equal(await f.turn("delayed"), true);
  assert.deepEqual(notes, []);
  Object.assign(entry.item, { clientMessageId: "external-client" });
  assert.equal(await f.turn("delayed"), false);
  assert.equal(await f.turn("delayed"), false);
  assert.deepEqual(notes, ["ordinary"]);
  assert.equal((await f.controller.hooks.prompts.pending("a"))?.turnId, "source");
});

test("an unprojected terminal stays unclaimed on a transient page failure", async t => {
  const f = await setup(t);
  await f.user("source");
  const notes: string[] = [];
  f.config.hookRules[0].actions = [{ type: "note", text: "ordinary" }];
  f.session.appendNote = async (_id, text) => { notes.push(text); };
  const page = f.session.page;
  f.session.page = async () => { throw new Error("projection offline"); };
  assert.equal(await f.turn("automatic"), true);
  assert.deepEqual(notes, []);
  f.session.page = page;
  f.input(f.sent[0], "automatic");
  await f.reload();
  const [row] = await f.controller.hooks.history("a");
  assert.equal(row.state, "confirmed");
  assert.equal(row.steps[0].observation?.turnId, "automatic");
  assert.deepEqual(notes, []);
});
