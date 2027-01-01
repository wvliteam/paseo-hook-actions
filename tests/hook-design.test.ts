import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { settingsSchema, migratePreferences } from "../shared/contracts";
import { editableActions, newStepId, explainRecoveryRules } from "../shared/rules";
import { matchRecoveryRule } from "../server/recovery";
import { rulePresets } from "../shared/rule-presets";
import { templateLibrarySchema, shortcutIssue } from "../shared/action-templates";
import { newHookAction, supportsAction, renderActions, resolveFailure } from "../shared/hook-actions";
import { HookRunner } from "../server/hook-runner";
import { Store } from "../server/store";

test("action templates accept partial parameters and only match hooks with compatible fields", () => {
  const draft = { name: "故障复盘", action: { type: "prompt" as const, prompt: "解释 {{error.message}}", substitute: true } };
  const optional = { name: "发送提醒", action: { type: "notify" as const, text: "", target: "" } };
  assert.equal(templateLibrarySchema.safeParse({ templates: [draft, optional] }).success, true);
  assert.equal(supportsAction("failed", draft.action), true);
  assert.equal(supportsAction("completed", draft.action), false);
  assert.equal(supportsAction("completed", { ...draft.action, substitute: false }), true);
  assert.equal(supportsAction("create", draft.action), false);
  assert.equal(templateLibrarySchema.safeParse({ templates: [draft, { ...draft, name: " 故障复盘 " }] }).success, false);
  assert.equal(templateLibrarySchema.safeParse({ templates: [{ ...draft, action: { ...draft.action, prompt: "{{unknown}}" } }] }).success, false);
  for (const kind of ["command", "prompt", "continue", "note", "notify", "instruction", "mcp", "env", "tool", "permission"] as const) {
    assert.equal(templateLibrarySchema.safeParse({ templates: [{ name: kind, action: newHookAction(kind) }] }).success, true);
  }
  const missingTarget = { ...optional, action: { ...optional.action, target: "retired" } };
  assert.ok(shortcutIssue(missingTarget, []));

});

test("preset drafts have independent inline steps and priorities", () => {
  const preset = rulePresets.find(preset => preset.id === "codex-turn-limit")!;
  const a = preset.build([]), b = preset.build([a.rule.id]);
  assert.equal(a.kind, "failed");
  assert.equal(b.kind, "failed");
  if (a.kind !== "failed" || b.kind !== "failed") return;
  assert.notEqual(a.rule.id, b.rule.id);
  assert.equal(a.rule.actions[0].type, "command");
  assert.ok(a.rule.actions[0].stepId);
  assert.notEqual(a.rule.actions[0].stepId, b.rule.actions[0].stepId);
  a.rule.actions.splice(0, 1);
  assert.equal(b.rule.actions.length, 2);
  const upstream = rulePresets.find(preset => preset.id === "transient-error-retry")!.build([]);
  assert.equal(upstream.kind, "failed");
  if (upstream.kind !== "failed") return;
  assert.equal(upstream.rule.enabled, false);
  const sample = { provider: "codex", error: { message: 'Wrapped {"error":{"code":"session_turn_limit_exceeded"}}' } };
  for (const rules of [[a.rule, b.rule, upstream.rule], [b.rule, a.rule, upstream.rule]]) {
    const result = explainRecoveryRules(rules, sample);
    assert.equal(matchRecoveryRule(rules, sample.provider, sample.error), result.winner);
    assert.equal(result.winner, rules[0]);
    assert.deepEqual(result.rows.map(row => row.outcome), ["首条命中", "匹配，优先级较低", "跳过"]);
    assert.equal(explainRecoveryRules(rules, { ...sample, error: { message: "" } }).winner, undefined);
  }
  assert.deepEqual(settingsSchema.parse(migratePreferences({ rules: [] }, 2)).rules, []);
});

