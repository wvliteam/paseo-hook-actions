import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { PaseoApi, PaseoAgent, PaseoAgentUpdate } from "@getpaseo/client";
import type { PluginHookAgent, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { EventRuntime } from "../server/event-runtime";
import { Store } from "../server/store";
import { Controller } from "../server/controller";
import { HookRunner } from "../server/hook-runner";
import { CUSTOM_STATUS_KEY } from "../shared/plugin-id";
import { settingsSchema } from "../shared/contracts";
import { hookEvents, eventActions, defaultTests, readField, testPredicate, type HookEvent } from "../shared/event-catalog";
import { newHookAction, hookMatches, hookSkipReason, renderActions, type HookRule, type HookAction } from "../shared/hook-actions";
import type { Entry, Live, Page, Session } from "../server/types";

const agent: PluginHookAgent = { id: "a", workspaceId: "A", cwd: "/", title: "task", background: false, provider: "codex", parentAgentId: null, metadata: {} };
function rule(event: HookEvent, action: HookAction = { type: "note", text: "hello" }, tests = defaultTests(event)): HookRule {
  return { id: event, event, actions: [action], tests, enabled: true, providers: ["*"], workspaceIds: ["A"] };
}
const targets = [
  {
    id: "hook",
    kind: "webhook" as const,
    url: "http://localhost/",
    allowPrivateNetwork: true,
  },
  {
    id: "mcp",
    kind: "mcp" as const,
    url: "https://localhost/mcp",
  },
];
test("every catalog combination has a valid parameterized representation; incompatible fields and actions fail", () => {
  for (const event of hookEvents) {
    for (const type of eventActions[event]) {
      const action = newHookAction(type, targets);
      if (action.type === "env") action.key = "REGION";
      if (action.type === "metadata.set") action.patch[CUSTOM_STATUS_KEY] = { kind: "literal", value: "ready" };
      if (action.type === "prompt") action.prompt = "review";
      assert.ok(settingsSchema.safeParse({ targets, hookRules: [rule(event, action)] }).success, event + "/" + type);
    }
  }
  assert.equal(settingsSchema.safeParse({ hookRules: [rule("canceled", { type:"prompt", prompt:"continue" })] }).success, false);
  const match = rule("permission", undefined, [[{ field:"request.kind", op:"not_equal", value:"tool" }]]);
  assert.equal(hookMatches(match, "permission", "codex", "A"), false);
  assert.equal(hookMatches(match, "permission", "codex", "A", { "request.kind":"question" }), true);
  assert.equal(settingsSchema.safeParse({ hookRules: [{ ...match, event:"canceled" }] }).success, false);
  assert.equal(settingsSchema.safeParse({ hookRules: [rule("slowTurn", undefined, [])] }).success, false);
});
async function fixture(t: TestContext, rules: HookRule[]) {
  const dir = await mkdtemp(join(tmpdir(), "paseo-catalog-"));
  const store = new Store(dir);
  const config = settingsSchema.parse({ hookRules: rules, targets });
  const settings = async () => config;
  const controller = new Controller(store, settings);
  const runner = new HookRunner(store, settings, () => false);
  const runtime = new EventRuntime(join(dir, "events"), runner, controller, settings);
  const notes = new Map<string, string>();
  const responses: unknown[] = [];
  const request = { id: "request", kind: "tool" as const, name: "read", provider:"codex", actions: [{ id:"once", behavior:"allow" as const, label:"Allow once" }] };
  let update: ((s: PaseoAgentUpdate) => void) | undefined;
  let live: ((e: Live) => void) | undefined;
  const snapshot = { ...agent, pendingPermissions: [request], status:"idle", lastUsage: { contextWindowUsedTokens: 10, contextWindowMaxTokens: 100 } } as unknown as PaseoAgent;
  const handle = { refresh: async () => ({ agent: snapshot }),
    subscribe: (fn: typeof update) => { update = fn; return () => { update = undefined; }; },
    respondToPermission: async (p: unknown) => { responses.push(p); },
    timeline: { append: async (row: {id: string; kind: string; data: { text?: string }}) => {
      if (row.kind === "hook-note" && typeof row.data.text === "string") notes.set(row.id, row.data.text);
    },
      subscribe: (fn: typeof live) => { live = fn; return Object.assign(() => { live = undefined; }, { ready: Promise.resolve() }); },
      refetch: async () => ({ entries: [], window: {maxSeq:0}, epoch:"e" }) } };
  runtime.connect({ agents:{ ref: () => handle, list: async () => ({entries:[],pageInfo:{nextCursor:null}}) } } as unknown as PaseoApi);
  t.after(async () => { await Promise.all([runtime.stop(), runner.stop()]); await controller.dispose(); await rm(dir, { recursive: true, force:true }); });
  return { request, runtime, runner, controller, notes, responses, config, snapshot, handle, store,
    usage: (used: number) => { snapshot.lastUsage!.contextWindowUsedTokens = used; update?.({kind:"upsert",agent:snapshot} as PaseoAgentUpdate); },
    item: (seq: number, item: Entry["item"]) => live?.({ event:{ type:"timeline", provider:"codex", turnId:"t", item }, seq, epoch:"e", agentId:"a" } as Live) };
}
async function until(check: () => boolean | Promise<boolean>) {
  for (let i=0; i<100; i++) { if (await check()) return; await delay(10); }
  assert.fail("event action timed out");
}
test("permission options are submitted once, settlement follows the real result and late callbacks do not reopen the request", async t => {
  const f = await fixture(t, [rule("permission",{type:"permission",decision:"option",option:"once"}), rule("resolved")]);
  await f.runtime.permission({ agent, request:f.request });
  await f.runtime.permission({ agent, request:f.request });
  assert.deepEqual(f.responses, [{requestId:"request", response:{behavior:"allow",selectedActionId:"once"}}]);
  assert.equal((await f.runner.history("a"))[0].state,"pending");
  await f.runtime.resolved({agent,requestId:"request",resolution:{behavior:"deny"}});
  await f.runtime.permission({agent,request:f.request});
  assert.equal(f.responses.length,1);
  const record = (await f.runner.history("a")).find(r => r.event === "permission")!;
  assert.equal(record.state, "settled");
  assert.deepEqual(record.permission, {
    requestId: "request", decision: "option", option: "once", submission: "accepted",
    attempted: { behavior: "allow", selectedActionId: "once" }, final: { behavior: "deny" },
  });
});
test("request and resolution upsert the same timeline entry; timeout fires only for the still-pending request", async t => {
  const wait = rule("slowRequest", {type:"note",text:"waiting"}, [[{field:"wait.minutes",op:"gte",value:"0.001"}]]);
  const f = await fixture(t, [rule("permission"), rule("resolved",{type:"note",text:"answered"}), wait]);
  await f.runtime.permission({agent,request:{...f.request,id:"other"}});
  await f.runtime.resolved({agent,requestId:"other",resolution:{behavior:"allow"}});
  assert.deepEqual([...f.notes.values()],["answered"]);
  await f.runtime.permission({agent,request:f.request});
  await until(() => [...f.notes.values()].includes("waiting"));
  assert.equal((await f.runner.history("a")).filter(r=>r.event==="slowRequest").length,1);
});
test("permission callbacks join registered request fields and read final denial fields", async t => {
  const f = await fixture(t, [rule("resolved", {
    type: "note", text: "{{request.title}} / {{request.firstActionId}} / {{resolution.message}} / {{resolution.interrupt}}", substitute: true,
  }, [[{ field: "request.description", op: "equal", value: "A registered description" },
       { field: "resolution.selectedActionId", op: "equal", value: "decline" }]])]);
  await f.runtime.permission({ agent, request: { ...f.request, title: "Review", description: "A registered description" } });
  await f.runtime.resolved({ agent, requestId: f.request.id, resolution: {
    behavior: "deny", selectedActionId: "decline", message: "Not today", interrupt: false,
  } });
  assert.deepEqual([...f.notes.values()], ["Review / once / Not today / false"], JSON.stringify(await f.runner.history(agent.id)));
});

test("opening hooks return only configured launch contributions", async t => {
  const f = await fixture(t, [rule("resume",{type:"env",key:"REGION",value:"local"}), rule("refresh",{type:"tool",name:"session_context"})]);
  const base: PluginSessionOpenRequest = { ...agent, agentId:"a", reason:"resume", purpose:"interactive", labels:{}, tools:[], mcpServers:{}, env:{ KEEP:"1" } };
  assert.deepEqual((await f.runner.open(base))?.env,{ KEEP:"1",REGION:"local" });
  assert.equal((await f.runner.open({...base,purpose:"history"})),undefined);
  assert.equal((await f.runner.open({...base,reason:"refresh"}))?.tools[0].name,"session_context");
  f.config.hookRules = [rule("refresh",{type:"mcp",target:"mcp"})];
  assert.equal((await f.runner.open({...base,reason:"refresh"}))?.mcpServers.mcp.type,"http");
});
test("webhook receives configured text and a stable delivery key once", async t => {
  const deliveries: string[] = [];
  const server = createServer((req,res) => { deliveries.push(String(req.headers["idempotency-key"])); res.writeHead(204); res.end(); });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const f = await fixture(t,[rule("canceled",{type:"notify",target:"hook",text:"canceled",maxPerHour:1})]);
  f.config.targets[0].url="http://127.0.0.1:"+(server.address() as AddressInfo).port;
  for (const turnId of ["one","one","two"]) await f.runtime.ended({agent, turnId, outcome:{kind:"canceled",reason:"stopped"}});
  assert.equal(deliveries.length,1);
  assert.ok((await f.runner.history("a")).some(r=>r.state==="skipped"));
});
test("tool counts and context crossings follow event predicates, and closing releases observation", async t => {
  const f=await fixture(t,[rule("toolFailed",undefined,[[{field:"tool.failures",op:"gte",value:"2"}]]),rule("contextHigh",{type:"note",text:"high"}),rule("closed")]);
  await f.runtime.started({agent,turnId:"t"});
  const fail=(id:string)=>({type:"tool_call",callId:id,name:"test",status:"failed",error:"error",detail:{type:"unknown"}} as Entry["item"]);
  f.item(1,fail("1")); f.item(2,fail("1")); f.item(3,fail("2"));
  await until(async()=>(await f.runner.history("a")).some(r=>r.event==="toolFailed"));
  f.usage(90); await until(()=>[...f.notes.values()].includes("high"));
  f.usage(95);
  await f.runtime.closed(agent);
  f.usage(98);
  assert.equal((await f.runner.history("a")).filter(r=>r.event==="contextHigh").length,1);
});

test("context threshold compact uses the discovered provider command and requires confirmation", async t => {
  const f = await fixture(t, []);
  const sent: string[] = [];
  const session = { id:"a", snapshot:async()=>({...f.snapshot,pendingPermissions:[]}), commands:async()=>true,
    page:async()=>({epoch:"e",window:{maxSeq:2}} as Page),
    after:async(_epoch:string, seq:number)=>({epoch:"e",entries:sent.length && seq < 3
      ? [{seqEnd:3,item:{type:"compaction",trigger:"manual",status:"completed"}}] : []} as Page),
    send:async(text:string)=>{sent.push(text);},
    observe:()=>({ready:Promise.resolve(),close:()=>{}}), appendNote:async()=>{}, publish:async()=>{} } satisfies Session;
  f.config.settleWindowMs = 1;
  await f.controller.compact(session, "compact-one", new AbortController().signal, async()=>true);
  await assert.rejects(f.controller.compact(session, "compact-two", new AbortController().signal, async()=>false), /条件已发生变化/);
  assert.deepEqual(sent,["/compact"]);
});
test("the same recovery incident triggers one takeover action", async t => {
  const f=await fixture(t,[rule("tripped")]);
  const session = { id: agent.id, snapshot:async()=>f.snapshot } as Session;
  const status = { agentId:agent.id, incidentId:"one",phase:"tripped" as const,updatedAt:Date.now(),reason:"limit" };
  await f.runtime.recoveryStatus(status,session);
  await f.runtime.recoveryStatus(status,session);
  assert.equal(f.notes.size,1);
});

test("permission binding selects the same winner for preview and dispatch, including shared lists", async t => {
  const response = rule("permission", { type: "permission", decision: "allow" });
  const notice = { ...rule("permission", { type: "notify", target: "hook", text: "needs an answer" }), id: "other-request" };
  const f = await fixture(t, [response, notice]);
  const deliveries: string[] = [];
  const receiver = createServer((req, res) => { deliveries.push(String(req.headers["idempotency-key"])); res.end(); });
  await new Promise<void>(resolve => receiver.listen(0, "127.0.0.1", resolve));
  t.after(() => receiver.close());
  f.config.targets[0].url = "http://127.0.0.1:" + (receiver.address() as AddressInfo).port;
  const shared = { id: "answers", name: "answers", revision: 7, actions: response.actions };
  f.config.actionLists = [shared];
  f.config.hookRules[0] = { ...response, actions: [], actionListId: shared.id };
  for (const kind of ["tool", "question", "plan", "mode", "other"] as const) {
    const facts = { "request.kind": kind };
    const winner = f.config.hookRules.find(r => hookMatches(r, "permission", "codex", "A", facts, [shared]));
    assert.equal(winner?.id, kind === "tool" ? response.id : notice.id);
    if (kind !== "tool") assert.match(hookSkipReason(f.config.hookRules[0], "permission", "codex", "A", facts, [shared])!, /仅回应工具请求/);
    await f.runtime.permission({ agent, request: { ...f.request, id: kind === "tool" ? f.request.id : kind, kind } });
  }
  assert.equal(deliveries.length, 4);
  assert.equal(f.responses.length, 1);
  // A tool request that was handled between the hook and refresh stops here.
  await f.runtime.permission({ agent, request: { ...f.request, id: "already-answered" } });
  assert.equal(deliveries.length, 4);
  assert.equal(f.responses.length, 1);
  const ended = (await f.runner.history("a")).find(r => r.permission?.requestId === "already-answered")!;
  assert.equal(ended.state, "skipped");
  assert.equal(ended.revision, 7);
  assert.equal(ended.permission?.submission, "not_sent");
  assert.equal(ended.steps[0].durationMs, undefined);
});

test("permission response duration excludes request refreshes and final resolution", async t => {
  const f = await fixture(t, [rule("permission", { type: "permission", decision: "allow" })]);
  let now = 0;
  t.mock.method(performance, "now", () => now);
  f.handle.refresh = async () => { now += 100; return { agent: f.snapshot }; };
  f.handle.respondToPermission = async response => { now += 7; f.responses.push(response); };
  await f.runtime.permission({ agent, request: f.request });
  now += 100;
  await f.runtime.resolved({ agent, requestId: f.request.id, resolution: { behavior: "deny" } });
  const [row] = await f.runner.history(agent.id);
  assert.equal(f.responses.length, 1);
  assert.equal(row.steps[0].durationMs, 7);
  assert.equal(row.steps[0].failed, undefined);
});

test("uncertain permission submission survives reload and a later resolution without re-sending", async t => {
  const f = await fixture(t, [rule("permission", { type: "permission", decision: "deny" })]);
  f.handle.respondToPermission = async p => { f.responses.push(p); throw new Error("connection lost after write"); };
  await f.runtime.permission({ agent, request: f.request });
  const [pending] = await f.runner.history("a");
  assert.equal(pending.permission?.submission, "unknown");
  assert.ok(Number.isInteger(pending.steps[0].durationMs));
  assert.equal(pending.steps[0].failed, undefined);
  await f.runner.stop();
  const runner = new HookRunner(f.store, async () => f.config, () => false);
  t.after(() => runner.stop());
  await runner.resolved("a", f.request.id, { behavior: "deny" });
  await runner.resolved("a", f.request.id, { behavior: "allow" });
  await runner.dispatch("permission", agent, f.request.id, { "request.kind": "tool" }, async () => assert.fail("duplicate response"));
  const [done] = await runner.history("a");
  assert.equal(done.state, "settled");
  assert.equal(done.permission?.submission, "unknown");
  assert.deepEqual(done.permission?.final, { behavior: "deny" });
  assert.equal(f.responses.length, 1);
});

test("request control remains available during a long agent action and concurrent permission requests", async t => {
  const f = await fixture(t, [rule("started"), rule("permission", { type: "permission", decision: "deny" })]);
  let unblock!: () => void;
  const wait = new Promise<void>(resolve => { unblock = resolve; });
  let noteStarted = false;
  f.handle.timeline.append = async () => { noteStarted = true; await wait; };
  let firstPending = false;
  f.handle.respondToPermission = async p => {
    if ((p as { requestId: string }).requestId === f.request.id) { firstPending = true; await wait; }
    f.responses.push(p);
  };
  const second = { ...f.request, id: "B" };
  f.snapshot.pendingPermissions.push(second);
  const running = f.runtime.started({ agent, turnId: "active" });
  try {
    await until(() => noteStarted);
    const a = f.runtime.permission({ agent, request: f.request });
    await until(() => firstPending);
    const b = f.runtime.permission({ agent, request: second });
    await until(() => f.responses.length === 1);
    await b;
    await f.runtime.resolved({ agent, requestId: "B", resolution: { behavior: "deny" } });
    assert.ok((await f.runner.history("a")).some(r => r.permission?.requestId === "B" && r.state === "settled"));
    unblock();
    await a;
    assert.equal(f.responses.length, 2);
  } finally { unblock(); await running; }
});

test("resolved request joins, nullable values and numeric thresholds use the same field reader", () => {
  const missing = { field: "tool.name", op: "not_exists" as const, value: "" };
  for (const facts of [{}, { "request.kind": "question" }]) {
    assert.equal(readField("resolved", "tool.name", facts).status, "unavailable");
    assert.equal(testPredicate(missing, facts, "resolved"), false);
    assert.throws(() => renderActions([{ type: "note", text: "{{tool.name}}", substitute: true }], facts, "resolved"), /不可用/);
  }
  assert.equal(testPredicate(missing, { "request.kind": "tool" }, "resolved"), true);
  assert.equal(testPredicate({ field: "agent.title", op: "exists", value: "" }, { "agent.title": null }, "started"), true);
  assert.equal(readField("contextHigh", "context.percent", { "context.percent": "0" }).status, "invalid");
  assert.equal(readField("resolved", "resolution", { resolution: false }).status, "invalid");
  assert.equal(readField("resolved", "request.kind", {}).status, "unavailable");
  const noOptions = { "request.kind": "tool", "request.hasOptions": false };
  assert.equal(readField("resolved", "request.hasOptions", { "request.kind": "tool" }).status, "unavailable");
  assert.equal(testPredicate({ field: "request.hasOptions", op: "equal", value: "false" }, noOptions, "resolved"), true);
  assert.equal(renderActions([{ type: "note", text: "{{request.hasOptions}}", substitute: true }], noOptions, "resolved")[0].text, "false");
  const [note] = renderActions([{ type: "note", text: "usage {{context.percent}}% {{agent.title}}!", substitute: true }],
    { "context.percent": 0, "agent.title": "" }, "contextHigh");
  assert.equal(note.text, "usage 0% !");
});

test("startup chains are atomic, preserve original fields and reject duplicate keys, including shared lists", async t => {
  const startup = { ...rule("resume"), actions: [
    { type: "instruction", text: "read first" }, { type: "env", key: "REGION", value: "eu" },
    { type: "tool", name: "session_context" }, { type: "mcp", target: "mcp" },
  ] as HookAction[] };
  const f = await fixture(t, [startup]);
  const request: PluginSessionOpenRequest = { ...agent, agentId: agent.id, reason: "resume", purpose: "interactive",
    labels: {}, tools: [], mcpServers: {}, env: { KEEP: "1" }, appendSystemPrompt: ["original"] };
  const out = await f.runner.open(request);
  assert.deepEqual(out?.appendSystemPrompt, ["original", "read first"]);
  assert.deepEqual(out?.env, { KEEP: "1", REGION: "eu" });
  assert.equal(out?.tools[0].name, "session_context");
  assert.equal(out?.mcpServers.mcp.type, "http");
  assert.deepEqual(request.env, { KEEP: "1" });
  for (const index of [1, 3]) {
    const list = { id: "shared", name: "shared", revision: 1, actions: [...startup.actions, startup.actions[index]] };
    assert.match(settingsSchema.safeParse({ ...f.config, actionLists: [list], hookRules: [{ ...startup, actions: [], actionListId: list.id }] }).error!.message, /重复/);
  }
  f.config.targets = [];
  assert.deepEqual(await f.runner.open(request), request);
  assert.ok((await f.runner.history(agent.id)).some(r => r.state === "skipped" && r.steps.every(s => s.state === "未应用")));
});

test("uncertain recovery uses incident identity and only alerts for possibly submitted operations", async t => {
  const f = await fixture(t, [rule("uncertain", { type: "note", text: "{{incident.id}}", substitute: true })]);
  const session = { id: agent.id, snapshot: async () => f.snapshot } as Session;
  const status = { agentId: agent.id, incidentId: "incident", phase: "uncertain" as const, updatedAt: Date.now(), reason: "lost ack" };
  await f.runtime.recoveryStatus({ ...status, steps: [] }, session);
  assert.equal(f.notes.size, 0);
  await Promise.all([1, 2].map(() => f.runtime.recoveryStatus({ ...status, steps: [{ type: "command", state: "待确认", submission: "unknown" }] }, session)));
  assert.deepEqual([...f.notes.values()], ["incident"]);
  assert.equal((await f.runner.history(agent.id)).length, 1);
});

test("feedback records earlier steps and never resends an uncertain webhook after reload", async t => {
  const failure = { ...rule("canceled"), actions: [
    { type: "note", text: "first", stepId: "one" }, { type: "notify", target: "hook", text: "second", stepId: "two" },
    { type: "note", text: "last", stepId: "three" },
  ] as HookAction[] };
  const f = await fixture(t, [failure]);
  const deliveries: string[] = [];
  const receiver = createServer((req) => { deliveries.push(String(req.headers["idempotency-key"])); req.socket.destroy(); });
  await new Promise<void>(resolve => receiver.listen(0, "127.0.0.1", resolve));
  t.after(() => receiver.close());
  f.config.targets[0].url = "http://127.0.0.1:" + (receiver.address() as AddressInfo).port;
  const event = { agent, turnId: "T", outcome: { kind: "canceled" as const, reason: "stopped" } };
  await f.runtime.ended(event);
  const [row] = await f.runner.history(agent.id);
  assert.equal(row.state, "uncertain");
  assert.equal(row.deliveryFinishedUnconfirmed, true);
  assert.deepEqual(row.steps.map(s => s.state), ["备注已写入", "通知送达结果待确认", "未提交"]);
  assert.ok(row.steps.slice(0, 2).every(step => Number.isInteger(step.durationMs) && step.durationMs! >= 0));
  assert.equal(row.steps[2].durationMs, undefined);
  assert.ok(row.steps.every(step => step.failed === undefined));
  assert.deepEqual(deliveries, [row.steps[1].deliveryId]);
  assert.deepEqual([...f.notes.values()], ["first"]);
  const reloaded = new HookRunner(f.store, async () => f.config, () => false);
  await reloaded.dispatch("canceled", agent, "T", {}, async () => assert.fail("reloaded event was replayed"));
  await reloaded.stop();
});

test("a rejected webhook marks only its own Hook step as failed", async t => {
  const rejection = { ...rule("canceled"), actions: [
    { type: "note" as const, text: "first" }, { type: "notify" as const, target: "hook", text: "second" },
    { type: "note" as const, text: "last" },
  ] };
  const f = await fixture(t, [rejection]);
  const receiver = createServer((_req, res) => res.writeHead(500).end());
  await new Promise<void>(resolve => receiver.listen(0, "127.0.0.1", resolve));
  t.after(() => { receiver.closeAllConnections(); receiver.close(); });
  f.config.targets[0].url = "http://127.0.0.1:" + (receiver.address() as AddressInfo).port;
  await f.runtime.ended({ agent, turnId: "T", outcome: { kind: "canceled", reason: "stopped" } });
  const [row] = await f.runner.history(agent.id);
  assert.equal(row.state, "failed");
  assert.deepEqual(row.steps.map(step => step.failed), [undefined, true, undefined]);
});

test("coverage: permission command, path and domain remain usable after resolution", async t => {
  const f=await fixture(t,[rule("resolved",{type:"note",text:"{{request.command}} / {{request.cwd}} / {{request.path}} / {{request.domain}}",substitute:true})]);
  await f.runtime.permission({agent,request:{...f.request,input:{command:"git status",cwd:"/repo",file_path:"/repo/a",url:"https://example.com/api"}}});
  await f.runtime.resolved({agent,requestId:f.request.id,resolution:{behavior:"allow"}});
  assert.deepEqual([...f.notes.values()],["git status / /repo / /repo/a / example.com"]);
});
test("coverage: tool failures include call identity, error and exit code", async t => {
  const f=await fixture(t,[rule("toolFailed",{type:"note",text:"{{tool.callId}}: {{tool.error.message}} ({{tool.exitCode}})",substitute:true})]);
  await f.runtime.started({agent,turnId:"t"});
  f.item(1,{type:"tool_call",callId:"call-1",name:"shell",status:"failed",error:{message:"bad exit",code:"EXIT"},detail:{type:"shell",command:"npm test",exitCode:2}});
  await until(()=>[...f.notes.values()].includes("call-1: bad exit (2)"));
});
test("coverage: slow turns escalate through thresholds and survive a permission wait", async t => {
  const wait=(id:string,value:number)=>({...rule("slowTurn",{type:"note" as const,text:id},[[{field:"wait.minutes",op:"gte",value}]]),id});
  const f=await fixture(t,[wait("first",0.0005),wait("second",0.001)]);
  f.snapshot.activeTurn={turnId:"t"} as PaseoAgent["activeTurn"];
  await f.runtime.started({agent,turnId:"t"});
  await new Promise(r=>setTimeout(r,100));
  assert.equal(f.notes.size,0,"permission wait must not produce a turn reminder");
  f.snapshot.pendingPermissions=[];
  await until(()=>f.notes.size===2);
  assert.deepEqual([...f.notes.values()],["first","second"]);
  await new Promise(r=>setTimeout(r,100));
  assert.equal(f.notes.size,2);
});
test("coverage: arbitrary typed custom metadata can filter and bind across hooks",()=>{
  const key="metadata.custom.number.retryCount";
  const config=settingsSchema.safeParse({hookRules:[rule("started",{type:"note",text:"attempt {{metadata.custom.number.retryCount}}",substitute:true},[[{field:key,op:"gte",value:2}]])]});
  assert.equal(config.success,true,config.success?"":config.error.message);
  assert.deepEqual(readField("started",key,{agent:{metadata:{[CUSTOM_STATUS_KEY.replace(/status$/, "retryCount")]:3}}}),{status:"value",value:3});
  assert.deepEqual(readField("started",key,{agent:{metadata:{[CUSTOM_STATUS_KEY.replace(/status$/, "retryCount")]:"3"}}}),{status:"invalid"});
});

test("coverage: tool-specific approval fields select a precise rule instead of a broad tool rule",async t=>{
 const f=await fixture(t,[rule("permission",{type:"permission",decision:"allow"},[[{field:"request.command",op:"equal",value:"git status"}]]),{...rule("permission",{type:"note",text:"manual"}),id:"fallback"}]);
 await f.runtime.permission({agent,request:{...f.request,input:{command:"rm -rf /tmp/unknown"}}});
 assert.equal(f.responses.length,0);assert.deepEqual([...f.notes.values()],["manual"]);
});
test("coverage: timeout escalation retains per-rule receipts across a runtime reload",async t=>{
 const make=(id:string,value:number)=>({...rule("slowTurn",{type:"note" as const,text:id},[[{field:"wait.minutes",op:"gte",value}]]),id});
 const f=await fixture(t,[make("one",0.0005),make("two",0.004)]);
 f.snapshot.pendingPermissions=[];f.snapshot.activeTurn={turnId:"t"} as PaseoAgent["activeTurn"];
 await f.runtime.started({agent,turnId:"t"});await until(()=>f.notes.size===1);
 await f.runtime.stop();
 const reloaded=new EventRuntime(join(f.store.directory,"events"),f.runner,f.controller,async()=>f.config);
 try {
   reloaded.connect({agents:{ref:()=>f.handle,list:async()=>({entries:[],pageInfo:{}})}} as unknown as PaseoApi);
   await until(()=>f.notes.size===2);
   assert.deepEqual([...f.notes.values()],["one","two"]);
   assert.equal((await f.runner.history(agent.id)).filter(r=>r.event==="slowTurn").length,2);
 } finally {
   // Finish pending reminder writes before fixture teardown removes the shared directory.
   await reloaded.stop();
 }
});

test("coverage: slow request escalation stops after the actual request is resolved",async t=>{
 const make=(id:string,value:number)=>({...rule("slowRequest",{type:"note" as const,text:id},[[{field:"wait.minutes",op:"gte",value}]]),id});
 const f=await fixture(t,[make("first",0.0005),make("later",0.01)]);
 await f.runtime.permission({agent,request:f.request});
 await until(()=>f.notes.size===1);
 f.snapshot.pendingPermissions=[];
 await f.runtime.resolved({agent,requestId:f.request.id,resolution:{behavior:"allow"}});
 await new Promise(r=>setTimeout(r,650));
 assert.deepEqual([...f.notes.values()],["first"]);
});
test("coverage: precise approval can allow the matching command with fresh request facts",async t=>{
 const f=await fixture(t,[rule("permission",{type:"permission",decision:"allow"},[[{field:"request.command",op:"equal",value:"git status"}]])]);
 const request={...f.request,detail:{type:"shell" as const,command:"git status",cwd:"/repo"}};
 f.snapshot.pendingPermissions=[request];
 await f.runtime.permission({agent,request});
 assert.deepEqual(f.responses,[{requestId:request.id,response:{behavior:"allow"}}]);
});
test("new fields fail closed for historical request joins and typed metadata mismatches",()=>{
 assert.equal(readField("resolved","request.command",{"request.kind":"tool","$requestFieldsVersion":1}).status,"unavailable");
 assert.equal(testPredicate({field:"request.command",op:"not_exists",value:""},{"request.kind":"tool","$requestFieldsVersion":1},"resolved"),false);
 assert.equal(readField("started","metadata.custom.string.__proto__",{}).status,"unavailable");
 assert.equal(testPredicate({field:"metadata.custom.number.offset",op:"lt",value:0},{agent:{metadata:{[CUSTOM_STATUS_KEY.replace(/status$/,"offset")]:-1}}},"started"),true);
});

test("coverage: upgrading timeout identities honors an existing legacy delivery receipt",async t=>{
 const r=rule("slowRequest",{type:"note",text:"once"},[[{field:"wait.minutes",op:"gte",value:0.0005}]]);
 const f=await fixture(t,[r]);
 await f.runner.dispatch("slowRequest",agent,f.request.id,{"request.kind":"tool","request.id":f.request.id,"wait.minutes":1},async(_action,id)=>{f.notes.set(id,"once");return "sent";});
 await f.runtime.permission({agent,request:f.request});
 await new Promise(resolve=>setTimeout(resolve,150));
 assert.equal(f.notes.size,1);
 assert.equal((await f.runner.history(agent.id)).filter(row=>row.event==="slowRequest").length,1);
});

test("a missing MCP target rolls back both startup steps and their timings", async t => {
  const f = await fixture(t, [{ ...rule("resume"), actions: [
    { type: "instruction", text: "read first" }, { type: "mcp", target: "mcp" },
  ] }]);
  f.config.targets = [];
  const request: PluginSessionOpenRequest = { ...agent, agentId: agent.id, reason: "resume", purpose: "interactive",
    labels: {}, tools: [], mcpServers: {}, env: {} };
  assert.deepEqual(await f.runner.open(request), request);
  const [row] = await f.runner.history(agent.id);
  assert.equal(row.state, "skipped");
  assert.equal(row.reason, "MCP 目标不存在");
  assert.deepEqual(row.steps.map(step => step.state), ["未应用", "未应用"]);
  assert.ok(row.steps.every(step => step.durationMs === undefined));
});
