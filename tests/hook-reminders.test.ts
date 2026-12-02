import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaseoAgent } from "@getpaseo/client";
import type { PluginHookAgent } from "@getpaseo/plugin/server";
import { Controller } from "../server/controller";
import { DeliveryUncertain } from "../server/types";
import { HookRunner } from "../server/hook-runner";
import { hookExecutionTimelineId, hookExecutionStatusForRecord, hookExecutionStatusForRecovery, sessionFor } from "../server/paseo-session";
import type { PaseoApi } from "../server/sdk-types";
import type { Entry, Page, Session, TurnEvent } from "../server/types";
import { settingsSchema, type HookExecutionStatus } from "../shared/contracts";
import { journalSchema, Store } from "../server/store";
import { LIMIT_CODE } from "../shared/error";

const agent: PluginHookAgent = {
  id: "hook-reminder-agent", provider: "codex", workspaceId: "workspace", cwd: "/tmp",
  parentAgentId: null, background: false, title: "fixture", metadata: {},
};

function recoveryRecord(agentId: string, incidentId: string, phase: string, updatedAt: number, reason: string, steps?: unknown[]) {
  return journalSchema.parse({
    schemaVersion: 1, agentId, provider: "codex", incidentId, phase, updatedAt, reason,
    failedTurnId: "failed-turn", epoch: "epoch", baselineSeq: 1, userSeq: 1, configHash: "config",
    compactMessageId: "compact-id", resumeMessageId: "resume-id", steps,
    attempts: [], processed: [], startedAt: 1,
  });
}

test("HookRunner publishes one privacy-safe timeline status from start through completion", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-hook-reminder-"));
  const settings = settingsSchema.parse({ rules: [], hookRules: [{
    id: "started-note", event: "started", enabled: true, providers: ["*"],
    actions: [{ type: "note", text: "private action body must not appear in reminders" }],
  }] });
  const runner = new HookRunner(new Store(directory), async () => settings, () => false);
  const writes: HookExecutionStatus[] = [];
  const latest = new Map<string, HookExecutionStatus>();
  const session = {
    id: agent.id,
    async publishHookExecution(status: HookExecutionStatus) {
      writes.push(status);
      latest.set(status.executionId, status);
    },
  } as unknown as Session;
  t.after(async () => { await runner.stop(); await rm(directory, { recursive: true, force: true }); });

  await runner.dispatch("started", agent, "turn-1", { "turn.id": "turn-1" }, async action => {
    assert.equal([...latest.values()][0]?.state, "running", "the start status is visible before the action runs");
    return action.type === "note" ? action.text : "unexpected action";
  }, undefined, session);

  assert.ok(writes.length >= 2, "publishes an initial and a terminal status");
  assert.equal(new Set(writes.map(status => status.executionId)).size, 1, "all updates share the execution identity");
  assert.equal([...latest.values()][0]?.state, "confirmed");
  assert.doesNotMatch(JSON.stringify(writes), /private action body/);

  await runner.dispatch("started", agent, "turn-2", { "turn.id": "turn-2" }, async () => {
    throw new Error("private transport body must not appear in reminders");
  }, undefined, session);
  const failed = [...latest.values()].find(status => status.executionId !== [...latest.keys()][0]);
  assert.equal(failed?.state, "failed");
  assert.doesNotMatch(JSON.stringify(writes), /private transport body/);

  await runner.dispatch("started", agent, "turn-3", { "turn.id": "turn-3" }, async () => {
    throw new DeliveryUncertain("private delivery body must not appear in reminders");
  }, undefined, session);
  const uncertain = [...latest.values()].find(status => status.executionId !== [...latest.keys()][0] && status.executionId !== failed?.executionId);
  assert.equal(uncertain?.state, "uncertain");
  assert.match(uncertain?.summary ?? "", /未自动重发/);
  assert.doesNotMatch(JSON.stringify(writes), /private delivery body/);
});

