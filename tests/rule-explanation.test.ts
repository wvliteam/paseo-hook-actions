import assert from "node:assert/strict";
import test from "node:test";
import { templateLibrarySchema } from "../shared/action-templates";
import type { ActionTemplate } from "../shared/action-templates";
import { builtinMessage } from "../shared/i18n";
import { permissionBinding } from "../shared/event-catalog";
import { actionChainIssue, hookMatches, renderActions, type HookConfig, type HookRule, type Target } from "../shared/hook-actions";
import { RegexWorkBudget, REGEX_BUDGET_REASON } from "../shared/safe-regex";
import { explainRuleSample } from "../shared/rule-explanation";
import { checkDraftRules } from "../client/rule-checks";
import { editableFailureConditions } from "../client/rule-legacy-edit";
import { evaluateRecoveryRule, type RecoveryRule, type RuleSample } from "../shared/rules";
import { templateSpec } from "../shared/value-spec";

const sample: RuleSample = { provider: "codex", workspaceId: "sample-workspace", error: { message: "Timeout UPSTREAM_CODE." } };
const hook = (id: string, patch: Partial<HookRule> = {}): HookRule => ({
  id, enabled: true, event: "completed", providers: ["*"], actions: [{ type: "note", text: id }], ...patch,
});
const failure = (id: string, patch: Partial<RecoveryRule> = {}): RecoveryRule => ({
  id, enabled: true, providers: ["*"], trigger: { errorCodes: ["UPSTREAM_CODE"], messageContains: ["timeout"] },
  actions: [{ type: "note", text: id }], ...patch,
});
const config = (patch: Partial<HookConfig> = {}): HookConfig => ({ rules: [], hookRules: [], actionLists: [], ...patch });

test("launch previews use the sampled workspace only for terminal and command rules", () => {
  for (const event of ["terminalCreating", "commandRunning"] as const) {
    const first = hook("scoped", {
      event, workspaceIds: ["sample-workspace"],
      tests: [[{ field: "workspace.id", op: "equal", value: "sample-workspace" }]],
      actions: [{ type: "env", key: "REVIEW", value: "yes" }],
    });
    const settings = config({ hookRules: [first] });
    const matching = explainRuleSample(settings, [], event, sample);
    assert.equal(matching.rows[0].status, "first");
    assert.deepEqual(matching.facts, { "workspace.id": sample.workspaceId });
    const different = explainRuleSample(settings, [], event, { ...sample, workspaceId: "elsewhere" });
    assert.equal(different.rows[0].status, "skipped");
  }

  const worktree = hook("placement", {
    event: "worktreeCreating", tests: [[{ field: "request.kind", op: "equal", value: "branch-off" }]],
    actions: [{ type: "worktreeSet", key: "branch", value: "feature/docs" }],
  });
  const preview = explainRuleSample(config({ hookRules: [worktree] }), [], worktree.event, sample, { "request.kind": "branch-off" });
  assert.equal(preview.rows[0].status, "first");
  assert.deepEqual(preview.facts, { "request.kind": "branch-off" });
});

test("draft checks use enabled rules, event, workspace and effective provider scope", () => {
  const grouped = failure("grouped", {
    providers: ["codex"],
    conditions: [[{ field: "error.code", op: "equal", value: "timeout" }]],
  });
  const rules = [
    failure("off", { enabled: false }),
    failure("first"),
    failure("another-workspace", { workspaceIds: ["project"] }),
    failure("another-provider", { providers: ["codex"] }),
    failure("later"),
    grouped,
    { ...grouped, id: "same-tests", providers: ["claude"] },
  ];
  assert.deepEqual(checkDraftRules(config({ rules })), [
    { kind: "duplicate", ruleId: "later", earlierId: "first" },
    { kind: "duplicate", ruleId: "same-tests", earlierId: "grouped" },
  ]);
});

