import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import type { AddressInfo, Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaseoAgent } from "@getpaseo/client";
import { HookRunner } from "../server/hook-runner";
import { Controller } from "../server/controller";
import { Store, hash } from "../server/store";
import { RESUME_PROMPT } from "../server/recovery";
import type { Entry, Live, Page, Session, TurnEvent } from "../server/types";
import { migratePreferences, settingsSchema, type RecoverySettings, type RecoveryStatus } from "../shared/contracts";
import { LIMIT_CODE } from "../shared/error";
import { DEFAULT_RECOVERY_RULES, recoveryRulesSchema } from "../shared/rules";
import { matchRecoveryRule } from "../server/recovery";

const failure = JSON.stringify({ error: { code: LIMIT_CODE, message: "limit" } });
class FakeSession implements Session {
  notes: { id: string; text: string }[] = [];
  async appendNote(id: string, text: string) { this.notes.push({ id, text }); }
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
  const matches = (error: { code?: string; message: string }) => !!matchRecoveryRule(DEFAULT_RECOVERY_RULES, "codex", error);
  assert.equal(matches({ code: LIMIT_CODE, message: "x" }), true);
  assert.equal(matches({ message: failure }), true);
  assert.equal(matches({ message: "HTTP 400: " + failure }), true);
  for (const message of ["reached 100 turns", "session_turn_limit_exceeded_fake", "reached limit"]) assert.equal(matches({ message }), false);
});

for (const snapshotIsEnvelope of [false, true]) {
  test("correlated failure keeps the complete envelope for projected note text: snapshot=" + snapshotIsEnvelope, async t => {
    const envelope = "Proxy outer wrapper: " + failure;
    const rules = recoveryRulesSchema.parse([{
      ...DEFAULT_RECOVERY_RULES[0],
      id: "projected-error",
      conditions: [[{ field: "error.message", op: "contains", value: "Proxy outer wrapper" }]],
      actions: [{ type: "note", text: "{{error.message}}", substitute: true }],
    }]);
    const { controller, session } = await setup(t, { rules });
    session.agent.lastError = snapshotIsEnvelope ? envelope : failure;
    controller.turn(session.event("failed", {
      kind: "failed", error: { message: snapshotIsEnvelope ? failure : envelope },
    }), session);
    await controller.waitIdle();
    assert.equal(session.notes.length, 1);
    assert.equal(session.notes[0].text, envelope);
    assert.deepEqual(session.sent, []);
  });
}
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
test("version 8 raises only the previous default compaction timeout", () => {
  const timeout = (values: unknown, fromVersion: number) => settingsSchema.parse(migratePreferences(values, fromVersion)).compactTimeoutMs;
  const stored = { ...settingsSchema.parse({}), compactTimeoutMs: 120000 };
  assert.equal(settingsSchema.parse({}).compactTimeoutMs, 600000);
  assert.equal(timeout(stored, 7), 600000);
  assert.equal(timeout({ rules: [], compactTimeoutMs: 120000 }, 4), 600000);
  assert.equal(timeout({}, 1), 600000);
  assert.equal(timeout({ ...stored, compactTimeoutMs: 300000 }, 7), 300000);
  assert.equal(timeout(stored, 8), 120000);
});
test("same agent compact then exactly one correlated continuation", async t => {
  const { store, controller, session } = await setup(t);
  controller.turn(session.event(), session); controller.turn(session.event(), session);
  await controller.waitIdle();
  assert.deepEqual(session.sent.map(s => s.text), ["/compact", RESUME_PROMPT]);
  assert.equal((await store.read(session.id))?.phase, "recovered");
  assert.equal(session.listeners.size, 0);
});

function recoveryGate() {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  return { waiting, release };
}

test("recovery ownership: unrelated lifecycle during send cannot complete a continuation or run its note", async t => {
  const { controller, session, store, settings } = await setup(t);
  settings.rules[0].actions.push({ type: "note", text: "after" });
  const send = session.send.bind(session);
  const ack = recoveryGate();
  session.send = async (text, id) => {
    if (text === "/compact") return send(text, id);
    session.sent.push({ text, id });
    await ack.waiting;
  };
  controller.turn(session.event(), session);
  try {
    await waitFor(() => session.sent.length === 2, "continuation not sent");
    session.emit({ type: "turn_started", provider: "codex", turnId: "other" });
    session.emit({ type: "turn_completed", provider: "codex", turnId: "other" });
    controller.turn(session.event("other", { kind: "completed" }), session);
  } finally { ack.release(); }
  await controller.waitIdle();
  controller.turn(session.event(), session);
  await controller.waitIdle();
  const record = await store.read(session.id);
  assert.deepEqual(session.sent.map(message => message.text), ["/compact", RESUME_PROMPT]);
  assert.deepEqual(session.notes, []);
  assert.equal(record?.phase, "uncertain");
  assert.equal(record.resumeTurnId, null);
  assert.equal(record.resumeUserSeq, null);
  assert.equal(record.steps?.[1].submission, "accepted");
  assert.deepEqual(record.steps?.[0].observation, { epoch: "epoch", baselineSeq: 2 });
  assert.deepEqual(record.steps?.[1].observation, { epoch: "epoch", baselineSeq: 4 });
  await assert.rejects(stat(controller.hooks.prompts.terminalPath(session.id, "other")), { code: "ENOENT" });
  assert.equal(record.steps?.[2].submission, undefined);
  assert.equal(session.listeners.size, 0);
});