test("startup hooks publish progress and completion on one stable status item", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-startup-hook-reminder-"));
  const settings = settingsSchema.parse({ rules: [], hookRules: [{
    id: "startup-instruction", event: "create", enabled: true, providers: ["*"], workspaceIds: ["workspace"],
    actions: [{ type: "instruction", text: "private startup instruction" }],
  }] });
  const runner = new HookRunner(new Store(directory), async () => settings, () => false);
  const writes: HookExecutionStatus[] = [];
  const request = { agentId: "startup-reminder-agent", reason: "create", purpose: "interactive", provider: "codex",
    workspaceId: "workspace", appendSystemPrompt: [], env: {}, tools: [], mcpServers: {}, background: false } as never;
  const session = { id: "startup-reminder-agent", publishHookExecution: async (status: HookExecutionStatus) => { writes.push(status); } } as Session;
  t.after(async () => { await runner.stop(); await rm(directory, { recursive: true, force: true }); });

  const result = await runner.open(request, session);
  assert.equal(result?.appendSystemPrompt?.length, 1);
  assert.ok(writes.length >= 2);
  assert.equal(new Set(writes.map(status => status.executionId)).size, 1);
  assert.equal(writes[0].state, "running");
  assert.equal(writes.at(-1)?.state, "confirmed");
  assert.doesNotMatch(JSON.stringify(writes), /private startup instruction/);
});

test("an unknown submission is shown as uncertain, never as ordinary progress", () => {
  const status = hookExecutionStatusForRecord({
    id: "unknown-delivery", state: "pending", updatedAt: 1,
    steps: [{ type: "continue", state: "transport failed", submission: "unknown" }],
  } as never);
  assert.equal(status.state, "uncertain");
  assert.match(status.summary, /未自动重发/);
});

test("a stalled reminder writer cannot hold or retry a hook action", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-stalled-hook-reminder-"));
  const settings = settingsSchema.parse({ rules: [], hookRules: [{
    id: "started-note", event: "started", enabled: true, providers: ["*"],
    actions: [{ type: "note", text: "one action" }],
  }] });
  const runner = new HookRunner(new Store(directory), async () => settings, () => false);
  let actions = 0;
  const session = { id: agent.id, publishHookExecution: async () => new Promise<void>(() => {}) } as unknown as Session;
  t.after(async () => { await runner.stop(); await rm(directory, { recursive: true, force: true }); });

  await runner.dispatch("started", agent, "stalled-reminder", {}, async () => { actions++; return "done"; }, undefined, session);
  assert.equal(actions, 1);
  const history = await runner.history(agent.id);
  assert.equal(history[0]?.state, "confirmed");
});

test("a synchronous reminder writer error cannot abort a hook action", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-sync-hook-reminder-"));
  const settings = settingsSchema.parse({ rules: [], hookRules: [{
    id: "started-note", event: "started", enabled: true, providers: ["*"],
    actions: [{ type: "note", text: "one action" }],
  }] });
  const runner = new HookRunner(new Store(directory), async () => settings, () => false);
  let actions = 0;
  const session = { id: agent.id, publishHookExecution() { throw new Error("private timeline failure"); } } as unknown as Session;
  t.after(async () => { await runner.stop(); await rm(directory, { recursive: true, force: true }); });

  await runner.dispatch("started", agent, "sync-reminder-error", {}, async () => { actions++; return "done"; }, undefined, session);
  assert.equal(actions, 1);
  assert.equal((await runner.history(agent.id))[0]?.state, "confirmed");
});