test("draft checks recognize equivalent legacy and grouped failures without folding exact matches", () => {
  const legacy = failure("legacy", { providers: ["codex"] });
  const grouped = failure("grouped", { conditions: [[
    { field: "error.message", op: "contains", value: "Timeout" },
    { field: "error.code", op: "equal", value: "UPSTREAM_CODE" },
    { field: "provider", op: "equal", value: "codex" },
  ]] });
  const other = failure("other", { providers: ["codex"], trigger: { errorCodes: ["upstream_code"], messageContains: ["timeout"] } });
  assert.deepEqual(checkDraftRules(config({ rules: [legacy, grouped, other] })), [
    { kind: "duplicate", ruleId: "grouped", earlierId: "legacy" },
  ]);
});

test("large legacy triggers match the grouped conditions produced by the editor", () => {
  const maxTriggerValues = 16;
  const legacy = failure("legacy", {
    providers: ["codex", "claude"],
    trigger: {
      errorCodes: Array.from({ length: maxTriggerValues }, (_, index) => `ERROR_${index}`),
      messageContains: Array.from({ length: maxTriggerValues }, (_, index) => `timeout ${index}`),
    },
  });
  const edited = failure("edited", { conditions: editableFailureConditions(legacy) });
  assert.deepEqual(checkDraftRules(config({ rules: [legacy, edited] })), [
    { kind: "duplicate", ruleId: edited.id, earlierId: legacy.id },
  ]);
});

test("integer count ranges exclude fractional gaps but elapsed minutes can be fractional", () => {
  const cases = [
    { field: "tool.failures", event: "toolFailed" },
    { field: "request.optionCount", event: "slowRequest" },
    { field: "wait.minutes", event: "slowRequest" },
  ] as const;
  const rules = cases.map(({ field, event }) => hook(field, {
    event,
    tests: [[{ field, op: "gt", value: 1 }, { field, op: "lt", value: 2 }]],
  }));
  assert.deepEqual(checkDraftRules(config({ hookRules: rules })).map(issue => issue.ruleId), ["tool.failures", "request.optionCount"]);
});

test("only an earlier unconditional rule covering the entire scope takes priority", () => {
  const tests: HookRule["tests"] = [[{ field: "agent.title", op: "contains", value: "release" }]];
  const hookRules = [
    hook("limited", { providers: ["codex"], workspaceIds: ["project"] }),
    hook("other-workspace", { workspaceIds: ["another"], tests }),
    hook("more-providers", { workspaceIds: ["project"], tests }),
    hook("within", { providers: ["codex"], workspaceIds: ["project"], tests }),
    hook("other-event", { event: "canceled", tests }),
    hook("reply", { event: "permission", actions: [{ type: "permission", decision: "deny" }] }),
    hook("all-requests", { event: "permission" }),
  ];
  assert.deepEqual(checkDraftRules(config({ hookRules })), [
    { kind: "covered", ruleId: "within", earlierId: "limited" },
  ]);
});

test("numeric conflicts are local to a field and an AND group and respect inclusive boundaries", () => {
  const field = "context.percent";
  const rule = hook("usage", {
    event: "contextHigh",
    tests: [
      [{ field, op: "gte", value: 80 }, { field, op: "lte", value: 80 }],
      [{ field, op: "gte", value: "90" }, { field, op: "lt", value: 90 }],
      [{ field, op: "gt", value: 95 }],
      [{ field, op: "gte", value: 70 }, { field, op: "equal", value: 80 }, { field, op: "not_equal", value: 80 }],
    ],
  });
  assert.deepEqual(checkDraftRules(config({ hookRules: [rule] })), [
    { kind: "bounds", ruleId: rule.id, group: 2, field },
    { kind: "bounds", ruleId: rule.id, group: 4, field },
  ]);
});

