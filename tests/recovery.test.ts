import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaseoAgent } from "@getpaseo/client";
import { Controller } from "../server/controller";
import { Store, hash } from "../server/store";
import { RESUME_PROMPT } from "../server/recovery";
import type { Entry, Live, Page, Session, TurnEvent } from "../server/types";
import { migratePreferences, settingsSchema, type RecoverySettings, type RecoveryStatus } from "../shared/contracts";
import { isTurnLimit, LIMIT_CODE } from "../shared/error";
import { DEFAULT_RECOVERY_RULES, matchRecoveryRule, recoveryRulesSchema } from "../shared/rules";

const failure = JSON.stringify({ error: { code: LIMIT_CODE, message: "limit" } });
class FakeSession implements Session {
  id = "agent-test";
  agent = { id: this.id, provider: "codex", cwd: "/tmp", workspaceId: "workspace", model: "test", currentModeId: null, persistence: null, status: "error", activeTurn: null, pendingPermissions: [], lastError: failure, archivedAt: null, background: false } as unknown as PaseoAgent;
  rows: Entry[] = []; listeners = new Set<(e: Live) => void>();
  sent: Array<{ text: string; id: string }> = []; statuses: RecoveryStatus[] = [];
  mode = "success"; compactAvailable = true; controller!: Controller; errorCode?: string;
  resumeCount = 0;
  resumeAsAgentMessage = false;
  constructor(id = "agent-test") {
    this.id = id; this.agent = { ...this.agent, id };
    this.add({ type: "user_message", text: "finish task" }, "failed");
    this.add({ type: "error", message: failure }, "failed");
  }
  add(item: Entry["item"], turnId?: string) {
    const seq = this.rows.length + 1;
    const entry = { item, turnId, seqStart: seq, seqEnd: seq, timestamp: new Date().toISOString(), provider: "codex", sourceSeqRanges: [], collapsed: [] } as Entry;
    this.rows.push(entry);
    for (const listener of this.listeners) listener({ agentId: this.id, seq, epoch: "epoch", timestamp: entry.timestamp, event: { type: "timeline", provider: "codex", item, turnId } });
    return entry;
  }
  emit(event: Live["event"]) { for (const listener of this.listeners) listener({ agentId: this.id, timestamp: new Date().toISOString(), event } as Live); }
  async snapshot() { return this.agent; }
  async commands() { return this.compactAvailable; }
  data(rows: Entry[]): Page { return { agentId: this.id, agent: this.agent, requestId: "r", direction: "tail", projection: "canonical", epoch: "epoch", reset: false, staleCursor: false, gap: false, entries: rows, hasOlder: false, hasNewer: false, window: { minSeq: 1, maxSeq: this.rows.length, nextSeq: this.rows.length + 1 }, startCursor: rows.length ? { epoch: "epoch", seq: rows[0].seqStart } : null, endCursor: rows.length ? { epoch: "epoch", seq: rows.at(-1)!.seqEnd } : null, error: null }; }
  async page() { return this.data(this.rows); }
  async after(_epoch: string, seq: number) { return this.data(this.rows.filter(e => e.seqEnd > seq)); }
  observe(listener: (e: Live) => void) { this.listeners.add(listener); return { ready: Promise.resolve(), close: () => { this.listeners.delete(listener); } }; }
  async publish(status: RecoveryStatus) { this.statuses.push({ ...status }); }
  event(turnId: string | null = "failed", outcome: TurnEvent["outcome"] = { kind: "failed", error: { message: failure } }): TurnEvent {
    return { agent: { id: this.id, workspaceId: "workspace", provider: this.agent.provider, parentAgentId: null, cwd: "/tmp", title: null, background: this.agent.background ?? false, metadata: {} }, turnId, outcome };
  }
  async send(text: string, messageId: string) {
    this.sent.push({ text, id: messageId });
    if (this.mode === "send-unknown") throw new Error("transport gone");
    const turnId = text === "/compact" ? undefined : (++this.resumeCount === 1 ? "resume" : `resume-${this.resumeCount}`);
    if (turnId && this.resumeAsAgentMessage) {
      this.add({ type: "tool_call", callId: `paseo-agent-message:${messageId}`, name: "agent_message",
        status: "completed", error: null, detail: { type: "plain_text", text },
        agentMessage: { event: "message", sender: { id: this.id }, text },
      });
      this.emit({ type: "turn_started", provider: "codex", turnId });
    } else this.add({ type: "user_message", text, clientMessageId: messageId }, turnId);
    if (text === "/compact") {
      if (this.mode === "timeout") return;
      if (this.mode === "foreign") { this.add({ type: "user_message", text: "new task" }, "human"); return; }
      if (this.mode === "foreign-agent") { this.add({ type: "tool_call", callId: "paseo-agent-message:external", name: "agent_message", status: "completed", error: null, detail: { type: "plain_text", text: "new work" }, agentMessage: { event: "message", sender: { id: "other" }, text: "new work" } }); return; }
      if (this.mode === "disconnect") { this.emit({ type: "replacement", epoch: "new" }); return; }
      if (this.mode === "config") { this.agent = { ...this.agent, model: "changed" }; return; }
      if (this.mode === "error-text") { this.add({ type: "assistant_message", text: "[Error] Failed to compact context: limit" }); return; }
      this.add({ type: "compaction", status: "completed", trigger: "manual" });
      if (this.mode === "synthetic-complete") this.emit({ type: "turn_failed", provider: "codex", error: failure });
    } else {
      if (this.mode === "resume-unknown") return;
      if (this.mode === "permission") {
        this.agent = { ...this.agent, pendingPermissions: [{ id: "p" }] as PaseoAgent["pendingPermissions"] };
        return;
      }
      if (this.mode === "repeated-limit") {
        const message = this.agent.lastError ?? failure;
        this.add({ type: "error", message }, turnId);
        this.controller.turn(this.event(turnId, { kind: "failed", error: { message, code: this.errorCode } }), this);
      } else {
        this.agent = { ...this.agent, status: "idle", lastError: undefined };
        this.controller.turn(this.event(turnId, { kind: "completed" }), this);
      }
    }
  }
}
async function setup(
  t: { after(fn: () => Promise<void>): void },
  patch: Partial<RecoverySettings> = {},
  beforeSettingsRead?: (session: FakeSession) => void,
) {
  const directory = await mkdtemp(join(tmpdir(), "paseo-recovery-test-"));
  const store = new Store(directory);
  const settings = { ...structuredClone(settingsSchema.parse({})), compactTimeoutMs: 30, settleWindowMs: 5, resumeObservationTimeoutMs: 30, ...patch };
  const session = new FakeSession();
  const controller = new Controller(store, async () => { beforeSettingsRead?.(session); return settings; }, 2);
  session.controller = controller;
  t.after(async () => { await controller.dispose(); await rm(directory, { recursive: true, force: true }); });
  return { store, controller, session, settings, directory };
}
async function waitFor(check: () => boolean, message: string) {
  const deadline = Date.now() + 2000;
  while (!check()) {
    assert.ok(Date.now() < deadline, message);
    await new Promise(resolve => setTimeout(resolve, 2));
  }
}
test("failed initialization can retry while concurrent calls share bootstrap", async t => {
  const { controller, store } = await setup(t);
  const error = new Error("temporary store failure");
  let attempts = 0;
  store.list = async () => {
    if (++attempts === 1) throw error;
    return [];
  };
  const paseo = {} as Parameters<Controller["connect"]>[0];
  const first = controller.connect(paseo);
  assert.equal(controller.connect(paseo), first);
  await assert.rejects(first, value => value === error);
  const next = controller.connect(paseo);
  assert.notEqual(next, first);
  assert.equal(controller.connect(paseo), next);
  await next;
  assert.equal(controller.connect(paseo), next);
  assert.equal(attempts, 2);
});
test("strict errors and wrapped JSON", () => {
  assert.equal(isTurnLimit({ code: LIMIT_CODE, message: "x" }), true);
  assert.equal(isTurnLimit({ message: failure }), true);
  assert.equal(isTurnLimit({ message: `HTTP 400: ${failure}` }), true);
  for (const message of ["reached 100 turns", "session_turn_limit_exceeded_fake", "reached limit"]) assert.equal(isTurnLimit({ message }), false);
});
test("generic rules match providers, structured error codes and message fragments", () => {
  const rules = recoveryRulesSchema.parse([
    { id: "busy", providers: ["claude"], trigger: { errorCodes: ["upstream_busy"], messageContains: ["try later"] }, actions: [{ type: "continue", prompt: "Resume the task" }] },
    { id: "fallback", providers: ["*"], trigger: { errorCodes: [], messageContains: ["temporary outage"] }, actions: [{ type: "compact" }, { type: "continue", prompt: "Continue" }] },
  ]);
  assert.equal(matchRecoveryRule(rules, "claude", { message: JSON.stringify({ error: { code: "upstream_busy", message: "Please try later" } }) })?.id, "busy");
  assert.equal(matchRecoveryRule(rules, "codex", { message: "temporary outage" })?.id, "fallback");
  assert.equal(matchRecoveryRule(rules, "codex", { message: "upstream_busy, please try later" }), undefined);
  assert.equal(recoveryRulesSchema.safeParse([{ ...rules[0], actions: [{ type: "compact" }] }]).success, false);
});
test("version 1 settings migrate allowed providers into the default rule", () => {
  const migrated = settingsSchema.parse(migratePreferences({ ...settingsSchema.parse({}), rules: undefined, allowedProviders: ["codex", "claude"] }, 1));
  assert.equal(migrated.rules[0].id, DEFAULT_RECOVERY_RULES[0].id);
  assert.deepEqual(migrated.rules[0].providers, ["codex", "claude"]);
});
test("migration preserves all previously accepted provider values and global settings", () => {
  const providers = [...Array.from({ length: 33 }, (_, index) => `provider-${index}`), "x".repeat(65), " codex "];
  const original = { ...settingsSchema.parse({}), enabled: false, compactTimeoutMs: 60000, allowedProviders: providers };
  const migrated = settingsSchema.parse(migratePreferences(original, 1));
  assert.deepEqual(migrated.rules[0].providers, providers);
  assert.deepEqual({ ...migrated, rules: undefined }, { ...settingsSchema.parse(original), rules: undefined });
  assert.equal(matchRecoveryRule(migrated.rules, " codex ", { message: failure })?.id, "codex-turn-limit");
});
test("same agent compact then exactly one correlated continuation", async t => {
  const { store, controller, session } = await setup(t);
  controller.turn(session.event(), session); controller.turn(session.event(), session);
  await controller.waitIdle();
  assert.deepEqual(session.sent.map(s => s.text), ["/compact", RESUME_PROMPT]);
  assert.equal((await store.read(session.id))?.phase, "recovered");
  assert.equal(session.listeners.size, 0);
});
test("condition rule executes command, prompt, continue in order with distinct message IDs", async t => {
  const rules = recoveryRulesSchema.parse([{
    ...DEFAULT_RECOVERY_RULES[0], providers: ["*"], trigger: { errorCodes: [], messageContains: [] },
    conditions: [[{ field: "provider", op: "equal", value: "codex" }, { field: "error.code", op: "equal", value: LIMIT_CODE }]],
    actions: [{ type: "command", command: "compact" }, { type: "prompt", prompt: "Check current progress" }, { type: "continue", prompt: "Continue remaining work" }],
  }]);
  const { controller, session, store } = await setup(t, { rules });
  controller.turn(session.event(), session); await controller.waitIdle();
  assert.deepEqual(session.sent.map(message => message.text), ["/compact", "Check current progress", "Continue remaining work"]);
  assert.equal(new Set(session.sent.map(message => message.id)).size, 3);
  assert.equal((await store.read(session.id))?.phase, "recovered");
});
test("command-only condition rule finishes after confirmed compaction", async t => {
  const rules = recoveryRulesSchema.parse([{
    ...DEFAULT_RECOVERY_RULES[0], conditions: [[{ field: "error.code", op: "equal", value: LIMIT_CODE }]],
    actions: [{ type: "command", command: "compact" }],
  }]);
  const { controller, session, store } = await setup(t, { rules });
  controller.turn(session.event(), session); await controller.waitIdle();
  assert.deepEqual(session.sent.map(message => message.text), ["/compact"]);
  assert.equal((await store.read(session.id))?.phase, "recovered");
});
test("multiple commands each wait for their own compaction event", async t => {
  const rules = recoveryRulesSchema.parse([{
    ...DEFAULT_RECOVERY_RULES[0], conditions: [[{ field: "error.code", op: "equal", value: LIMIT_CODE }]],
    actions: [{ type: "command", command: "compact" }, { type: "command", command: "compact" }, { type: "continue", prompt: "Never sent" }],
  }]);
  const { controller, session, store } = await setup(t, { rules });
  const send = session.send.bind(session);
  let compactions = 0;
  session.send = async (text, id) => {
    if (text === "/compact" && ++compactions === 2) session.mode = "timeout";
    await send(text, id);
  };
  controller.turn(session.event(), session); await controller.waitIdle();
  assert.deepEqual(session.sent.map(message => message.text), ["/compact", "/compact"]);
  assert.equal((await store.read(session.id))?.phase, "uncertain");
});
for (const mode of ["resume-unknown", "permission"]) {
  test(`completed compaction releases capacity while continuation waits: ${mode}`, async t => {
    const { controller, session: first, store } = await setup(t, {
      maxConcurrentCompactions: 1, resumeObservationTimeoutMs: 5000,
    });
    first.mode = mode;
    controller.turn(first.event(), first);
    await waitFor(() => first.statuses.some(status => status.phase === (mode === "permission" ? "awaiting_permission" : "resume_waiting")), "first continuation did not start");
    const second = new FakeSession("second-agent");
    second.controller = controller;
    controller.turn(second.event(), second);
    await waitFor(() => second.statuses.some(status => status.phase === "recovered"), "second compact was blocked by the first continuation");
    assert.equal(first.sent.length, 2);
    assert.ok(!first.statuses.some(status => status.phase === "recovered"));
    first.agent = { ...first.agent, status: "idle", lastError: undefined, pendingPermissions: [] };
    controller.turn(first.event("resume", { kind: "completed" }), first);
    await controller.waitIdle();
    assert.equal((await store.read(first.id))?.phase, "recovered");
    assert.equal((await store.read(second.id))?.phase, "recovered");
  });
}
test("every compact in a multi-step chain reacquires capacity and respects the limit", async t => {
  const rules = recoveryRulesSchema.parse([{
    ...DEFAULT_RECOVERY_RULES[0], conditions: [[{ field: "error.code", op: "equal", value: LIMIT_CODE }]],
    actions: [{ type: "command", command: "compact" }, { type: "prompt", prompt: "Check progress" }, { type: "command", command: "compact" }, { type: "continue", prompt: "Continue" }],
  }]);
  const { controller, session: first, store } = await setup(t, { rules, maxConcurrentCompactions: 1, compactTimeoutMs: 5000 });
  const second = new FakeSession("second-agent");
  second.controller = controller;
  const pending: FakeSession[] = [];
  let active = 0, maxActive = 0;
  for (const session of [first, second]) {
    const send = session.send.bind(session);
    session.send = async (text, id) => {
      session.mode = text === "/compact" ? "timeout" : "success";
      if (text === "/compact") {
        active++; maxActive = Math.max(maxActive, active); pending.push(session);
      }
      await send(text, id);
    };
    controller.turn(session.event(), session);
  }
  for (let step = 0; step < 4; step++) {
    await waitFor(() => pending.length > 0, "next compact did not start");
    const session = pending.shift()!;
    active--;
    session.add({ type: "compaction", status: "completed", trigger: "manual" });
  }
  await controller.waitIdle();
  assert.equal(maxActive, 1);
  for (const session of [first, second]) {
    assert.deepEqual(session.sent.map(message => message.text), ["/compact", "Check progress", "/compact", "Continue"]);
    assert.equal((await store.read(session.id))?.phase, "recovered");
  }
});
for (const interruption of ["cancel", "foreign-input"]) {
  test(`waiting for compact capacity stops on ${interruption} without leaking a slot`, async t => {
    const { controller, session: first, store } = await setup(t, { maxConcurrentCompactions: 1, compactTimeoutMs: 5000 });
    first.mode = "timeout";
    controller.turn(first.event(), first);
    await waitFor(() => first.sent.length === 1, "first compact did not start");
    const second = new FakeSession("second-agent");
    second.controller = controller;
    controller.turn(second.event(), second);
    await waitFor(() => second.statuses.some(status => status.phase === "checking"), "second recovery did not start");
    if (interruption === "cancel") await controller.cancel(second.id, second);
    else second.add({ type: "user_message", text: "new user task" }, "new-turn");
    await waitFor(() => second.statuses.some(status => status.phase === "paused"), "queued recovery did not pause");
    assert.equal(second.sent.length, 0);
    const third = new FakeSession("third-agent");
    third.controller = controller;
    controller.turn(third.event(), third);
    first.add({ type: "compaction", status: "completed", trigger: "manual" });
    await controller.waitIdle();
    assert.equal((await store.read(third.id))?.phase, "recovered");
  });
}
for (const mode of ["send-unknown", "error-text", "timeout", "cancel"]) {
  test(`compact capacity is released after ${mode}`, async t => {
    const { controller, session: first, store } = await setup(t, { maxConcurrentCompactions: 1 });
    first.mode = mode === "cancel" ? "timeout" : mode;
    controller.turn(first.event(), first);
    if (mode === "cancel") {
      await waitFor(() => first.sent.length === 1, "compact did not start");
      await controller.cancel(first.id, first);
    }
    await controller.waitIdle();
    const second = new FakeSession("second-agent");
    second.controller = controller;
    controller.turn(second.event(), second);
    await controller.waitIdle();
    assert.equal((await store.read(second.id))?.phase, "recovered");
  });
}
test("a failed action prevents later actions in a chain", async t => {
  const rules = recoveryRulesSchema.parse([{
    ...DEFAULT_RECOVERY_RULES[0], conditions: [[{ field: "error.code", op: "equal", value: LIMIT_CODE }]],
    actions: [{ type: "prompt", prompt: "First" }, { type: "continue", prompt: "Never sent" }],
  }]);
  const { controller, session, store } = await setup(t, { rules });
  session.mode = "repeated-limit";
  controller.turn(session.event(), session); await controller.waitIdle();
  assert.deepEqual(session.sent.map(message => message.text), ["First"]);
  assert.equal((await store.read(session.id))?.phase, "tripped");
});
test("inspecting existing status does not publish another timeline update", async t => {
  const { controller, session } = await setup(t);
  controller.turn(session.event(), session); await controller.waitIdle();
  const published = session.statuses.length;
  const record = await controller.inspect(session.id);
  assert.equal(record.phase, "recovered");
  assert.equal(session.statuses.length, published);
});
test("custom provider rule continues without requiring compact", async t => {
  const customError = JSON.stringify({ error: { code: "upstream_busy", message: "Please try later" } });
  const rules = recoveryRulesSchema.parse([{
    id: "claude-busy", enabled: true, providers: ["claude"],
    trigger: { errorCodes: ["upstream_busy"], messageContains: [] },
    actions: [{ type: "continue", prompt: "Continue from the current state." }],
  }]);
  const { controller, session, store } = await setup(t, { rules });
  session.compactAvailable = false;
  session.agent = { ...session.agent, provider: "claude", lastError: customError };
  session.rows[1] = { ...session.rows[1], item: { type: "error", message: customError }, provider: "claude" } as Entry;
  controller.turn(session.event("failed", { kind: "failed", error: { code: "upstream_busy", message: customError } }), session);
  await controller.waitIdle();
  assert.deepEqual(session.sent.map(message => message.text), ["Continue from the current state."]);
  const record = await store.read(session.id);
  assert.equal(record?.phase, "recovered");
  assert.equal(record?.compactSentAt, null);
  assert.equal(record?.rule?.id, "claude-busy");
});
test("continue-only delivery failure is uncertain and never automatically repeated", async t => {
  const rules = recoveryRulesSchema.parse([{ ...DEFAULT_RECOVERY_RULES[0], actions: [{ type: "continue", prompt: "Continue carefully." }] }]);
  const { controller, session, store } = await setup(t, { rules });
  session.mode = "send-unknown";
  controller.turn(session.event(), session); await controller.waitIdle();
  assert.equal((await store.read(session.id))?.phase, "uncertain");
  controller.turn(session.event(), session); await controller.waitIdle();
  assert.equal(session.sent.length, 1);
});
test("custom error rule trips after one continuation without compact", async t => {
  const rules = recoveryRulesSchema.parse([{ id: "busy", providers: ["*"], trigger: { messageContains: ["upstream is busy"] }, actions: [{ type: "continue", prompt: "Continue carefully." }] }]);
  const { controller, session, store } = await setup(t, { rules });
  session.agent.lastError = "Upstream is busy";
  session.mode = "repeated-limit";
  controller.turn(session.event("failed", { kind: "failed", error: { message: "Upstream is busy" } }), session);
  await controller.waitIdle();
  assert.equal((await store.read(session.id))?.phase, "tripped");
  assert.equal(session.sent.length, 1);
  controller.turn(session.event("resume", { kind: "failed", error: { message: "Upstream is busy" } }), session);
  await controller.waitIdle();
  assert.equal(session.sent.length, 1);
});
test("changing a rule during compact stops the pending continuation", async t => {
  const { controller, session, store, settings } = await setup(t);
  const send = session.send.bind(session);
  session.send = async (text, id) => {
    await send(text, id);
    if (text === "/compact") settings.rules = [];
  };
  controller.turn(session.event(), session); await controller.waitIdle();
  assert.equal((await store.read(session.id))?.phase, "paused");
  assert.equal(session.sent.length, 1);
});
for (const phase of ["compact_dispatching", "resume_dispatching"] as const) {
  test(`new input during ${phase} settings check prevents dispatch`, async t => {
    let injected = false;
    const rules = phase === "resume_dispatching" ? recoveryRulesSchema.parse([{
      ...DEFAULT_RECOVERY_RULES[0], actions: [{ type: "continue", prompt: "Continue" }],
    }]) : undefined;
    const { controller, session, store } = await setup(t, rules ? { rules } : {}, current => {
      if (!injected && current.statuses.at(-1)?.phase === phase) {
        injected = true;
        current.add({ type: "user_message", text: "new task" }, "human");
      }
    });
    controller.turn(session.event(), session); await controller.waitIdle();
    assert.equal(injected, true);
    assert.equal(session.sent.length, 0);
    assert.equal((await store.read(session.id))?.phase, "paused");
  });
}
test("removing a rule during command discovery prevents compact dispatch", async t => {
  const { controller, session, store, settings } = await setup(t);
  session.commands = async () => { settings.rules = []; return true; };
  controller.turn(session.event(), session); await controller.waitIdle();
  assert.equal(session.sent.length, 0);
  assert.equal((await store.read(session.id))?.phase, "paused");
});
for (const variant of ["compact-disabled", "resume-edited", "continue-only-removed"]) {
  test(`rule changes during dispatch persistence stop sending: ${variant}`, async t => {
    const { controller, session, store, settings } = await setup(t);
    if (variant === "continue-only-removed") settings.rules = recoveryRulesSchema.parse([{
      ...DEFAULT_RECOVERY_RULES[0], actions: [{ type: "continue", prompt: "Continue" }],
    }]);
    const write = store.write.bind(store);
    store.write = async record => {
      await write(record);
      if (record.phase !== (variant === "compact-disabled" ? "compact_dispatching" : "resume_dispatching")) return;
      if (variant === "compact-disabled") settings.rules[0].enabled = false;
      else if (variant === "resume-edited") settings.rules[0].actions = [{ type: "continue", prompt: "Different prompt" }];
      else settings.rules = [];
    };
    controller.turn(session.event(), session); await controller.waitIdle();
    assert.deepEqual(session.sent.map(message => message.text), variant === "resume-edited" ? ["/compact"] : []);
    assert.equal((await store.read(session.id))?.phase, "paused");
  });
}
async function structuredFailure(t: Parameters<typeof setup>[0], agentMessage = false) {
  const rules = recoveryRulesSchema.parse([{ id: "busy", providers: ["codex"],
    trigger: { errorCodes: ["busy"] }, actions: [{ type: "continue", prompt: "Continue" }],
  }]);
  const state = await setup(t, { rules });
  state.session.agent.lastError = "Please retry";
  state.session.errorCode = "busy";
  state.session.resumeAsAgentMessage = agentMessage;
  state.session.mode = "repeated-limit";
  state.controller.turn(state.session.event("failed", { kind: "failed", error: { code: "busy", message: "Please retry" } }), state.session);
  await state.controller.waitIdle();
  assert.equal((await state.store.read(state.session.id))?.phase, "tripped");
  return state;
}
for (const agentMessage of [false, true]) {
  test(`manual retry retains structured error codes after restart (agent message: ${agentMessage})`, async t => {
    const { controller, session, store, settings } = await structuredFailure(t, agentMessage);
    await controller.dispose();
    const next = new Controller(store, async () => settings, 2);
    t.after(() => next.dispose());
    session.controller = next; session.mode = "success";
    await next.retry(session); await next.waitIdle();
    assert.equal(session.sent.length, 2);
    assert.equal((await store.read(session.id))?.phase, "recovered");
  });
}
for (const change of ["input", "message", "epoch", "legacy-journal"]) {
  test(`manual retry does not reuse stale structured error evidence: ${change}`, async t => {
    const { controller, session, store } = await structuredFailure(t);
    if (change === "input") session.add({ type: "user_message", text: "Different task" }, "new-turn");
    if (change === "message") session.agent.lastError = "Different error";
    if (change === "epoch") {
      const page = session.page.bind(session);
      session.page = async () => ({ ...await page(), epoch: "replacement" });
    }
    if (change === "legacy-journal") {
      const record = (await store.read(session.id))!;
      delete record.lastFailure; await store.write(record);
    }
    await assert.rejects(controller.retry(session), /没有匹配/);
    assert.equal(session.sent.length, 1);
  });
}
test("rules reject duplicate IDs, empty triggers, command prompts and invalid action order", () => {
  const base = DEFAULT_RECOVERY_RULES[0];
  assert.equal(recoveryRulesSchema.safeParse([base, base]).success, false);
  assert.equal(recoveryRulesSchema.safeParse([{ ...base, trigger: { errorCodes: [], messageContains: [] } }]).success, false);
  assert.equal(recoveryRulesSchema.safeParse([{ ...base, actions: [{ type: "continue", prompt: "/new" }] }]).success, false);
  assert.equal(recoveryRulesSchema.safeParse([{ ...base, actions: [...base.actions].reverse() }]).success, false);
  assert.equal(matchRecoveryRule([{ ...base, enabled: false }, { ...base, id: "second" }], "codex", { message: failure })?.id, "second");
  assert.equal(recoveryRulesSchema.safeParse([]).success, true);
});
for (const [mode, phase] of [["synthetic-complete", "paused"], ["timeout", "uncertain"], ["foreign", "paused"], ["foreign-agent", "paused"], ["disconnect", "uncertain"], ["error-text", "paused"], ["config", "paused"], ["send-unknown", "uncertain"]]) {
  test(`compact ${mode}: no continuation`, async t => {
    const { store, controller, session } = await setup(t); session.mode = mode;
    controller.turn(session.event(), session); await controller.waitIdle();
    assert.equal(session.sent.length, 1);
    assert.equal((await store.read(session.id))?.phase, phase);
  });
}
test("repeat limit trips circuit, including future error events", async t => {
  const { store, controller, session } = await setup(t); session.mode = "repeated-limit";
  controller.turn(session.event(), session); await controller.waitIdle();
  assert.equal((await store.read(session.id))?.phase, "tripped");
  controller.turn(session.event("resume"), session); await controller.waitIdle();
  assert.equal(session.sent.length, 2);
});
test("a distinct new turn can recover after an uncertain incident without retrying its continuation", async t => {
  const { store, controller, session } = await setup(t);
  session.mode = "resume-unknown";
  controller.turn(session.event("failed"), session); await controller.waitIdle();
  assert.equal((await store.read(session.id))?.phase, "uncertain");
  assert.equal(session.sent.length, 2);

  // The failed continuation belongs to the unresolved incident and must not start a loop.
  session.mode = "success";
  controller.turn(session.event("resume"), session); await controller.waitIdle();
  assert.equal(session.sent.length, 2);

  // A later user input and a distinct failed turn are a new incident.
  session.agent = { ...session.agent, status: "error", lastError: failure };
  session.add({ type: "user_message", text: "new task" }, "new-turn");
  session.add({ type: "error", message: failure }, "new-turn");
  controller.turn(session.event("new-turn"), session); await controller.waitIdle();
  assert.deepEqual(session.sent.map(message => message.text), ["/compact", RESUME_PROMPT, "/compact", RESUME_PROMPT]);
  assert.equal((await store.read(session.id))?.phase, "recovered");
});
test("rule matching falls back to the snapshot error when the hook only has the outer proxy error", async t => {
  const { store, controller, session } = await setup(t);
  const fullError = "[System Error] " + JSON.stringify({ error: {
    message: "CC Switch local proxy failed; this conversation has reached 100 model turns",
    type: "invalid_request_error", code: LIMIT_CODE,
  } });
  session.agent.lastError = fullError;
  session.add({ type: "error", message: fullError }, "failed");
  controller.turn(session.event("failed", { kind: "failed", error: {
    code: "invalid_request_error", message: "CC Switch local proxy failed; this conversation has reached 100 model turns",
  } }), session);
  await controller.waitIdle();
  assert.equal((await store.read(session.id))?.phase, "recovered");
});
test("no compact command means no send", async t => {
  const { store, controller, session } = await setup(t); session.compactAvailable = false;
  controller.turn(session.event(), session); await controller.waitIdle();
  assert.equal(session.sent.length, 0); assert.equal((await store.read(session.id))?.phase, "paused");
});
for (const scope of ["disabled", "background", "other-provider", "other-error"]) {
  test(`scope ${scope}: no send`, async t => {
    const { controller, session } = await setup(t, scope === "disabled" ? { enabled: false } : {});
    if (scope === "background") session.agent.background = true;
    if (scope === "other-provider") session.agent.provider = "claude";
    controller.turn(session.event("failed", { kind: "failed", error: { message: scope === "other-error" ? "other" : failure } }), session);
    await controller.waitIdle(); assert.equal(session.sent.length, 0);
  });
}
test("null turn ids use error sequence to identify incident", async t => {
  const { controller, session, store } = await setup(t);
  controller.turn(session.event(null), session); await controller.waitIdle();
  assert.equal((await store.read(session.id))?.phase, "recovered");
});
test("cancellation stops pending resume, leaves submitted compact alone", async t => {
  const { controller, session, store } = await setup(t, { compactTimeoutMs: 1000 }); session.mode = "timeout";
  controller.turn(session.event(), session);
  while (!session.sent.length) await new Promise(r => setTimeout(r, 2));
  await controller.cancel(session.id, session);
  assert.equal(session.sent.length, 1); assert.equal((await store.read(session.id))?.phase, "uncertain");
});
test("permission wait is visible and never auto-approved", async t => {
  const { controller, session } = await setup(t, { resumeObservationTimeoutMs: 30 }); session.mode = "permission";
  controller.turn(session.event(), session); await controller.waitIdle();
  assert.ok(session.statuses.some(s => s.phase === "awaiting_permission")); assert.equal(session.sent.length, 2);
});
test("persistent unknown send is not repeated by a fresh controller", async t => {
  const { controller, session, store, settings } = await setup(t); session.mode = "send-unknown";
  controller.turn(session.event(), session); await controller.waitIdle();
  const next = new Controller(store, async () => settings, 2);
  next.turn(session.event(), session); await next.waitIdle(); await next.dispose();
  assert.equal(session.sent.length, 1);
});
test("damaged journal blocks all dispatch", async t => {
  const { controller, session, directory } = await setup(t);
  await writeFile(join(directory, `${hash(session.id)}.json`), "invalid");
  controller.turn(session.event(), session); await controller.waitIdle(); assert.equal(session.sent.length, 0);
});
test("store uses private atomic files and enforces process lock", async t => {
  const { controller, session, store, directory } = await setup(t);
  controller.turn(session.event(), session); await controller.waitIdle();
  const filename = join(directory, `${hash(session.id)}.json`);
  assert.equal((await stat(filename)).mode & 0o777, 0o600);
  assert.equal(JSON.parse(await readFile(filename, "utf8")).schemaVersion, 1);
  const release = await store.acquire(session.id);
  await assert.rejects(store.acquire(session.id)); await release();
});