test("sessionFor updates the same hook status row and mirrors recovery completion", async () => {
  let agentState = { id: "timeline-reminder-agent", provider: "codex", status: "idle", metadata: {} } as unknown as PaseoAgent;
  const rows: Array<{ type: "plugin"; id: string; kind: string; version: number; data: unknown }> = [];
  const handle = {
    refresh: async () => ({ agent: agentState }),
    setMetadata: async (patch: Record<string, unknown>) => { agentState = { ...agentState, metadata: { ...agentState.metadata, ...patch } } as PaseoAgent; },
    timeline: {
      append: async (item: { type: "plugin"; id: string; kind: string; version: number; data: unknown }) => {
        const index = rows.findIndex(row => row.id === item.id);
        if (index < 0) rows.push(structuredClone(item));
        else rows[index] = structuredClone(item);
      },
    },
  };
  const paseo = { agents: { ref: () => handle } } as unknown as PaseoApi;
  const session = sessionFor(paseo, agentState.id);
  const publishHookExecution = session.publishHookExecution;
  assert.ok(publishHookExecution);

  await publishHookExecution({
    executionId: "stable-execution", state: "running", updatedAt: 1, step: "压缩上下文", summary: "自动规则正在执行：压缩上下文。",
  });
  await publishHookExecution({
    executionId: "stable-execution", state: "confirmed", updatedAt: 2, summary: "自动规则已完成。",
  });
  const hookRow = rows.filter(row => row.id === hookExecutionTimelineId("stable-execution"));
  assert.equal(hookRow.length, 1);
  assert.equal(hookRow[0].kind, "recovery-status");
  assert.equal((hookRow[0].data as HookExecutionStatus).state, "confirmed");

  await session.publish(recoveryRecord(agentState.id, "recovery-1", "recovered", 3, "sensitive provider error"));
  const recoveryReminder = rows.find(row => row.id === hookExecutionTimelineId("recovery-1"));
  assert.ok(recoveryReminder);
  assert.equal(recoveryReminder.kind, "recovery-status");
  assert.equal((recoveryReminder.data as HookExecutionStatus).state, "confirmed");
  assert.doesNotMatch(JSON.stringify(recoveryReminder.data), /sensitive provider error/);
  assert.doesNotMatch(JSON.stringify(rows.filter(row => row.id.includes("recovery-warning:"))), /sensitive provider error/);

  await session.publish(recoveryRecord(agentState.id, "recovery-uncertain", "uncertain", 4, "sensitive provider error", [
    { stepId: "resume", type: "continue", completion: "turn_finished", state: "提交结果待确认", submission: "accepted" },
  ]));
  const uncertainReminder = rows.find(row => row.id === hookExecutionTimelineId("recovery-uncertain"));
  assert.ok(uncertainReminder);
  assert.equal((uncertainReminder.data as HookExecutionStatus).state, "uncertain");
  assert.match((uncertainReminder.data as HookExecutionStatus).summary, /未自动重发/);
  assert.doesNotMatch(JSON.stringify(uncertainReminder.data), /sensitive provider error/);
});

test("paused recovery reminders preserve pause and uncertain submission meaning", () => {
  const base = { agentId: agent.id, incidentId: "paused-reminder", updatedAt: 10, reason: "paused" } as const;
  const paused = hookExecutionStatusForRecovery({ ...base, phase: "paused" });
  assert.equal(paused.state, "paused");
  assert.match(paused.summary, /自动恢复已暂停/);
  const uncertain = hookExecutionStatusForRecovery({ ...base, phase: "paused", steps: [
    { stepId: "continue", type: "continue", completion: "turn_finished", state: "提交结果待确认", submission: "accepted" },
  ] });
  assert.equal(uncertain.state, "uncertain");
  assert.match(uncertain.summary, /未自动重发；请先核对原会话/);
  assert.match(hookExecutionStatusForRecord({ id: "override", state: "pending", updatedAt: 1, steps: [] }, "paused").summary, /自动规则已暂停/);
});

test("a recovery preflight failure publishes a safe reminder before any message is sent", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-preflight-reminder-"));
  const settings = settingsSchema.parse({});
  const controller = new Controller(new Store(directory), async () => settings, 1);
  const failure = JSON.stringify({ error: { code: LIMIT_CODE, message: "turn limit" } });
  const snapshot = { id: agent.id, provider: "codex", workspaceId: "workspace", cwd: "/tmp", model: "test",
    currentModeId: null, thinkingOptionId: null, options: {}, persistence: null, status: "running",
    activeTurn: { id: "busy-turn" }, pendingPermissions: [], lastError: failure, archivedAt: null, background: false } as unknown as PaseoAgent;
  const reminders: HookExecutionStatus[] = [];
  const sent: string[] = [];
  const session = {
    id: agent.id,
    snapshot: async () => snapshot,
    publishHookExecution: async (status: HookExecutionStatus) => { reminders.push(status); },
    send: async (text: string) => { sent.push(text); },
  } as unknown as Session;
  t.after(async () => { await controller.dispose(); await rm(directory, { recursive: true, force: true }); });

  const event: TurnEvent = { agent, turnId: "busy-turn", outcome: { kind: "failed", error: { message: failure, code: LIMIT_CODE } } };
  controller.turn(event, session);
  await controller.waitIdle();

  assert.deepEqual(sent, []);
  assert.equal(reminders.length, 1);
  assert.equal(reminders[0].state, "skipped");
  assert.match(reminders[0].summary, /没有提交新的压缩或接续请求/);
});