test("identical deadline reminders fire independently", () => {
  for (const event of ["slowRequest", "slowTurn"] as const) {
    const reminder = hook("first", { event, tests: [[{ field: "wait.minutes", op: "gte", value: 5 }]] });
    const hookRules = [reminder, { ...reminder, id: "second" }];
    assert.deepEqual(checkDraftRules(config({ hookRules })), [
      { kind: "independent", ruleId: "second", earlierId: "first" },
    ]);
  }
});

test("failure previews follow runtime order and preserve legacy error-code and scoped matching", () => {
  const conditionRule = failure("grouped", { providers: ["other"], conditions: [[
    { field: "error.code", op: "in", value: ["UPSTREAM_CODE", "RETRY_CODE"] },
  ]] });
  const rules = [
    failure("disabled", { enabled: false }),
    failure("workspace-skip", { workspaceIds: ["different"] }),
    conditionRule,
    failure("legacy"),
    failure("legacy-code-miss", { trigger: { errorCodes: ["MISSING_CODE"], messageContains: ["timeout"] } }),
    failure("legacy-text-miss", { trigger: { errorCodes: ["UPSTREAM_CODE"], messageContains: ["unexpected"] } }),
  ];
  const result = explainRuleSample(config({ rules }), [], "failed", sample);
  const runtime = rules.find(rule => evaluateRecoveryRule(rule, sample.provider, [sample.error], sample.workspaceId, result.facts).matches);
  assert.equal(runtime?.id, "grouped");
  assert.equal(result.matchCount, 2);
  assert.deepEqual(result.firing, [{ id: "grouped", actions: conditionRule.actions }]);
  assert.deepEqual(result.rows.map(row => row.status), ["skipped", "skipped", "first", "shadowed", "skipped", "skipped"]);
  assert.deepEqual(result.rows[3], {
    id: "legacy", displayName: undefined, status: "shadowed", winnerId: "grouped", reason: "Provider 和旧版错误条件通过",
  });
  assert.deepEqual(result.rows.slice(4).map(row => row.status === "skipped" && row.legacyMismatch), ["code", "message"]);
});

test("a failed group identifies its first unmet condition using the failure matcher", () => {
  const rule = failure("grouped", { conditions: [[
    { field: "error.code", op: "equal", value: "UPSTREAM_CODE" },
    { field: "agent.title", op: "exists", value: null },
    { field: "provider", op: "equal", value: "unmatched" },
  ], [
    { field: "error.message", op: "contains", value: "connection" },
    { field: "agent.title", op: "exists", value: null },
  ]] });
  const row = explainRuleSample(config({ rules: [rule] }), [], "failed", sample).rows[0];
  assert.equal(row.status, "skipped");
  if (row.status !== "skipped") return;
  assert.deepEqual(row.conditionFailures?.map(({ group, position, predicate, reason }) => [group, position, predicate.field, reason]), [
    [1, 2, "agent.title", "missing"], [2, 1, "error.message", "comparison"],
  ]);
});

test("legacy error-code inequality explains evidence inferred from the error text", () => {
  const rule = failure("excludes", { conditions: [[{ field: "error.code", op: "not_equal", value: "UPSTREAM_CODE" }]] });
  const document = config({ rules: [rule] });
  const withToken = explainRuleSample(document, [], "failed", sample);
  assert.equal(withToken.facts["error.code"], undefined);
  const row = withToken.rows[0];
  assert.equal(row.status, "skipped");
  assert.equal(row.status === "skipped" && row.conditionFailures?.[0].reason, "error-code-evidence");

  const withoutToken = explainRuleSample(document, [], "failed", { ...sample, error: { message: "Timeout NOT_UPSTREAM_CODE." } });
  const missing = withoutToken.rows[0];
  assert.equal(missing.status === "skipped" && missing.conditionFailures?.[0].reason, "missing");
});

