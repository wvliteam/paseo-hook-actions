import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile, mkdir, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { createServer as createWebhook } from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createPaseoApi } from "@getpaseo/client";
import type { Execution } from "../shared/hook-actions";
import { CUSTOM_METADATA_PREFIX, CUSTOM_STATUS_KEY } from "../shared/plugin-id";
import { PLUGIN_ID, STATUS_KEY, settingsSchema, type HistoryPage } from "../shared/contracts";
import { actionTemplates } from "../shared/action-templates";
import { exportRulesConfigJson } from "../client/rule-import-export";
import { observeRulesRpc, type ObservationState } from "../shared/rule-observation";
import { setupHealthRpc } from "../shared/setup-health";
import { metadataNoteDelivered, stopOnClose } from "./smoke-helpers";

const home = await mkdtemp(join(tmpdir(), "paseo-recovery-daemon-"));
const server = createServer();
await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
const port = (server.address() as { port: number }).port;
await new Promise<void>((r, reject) => server.close(e => e ? reject(e) : r()));
const log = join(home, "fixture-methods.jsonl");
const metadataGate = join(home, "metadata-fixture-ready");
const config = { pluginsEnabled: true, daemon: { listen: `127.0.0.1:${port}`, relay: { enabled: false } }, agents: { providers: {
  codex: { command: [process.execPath, resolve("tests/fake-codex.mjs")], env: { RECOVERY_FIXTURE_LOG: log, RECOVERY_FIXTURE_METADATA_GATE: metadataGate } },
  claude: { enabled: false }, opencode: { enabled: false }, copilot: { enabled: false }, pi: { enabled: false }, antigravity: { enabled: false }, muse: { enabled: false },
} } };
await writeFile(join(home, "config.json"), JSON.stringify(config));
await mkdir(join(home, "workspace"));
const child = spawn("paseo", ["daemon", "run", "--home", home], { env: { ...process.env, PASEO_HOME: home, PASEO_LISTEN: `127.0.0.1:${port}`, PASEO_RELAY_ENABLED: "false" }, stdio: ["ignore", "pipe", "pipe"] });
const stopChild = stopOnClose(child);
let output = "";
child.stdout.on("data", b => { output = (output + b).slice(-20000); });
child.stderr.on("data", b => { output = (output + b).slice(-20000); });
const daemon = new DaemonClient({ clientId: "hook-actions-fixture", clientType: "cli", url: `ws://127.0.0.1:${port}/ws`, connectTimeoutMs: 5000, reconnect: { enabled: false } });
const client = createPaseoApi(daemon);
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));
console.log("Isolated daemon home:", home);
try {
  let connected = false;
  for (let i = 0; i < 60; i++) {
    try { const res = await fetch(`http://127.0.0.1:${port}/api/health`); if (res.ok) { connected = true; break; } } catch {}
    if (child.exitCode !== null) throw new Error("Isolated daemon exited: " + output);
    await pause(500);
  }
  assert.ok(connected, "isolated daemon did not become ready: " + output);
  const install = execFileSync("paseo", ["plugin", "install", resolve("."), "--home", home], { encoding: "utf8", env: { ...process.env, PASEO_HOME: home }, timeout: 60000 });
  console.log(install.trim());
  await daemon.connect();
  const agent = await client.agents.create({ config: { provider: "codex/gpt-5.4" }, cwd: join(home, "workspace"), title: "Recovery isolated fixture" });
  await agent.send("Trigger local recovery fixture.");
  let phase: unknown;
  for (let i = 0; i < 100; i++) {
    await agent.refresh();
    const status = agent.metadata?.[STATUS_KEY] as { phase?: string; reason?: string } | undefined;
    if (phase !== status?.phase) { phase = status?.phase; console.log("phase:", phase, status?.reason ?? ""); }
    if (phase === "recovered") break;
    if (["paused", "uncertain", "tripped"].includes(String(phase))) throw new Error("Recovery did not complete: " + JSON.stringify(status));
    await pause(300);
  }
  assert.equal(phase, "recovered");
  const methods = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line).method);
  assert.equal(methods.filter(m => m === "thread/compact/start").length, 1);
  assert.equal(methods.filter(m => m === "turn/start").length, 2);
  const data = join(home, "plugin-data", "paseo-turn-limit-recovery");
  assert.ok((await readdir(data)).some(n => n.endsWith(".json")));
  console.log("PASS: real daemon hook -> native compact -> one continuation -> recovered; correct daemon home");
  const observe = (operation: "read" | "start" | "stop") =>
    daemon.invokePluginRpc(PLUGIN_ID, observeRulesRpc.name, { agentId: agent.id, operation }) as Promise<ObservationState>;
  assert.deepEqual(await daemon.invokePluginRpc(PLUGIN_ID, setupHealthRpc.name, {}), { effective: "ready", enabled: true });
  assert.deepEqual(await observe("read"), { state: "off", startedAt: null, expiresAt: null, entries: [] });
  const observationWindow = await observe("start");
  assert.equal(observationWindow.state, "active");
  assert.equal(observationWindow.entries.length, 0);
  assert.deepEqual(observationWindow.samples, []);
  assert.ok(observationWindow.windowId);
  assert.ok((observationWindow.expiresAt ?? 0) > (observationWindow.startedAt ?? 0));
  const repeatedWindow = await observe("start");
  assert.equal(repeatedWindow.expiresAt, observationWindow.expiresAt, "duplicate start must not extend the observation");
  assert.equal(repeatedWindow.windowId, observationWindow.windowId);

  const saved = await daemon.invokePluginRpc(PLUGIN_ID, "settings.recovery.read", {}) as { revision: string; values: unknown };
  const readVersions = () => daemon.invokePluginRpc(PLUGIN_ID, "settings.rule-versions.read", {}) as Promise<{
    revision: string;
    values: unknown;
  }>;
  const initialVersions = await readVersions();
  assert.deepEqual(initialVersions.values, { versions: [] });
  const snapshot = {
    name: "Initial recovery",
    createdAt: Date.now(),
    json: exportRulesConfigJson(settingsSchema.parse(saved.values)),
  };
  const archived = { versions: [snapshot] };
  const archiveResult = await daemon.invokePluginRpc(PLUGIN_ID, "settings.rule-versions.write", {
    revision: initialVersions.revision,
    values: archived,
  }) as { status: string };
  assert.equal(archiveResult.status, "saved");
  assert.deepEqual((await readVersions()).values, archived);
  assert.deepEqual(await daemon.invokePluginRpc(PLUGIN_ID, "settings.recovery.read", {}), saved);
  const library = await daemon.invokePluginRpc(PLUGIN_ID, "settings.action-templates.read", {}) as { revision: string; values: unknown };
  assert.deepEqual(library.values, { definitionVersion: 1, templates: [] });
  const templates = [
    { name: "通知正文", action: { type: "notify", text: "请查看会话", target: "" } },
    { name: "继续", action: { type: "prompt", prompt: "继续" } },
    { id: "session-note", name: "记录", action: { type: "note", text: "原始备注" } },
  ];
  const desktopValues = z.json().parse(actionTemplates.schema.parse({ templates: [
    templates[0], { ...templates[1], action: { ...templates[1].action, params: undefined } }, templates[2],
  ] }));
  const writeTemplate = (revision: string) => daemon.invokePluginRpc(PLUGIN_ID, "settings.action-templates.write", { revision, values: desktopValues }) as Promise<{ status: string }>;
  assert.equal((await writeTemplate(library.revision)).status, "saved");
  assert.equal((await writeTemplate(library.revision)).status, "conflict");
  const reread = await daemon.invokePluginRpc(PLUGIN_ID, "settings.action-templates.read", {}) as { values: unknown; revision: string };
  assert.deepEqual(reread.values, { definitionVersion: 1, templates: templates.map(t => ({ ...t, definitionVersion: 1 })) });
  console.log("PASS: host preserves partial legacy actions, saves a fixed action and rejects stale writes");
  const values = settingsSchema.parse(saved.values);
  values.hookRules = [{ id: "success-note", event: "completed", enabled: true, providers: ["codex"], actions: [{ type: "note", text: "原始备注", shortcutId: "session-note" }] }];
  const result = await daemon.invokePluginRpc(PLUGIN_ID, "settings.recovery.write", { revision: saved.revision, values }) as { status: string };
  assert.equal(result.status, "saved");
  const revised = [...templates.slice(0, 2), { id: "session-note", name: "成功备注", action: { type: "note", text: "本次执行读取到更新后的动作" } }];
  const updatedLibrary = await daemon.invokePluginRpc(PLUGIN_ID, "settings.action-templates.write",
    { revision: reread.revision, values: { templates: revised } }) as { status: string };
  assert.equal(updatedLibrary.status, "saved");
  const receipt = await daemon.invokePluginRpc(PLUGIN_ID, "hooks.user-input", { agentId: agent.id });
  assert.equal(typeof receipt, "string");
  await agent.send("Confirmed user task", { messageId: String(receipt) });
  let noted = false;
  for (let i = 0; i < 40; i++) {
    const page = await agent.timeline.refetch({ direction: "tail", projection: "canonical", limit: 200, wholeTurns: true });
    const notes = page.entries.filter(row => row.item.type === "plugin" && row.item.kind === "hook-note");
    if (notes.length === 1) {
      const item = notes[0].item;
      assert.ok(item.type === "plugin" && JSON.stringify(item.data).includes("本次执行读取到更新后的动作"), "bound step must execute current named action");
      noted = true;
      break;
    }
    if (i === 39) console.log("Fixture turn evidence", page.entries.map(row => [row.seqEnd, row.turnId, row.item.type, row.item.type === "user_message" && row.item.clientMessageId]));
    await pause(200);
  }
  assert.ok(noted, "confirmed user turn should append one fixed note");
  const after = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line).method);
  assert.equal(after.filter(m => m === "turn/start").length, 3, "writing the note starts zero model turns");
  console.log("PASS: renamed shortcut with new parameters -> existing success rule writes the updated note, zero additional model turns");
  let observation: ObservationState | undefined;
  for (let i = 0; i < 30; i++) {
    observation = await observe("read");
    if (observation.entries.some(e => e.event === "completed" && e.decision === "started" && e.ruleId === "success-note")) break;
    await pause(100);
  }
  assert.ok(observation, "observation RPC should be readable");
  const retainedSample = observation.samples?.find(e => e.sample?.event === "completed" && e.sample.hasTurn);
  assert.ok(retainedSample?.correlation, "the daemon must expose an independently retained, correlated sample");
  assert.ok(observation.entries.some(e => e.event === "completed" && e.decision === "started" && e.ruleId === "success-note" &&
    e.correlation === retainedSample.correlation), "capturing observations must not change the live winner");
  assert.equal(observation.windowId, observationWindow.windowId);
  assert.doesNotMatch(JSON.stringify(observation), /Confirmed user task|RECOVERY_FIXTURE_SUCCESS|本次执行读取到更新后的动作/);
  assert.deepEqual(await observe("stop"), { state: "off", startedAt: null, expiresAt: null, entries: [] });
  assert.equal((await observe("read")).entries.length, 0);
  const restartedWindow = await observe("start");
  assert.notEqual(restartedWindow.windowId, observationWindow.windowId);
  assert.deepEqual(restartedWindow.samples, []);
  assert.deepEqual(await observe("stop"), { state: "off", startedAt: null, expiresAt: null, entries: [] });
  console.log("PASS: setup health, grouped redacted samples, exactly-once hook action and observation cleanup");

  const ready = await daemon.invokePluginRpc(PLUGIN_ID, "settings.recovery.read", {}) as { revision: string };
  await agent.refresh();
  assert.ok(agent.workspaceId);
  values.hookRules = [{ ...values.hookRules[0], id: "one-followup", workspaceIds: [agent.workspaceId], actions: [{ type: "prompt", prompt: "Fixture followup" }] }];
  assert.equal((await daemon.invokePluginRpc(PLUGIN_ID, "settings.recovery.write", { revision: ready.revision, values }) as { status: string }).status, "saved");
  const input = await daemon.invokePluginRpc(PLUGIN_ID, "hooks.user-input", { agentId: agent.id });
  await agent.send("Second confirmed task", { messageId: String(input) });
  let confirmed = false;
  for (let i = 0; i < 40; i++) {
    const history = await daemon.invokePluginRpc(PLUGIN_ID, "hooks.history", { agentId: agent.id }) as { state: string; ruleId: string }[];
    if (history.some(e => e.ruleId === "one-followup" && e.state === "confirmed")) { confirmed = true; break; }
    if (i === 39) {
      const page = await agent.timeline.refetch({ direction: "tail", projection: "canonical", limit: 200, wholeTurns: true });
      console.log("Fixture correlation", history, page.entries.map(r => [r.seqEnd, r.turnId, r.item.type, r.item.type === "tool_call" ? r.item.callId : r.item.type === "user_message" ? r.item.clientMessageId : ""]));
    }
    await pause(200);
  }
  assert.ok(confirmed, "followup terminal event should settle the originating execution");
  const finalMethods = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line).method);
  assert.equal(finalMethods.filter(m => m === "turn/start").length, 5);
  console.log("PASS: workspace-scoped user success -> exactly one confirmed model followup");
  const chainConfig = await daemon.invokePluginRpc(PLUGIN_ID, "settings.recovery.read", {}) as { revision: string };
  values.hookRules = [{ ...values.hookRules[0], id: "success-chain", actions: [
    { type: "command", command: "compact", stepId: "compact" },
    { type: "prompt", prompt: "First chained prompt", completion: "turn_finished", stepId: "first" },
    { type: "prompt", prompt: "Final chained prompt", completion: "accepted", stepId: "last" },
  ] }];
  assert.equal((await daemon.invokePluginRpc(PLUGIN_ID, "settings.recovery.write", { revision: chainConfig.revision, values }) as { status: string }).status, "saved");
  const chainInput = await daemon.invokePluginRpc(PLUGIN_ID, "hooks.user-input", { agentId: agent.id });
  await agent.send("Run the success chain", { messageId: String(chainInput) });
  let chain: Execution | undefined;
  for (let i = 0; i < 80; i++) {
    const history = await daemon.invokePluginRpc(PLUGIN_ID, "hooks.history", { agentId: agent.id }) as Execution[];
    chain = history.find(row => row.ruleId === "success-chain" && row.source === "user");
    // A completed intermediate turn is durably marked settled before the next
    // step resumes. Keep waiting; all final-state and exactly-once assertions remain below.
    if (chain && chain.state !== "pending" && chain.state !== "settled") break;
    await pause(200);
  }
  assert.equal(chain?.state, "confirmed", chain?.reason);
  assert.deepEqual(chain?.steps.map(step => [step.stepId, step.completion, step.submission]), [
    ["compact", "compaction_settled", "accepted"], ["first", "turn_finished", "accepted"], ["last", "accepted", "accepted"],
  ]);
  assert.equal(chain.steps[1].observation?.outcome, "completed");
  assert.equal(chain.steps[2].observation?.outcome, undefined);
  const filter = { ruleId: "success-chain", event: "completed", from: chain.startedAt, to: chain.startedAt };
  const filteredHistory = (state: string) => daemon.invokePluginRpc(PLUGIN_ID, "hooks.history-page", {
    agentId: agent.id, filter: { ...filter, state }, limit: 1,
  }) as Promise<HistoryPage>;
  const accepted = await filteredHistory("settled");
  assert.deepEqual(accepted.records.map(row => row.id), [chain.id]);
  assert.equal(accepted.nextCursor, null);
  assert.ok(accepted.records[0].steps.every(step => step.durationMs !== undefined && step.durationMs >= 0));
  assert.deepEqual((await filteredHistory("confirmed")).records, []);
  console.log("PASS: paged RPC filters by rule, event, inclusive start time and acceptance status with step timings");
  let commands: string[] = [];
  for (let i = 0; i < 40; i++) {
    commands = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line).method).slice(finalMethods.length)
      .filter(method => method === "thread/compact/start" || method === "turn/start");
    if (commands.length >= 4 && !(await agent.refresh())?.agent.activeTurn) break;
    await pause(150);
  }
  assert.deepEqual(commands, ["turn/start", "thread/compact/start", "turn/start", "turn/start"]);
  const chainRows = await daemon.invokePluginRpc(PLUGIN_ID, "hooks.history", { agentId: agent.id }) as Execution[];
  assert.equal(chainRows.filter(row => row.ruleId === "success-chain" && row.source === "user").length, 1);
  console.log("PASS: real user success compacts, waits for its first automatic turn and accepts its final prompt once");
  const beforeCreate = await daemon.invokePluginRpc(PLUGIN_ID, "settings.recovery.read", {}) as { revision: string };
  values.rules = [];
  values.hookRules = [{ id: "startup", event: "create", enabled: true, workspaceIds: [agent.workspaceId], providers: ["codex"], actions: [{ type: "instruction", text: "HOOK_STARTUP_FIXTURE" }, { type: "env", key: "HOOK_COMBINED", value: "yes" }] }];
  assert.equal((await daemon.invokePluginRpc(PLUGIN_ID, "settings.recovery.write", { revision: beforeCreate.revision, values }) as { status: string }).status, "saved");
  const created = await client.workspaces.ref(agent.workspaceId).agents.create({ config: { provider: "codex/gpt-5.4" }, title: "Startup fixture", prompt: "Initial user task" });
  let initialized = false;
  for (let i = 0; i < 30; i++) {
    const calls = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    if (calls.filter(c => c.method === "turn/start").length >= 9) {
      assert.equal(calls.filter(c => c.method === "turn/start").length, 9);
      initialized = calls.some(c => c.hasStartupInstruction && c.hasStartupEnv);
      break;
    }
    await pause(250);
  }
  assert.ok(initialized, "startup instruction should reach the provider before the initial task");
  console.log("PASS: creation with initial user task receives combined system instructions and environment without an extra turn");
  const beforeEvents = await daemon.invokePluginRpc(PLUGIN_ID, "settings.recovery.read", {}) as { revision: string };
  values.hookRules = [{ id: "started-title", enabled: true, event: "started", providers: ["*"],
    tests: [[{ field: "agent.title", op: "contains", value: "Startup fixture" }]], actions: [{ type: "note", text: "NEW_RULE_HIT" }] }];
  assert.equal((await daemon.invokePluginRpc(PLUGIN_ID, "settings.recovery.write", { revision: beforeEvents.revision, values }) as { status: string }).status, "saved");
  await created.send("Check the predefined start rule.");
  let matched = false;
  for (let i = 0; i < 40; i++) {
    const page = await created.timeline.refetch({ direction: "tail", limit: 100, projection: "canonical" });
    if (page.entries.some(e => e.item.type === "plugin" && e.item.kind === "hook-note" && JSON.stringify(e.item.data).includes("NEW_RULE_HIT"))) {
      matched = true; break;
    }
    await pause(200);
  }
  assert.ok(matched, "the configured native start hook should match the title and append the note");
  console.log("PASS: saved trigger + typed condition + action dispatch on the next real daemon turn");
  const deliveries: { event: string; text: string; agentId: string; deliveryId: string }[] = [];
  const webhook = createWebhook(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    deliveries.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    response.writeHead(204).end();
  });
  await new Promise<void>(resolve => webhook.listen(0, "127.0.0.1", resolve));
  try {
    const feedbackDir = join(home, "feedback-workspace");
    await mkdir(feedbackDir);
    const failed = await client.agents.create({ config: { provider: "codex/gpt-5.4" }, cwd: feedbackDir, title: "Feedback-only fixture" });
    await failed.refresh();
    assert.ok(failed.workspaceId);
    assert.notEqual(failed.workspaceId, agent.workspaceId);
    const current = await daemon.invokePluginRpc(PLUGIN_ID, "settings.recovery.read", {}) as { revision: string };
    const fallback = { ...settingsSchema.parse({}).rules[0], workspaceIds: [failed.workspaceId] };
    values.hookRules = [];
    const webhookPort = (webhook.address() as AddressInfo).port;
    values.targets = [{
      id: "test-webhook",
      kind: "webhook",
      url: `http://127.0.0.1:${webhookPort}`,
      allowPrivateNetwork: true,
    }];
    values.rules = [{ ...fallback, id: "feedback-only", actions: [
      { type: "note", text: "Failure observed" },
      { type: "notify", target: "test-webhook", text: "{{error.code}}", substitute: true },
    ] }, fallback];
    const written = await daemon.invokePluginRpc(PLUGIN_ID, "settings.recovery.write", { revision: current.revision, values }) as { status: string };
    assert.equal(written.status, "saved");
    const countCalls = async () => {
      const calls = (await readFile(log, "utf8")).trim().split("\n").map(row => JSON.parse(row).method);
      return [calls.filter(m => m === "turn/start").length, calls.filter(m => m === "thread/compact/start").length];
    };
    const [turns, compacts] = await countCalls();
    await failed.send("Trigger one failure");
    let run;
    for (let i = 0; i < 50; i++) {
      const history = await daemon.invokePluginRpc(PLUGIN_ID, "hooks.history", { agentId: failed.id }) as { ruleId: string; state: string; steps: { type: string; deliveryId: string }[] }[];
      run = history.find(row => row.ruleId === "feedback-only" && row.state === "confirmed");
      if (run) break;
      await pause(200);
    }
    assert.ok(run, "the first matching failure rule must finish both feedback steps");
    assert.deepEqual(run.steps.map(s => s.type), ["note", "notify"]);
    assert.deepEqual(deliveries, [{ event: "failed", text: "session_turn_limit_exceeded", agentId: failed.id, deliveryId: run.steps[1].deliveryId }]);
    const phase = await daemon.invokePluginRpc(PLUGIN_ID, "recovery.inspect", { agentId: failed.id }) as { phase: string };
    assert.equal(phase.phase, "idle");
    assert.deepEqual(await countCalls(), [turns + 1, compacts]);
    await failed.archive();
    console.log("PASS: actual failed turn writes a note and posts one webhook with no recovery attempt or extra model turn");
  } finally { webhook.closeAllConnections(); await new Promise<void>(resolve => webhook.close(() => resolve())); }
  const metadataConfig = await daemon.invokePluginRpc(PLUGIN_ID, "settings.recovery.read", {}) as { revision: string };
  const obsolete = CUSTOM_METADATA_PREFIX + "obsolete";
  await agent.setMetadata({ [obsolete]: "remove" });
  values.rules = [];
  values.hookRules = [
    { id: "write-custom-state", event: "started", providers: ["*"], enabled: true,
      tests: [[{ field: "metadata.customStatus", op: "not_exists", value: "" }]],
      actions: [{ type: "metadata.set", patch: { [CUSTOM_STATUS_KEY]: { kind: "literal", value: "ready-for-review" },
        [obsolete]: { kind: "literal", value: null }, [CUSTOM_METADATA_PREFIX + "counter"]: { kind: "literal", value: 0 } } }] },
    { id: "read-custom-state", event: "completed", providers: ["*"], enabled: true,
      tests: [[{ field: "metadata.customStatus", op: "equal", value: "ready-for-review" }]],
      actions: [{ type: "note", text: "", params: { text: { kind: "field", fieldId: "metadata.customStatus" } } }] },
  ];
  assert.equal((await daemon.invokePluginRpc(PLUGIN_ID, "settings.recovery.write", { revision: metadataConfig.revision, values }) as { status: string }).status, "saved");
  await agent.send("Write custom metadata.");
  for (let i = 0; i < 50; i++) {
    await agent.refresh();
    if (agent.metadata?.[CUSTOM_STATUS_KEY] === "ready-for-review") break;
    await pause(150);
  }
  assert.equal(agent.metadata?.[CUSTOM_STATUS_KEY], "ready-for-review");
  assert.equal(agent.metadata?.[CUSTOM_METADATA_PREFIX + "counter"], 0);
  assert.equal(agent.metadata?.[obsolete], undefined);
  assert.ok(agent.metadata?.[STATUS_KEY], "internal recovery status must survive a custom patch");
  // The real callback snapshots metadata at turn completion; release the mock
  // turn only after its independent started rule has demonstrably written it.
  await writeFile(metadataGate, "ready");
  let ordinaryCompleted: Execution | undefined;
  const metadataHistory = () => daemon.invokePluginRpc(PLUGIN_ID, "hooks.history", { agentId: agent.id }) as Promise<Execution[]>;
  for (let i = 0; i < 50; i++) {
    const history = await metadataHistory();
    ordinaryCompleted = history.find(row => row.ruleId === "read-custom-state" && row.state === "confirmed" && !!row.turnId);
    if (ordinaryCompleted) break;
    await pause(100);
  }
  assert.ok(ordinaryCompleted, "ordinary input must trigger completed feedback without /hook-input");
  const metadataReceipt = await daemon.invokePluginRpc(PLUGIN_ID, "hooks.user-input", { agentId: agent.id });
  await agent.send("Read custom metadata.", { messageId: String(metadataReceipt) });
  let foundMetadataNote = false;
  for (let i = 0; i < 50; i++) {
    const [history, page] = await Promise.all([
      metadataHistory(), agent.timeline.refetch({ direction: "tail", limit: 100, projection: "canonical" }),
    ]);
    if (metadataNoteDelivered(history, page.entries, ordinaryCompleted)) { foundMetadataNote = true; break; }
    await pause(150);
  }
  assert.ok(foundMetadataNote, "the next user turn must read custom metadata and use it as the note parameter");
  console.log("PASS: native hooks write, delete and read back metadata with a typed field parameter");
  await created.archive();
  await agent.archive();
} catch (error) {
  console.error(output.split("\n").filter(line => /error|failed|plugin.*stderr/i.test(line)).slice(-8).join("\n"));
  throw error;
} finally {
  await daemon.close().catch(() => {});
  await stopChild();
  if (process.env.KEEP_RECOVERY_SMOKE !== "1") await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
