import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/store";
import { HookRunner } from "../server/hook-runner";
import assert from "node:assert/strict";
import { settingsSchema, migratePreferences } from "../shared/contracts";
import { templateLibrarySchema, bindShortcut } from "../shared/action-templates";
import { fieldKeys, predicate, testPredicate } from "../shared/event-catalog";
import { hookActionSchema, renderActions, supportsAction, type HookAction } from "../shared/hook-actions";
import { resolveValueSpec, templateSpec, type ValueSpec } from "../shared/value-spec";

const field = (fieldId: string): ValueSpec => ({ kind: "field", fieldId });
const lit = (value: string | number | boolean | null): ValueSpec => ({ kind: "literal", value });

test("typed parameters preserve literal and field JSON types including false, zero, empty and null", () => {
  for (const value of [0, false, "", null]) assert.deepEqual(resolveValueSpec(lit(value), "resolved", {}, "json"), value);
  const facts = { "request.kind": "tool", "request.hasOptions": false, "agent.title": null };
  assert.equal(resolveValueSpec(field("request.hasOptions"), "resolved", facts, "boolean"), false);
  assert.equal(resolveValueSpec(field("agent.title"), "resolved", facts, "json"), null);
  assert.throws(() => resolveValueSpec(field("agent.title"), "resolved", facts, "string"), /类型/);
  assert.throws(() => resolveValueSpec(field("request.hasOptions"), "started", facts, "boolean"), /不支持字段/);
  assert.throws(() => resolveValueSpec(field("request.hasOptions"), "resolved", {}, "boolean"), /不可用/);
  assert.throws(() => resolveValueSpec(field("provider"), "resolved", facts, "string"), /缺少字段/);
  assert.equal(resolveValueSpec(templateSpec("has options={{request.hasOptions}}"), "resolved", facts, "string"), "has options=false");
  assert.equal(resolveValueSpec(templateSpec("{{provider}}"), "started", {provider:"{{agent.title}}"}, "string"), "{{agent.title}}");
  assert.ok(fieldKeys("resolved", "parameter").includes("request.hasOptions"));
});

test("authored parameters and templates validate availability, required values and resolved action constraints", () => {
  const action = hookActionSchema.parse({ type: "prompt", params: { prompt: field("agent.title") } });
  assert.ok(supportsAction("completed", action));
  assert.ok(templateLibrarySchema.safeParse({templates:[{name:"title",action}]}).success);
  assert.deepEqual(bindShortcut({id:"title",name:"Title",action}), { ...action, shortcutId:"title" });
  assert.equal(renderActions([action], { "agent.title": "Summarize" }, "completed")[0].type, "prompt");
  assert.equal((renderActions([action], { "agent.title": "Summarize" }, "completed")[0] as {prompt:string}).prompt, "Summarize");
  assert.throws(() => renderActions([action], { "agent.title": "/compact" }, "completed"), /斜杠命令/);
  assert.throws(() => renderActions([action], { "agent.title": "" }, "completed"), /填写动作文本/);
  assert.equal(hookActionSchema.safeParse({type:"prompt", params:{prompt:lit(false)}}).success, false);
  assert.equal(hookActionSchema.safeParse({type:"prompt", params:{agentId:field("agent.id")}}).success, false);
  const note = hookActionSchema.parse({type:"notify", text:"Review", target:"test", params:{maxPerHour:field("tool.failures")}});
  assert.equal(supportsAction("toolFailed", note), true);
  assert.equal(supportsAction("started", note), false);
  assert.equal((renderActions([note], {"tool.failures":3}, "toolFailed")[0] as {maxPerHour:number}).maxPerHour, 3);
  assert.throws(() => renderActions([note], {"tool.failures":0}, "toolFailed"));
  const bool = { type:"note", text:"", params:{text:field("request.hasOptions")} } satisfies HookAction;
  assert.equal(supportsAction("resolved", bool), false);
});