test("normal event previews select one matching rule and explain failed comparisons or unavailable fields by OR group", () => {
  const rowA = hook("no-group", { tests: [[
    { field: "workspace.id", op: "equal", value: sample.workspaceId! },
    { field: "metadata.custom.number.complexity", op: "gte", value: 3 },
  ], [
    { field: "request.command", op: "exists", value: null },
  ]] });
  const hookRules = [hook("unrelated", { event: "canceled" }), rowA, hook("chosen"), hook("also-matches")];
  const extra = { "metadata.custom.number.complexity": "invalid" };
  const result = explainRuleSample(config({ hookRules }), [], "completed", sample, extra);
  assert.equal(result.independent, false);
  assert.equal(result.matchCount, 2);
  assert.equal(result.firing[0].id, hookRules.find(rule =>
    hookMatches(rule, "completed", sample.provider, sample.workspaceId, result.facts))?.id);
  assert.deepEqual(result.rows.map(row => row.status), ["skipped", "skipped", "first", "shadowed"]);
  const unmet = result.rows[1];
  assert.equal(unmet.status, "skipped");
  if (unmet.status !== "skipped") return;
  assert.deepEqual(unmet.conditionFailures?.map(({ group, position, reason }) => [group, position, reason]), [
    [1, 2, "invalid"], [2, 1, "unavailable"],
  ]);
});

test("a message preview reports the same decision as matching the supplied message facts", () => {
  const rejectQueued = hook("reject-queued", {
    event: "message",
    tests: [[{ field: "message.source", op: "equal", value: "queue" }, { field: "message.text", op: "contains", value: "draft" }]],
    actions: [{ type: "message", decision: "deny", reason: "Send the final version" }],
  });
  const allow = hook("allow", { event: "message", actions: [{ type: "message", decision: "allow" }] });
  const document = config({ hookRules: [rejectQueued, allow] });
  const pending = explainRuleSample(document, [], "message", sample, { "message.text": "Submit draft", "message.source": "queue" });
  assert.deepEqual(pending.rows.map(row => row.status), ["first", "shadowed"]);
  assert.deepEqual(renderActions(pending.firing[0].actions, pending.facts, "message"), rejectQueued.actions);

  const final = explainRuleSample(document, [], "message", sample, { "message.text": "Submit final", "message.source": "queue" });
  assert.deepEqual(final.firing.map(row => row.id), [allow.id]);
});

for (const event of ["slowRequest", "slowTurn"] as const) {
  test(`${event} previews evaluate each escalation independently`, () => {
    const hookRules = [3, 7, 20].map(minutes => hook(`due-${minutes}`, {
      event,
      tests: [[{ field: "wait.minutes", op: "gte", value: minutes }]],
    }));
    const result = explainRuleSample(config({ hookRules }), [], event, sample, { "wait.minutes": 7 });
    assert.equal(result.independent, true);
    assert.equal(result.matchCount, 2);
    assert.deepEqual(result.rows.map(row => row.status), ["due", "due", "skipped"]);
    assert.deepEqual(result.firing.map(rule => rule.id), ["due-3", "due-7"]);
  });

  test(`${event} skips background sessions even if the rule conditions match`, () => {
    const rule = hook("background", { event, tests: [[
      { field: "wait.minutes", op: "gte", value: 5 },
      { field: "agent.background", op: "equal", value: true },
    ]] });
    const result = explainRuleSample(config({ hookRules: [rule] }), [], event, sample, {
      "wait.minutes": 5, "agent.background": true,
    });
    assert.equal(hookMatches(rule, event, sample.provider, sample.workspaceId, result.facts), true);
    assert.equal(result.matchCount, 0);
    assert.deepEqual(result.firing, []);
    assert.equal(result.rows[0].status === "skipped" && result.rows[0].reason, "后台会话跳过超时提醒");
  });
}

