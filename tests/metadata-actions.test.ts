import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginHookAgent } from "@getpaseo/plugin/server";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import { Controller } from "../server/controller";
import { EventRuntime } from "../server/event-runtime";
import { writeMetadata } from "../server/metadata";
import { Store } from "../server/store";
import { DeliveryUncertain, type Session } from "../server/types";
import { settingsSchema } from "../shared/contracts";
import { hookMatches, renderActions, type HookRule } from "../shared/hook-actions";
import { CUSTOM_METADATA_PREFIX, CUSTOM_STATUS_KEY, STATUS_KEY } from "../shared/plugin-id";
import { canPlaceActions, choicesForStep } from "../shared/action-bindings";

const fixed = (value: JsonValue) => ({ kind: "literal" as const, value });
const write = { type: "metadata.set" as const, patch: { [CUSTOM_STATUS_KEY]: { kind: "field" as const, fieldId: "resolution" } } };
const note = { type: "note" as const, text: "read status" };
const respond = { type: "permission" as const, decision: "deny" as const };
const agent: PluginHookAgent = { id: "metadata-agent", provider: "codex", workspaceId: "w", cwd: "/", parentAgentId: null, background: false, title: "fixture", metadata: {} };
async function setup(t: TestContext, hookRules: unknown[]) {
  const directory = await mkdtemp(join(tmpdir(), "paseo-data-action-"));
  const settings = settingsSchema.parse({ rules: [], hookRules });
  const get = async () => settings;
  const controller = new Controller(new Store(directory), get);
  const runtime = new EventRuntime(join(directory, "events"), controller.hooks, controller, get);
  const metadata: Record<string, JsonValue> = { [STATUS_KEY]: "internal", other: true };
  const notes: string[] = [], writes: Record<string, JsonValue>[] = [], decisions: string[] = [];
  const request = { id: "req", kind: "tool" as const, name: "read", provider: "codex", actions: [] };
  const handle = {
    refresh: async () => ({ agent: { ...agent, metadata, status: "idle", pendingPermissions: [request] } }),
    setMetadata: async (patch: Record<string, JsonValue>) => {
      writes.push(patch);
      for (const [key, value] of Object.entries(patch)) { if (value === null) delete metadata[key]; else metadata[key] = value; }
    },
    timeline: { append: async (item: {kind: string; data: {text?: string}}) => {
      if (item.kind === "hook-note" && typeof item.data.text === "string") notes.push(item.data.text);
    } },
    respondToPermission: async (args: {response: {behavior: string}}) => { decisions.push(args.response.behavior); },
  };
  runtime.connect({ agents: { ref: () => handle, list: async () => ({ entries: [], pageInfo: {} }) } } as unknown as PaseoApi);
  t.after(async () => { await runtime.stop(); await controller.dispose(); await rm(directory, { recursive: true, force: true }); });
  return { controller, runtime, notes, writes, metadata, request, decisions };
}

test("permission result persists a custom status that a later turn rule reads, with duplicate delivery suppressed", async t => {
  const base = { providers: ["*"], enabled: true };
  const f = await setup(t, [
    { ...base, id: "remember", event: "resolved", actions: [write] },
    { ...base, id: "consume", event: "started", tests: [[{ field: "metadata.customStatus", op: "equal", value: "deny" }]], actions: [note] },
  ]);
  const event = { agent, requestId: "req", resolution: { behavior: "deny" as const } };
  await f.runtime.resolved(event); await f.runtime.resolved(event);
  assert.deepEqual(f.writes, [{ [CUSTOM_STATUS_KEY]: "deny" }]);
  await f.runtime.started({ agent: { ...agent, metadata: f.metadata }, turnId: "next" });
  assert.deepEqual(f.notes, ["read status"]);
  assert.equal(f.metadata[STATUS_KEY], "internal");
  assert.equal(f.metadata.other, true);
  assert.equal((await f.controller.hooks.history(agent.id)).find(r => r.ruleId === "remember")?.steps[0].completion, "acknowledged");
});

