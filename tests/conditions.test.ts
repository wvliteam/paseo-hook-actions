import assert from "node:assert/strict";
import { test } from "node:test";
import { conditionGroupsSchema, matchConditions } from "../shared/conditions";
import { DEFAULT_RECOVERY_RULES, initialConditions, recoveryRulesSchema, ruleExpression, ruleProviderSummary } from "../shared/rules";
import { correlatedFailure, LIMIT_CODE } from "../shared/error";
import { matchRecoveryRule } from "../server/recovery";

test("groups use AND within a group and OR between groups", () => {
  const groups = conditionGroupsSchema.parse([
    [{ field: "provider", op: "equal", value: "codex" }, { field: "error.code", op: "equal", value: "limit" }],
    [{ field: "error.message", op: "contains", value: "try later" }],
  ]);
  assert.equal(matchConditions(groups, "codex", "failed", ["limit"]), true);
  assert.equal(matchConditions(groups, "claude", "failed", ["limit"]), false);
  assert.equal(matchConditions(groups, "claude", "Please TRY LATER", []), true);
});

test("wildcard treats punctuation as literal and regex validates syntax", () => {
  const groups = conditionGroupsSchema.parse([[{ field: "error.message", op: "wildcard", value: "error [x].*" }]]);
  assert.equal(matchConditions(groups, "codex", "error [x].details", []), true);
  assert.equal(matchConditions(groups, "codex", "error xZdetails", []), false);
  assert.equal(conditionGroupsSchema.safeParse([[{ field: "error.message", op: "regex", value: "[" }]]).success, false);
  assert.equal(matchConditions([[{ field: "error.message", op: "regex", value: "^timeout [0-9]+$" }]], "codex", "timeout 42", []), true);
});

test("not_equal checks all codes and a missing code never counts as inequality", () => {
  const groups = conditionGroupsSchema.parse([[{ field: "error.code", op: "not_equal", value: "limit" }]]);
  assert.equal(matchConditions(groups, "codex", "failed", ["busy", "limit"]), false);
  assert.equal(matchConditions(groups, "codex", "failed", ["busy"]), true);
  assert.equal(matchConditions(groups, "codex", "failed", []), false);
});

test("legacy conversion preserves wrapped codes and token boundaries", () => {
  const original = DEFAULT_RECOVERY_RULES[0];
  const converted = recoveryRulesSchema.parse([{ ...original, providers: ["*"], conditions: initialConditions(original) }]);
  for (const provider of ["codex", "claude"]) {
    for (const message of ['HTTP 400: {"code":"session_turn_limit_exceeded"}', "session_turn_limit_exceeded", "session_turn_limit_exceeded_fake", "other"]) {
      assert.equal(!!matchRecoveryRule(converted, provider, { message }), !!matchRecoveryRule([original], provider, { message }));
    }
  }
});
test("the default turn-limit rule matches the wrapped proxy error for the codex provider", () => {
  const error = "[System Error] " + JSON.stringify({ error: {
    message: "CC Switch local proxy failed; this conversation has reached 100 model turns",
    type: "invalid_request_error", code: "session_turn_limit_exceeded",
    provider: "星驰API公益站",
  } });
  assert.equal(matchRecoveryRule(DEFAULT_RECOVERY_RULES, "codex", { message: error })?.id, "codex-turn-limit");
  assert.equal(matchRecoveryRule(DEFAULT_RECOVERY_RULES, "other-provider", { message: error }), undefined);
});

test("expression is one line with escaped literals and ordered action configuration", () => {
  const rule = recoveryRulesSchema.parse([{
    ...DEFAULT_RECOVERY_RULES[0], conditions: [[{ field: "error.message", op: "regex", value: 'a"b\\c\nd' }]],
    actions: [{ type: "command", command: "compact" }, { type: "prompt", prompt: "Check progress" }, { type: "continue", prompt: "Continue\ncarefully" }],
  }])[0];
  const expression = ruleExpression(rule);
  assert.equal(expression.includes("\n"), false);
  assert.ok(expression.includes('command("/compact") -> prompt(r"Check progress") -> continue(r"Continue\\ncarefully")'));
  assert.equal(recoveryRulesSchema.safeParse([{ ...rule, actions: [{ type: "command", command: "unknown" }] }]).success, false);
});