function resumeInput(projection: "user" | "agent", id: string, text: string): Entry["item"] {
  if (projection === "user") return { type: "user_message", text, messageId: id };
  return { type: "tool_call", callId: `paseo-agent-message:${id}`, name: "agent_message",
    status: "completed", error: null, detail: { type: "plain_text", text },
    agentMessage: { event: "message", sender: { id: "agent-test" }, text } };
}

for (const projection of ["user", "agent"] as const) {
  for (const order of ["early terminal", "missing turn id", "later canonical id"]) {
    test(`recovery ownership: ${projection} with ${order} advances exactly once`, async t => {
      const { controller, session, store, settings } = await setup(t, { resumeObservationTimeoutMs: 500 });
      settings.rules[0].actions = [{ type: "continue", prompt: "go" }, { type: "note", text: "after" }];
      const after = session.after.bind(session);
      session.after = async (epoch, seq) => {
        const page = await after(epoch, seq);
        if (order === "later canonical id" && page.entries.some(e => e.seqEnd === 3)) {
          // A later refetch enriches the same canonical row, with no second live event.
          session.rows[2] = { ...session.rows[2], turnId: "mine" };
        }
        return page;
      };
      session.send = async (text, id) => {
        session.sent.push({ text, id });
        const completed = () => controller.turn(session.event("mine", { kind: "completed" }), session);
        if (order !== "missing turn id") completed();
        session.add(resumeInput(projection, id, text), order === "early terminal" ? "mine" : undefined);
        if (order === "missing turn id") {
          session.emit({ type: "turn_started", provider: "codex", turnId: "mine" });
          completed();
        }
        session.emit({ type: "turn_completed", provider: "codex", turnId: "mine" });
        controller.turn(session.event("unrelated", { kind: "completed" }), session);
      };
      controller.turn(session.event(), session);
      await controller.waitIdle();
      const record = await store.read(session.id);
      assert.equal(record?.phase, "recovered");
      assert.equal(record.resumeTurnId, "mine");
      assert.equal(record.resumeUserSeq, 3);
      assert.deepEqual(record.steps?.[0].observation,
        { epoch: "epoch", baselineSeq: 2, inputSeq: 3, turnId: "mine", outcome: "completed" });
      assert.deepEqual(session.notes.map(note => note.text), ["after"]);
      assert.equal(session.sent.length, 1);
    });
  }
}

for (const conflict of ["stale start", "two starts", "wrong epoch", "missing epoch", "wrong session", "inconsistent inputs"]) {
  test(`recovery ownership: ${conflict} cannot establish the turn`, async t => {
    const { controller, session, store, settings } = await setup(t);
    settings.rules[0].actions = [{ type: "continue", prompt: "go" }, { type: "note", text: "after" }];
    session.send = async (text, id) => {
      session.sent.push({ text, id });
      const item = resumeInput("agent", id, text);
      const start = (turnId: string) => session.emit({ type: "turn_started", provider: "codex", turnId });
      if (conflict === "stale start") {
        start("other");
        session.add(item);
      } else if (conflict === "two starts") {
        session.add(item);
        start("other");
        start("mine");
      } else if (conflict === "inconsistent inputs") {
        session.add(item, "mine");
        session.add(item, "other");
      } else {
        for (const listener of session.listeners) listener({
          agentId: conflict === "wrong session" ? "unrelated" : session.id, seq: 3,
          epoch: conflict === "missing epoch" ? undefined : conflict === "wrong epoch" ? "other" : "epoch",
          timestamp: new Date().toISOString(), event: { type: "timeline", provider: "codex", item, turnId: "other" },
        } as Live);
      }
      session.emit({ type: "turn_completed", provider: "codex", turnId: "other" });
    };
    controller.turn(session.event(), session);
    await controller.waitIdle();
    const record = await store.read(session.id);
    assert.equal(record?.phase, "uncertain");
    assert.deepEqual(record.steps?.[0].observation, { epoch: "epoch", baselineSeq: 2 });
    assert.deepEqual(session.notes, []);
  });
}