test("disabled and closed recovery is silent and does not publish skipped reminders", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-silent-recovery-"));
  const enabled = settingsSchema.parse({});
  const cases = [
    { settings: { ...enabled, enabled: false }, snapshot: { status: "idle", archivedAt: null } },
    { settings: enabled, snapshot: { status: "closed", archivedAt: null } },
    { settings: enabled, snapshot: { status: "idle", archivedAt: Date.now() } },
  ];
  const controllers: Controller[] = [];
  t.after(async () => { await Promise.all(controllers.map(controller => controller.dispose())); await rm(directory, { recursive: true, force: true }); });
  for (const [index, entry] of cases.entries()) {
    const controller = new Controller(new Store(join(directory, String(index))), async () => entry.settings, 1);
    controllers.push(controller);
    const reminders: HookExecutionStatus[] = [];
    const snapshot = { id: agent.id, provider: "codex", workspaceId: "workspace", cwd: "/tmp", model: "test",
      currentModeId: null, thinkingOptionId: null, options: {}, persistence: null, ...entry.snapshot, activeTurn: null,
      pendingPermissions: [], lastError: "failure", background: false } as unknown as PaseoAgent;
    const session = { id: agent.id, snapshot: async () => snapshot, publishHookExecution: async (status: HookExecutionStatus) => { reminders.push(status); } } as unknown as Session;
    controller.turn({ agent, turnId: `silent-${index}`, outcome: { kind: "failed", error: { message: "failure" } } }, session);
    await controller.waitIdle();
    assert.deepEqual(reminders, []);
  }
});

test("an epoch-mismatched uncertain recovery displays its safety block without sending a message", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-uncertain-reminder-"));
  const store = new Store(directory);
  const settings = settingsSchema.parse({});
  const controller = new Controller(store, async () => settings, 1);
  const failure = JSON.stringify({ error: { code: LIMIT_CODE, message: "turn limit" } });
  const prior = journalSchema.parse({
    schemaVersion: 1, agentId: agent.id, provider: "codex", incidentId: "older-incident", phase: "uncertain", reason: "",
    failedTurnId: "older-failed", epoch: "older-epoch", baselineSeq: 1, userSeq: 1, configHash: "old-config",
    compactMessageId: "old-compact", resumeMessageId: "old-resume", rule: settings.rules[0],
    steps: [
      { stepId: "compact", type: "command", completion: "compaction_settled", state: "已完成", submission: "accepted" },
      { stepId: "continue", type: "continue", completion: "turn_finished", state: "提交结果待确认", submission: "accepted" },
    ],
    resumeTurnId: "older-resume-turn", resumeUserSeq: 2, compactSentAt: 1, resumeSentAt: 2,
    attempts: [1], processed: [], startedAt: 1, updatedAt: 2,
  });
  await store.write(prior);
  const entries = [
    { seqStart: 5, seqEnd: 5, turnId: "new-failed", item: { type: "user_message", text: "new task" } },
    { seqStart: 6, seqEnd: 6, turnId: "new-failed", item: { type: "error", message: failure } },
  ] as Entry[];
  const page = { agentId: agent.id, requestId: "page", direction: "tail", projection: "canonical", epoch: "new-epoch",
    reset: false, staleCursor: false, gap: false, entries, hasOlder: false, hasNewer: false,
    window: { minSeq: 1, maxSeq: 6, nextSeq: 7 }, startCursor: null, endCursor: null, error: null } as Page;
  const sent: string[] = [];
  const reminders: HookExecutionStatus[] = [];
  const snapshot = { id: agent.id, provider: "codex", workspaceId: "workspace", cwd: "/tmp", model: "test",
    currentModeId: null, thinkingOptionId: null, options: {}, persistence: null, status: "idle", activeTurn: null,
    pendingPermissions: [], lastError: failure, archivedAt: null, background: false } as unknown as PaseoAgent;
  const session = {
    id: agent.id,
    snapshot: async () => snapshot,
    page: async () => page,
    publishHookExecution: async (status: HookExecutionStatus) => { reminders.push(status); },
    send: async (text: string) => { sent.push(text); },
  } as unknown as Session;
  t.after(async () => { await controller.dispose(); await rm(directory, { recursive: true, force: true }); });

  const event: TurnEvent = { agent, turnId: "new-failed", outcome: { kind: "failed", error: { message: failure, code: LIMIT_CODE } } };
  controller.turn(event, session);
  await controller.waitIdle();

  assert.equal(sent.length, 0);
  assert.equal(reminders.length, 1);
  assert.equal(reminders[0].state, "skipped");
  assert.match(reminders[0].summary, /之前的接续结果仍待核对/);
  assert.equal((await store.read(agent.id))?.incidentId, "older-incident");
  assert.equal((await store.read(agent.id))?.phase, "uncertain");
});