test("ruleProviderSummary preserves exact match semantics including counter-examples", () => {
  const base = DEFAULT_RECOVERY_RULES[0];
  assert.equal(ruleProviderSummary(base), "codex");
  assert.equal(ruleProviderSummary({ ...base, providers: ["*"] }), "全部");
  assert.equal(ruleProviderSummary({ ...base, conditions: [[{ field: "error.code", op: "equal", value: "limit" }]] }), "全部");
  assert.equal(ruleProviderSummary({ ...base, conditions: [
    [{ field: "provider", op: "equal", value: "codex" }, { field: "error.code", op: "equal", value: "limit" }],
    [{ field: "provider", op: "equal", value: "claude" }, { field: "error.message", op: "contains", value: "quota" }],
  ] }), "codex, claude");
  assert.equal(ruleProviderSummary({ ...base, conditions: [[{ field: "provider", op: "not_equal", value: "codex" }]] }), "按条件匹配");
  assert.equal(ruleProviderSummary({ ...base, conditions: [
    [{ field: "provider", op: "equal", value: "codex" }],
    [{ field: "error.code", op: "equal", value: "limit" }],
  ] }), "按条件匹配");
  assert.equal(ruleProviderSummary({ ...base, conditions: [[{ field: "provider", op: "wildcard", value: "cod*" }]] }), "按条件匹配");
  assert.equal(ruleProviderSummary({ ...base, conditions: [[
    { field: "provider", op: "equal", value: "codex" },
    { field: "provider", op: "equal", value: "claude" },
  ]] }), "按条件匹配");
});

test("new failure condition fields share typed operators and preserve old unversioned operands", () => {
  const conditions = [[{ field: "agent.background", op: "equal", value: "false" },
    { field: "outcome.kind", op: "in", value: ["failed", "canceled"] }, { field: "workspace.id", op: "is_null", value: null }]];
  const [rule] = recoveryRulesSchema.parse([{ ...DEFAULT_RECOVERY_RULES[0], conditions }]);
  const parsed = rule.conditions!;
  assert.deepEqual(parsed[0].map(test => test.value), [false, ["failed", "canceled"], null]);
  const facts = { "agent.background": false, "outcome.kind": "failed", "workspace.id": null };
  assert.equal(matchConditions(parsed, "codex", "", [], facts), true);
  assert.equal(matchConditions(parsed, "codex", "", [], { ...facts, "agent.background": "false" }), false);
  assert.equal(matchConditions(parsed, "codex", "", [], { ...facts, "workspace.id": undefined }), false);
  assert.equal(matchConditions(parsed, "codex", "", [], { ...facts, "outcome.kind": "completed" }), false);
  const versioned = { ...rule, definitionVersion: 1 };
  assert.deepEqual(recoveryRulesSchema.parse([JSON.parse(JSON.stringify(versioned))])[0].conditions, parsed);
  assert.equal(recoveryRulesSchema.safeParse([{ ...versioned, conditions }]).success, false);
  assert.equal(conditionGroupsSchema.safeParse([[{field: "error.code", op: "equal", value: false}]]).success, false);
  assert.equal(conditionGroupsSchema.safeParse([[{field: "error.message", op: "regex", value: ""}]]).success, false);
});

test("a wrapped code vetoes a higher-priority inequality for that failure only", () => {
  const negative = (value: string) => recoveryRulesSchema.parse([{
    ...DEFAULT_RECOVERY_RULES[0], id: "other", conditions: [[{ field: "error.code", op: "not_equal", value }]],
  }])[0];
  const rules = [negative(LIMIT_CODE), ...DEFAULT_RECOVERY_RULES];
  const outer = { code: "invalid_request_error", message: "too many turns" };
  const wrapped = JSON.stringify({ error: { message: outer.message, code: LIMIT_CODE } });
  for (const message of [wrapped, outer.message + ": " + LIMIT_CODE]) {
    const { candidates } = correlatedFailure(outer, message);
    assert.equal(matchRecoveryRule(rules, "codex", candidates)?.id, "codex-turn-limit");
    assert.equal(matchRecoveryRule([rules[0]], "codex", candidates), undefined);
  }
  const { candidates } = correlatedFailure(outer, wrapped);
  assert.equal(matchRecoveryRule([negative(outer.code)], "codex", candidates), undefined);
  assert.equal(matchRecoveryRule([negative("unrelated")], "codex", candidates)?.id, "other");
  const unrelated = correlatedFailure(outer, "earlier failure: " + LIMIT_CODE);
  assert.equal(matchRecoveryRule(rules, "codex", unrelated.candidates)?.id, "other");
  const missing = correlatedFailure({ message: "retry" }, "proxy: retry");
  assert.equal(matchRecoveryRule(rules, "codex", missing.candidates), undefined);
});

test("invalid evidence cannot establish code inequality", () => {
  const groups = conditionGroupsSchema.parse([[{ field: "error.code", op: "not_equal", value: "limit" }]]);
  for (const invalid of ["", 42, null]) {
    assert.equal(matchConditions(groups, "codex", "failed", [invalid] as string[]), false);
  }
  assert.equal(matchConditions(groups, "codex", "failed", ["busy"], { "outcome.error.code": {} }), false);
});