test("recovery ownership: accepted needs only the SDK receipt, not a guessed turn", async t => {
  const { controller, session, store, settings } = await setup(t);
  settings.rules[0].actions = [{ type: "continue", prompt: "go", completion: "accepted" }];
  session.send = async (text, id) => {
    session.sent.push({ text, id });
    session.emit({ type: "turn_started", provider: "codex", turnId: "other" });
  };
  controller.turn(session.event(), session);
  await controller.waitIdle();
  const record = await store.read(session.id);
  assert.equal(record?.phase, "accepted");
  assert.equal(record.resumeTurnId, null);
  assert.equal(record.steps?.[0].submission, "accepted");
  assert.deepEqual(record.steps?.[0].observation, { epoch: "epoch", baselineSeq: 2 });
});


for (const change of ["permission", "active turn", "model", "workspace", "session", "silent input", "broken window", "write fault", "compact busy"]) {
  test(`recovery dispatch: ${change} after reservation prevents SDK submission`, async t => {
    const { controller, session, store, settings } = await setup(t);
    const compact = change === "compact busy";
    settings.rules[0].workspaceIds = ["workspace", "also-allowed"];
    settings.rules[0].actions = [{ type: "note", text: "before" },
      compact ? { type: "compact" } : { type: "prompt", prompt: "go" }];
    const write = store.write.bind(store);
    const gate = recoveryGate();
    let reserved = false;
    store.write = async record => {
      await write(record);
      if (reserved || record.steps?.[1].submission !== "unknown") return;
      reserved = true;
      await gate.waiting;
      if (change === "write fault") throw new Error("lost reservation write acknowledgement");
    };
    controller.turn(session.event(), session);
    try {
      await waitFor(() => reserved, "missing durable reservation");
      assert.equal((await store.read(session.id))?.steps?.[1].submission, "unknown");
      assert.equal(session.sent.length, 0);
      switch (change) {
        case "permission": session.agent.pendingPermissions = [{ id: "new" }] as PaseoAgent["pendingPermissions"]; break;
        case "active turn": session.agent.activeTurn = { turnId: "busy", startedAt: null }; break;
        case "model": session.agent.model = "new-model"; break;
        case "workspace": session.agent.workspaceId = "also-allowed"; break;
        case "session": session.agent = { ...session.agent, id: "different" }; break;
        case "silent input":
          session.rows.push({ ...session.rows[0], seqStart: 3, seqEnd: 3, turnId: "human", item: { type: "user_message", text: "new task" } });
          break;
        case "broken window": session.after = async () => ({ ...session.data([]), gap: true }); break;
        case "compact busy": session.agent.status = "running"; break;
      }
    } finally { gate.release(); }
    await controller.waitIdle();
    const record = await store.read(session.id);
    assert.deepEqual(session.notes.map(note => note.text), ["before"]);
    assert.deepEqual(session.sent, []);
    assert.equal(record?.phase, "paused");
    assert.equal(record.steps?.[0].submission, "accepted");
    assert.equal(record.steps?.[0].state, "已完成");
    assert.equal(record.steps?.[1].state, "未提交");
    assert.equal(record.steps?.[1].submission, undefined);
    assert.equal(record.steps?.[1].durationMs, undefined);
    assert.equal(record.resumeSentAt, null);
    assert.equal(record.compactSentAt, null);
    assert.equal(await store.workflowBlock(session.id, "prompt"), undefined);
  });
}

for (const failure of ["lost ack", "write after ack", "model after ack"]) {
  test(`recovery dispatch: ${failure} preserves the submitted prompt and blocks another workflow`, async t => {
    const { controller, session, store, settings } = await setup(t);
    settings.rules[0].actions = [{ type: "continue", prompt: "go" }];
    session.send = async (text, id) => {
      session.sent.push({ text, id });
      if (failure === "lost ack") throw new Error("transport gone");
      if (failure === "model after ack") session.agent.model = "changed";
    };
    const write = store.write.bind(store);
    store.write = async record => {
      if (failure === "write after ack" && record.phase === "resume_waiting") throw new Error("disk unavailable");
      return write(record);
    };
    controller.turn(session.event(), session);
    await controller.waitIdle();
    controller.turn(session.event(), session);
    await controller.waitIdle();
    const record = await store.read(session.id);
    assert.equal(session.sent.length, 1);
    assert.equal(record?.phase, "uncertain");
    assert.equal(record.steps?.[0].deliveryId, session.sent[0].id);
    assert.equal(record.steps?.[0].submission, failure === "lost ack" ? "unknown" : "accepted");
    assert.ok(record.resumeSentAt);
    assert.ok(await store.workflowBlock(session.id, "prompt"));
  });
}