test("repeated uncertain blocks reuse a separate aggregate reminder identity", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-uncertain-aggregate-"));
  const store = new Store(directory);
  const settings = settingsSchema.parse({});
  const controller = new Controller(store, async () => settings, 1);
  const prior = recoveryRecord(agent.id, "older-incident", "uncertain", 2, "", [
    { stepId: "continue", type: "continue", completion: "turn_finished", state: "提交结果待确认", submission: "accepted" },
  ]);
  prior.failedTurnId = "prior-failure";
  prior.epoch = "epoch";
  prior.baselineSeq = 1;
  prior.resumeUserSeq = 2;
  await store.write(prior);
  const failure = JSON.stringify({ error: { code: LIMIT_CODE, message: "turn limit" } });
  const entries = [
    { seqStart: 5, seqEnd: 5, turnId: "new-failure", item: { type: "user_message", text: "new task" } },
    { seqStart: 6, seqEnd: 6, turnId: "new-failure", item: { type: "error", message: failure } },
  ] as Entry[];
  const page = { agentId: agent.id, requestId: "page", direction: "tail", projection: "canonical", epoch: "new-epoch",
    reset: false, staleCursor: false, gap: false, entries, hasOlder: false, hasNewer: false,
    window: { minSeq: 1, maxSeq: 6, nextSeq: 7 }, startCursor: null, endCursor: null, error: null } as Page;
  const snapshot = { id: agent.id, provider: "codex", workspaceId: "workspace", cwd: "/tmp", model: "test",
    currentModeId: null, thinkingOptionId: null, options: {}, persistence: null, status: "idle", activeTurn: null,
    pendingPermissions: [], lastError: failure, archivedAt: null, background: false } as unknown as PaseoAgent;
  const reminders: HookExecutionStatus[] = [];
  const session = { id: agent.id, snapshot: async () => snapshot, page: async () => page,
    publishHookExecution: async (status: HookExecutionStatus) => { reminders.push(status); } } as unknown as Session;
  t.after(async () => { await controller.dispose(); await rm(directory, { recursive: true, force: true }); });
  const event: TurnEvent = { agent, turnId: "new-failure", outcome: { kind: "failed", error: { message: failure, code: LIMIT_CODE } } };
  controller.turn(event, session); await controller.waitIdle();
  controller.turn(event, session); await controller.waitIdle();
  assert.equal(reminders.length, 2);
  assert.equal(reminders[0].executionId, reminders[1].executionId);
  assert.notEqual(reminders[0].executionId, prior.incidentId);
});

test("a queued failure error reminder uses the queued turn and session", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-queued-reminder-"));
  const store = new Store(directory);
  const settings = settingsSchema.parse({});
  const controller = new Controller(store, async () => settings, 1);
  const prior = recoveryRecord(agent.id, "queued-incident", "paused", 2, "");
  prior.failedTurnId = "second-turn";
  await store.write(prior);
  const reminders: HookExecutionStatus[] = [];
  const secondSnapshot = { id: agent.id, provider: "codex", workspaceId: "workspace", cwd: "/tmp", model: "test",
    currentModeId: null, thinkingOptionId: null, options: {}, persistence: null, status: "idle", activeTurn: null,
    pendingPermissions: [], lastError: "failure", archivedAt: null, background: false } as unknown as PaseoAgent;
  const secondSession = { id: agent.id, snapshot: async () => { throw new Error("queued snapshot failed"); },
    publishHookExecution: async (status: HookExecutionStatus) => { reminders.push(status); } } as unknown as Session;
  let controllerQueued = false;
  const firstSession = { id: agent.id, snapshot: async () => {
    if (!controllerQueued) { controllerQueued = true; controller.turn({ agent, turnId: "second-turn", outcome: { kind: "failed", error: { message: "failure" } } }, secondSession); }
    return secondSnapshot;
  } } as unknown as Session;
  t.after(async () => { await controller.dispose(); await rm(directory, { recursive: true, force: true }); });
  controller.turn({ agent, turnId: "first-turn", outcome: { kind: "failed", error: { message: "unmatched" } } }, firstSession);
  await controller.waitIdle();
  assert.equal(reminders.length, 1);
  assert.equal(reminders[0].executionId, prior.incidentId);
});