test("bindings reject dangling and incompatible lists, and substitution is single-pass and opt-in", () => {
  const config = settingsSchema.parse({});
  const bound = { ...config.rules[0], actions: [], actionListId: "shared" };
  assert.equal(settingsSchema.safeParse({ ...config, rules: [bound] }).success, false);
  const list = { id: "shared", revision: 1, name: "shared", actions: [{ type: "continue" as const, prompt: "{{error.code}}", substitute: true }] };
  assert.equal(resolveFailure(bound, [list]).actions[0].type, "continue");
  assert.equal(settingsSchema.safeParse({ ...config, rules: [bound], actionLists: [list], hookRules: [{
    id: "after", event: "completed", workspaceIds: ["A"], providers: ["*"], actionListId: "shared",
  }] }).success, false);
  const [literal, substituted] = renderActions([{ type: "prompt", prompt: "{{agent.title}}" }, { type: "prompt", prompt: "{{agent.title}}", substitute: true }], { "agent.title": "{{error.code}}" });
  assert.ok("prompt" in literal && "prompt" in substituted);
  assert.equal(literal.prompt, "{{agent.title}}"); assert.equal(substituted.prompt, "{{error.code}}");
  assert.throws(() => renderActions(list.actions, { "error.code": "/compact" }), /文本无效/);
});

test("creation instructions are scoped to interactive creation and never queue a startup message", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-open-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = settingsSchema.parse({ hookRules: [{ id: "startup", event: "create", enabled: true, workspaceIds: ["A"], providers: ["codex"], actions: [{ type: "instruction", text: "Hello {{agent.title}}", substitute: true }] }] });
  const runner = new HookRunner(new Store(dir), async () => config, () => false);
  const request: PluginSessionOpenRequest = { agentId: "a", workspaceId: "A", provider: "codex", cwd: "/", reason: "create",
    capabilities: { tools: true, disabledTools: [], appendSystemPrompt: true, mcpServers: true },
    purpose: "interactive",
    title: "task", background: false, labels: {}, metadata: {}, tools: [], env: {}, mcpServers: {}, appendSystemPrompt: ["existing"] };
  const result = await runner.open(request);
  assert.deepEqual(result?.appendSystemPrompt, ["existing", "Hello task"]);
  assert.deepEqual((await runner.open(result!))?.appendSystemPrompt, result?.appendSystemPrompt);
  const [execution] = await runner.history("a");
  assert.ok(Number.isInteger(execution.steps[0].durationMs) && execution.steps[0].durationMs! >= 0);
  for (const patch of [{ reason: "resume" }, { reason: "import" }, { purpose: "history" }, { workspaceId: "B" }, { background: true }] as const)
    assert.equal(await runner.open({ ...request, ...patch }), undefined);
});

test("v4 actions gain stable editor IDs across reordering and preserve v4 shared bindings", () => {
  const old = settingsSchema.parse({});
  const list = { id: "shared", name: "shared", revision: 3, actions: old.rules[0].actions };
  const values = { ...old, actionLists: [list], rules: [{ ...old.rules[0], actionListId: list.id, actions: [] }] };
  const migrated = settingsSchema.parse(migratePreferences(values, 4));
  assert.deepEqual(migrated, values);
  const steps = editableActions(resolveFailure(migrated.rules[0], migrated.actionLists).actions);
  const reversed = [steps[1], steps[0]];
  const added = { type: "prompt" as const, prompt: "extra", stepId: newStepId() };
  const updated = { ...migrated, actionLists: [{ ...list, actions: [...reversed, added] }],
    rules: [{ ...migrated.rules[0], conditions: [[{ field: "provider", op: "equal", value: "codex" }]] }] };
  assert.deepEqual(settingsSchema.parse(updated).actionLists[0].actions.map(a => a.stepId), ["step-2", "step-1", added.stepId]);
  assert.equal(settingsSchema.safeParse({ ...updated, actionLists: [{ ...list, actions: [steps[0], steps[0]] }] }).success, false);
});