test("a permission response can terminate a note chain and attributes the final outcome to the response step", async t => {
  const rule = { id: "rules", providers: ["*"], workspaceIds: ["w"], event: "permission" as const, enabled: true, actions: [note, respond] };
  assert.equal(hookMatches(rule as HookRule, "permission", "codex", "w", { "request.kind": "question" }), false);
  assert.ok(canPlaceActions("permission", rule.actions));
  assert.ok(!canPlaceActions("permission", [respond, note]));
  assert.deepEqual(choicesForStep("permission", [respond], 1), []);
  const f = await setup(t, [rule]);
  await f.runtime.permission({ agent, request: f.request });
  await f.runtime.resolved({ agent, requestId: "req", resolution: { behavior: "deny" } });
  const [row] = await f.controller.hooks.history(agent.id);
  assert.deepEqual(f.decisions, ["deny"]);
  assert.equal(row.state, "settled");
  assert.match(row.steps[0].state, /备注已写入/);
  assert.doesNotMatch(row.steps[0].state, /请求最终/);
  assert.match(row.steps[1].state, /请求最终 deny/);
});

test("metadata actions validate the namespace and distinguish literal deletion from a nullable field", () => {
  const allowed = { type: "metadata.set" as const, patch: {
    [CUSTOM_STATUS_KEY]: fixed(null), [CUSTOM_METADATA_PREFIX + "flag"]: fixed(false),
    [CUSTOM_METADATA_PREFIX + "count"]: fixed(0), [CUSTOM_METADATA_PREFIX + "record"]: fixed({ nested: ["", 1] }),
  } };
  const base = { event: "started", enabled: true, providers: ["*"], id: "patch" };
  assert.deepEqual(renderActions([allowed], {}, "started"), [allowed]);
  for (const key of [STATUS_KEY, "other-plugin.custom.a", CUSTOM_METADATA_PREFIX]) {
    assert.equal(settingsSchema.safeParse({ hookRules: [{ ...base, actions: [{ type: "metadata.set", patch: { [key]: fixed(0) } }] }] }).success, false);
  }
  assert.throws(() => renderActions([{ ...allowed, patch: { [CUSTOM_STATUS_KEY]: { kind: "field", fieldId: "agent.title" } } }], { "agent.title": null }, "started"), /显式|明确/);
});

test("metadata writes check live workspace and host capability, and preserve a lost acknowledgement as uncertain", async () => {
  let calls = 0;
  const session = { id: agent.id, snapshot: async () => ({ ...agent, status: "idle" }) } as unknown as Session;
  const action = { type: "metadata.set" as const, patch: { [CUSTOM_STATUS_KEY]: fixed(false) } };
  const signal = new AbortController().signal;
  await assert.rejects(writeMetadata(session, action, signal, "w"), /宿主/);
  session.setMetadata = async () => { calls++; throw new Error("lost acknowledgement"); };
  await assert.rejects(writeMetadata(session, action, signal, "other"), /会话/);
  assert.equal(calls, 0);
  await assert.rejects(writeMetadata(session, action, signal, "w"), DeliveryUncertain);
  assert.equal(calls, 1);
});

test("coverage: numeric, boolean and JSON metadata round-trip into later hook conditions and bindings", async t => {
  const prefix=CUSTOM_METADATA_PREFIX;
  const f=await setup(t,[
    {id:"save",event:"resolved",enabled:true,providers:["*"],actions:[{type:"metadata.set",patch:{[prefix+"retryCount"]:fixed(2),[prefix+"ready"]:fixed(true),[prefix+"details"]:fixed({files:["a"]})}}]},
    {id:"read",event:"started",enabled:true,providers:["*"],tests:[[{field:"metadata.custom.number.retryCount",op:"gte",value:2},{field:"metadata.custom.boolean.ready",op:"equal",value:true}]],actions:[{type:"metadata.set",patch:{[prefix+"copy"]:{kind:"field",fieldId:"metadata.custom.json.details"}}},{type:"note",text:"count {{metadata.custom.number.retryCount}} / {{metadata.custom.json.details}}",substitute:true}]}
  ]);
  await f.runtime.resolved({agent,requestId:"roundtrip",resolution:{behavior:"allow"}});
  await f.runtime.started({agent:{...agent,metadata:f.metadata},turnId:"later"});
  assert.deepEqual(f.metadata[prefix+"copy"],{files:["a"]});
  assert.deepEqual(f.notes,['count 2 / {"files":["a"]}']);
});