test("recovery breaker: a correlated excluded code vetoes the whole failure", async t => {
  const rules = recoveryRulesSchema.parse([{
    ...DEFAULT_RECOVERY_RULES[0], conditions: [[{ field: "error.code", op: "not_equal", value: "outer" }]],
    actions: [{ type: "continue", prompt: "go" }],
  }]);
  const { session, controller, store } = await setup(t, { rules });
  session.mode = "repeated-limit";
  session.errorCode = "outer";
  controller.turn(session.event(), session);
  await controller.waitIdle();
  const record = await store.read(session.id);
  assert.equal(session.sent.length, 1);
  assert.equal(record?.lastFailure?.code, "outer");
  assert.equal(record?.phase, "paused");
  assert.equal(record.steps?.[0].observation?.outcome, "failed");
});


for (const completion of ["accepted", "turn_finished"] as const) {
  test(`recovery automatic marker: ${completion} remains automatic after receipt cleanup and restart`, async t => {
    const { session, controller, settings, store, directory } = await setup(t);
    settings.rules[0].actions = [{ type: "continue", prompt: "go", completion }];
    session.resumeAsAgentMessage = completion === "turn_finished";
    if (completion === "accepted") session.mode = "resume-unknown";
    controller.turn(session.event(), session);
    await controller.waitIdle();
    const record = await store.read(session.id);
    assert.equal(record?.phase, completion === "accepted" ? "accepted" : "recovered");
    assert.equal(record?.steps?.[0].observation?.outcome, completion === "accepted" ? undefined : "completed");
    const path = controller.hooks.prompts.terminalPath(session.id, "resume");
    assert.equal(JSON.parse(await readFile(path, "utf8")), record?.incidentId);
    await controller.dispose();
    await rm(join(directory, "hooks", hash(session.id), "messages", hash(session.sent[0].id) + ".json"));
    settings.hookRules = [{ id: "ordinary", event: "completed", providers: ["*"], enabled: true,
      actions: [{ type: "note", text: "must not run" }] }];
    const next = new HookRunner(store, async () => settings, () => false);
    try {
      const event = session.event("resume", { kind: "completed" });
      assert.equal(await next.turn(event, session, session.appendNote.bind(session)), true);
      assert.deepEqual(session.notes, []);
    } finally { await next.stop(); }
  });
}