test("typed predicates distinguish null, missing, false, empty and zero while preserving old encoded operands", () => {
  const run = (item: unknown, event: "resolved"|"contextHigh"|"started", facts: Parameters<typeof testPredicate>[1]) =>
    testPredicate(predicate.parse(item), facts, event);
  for (const [op, value, expected] of [["gt",0,false], ["gte",0,true], ["lt",1,true], ["lte",0,true], ["equal","0",true], ["not_equal",0,false]] as const)
    assert.equal(run({field:"context.percent",op,value}, "contextHigh", {"context.percent":0}), expected);
  assert.equal(predicate.parse({field:"context.percent",op:"equal",value:"0"}).value, 0);
  assert.equal(run({field:"request.hasOptions",op:"equal",value:false},"resolved",{"request.kind":"tool","request.hasOptions":false}),true);
  assert.equal(run({field:"agent.title",op:"equal",value:""}, "started", {"agent.title":""}),true);
  assert.equal(run({field:"agent.title",op:"is_null"}, "started", {"agent.title":null}),true);
  assert.equal(run({field:"agent.title",op:"is_null"}, "started", {}),false);
  assert.equal(run({field:"agent.title",op:"not_null"}, "started", {}),false);
  assert.equal(run({field:"agent.title",op:"not_equal",value:"foo"}, "started", {"agent.title":null}),false);
  assert.equal(run({field:"request.kind",op:"in",value:["plan","question"]},"resolved",{"request.kind":"question"}),true);
  assert.equal(run({field:"agent.title",op:"wildcard",value:"a*b"},"started",{"agent.title":"a+b"}),true);
  assert.equal(run({field:"agent.title",op:"regex",value:"^a+$"},"started",{"agent.title":"aa"}),true);
});
test("permission branch validation preserves old settings and rejects incompatible new combinations", () => {
  const rule = { id:"p", enabled:true, event:"permission", providers:["*"], actions:[{type:"permission",decision:"allow",reason:"ignored"}] };
  assert.equal(settingsSchema.safeParse({hookRules:[rule]}).success, false);
  const old = settingsSchema.parse(migratePreferences({hookRules:[rule]},6));
  assert.deepEqual(old.hookRules[0].actions, [{type:"permission",decision:"allow"}]);
  assert.equal(hookActionSchema.safeParse({type:"permission",decision:"option",option:"one",reason:"x"}).success, false);
  assert.equal(hookActionSchema.safeParse({type:"permission",decision:"deny",option:"one"}).success, false);
  const option = {...rule,actions:[{type:"permission",decision:"option",option:"one",reason:"if denied"}]};
  const migrated = settingsSchema.parse(migratePreferences({hookRules:[option]},6)).hookRules[0].actions[0];
  assert.deepEqual(migrated,{type:"permission",decision:"option",option:"one",optionDenyReason:"if denied"});
  const shared=[{id:"s",name:"shared",revision:1,actions:[{type:"note",params:{text:field("tool.name")}}]}];
  for (const event of ["permission","resolved","started"]) {
    const configured = { actionLists:shared, hookRules:[{...rule,event,actions:[],actionListId:"s"}] };
    assert.equal(settingsSchema.safeParse(configured).success, event !== "started");
  }
});

test("versioned predicates require typed operands and static empty templates cannot be saved as rule parameters", () => {
  const rule = {id:"threshold", event:"contextHigh", providers:["*"], actions:[{type:"note",text:"ok"}],
    tests:[[{field:"context.percent",op:"gte",value:"30"}]]};
  assert.equal(settingsSchema.parse({hookRules:[rule]}).hookRules[0].tests?.[0][0].value, 30);
  assert.equal(settingsSchema.safeParse({hookRules:[{...rule,definitionVersion:1}]}).success, false);
  assert.equal(hookActionSchema.safeParse({type:"prompt",params:{prompt:templateSpec("")}}).success, false);
  assert.equal(hookActionSchema.safeParse({type:"notify",target:"team",text:"ok",params:{maxPerHour:lit(null)}}).success,false);
  const fieldTitle = {type:"note",text:"",params:{text:field("agent.title")}} satisfies HookAction;
  for (const facts of [{"agent.title":null},{"agent.title":""},{"agent.title":42},{}]) {
    assert.throws(() => renderActions([fieldTitle],facts,"completed"));
  }
});

test("generic dispatch stops before any side effect when a later step references an unavailable or invalid field", async t => {
  const directory = await mkdtemp(join(tmpdir(), "hook-value-preflight-"));
  const config = settingsSchema.parse({hookRules:[{ id:"guard", event:"permission", enabled:true, providers:["*"], actions:[
    { type:"note", text:"first" }, { type:"note", params:{text:field("tool.name")} },
  ]}]});
  const runner = new HookRunner(new Store(directory), async () => config, () => false);
  t.after(async () => { await runner.stop(); await rm(directory, {recursive:true,force:true}); });
  const agent = {id:"a",provider:"codex",workspaceId:null,title:null,cwd:"/",parentAgentId:null,background:false,metadata:{}};
  let calls = 0;
  for (const facts of [{"request.kind":"question"},{"request.kind":"tool","tool.name":false}]) {
    await runner.dispatch("permission", agent, facts["request.kind"], facts, async () => {calls++;return "delivered";});
  }
  assert.equal(calls, 0);
  assert.ok((await runner.history("a")).every(row => row.state === "failed" && row.reason.includes("步骤 2")));
});