test("broken action references stay visible and cannot shadow an eligible rule", () => {
  const document = config({
    actionLists: [{ id: "unlinked", name: "Unlinked", revision: 1, actions: [{ type: "note", text: "snapshot", shortcutId: "deleted" }] }],
    hookRules: [
      hook("missing-list", { actionListId: "removed-chain", actions: [] }),
      hook("missing-action", { actionListId: "unlinked", actions: [] }),
      hook("missing-target", { actions: [{ type: "notify", target: "gone", text: "hello" }] }),
      hook("eligible"),
    ],
  });
  const result = explainRuleSample(document, [], "completed", sample);
  assert.deepEqual(result.rows.filter(row => row.status === "invalid").map(row => row.issue), [
    { kind: "shared-list", id: "removed-chain" },
    { kind: "named-action", actionListId: "unlinked", shortcutId: "deleted", reason: "动作已删除或不可用" },
    { kind: "target", id: "gone" },
  ]);
  assert.equal(result.matchCount, 1);
  assert.deepEqual(result.firing.map(rule => rule.id), ["eligible"]);
});

test("preview and chain validation require both the registered target ID and its kind", () => {
  const rule = hook("notify", { actions: [{ type: "notify", target: "service", text: "Ready" }] });
  const mcp: Target = { id: "service", kind: "mcp", url: "https://example.test" };
  assert.equal(actionChainIssue("completed", rule.actions, undefined, [mcp]), "请选择已登记的目标");
  const mismatched = explainRuleSample(config({ hookRules: [rule], targets: [mcp] }), [], "completed", sample).rows[0];
  assert.deepEqual(mismatched.status === "invalid" && mismatched.issue, { kind: "target", id: "service" });

  const webhook: Target = { ...mcp, kind: "webhook" };
  assert.equal(actionChainIssue("completed", rule.actions, undefined, [webhook]), undefined);
  assert.equal(explainRuleSample(config({ hookRules: [rule], targets: [webhook] }), [], "completed", sample).rows[0].status, "first");
});

test("bound actions and their parameter fields come from the latest named action definition", () => {
  const fieldId = "metadata.custom.string.owner";
  const action = { type: "note" as const, text: "old message", shortcutId: "owner-note" };
  const document = config({ rules: [failure("named", { actionListId: "chain", actions: [] })],
    actionLists: [{ id: "chain", name: "Chain", revision: 1, actions: [action] }] });
  const template: ActionTemplate = {
    id: "owner-note", name: "Owner",
    action: { type: "note", text: "new message", params: { text: { kind: "field", fieldId } } },
  };
  const result = explainRuleSample(document, [template], "failed", sample, { [fieldId]: "from sample" });
  assert.equal(result.rows[0].status, "first");
  assert.ok(result.customFields.includes(fieldId));
  const rendered = renderActions(result.firing[0].actions, result.facts, "failed");
  assert.equal(rendered[0].type === "note" && rendered[0].text, "from sample");
  assert.equal(document.actionLists[0].actions[0], action);
  assert.equal(action.text, "old message");
});

test("workspace preview matches the selected workspace and renders bound warnings from its fields", () => {
  const templates = templateLibrarySchema.parse({ templates: [{
    id: "archive-warning", name: "Archive warning",
    action: { type: "workspaceWarning", params: { text: templateSpec("Check {{workspace.name}}. Recovery is pending: {{workspace.hasUncertainRecovery}}.") } },
  }] }).templates;
  const event = "workspaceArchiving";
  const rule = hook("confirm-archive", {
    event, workspaceIds: ["sample-workspace"],
    tests: [[{ field: "workspace.hasUncertainRecovery", op: "equal", value: true }]],
    actions: [{ type: "workspaceWarning", text: "Old warning", shortcutId: "archive-warning" }],
  });
  const document = config({ hookRules: [rule] });
  const result = explainRuleSample(document, templates, event, sample, {
    "workspace.name": "Release", "workspace.hasUncertainRecovery": true,
  });
  assert.equal(result.rows[0].status, "first");
  assert.equal(result.facts.provider, undefined);
  assert.equal(result.facts["workspace.id"], "sample-workspace");
  const warnings = renderActions(result.firing[0].actions, result.facts, event);
  assert.equal(warnings[0].type === "workspaceWarning" && warnings[0].text, "Check Release. Recovery is pending: true.");

  const creation = hook("rename", { event: "workspaceCreating", actions: [{ type: "workspaceTitle", text: "New release" }] });
  const preview = explainRuleSample(config({ hookRules: [creation] }), [], "workspaceCreating", sample);
  assert.equal(preview.facts["workspace.id"], undefined);
  assert.equal(preview.rows[0].status, "first");
});