test("recovery automatic marker: failed marker write stops the chain without releasing the submission", async t => {
  const { session, controller, settings, store, directory } = await setup(t);
  settings.rules[0].actions = [{ type: "continue", prompt: "go" }, { type: "note", text: "after" }];
  const send = session.send.bind(session);
  session.send = async (text, id) => {
    await writeFile(join(directory, "hooks", hash(session.id), "automatic-turns"), "not a directory");
    await send(text, id);
  };
  controller.turn(session.event(), session);
  await controller.waitIdle();
  const record = await store.read(session.id);
  assert.equal(record?.phase, "uncertain");
  assert.equal(record.steps?.[0].submission, "accepted");
  assert.equal(record.steps?.[0].observation?.turnId, "resume");
  assert.deepEqual(session.notes, []);
  assert.ok(await store.workflowBlock(session.id, "prompt"));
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
  const record = await store.read(session.id);
  assert.equal(record?.phase, "tripped");
  assert.ok(Number.isInteger(record?.steps?.[0].durationMs));
  assert.equal(record?.steps?.[1].durationMs, undefined);
  assert.deepEqual(record?.steps?.map(step => step.failed), [true, undefined]);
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
for (const change of ["display fields", "continuation prompt"] as const) {
  test(`legacy recovery without a rule hash checks a change to the ${change}`, async t => {
    const { controller, session, store, settings } = await setup(t);
    const write = store.write.bind(store);
    store.write = record => {
      delete record.ruleConfigHash;
      return write(record);
    };
    const send = session.send.bind(session);
    session.send = async (text, id) => {
      await send(text, id);
      if (text !== "/compact") return;
      const rule = settings.rules[0];
      if (change === "display fields") {
        settings.rules[0] = { ...rule, displayName: "Renamed rule", description: "Updated description" };
      } else {
        settings.rules[0] = { ...rule, actions: rule.actions.map(action =>
          action.type === "continue" ? { ...action, prompt: "Different prompt" } : action) };
      }
    };

    controller.turn(session.event(), session); await controller.waitIdle();

    const record = await store.read(session.id);
    assert.equal(record?.ruleConfigHash, undefined);
    if (change === "display fields") {
      assert.deepEqual(session.sent.map(message => message.text), ["/compact", RESUME_PROMPT]);
      assert.equal(record?.phase, "recovered");
    } else {
      assert.deepEqual(session.sent.map(message => message.text), ["/compact"]);
      assert.equal(record?.phase, "paused");
      assert.match(record.reason, /恢复规则发生变化/);
    }
  });
}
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
  const record = await store.read(session.id);
  assert.equal(session.sent.length, 0); assert.equal(record?.phase, "paused");
  assert.equal(record?.steps?.[0].durationMs, undefined);
  assert.equal(record?.steps?.[0].failed, undefined);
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

for (const prior of [0, 2, 3]) {
  test(`success notes preserve ${prior} consumed recovery attempts and the breaker`, async t => {
    const { session, store, controller, settings } = await setup(t);
    const fail = async (id: string) => {
      session.agent.lastError = failure;
      session.add({ type: "user_message", text: id }, id);
      session.add({ type: "error", message: failure }, id);
      controller.turn(session.event(id), session);
      await controller.waitIdle();
    };
    for (let i = 0; i < prior; i++) await fail("before-" + i);
    if (prior === 3) await fail("trip");
    settings.hookRules = [{ id: "note", enabled: true, event: "completed", providers: ["*"], actions: [{ type: "note", text: "done" }] }];
    const hooks = new HookRunner(store, async () => settings, id => controller.busy(id));
    const before = await store.read(session.id);
    const modelTurns = session.sent.length;
    const notes: string[] = [];
    const append = async (id: string) => { notes.push(id); };
    for (let i = 0; i < (prior === 0 ? 4 : 1); i++) {
      const turn = "user-" + i;
      session.add({ type: "user_message", text: "task", clientMessageId: await hooks.userInput(session.id) }, turn);
      const completed = session.event(turn, { kind: "completed" });
      await Promise.all([hooks.turn(completed, session, append), hooks.turn(completed, session, append)]);
      await new HookRunner(store, async () => settings, () => false).turn(completed, session, append);
    }
    assert.equal(notes.length, prior === 0 ? 4 : 1);
    assert.equal(new Set(notes).size, notes.length);
    assert.equal(session.sent.length, modelTurns);
    assert.deepEqual(await store.read(session.id), before);
    if (prior === 3) assert.equal(before?.phase, "tripped");
    else {
      await fail("genuine-failure");
      assert.equal((await store.read(session.id))?.phase, "recovered");
      assert.equal((await store.read(session.id))?.attempts.length, prior + 1);
    }
  });
}

test("completed feedback accepts ordinary turns but skips owned automatic and unidentified turns", async t => {
  const { session, store, settings } = await setup(t);
  settings.hookRules = [{ id: "note", enabled: true, event: "completed", providers: ["*"], actions: [{ type: "note", text: "done" }] }];
  const runner = new HookRunner(store, async () => settings, () => false);
  let notes = 0;
  const append = async () => { notes++; };
  session.add({ type: "user_message", text: "unattributed", clientMessageId: "client-id" }, "unknown");
  await runner.turn(session.event("unknown", { kind: "completed" }), session, append);
  await runner.turn(session.event(null, { kind: "completed" }), session, append);
  for (const id of ["failed-input", "canceled-input"]) {
    session.add({ type: "user_message", text: "task", clientMessageId: await runner.userInput(session.id) }, id);
    await runner.turn(session.event(id, id === "failed-input" ? { kind: "failed", error: { message: "err" } } : { kind: "canceled", reason: "user" }), session, append);
  }
  for (const type of ["prompt", "continue"]) {
    const id = type + "-message";
    await store.rememberRecoveryMessage(session.id, id);
    session.add({ type: "user_message", clientMessageId: id, text: "automated" }, type);
    assert.equal(await runner.turn(session.event(type, { kind: "completed" }), session, append), true);
  }
  assert.equal(notes, 1);
  assert.deepEqual(new Set((await runner.history(session.id)).map(r => r.reason)), new Set(["缺少稳定的轮次标识", "备注已写入"]));
});

test("success prompt ownership survives reload, honors workspace and has its own rolling limit", async t => {
  const { session, store, settings } = await setup(t);
  settings.maxHookTurnsPerHour = 1;
  settings.hookRules = [{ id: "summary", enabled: true, event: "completed", workspaceIds: ["workspace"], providers: ["*"], actions: [{ type: "prompt", prompt: "summarize" }] }];
  session.mode = "resume-unknown";
  let hooks = new HookRunner(store, async () => settings, () => false);
  try {
    const handle = (id: string) => hooks.turn(session.event(id, { kind: "completed" }), session, async () => assert.fail());
    const user = async (id: string) => session.add({ type: "user_message", text: "go", clientMessageId: await hooks.userInput(session.id) }, id);
    await user("A");
    const eventB = session.event("A", { kind: "completed" });
    eventB.agent.workspaceId = "B";
    await hooks.turn(eventB, session, async () => assert.fail());
    assert.equal(session.sent.length, 0);
    await handle("A");
    assert.equal(session.sent.length, 1);
    await hooks.stop();
    assert.equal(session.listeners.size, 0);
    hooks = new HookRunner(store, async () => settings, () => false);
    assert.equal(await handle("resume"), true);
    assert.equal((await hooks.history(session.id))[0].state, "confirmed");
    await user("B"); await handle("B");
    assert.match((await hooks.history(session.id))[0].reason, /上限/);
    assert.equal(session.sent.length, 1);
    assert.equal(await store.read(session.id), null);
  } finally { await hooks.stop(); }
});

test("a shared chain edited after compact pauses the next step", async t => {
  const { session, settings, store, controller } = await setup(t);
  settings.actionLists = [{ id: "shared", name: "shared", revision: 1, actions: [...settings.rules[0].actions] }];
  settings.rules[0] = { ...settings.rules[0], actionListId: "shared", actions: [] };
  const send = session.send.bind(session);
  session.send = async (text, id) => { await send(text,id); settings.actionLists[0].revision++; };
  controller.turn(session.event(), session); await controller.waitIdle();
  assert.deepEqual(session.sent.map(s => s.text), ["/compact"]);
  const record = await store.read(session.id);
  assert.equal(record?.revision, 1);
  assert.equal(record?.phase, "paused");
});

test("missing substitution value stops before the first compact", async t => {
  const { session, settings, store, controller } = await setup(t);
  settings.rules[0].actions = [{ type: "compact" }, { type: "continue", prompt: "Continue {{agent.title}}", substitute: true }];
  controller.turn(session.event(), session); await controller.waitIdle();
  assert.deepEqual(session.sent, []);
  assert.match((await store.read(session.id))?.reason ?? "", /步骤 2 缺少字段 agent.title/);
});

test("uncertain note appends are not retried and leave later notes and recovery available", async t => {
  const { session, store, settings } = await setup(t);
  settings.hookRules = [{ id: "note", event: "completed", enabled: true, providers: ["*"], actions: [{ type: "note", text: "ok" }] }];
  let runner = new HookRunner(store, async () => settings, () => false);
  const eventA = session.event("first", { kind: "completed" });
  session.add({ type: "user_message", clientMessageId: await runner.userInput(session.id), text: "a" }, "first");
  let writes = 0;
  await runner.turn(eventA, session, async () => { writes++; throw new Error("lost ack"); });
  runner = new HookRunner(store, async () => settings, () => false);
  await runner.turn(eventA, session, async () => { writes++; });
  assert.equal(writes, 1);
  session.add({ type: "user_message", clientMessageId: await runner.userInput(session.id), text: "b" }, "second");
  await runner.turn(session.event("second", { kind: "completed" }), session, async () => { writes++; });
  assert.equal(writes, 2);
  assert.deepEqual((await runner.history(session.id)).map(r => r.state), ["confirmed", "uncertain"]);
  assert.equal(await store.read(session.id), null);
});

test("changing a success rule during preparation prevents submission", async t => {
  const { session, store, settings } = await setup(t);
  settings.hookRules = [{ id: "summary", enabled: true, event: "completed", workspaceIds: ["workspace"], providers: ["codex"], actions: [{ type: "prompt", prompt: "followup" }] }];
  let reads = 0;
  const runner = new HookRunner(store, async () => {
    if (++reads === 2) settings.hookRules = [];
    return settings;
  }, () => false);
  session.add({ type: "user_message", clientMessageId: await runner.userInput(session.id), text: "a" }, "user");
  await runner.turn(session.event("user", { kind: "completed" }), session, async () => assert.fail());
  assert.deepEqual(session.sent, []);
  assert.equal((await runner.history(session.id))[0].steps[0].state, "未提交");
});

test("feedback-only failures share first-match priority and keep the recovery breaker, journal and model budget isolated", async t => {
  const { store, settings, controller, session } = await setup(t);
  const active = settings.rules[0];
  const feedback = { ...active, id: "only-note", actions: [{ type: "note" as const, text: "{{error.code}}", substitute: true }] };
  settings.rules = [feedback, active];
  controller.turn(session.event(), session);
  await controller.waitIdle();
  assert.equal(session.notes[0].text, LIMIT_CODE);
  assert.equal(await store.read(session.id), null);
  assert.deepEqual(session.sent, []);
  settings.rules = [active, feedback];
  controller.turn(session.event(), session);
  await controller.waitIdle();
  assert.deepEqual(session.sent, []);
  session.mode = "repeated-limit";
  session.add({ type: "user_message", text: "another turn" }, "next");
  session.add({ type: "error", message: failure }, "next");
  controller.turn(session.event("next"), session);
  await controller.waitIdle();
  const before = await store.read(session.id);
  assert.equal(before?.phase, "tripped");
  settings.rules = [feedback, active];
  for (const id of ["third", "fourth", "fourth"]) controller.turn(session.event(id), session);
  await controller.waitIdle();
  assert.equal(session.notes.length, 3);
  assert.deepEqual(await store.read(session.id), before);
});

function localWebhookTarget({ id, receiver }: { id: string; receiver: Server }) {
  const { port } = receiver.address() as AddressInfo;
  return {
    id,
    kind: "webhook" as const,
    url: `http://127.0.0.1:${port}`,
    allowPrivateNetwork: true,
  };
}

test("success notifications accept ordinary input and consume no model or recovery turns", async t => {
  const { createServer } = await import("node:http");
  const hits: string[] = [];
  const receiver = createServer((req, res) => { hits.push(String(req.headers["idempotency-key"])); res.end(); });
  await new Promise<void>(resolve => receiver.listen(0, "127.0.0.1", resolve));
  t.after(async () => { receiver.close(); });
  const { controller, store, session, settings } = await setup(t);
  const hooks = controller.hooks;
  settings.targets = [localWebhookTarget({ id: "w", receiver })];
  settings.hookRules = [{ id: "success", event: "completed", providers: ["*"], enabled: true,
    actions: [{ type: "note", text: "ok" }, { type: "notify", text: "ok", target: "w", maxPerHour: 1 }] }];
  const handle = (turn: string) => hooks.turn(session.event(turn, { kind: "completed" }), session, (id, text) => session.appendNote(id, text));
  await handle("unknown");
  for (const turn of ["first", "second"]) {
    session.add({ type: "user_message", text: "task", clientMessageId: await hooks.userInput(session.id) }, turn);
    await handle(turn); await handle(turn);
  }
  assert.equal(hits.length, 1); assert.equal(session.notes.length, 3);
  assert.deepEqual(session.sent, []);
  assert.equal(await store.read(session.id), null);
  assert.ok((await hooks.history(session.id)).some(r => r.state === "skipped" && r.steps[0].state === "备注已写入"));
});

test("a failure rule with a final accepted prompt records SDK receipt without declaring recovery", async t => {
  const { session, settings, store, controller } = await setup(t);
  settings.rules = [{ ...settings.rules[0], conditions: [[{ field: "error.code", op: "equal", value: LIMIT_CODE }]],
    actions: [{ type: "prompt", prompt: "Follow up once.", completion: "accepted" }] }];
  session.mode = "resume-unknown";
  controller.turn(session.event(), session);
  await controller.waitIdle();
  assert.equal((await store.read(session.id))?.phase, "accepted");
  const [run] = await controller.hooks.history(session.id);
  assert.equal(run.steps[0].submission, "accepted");
  assert.equal(run.steps[0].completion, "accepted");
  assert.ok(Number.isInteger(run.steps[0].durationMs));
  assert.equal(run.steps[0].observation?.outcome, undefined);
  await assert.rejects(controller.retry(session), /已接收/);
  controller.turn(session.event(), session);
  await controller.waitIdle();
  assert.equal(session.sent.length, 1);
});

// Coverage regression cases from the hook catalog audit.
test("coverage: ordinary completed turns can run feedback without hook-input receipts", async t => {
  const {session,store}=await setup(t);
  const config=settingsSchema.parse({rules:[],hookRules:[{id:"ordinary",event:"completed",enabled:true,providers:["*"],actions:[{type:"note",text:"done"}]}]});
  const runner=new HookRunner(store,async()=>config,()=>false);
  t.after(()=>runner.stop());
  session.agent={...session.agent,status:"idle",lastError:undefined};
  await runner.turn(session.event("failed",{kind:"completed"}),session,(id,text)=>session.appendNote(id,text));
  await runner.turn(session.event("failed",{kind:"completed"}),session,(id,text)=>session.appendNote(id,text));
  assert.equal(session.notes.length,1);
  assert.equal(session.sent.length,0);
});
test("coverage: failure feedback and recovery execute in one durable ordered chain", async t => {
  const config=settingsSchema.parse({rules:[{...DEFAULT_RECOVERY_RULES[0],conditions:[[{field:"error.code",op:"equal",value:LIMIT_CODE}]],actions:[{type:"note",text:"before"},{type:"command",command:"compact"},{type:"continue",prompt:"continue"},{type:"note",text:"after"}]}]});
  const {session,controller,store}=await setup(t,{rules:config.rules});
  controller.turn(session.event(),session);await controller.waitIdle();
  controller.turn(session.event(),session);await controller.waitIdle();
  assert.deepEqual(session.notes.map(n=>n.text),["before","after"]);
  assert.deepEqual(session.sent.map(s=>s.text),["/compact","continue"]);
  const record = await store.read(session.id);
  assert.equal(record?.phase,"recovered");
  const [archived] = await controller.hooks.history(session.id);
  assert.equal(archived.steps.length, 4);
  assert.ok(archived.steps.every(step => Number.isInteger(step.durationMs) && step.durationMs! >= 0));
  assert.deepEqual(archived.steps.map(step => step.durationMs), record.steps?.map(step => step.durationMs));
});

test("coverage: feedback expansion does not enable untrusted success model follow-ups",async t=>{
 const {session,store}=await setup(t);
 const config=settingsSchema.parse({rules:[],hookRules:[{id:"guarded",event:"completed",enabled:true,providers:["*"],workspaceIds:["workspace"],actions:[{type:"prompt",prompt:"continue"}]}]});
 const runner=new HookRunner(store,async()=>config,()=>false);t.after(()=>runner.stop());
 await runner.turn(session.event("failed",{kind:"completed"}),session,(id,text)=>session.appendNote(id,text));
 assert.equal(session.sent.length,0);assert.match((await runner.history(session.id))[0].reason,/hook-input/);
});
test("coverage: uncertain feedback blocks the rest of a mixed recovery chain and is not resent",async t=>{
 const config=settingsSchema.parse({rules:[{...DEFAULT_RECOVERY_RULES[0],actions:[{type:"note",text:"before"},{type:"continue",prompt:"continue"}]}]});
 const {session,store,controller}=await setup(t,{rules:config.rules});
 let calls=0;session.appendNote=async()=>{calls++;throw new Error("lost ack");};
 controller.turn(session.event(),session);await controller.waitIdle();
 controller.turn(session.event(),session);await controller.waitIdle();
 assert.equal(calls,1);assert.equal(session.sent.length,0);
 const row=await store.read(session.id);assert.equal(row?.phase,"uncertain");assert.equal(row?.steps?.[0].submission,"unknown");
 assert.equal(row?.steps?.[0].failed, undefined);
});

test("recovery history preserves a known Webhook failure alongside the workflow summary", async t => {
  const { createServer } = await import("node:http");
  const receiver = createServer((_req, res) => res.writeHead(500).end());
  await new Promise<void>(resolve => receiver.listen(0, "127.0.0.1", resolve));
  t.after(() => { receiver.closeAllConnections(); receiver.close(); });
  const targets = [localWebhookTarget({ id: "notify", receiver })];
  const rules = [{ ...DEFAULT_RECOVERY_RULES[0], actions: [{ type: "notify" as const, target: "notify", text: "before" }, { type: "continue" as const, prompt: "go" }] }];
  const { session, controller } = await setup(t, { rules, targets });
  controller.turn(session.event(), session);
  await controller.waitIdle();
  const [archived] = await controller.hooks.history(session.id);
  assert.equal(archived.state, "failed");
  assert.match(archived.steps[0].state, /HTTP 500/);
  assert.notEqual(archived.reason, archived.steps[0].state);
  assert.deepEqual(archived.steps.map(step => step.failed), [true, undefined]);
  assert.equal(session.sent.length, 0);
});

test("coverage: real webhook notifications bracket recovery and retain per-step receipts",async t=>{
 const {createServer}=await import("node:http");
 const deliveries:string[]=[];
 const receiver=createServer(async(req,res)=>{let body="";for await(const chunk of req)body+=chunk;deliveries.push(JSON.parse(body).text);res.writeHead(204).end();});
 await new Promise<void>(resolve=>receiver.listen(0,"127.0.0.1",resolve));
 t.after(()=>{receiver.closeAllConnections();receiver.close();});
 const targets = [localWebhookTarget({ id: "notify", receiver })];
 const config=settingsSchema.parse({targets,rules:[{...DEFAULT_RECOVERY_RULES[0],actions:[{type:"notify",target:"notify",text:"before",maxPerHour:2},{type:"command",command:"compact"},{type:"continue",prompt:"go"},{type:"notify",target:"notify",text:"after",maxPerHour:2}]}]});
 const {session,controller,store}=await setup(t,{rules:config.rules,targets,resumeObservationTimeoutMs:200,compactTimeoutMs:200});
 controller.turn(session.event(),session);await controller.waitIdle();
 controller.turn(session.event(),session);await controller.waitIdle();
 assert.deepEqual(deliveries,["before","after"]);
 assert.deepEqual(session.sent.map(s=>s.text),["/compact","go"]);
 const record=await store.read(session.id);assert.equal(record?.phase,"recovered");
 assert.equal(record?.steps?.[0].submission,"accepted");assert.equal(record?.steps?.[3].submission,"accepted");
});