test("permission matching sees the resolved action and respects request guard failures", () => {
  const document = config({ hookRules: [
    hook("guarded", { event: "permission", actions: [{ type: "note", text: "old", shortcutId: "respond" }] }),
    hook("note", { event: "permission" }),
  ] });
  const templates = [{ id: "respond", name: "Respond", action: { type: "permission" as const, decision: "deny" as const } }];
  const skipped = explainRuleSample(document, templates, "permission", sample, { "request.kind": "other" });
  assert.deepEqual(skipped.rows[0], {
    id: "guarded", displayName: undefined, status: "skipped", reason: permissionBinding.description,
  });
  const tool = explainRuleSample(document, templates, "permission", sample, { "request.kind": "tool" });
  assert.deepEqual(tool.rows.map(row => row.status), ["first", "shadowed"]);
  assert.equal(tool.firing[0].actions[0].type, "permission");
});

for (const event of ["failed", "completed", "permission", "create"] as const) {
  test(`${event} previews skip background sessions with a localized reason`, () => {
    const document = event === "failed" ? config({ rules: [failure("background")] })
      : config({ hookRules: [hook("background", { event,
        actions: event === "create" ? [{ type: "instruction", text: "read first" }] : [{ type: "note", text: "ready" }],
      })] });
    const result = explainRuleSample(document, [], event, sample, { "agent.background": true });
    assert.equal(result.matchCount, 0);
    assert.deepEqual(result.firing, []);
    const [row] = result.rows;
    assert.equal(row.status, "skipped");
    assert.equal(row.reason, "后台会话跳过自动规则");
    assert.equal(builtinMessage(row.reason, "zh-CN"), "后台会话跳过自动规则");
    assert.equal(builtinMessage(row.reason, "en"), "Automatic rules are skipped for background sessions");
  });
}

test("an unresolved high-priority regex cannot promote a lower event rule in the preview", () => {
  const regex = { field: "agent.title", op: "regex", value: "^Example" } as const;
  const hookRules = [hook("consider-first", { tests: [[regex]] }), hook("fallback")];
  const preview = explainRuleSample(config({ hookRules }), [], "completed", sample,
    { "agent.title": "Example title" }, new RegexWorkBudget(0));
  assert.deepEqual(preview.firing, []);
  assert.equal(preview.matchCount, 0);
  assert.deepEqual(preview.rows.map(row => row.status === "skipped" && row.reason), [REGEX_BUDGET_REASON, REGEX_BUDGET_REASON]);
});

test("a definite first match survives a later regex budget exhaustion", () => {
  const regex = { field: "agent.title", op: "regex", value: "^Example" } as const;
  const hookRules = [hook("first-confirmed"), hook("uncertain", { tests: [[regex]] }), hook("definitely-shadowed")];
  const preview = explainRuleSample(config({ hookRules }), [], "completed", sample,
    { "agent.title": "Example title" }, new RegexWorkBudget(0));
  assert.deepEqual(preview.firing.map(row => row.id), ["first-confirmed"]);
  assert.deepEqual(preview.rows.map(row => row.status), ["first", "skipped", "shadowed"]);
  assert.equal(preview.rows[1].status === "skipped" && preview.rows[1].reason, REGEX_BUDGET_REASON);
});

test("failure previews distinguish an unproved match from an ordinary failed condition group", () => {
  const primary = failure("regex-first", { conditions: [[{ field: "error.message", op: "regex", value: "^Ordinary" }]] });
  const choices = config({ rules: [primary, failure("fallback")] });
  const exhausted = explainRuleSample(choices, [], "failed", sample, {}, new RegexWorkBudget(0));
  assert.deepEqual(exhausted.firing, []);
  assert.equal(exhausted.rows[0].status === "skipped" && exhausted.rows[0].reason, REGEX_BUDGET_REASON);
  const certain = explainRuleSample(choices, [], "failed", sample, {}, new RegexWorkBudget(1000));
  assert.deepEqual(certain.firing.map(row => row.id), ["fallback"]);
  assert.equal(certain.rows[0].status === "skipped" && certain.rows[0].reason, "没有条件组通过");
});

test("independent reminders keep proven matches despite an uncertain peer", () => {
  const hookRules = [
    hook("before", { event: "slowTurn", tests: [[{ field: "wait.minutes", op: "gte", value: 1 }]] }),
    hook("uncertain", { event: "slowTurn", tests: [[{ field: "wait.minutes", op: "gte", value: 1 },
      { field: "agent.title", op: "regex", value: "^Example" }]] }),
    hook("after", { event: "slowTurn", tests: [[{ field: "wait.minutes", op: "gte", value: 2 }]] }),
  ];
  const preview = explainRuleSample(config({ hookRules }), [], "slowTurn", sample,
    { "agent.title": "Example title", "wait.minutes": 5 }, new RegexWorkBudget(0));
  assert.deepEqual(preview.firing.map(row => row.id), ["before", "after"]);
  assert.deepEqual(preview.rows.map(row => row.status), ["due", "skipped", "due"]);
  assert.equal(preview.rows[1].status === "skipped" && preview.rows[1].reason, REGEX_BUDGET_REASON);
});

test("each rule shares the sample budget and the first-match explanation does not run regex a second time", () => {
  const regex = { field: "agent.title", op: "regex", value: "." } as const;
  const first = hook("first", { tests: [[regex]] });
  const next = hook("next", { tests: [[regex]] });
  const facts = { "agent.title": "A" };
  const costs = Array.from({ length: 64 }, (_, work) => work);
  const exact = costs.find(work => explainRuleSample(config({ hookRules: [first] }), [], "completed", sample,
    facts, new RegexWorkBudget(work)).rows[0].status === "first");
  assert.notEqual(exact, undefined);
  const result = explainRuleSample(config({ hookRules: [first, next] }), [], "completed", sample,
    facts, new RegexWorkBudget(exact!));
  assert.equal(result.rows[0].status === "first" && result.rows[0].reason, "条件组 1 通过");
  assert.equal(result.rows[1].status === "skipped" && result.rows[1].reason, REGEX_BUDGET_REASON);
});

test("optional failure details cannot consume budget ahead of a later eligible rule", () => {
  const rule = (id: string, value: string) => hook(id, { tests: [[{ field: "agent.title", op: "regex", value }]] });
  const facts = { "agent.title": "A" };
  const first = rule("definite-miss", "Z"), next = rule("eligible", "A");
  const run = (hookRules: HookRule[], work: number) =>
    explainRuleSample(config({ hookRules }), [], "completed", sample, facts, new RegexWorkBudget(work));
  const costs = Array.from({ length: 64 }, (_, work) => work);
  const missWork = costs.find(work => {
    const row = run([first], work).rows[0];
    return row.status === "skipped" && row.reason === "条件未命中";
  });
  const matchWork = costs.find(work => run([next], work).rows[0].status === "first");
  assert.notEqual(missWork, undefined);
  assert.notEqual(matchWork, undefined);
  const result = run([first, next], missWork! + matchWork!);
  assert.deepEqual(result.firing.map(x => x.id), ["eligible"]);
  assert.equal(result.rows[0].status === "skipped" && result.rows[0].reason, "条件未命中");
});
