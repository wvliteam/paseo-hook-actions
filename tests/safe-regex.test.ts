import assert from "node:assert/strict";
import test from "node:test";
import { conditionGroupsSchema, conditionSchema, matchConditions, ruleRegexIssue } from "../shared/conditions";
import { conditionValueIssue, testPredicate } from "../shared/event-catalog";
import { evaluateSafeRegex, matchesSafeRegex, REGEX_BUDGET_REASON, RegexWorkBudget, safeRegexIssue } from "../shared/safe-regex";
import { preferences, viewRecovery } from "../shared/contracts";
import { hookMatches, hookRuleSchema, selectHookRule } from "../shared/hook-actions";
import { failedToolDetails } from "../shared/event-projection";
import { evaluateRecoveryRule, matchesRuleError, recoveryRuleSchema, selectRecoveryRule } from "../shared/rules";
import { explainRuleSample } from "../shared/rule-explanation";
import { validateRuleSettings } from "../client/shortcut-settings";
import { parseImportedRulesConfig } from "../client/rule-import-export";

test("safe regex preserves usual JS matching semantics", () => {
  const samples = ["", "a", "aaaa", "xa", "x aaa", "timeout 42", "one", "two", ".", "n\\c", "hello\n", "a-b", "😀"];
  for (const pattern of ["^timeout [0-9]+$", "^a+$", "^a{2,3}$", "^a{2,}$", "^a{0}$", "^a?$", "^a*?$", "one|two", "(?:one|two)", "^(a|b){2,4}$", "(a?)*", "^one|two$", "\\.", "\\c", "\\ba\\b", "\\Ba", "^hello$", "[^-]+", "^\\d{2}$", "\\x61", "\\u0061", "😀"]) {
    assert.equal(safeRegexIssue(pattern), undefined, pattern);
    for (const sample of samples) {
      assert.equal(matchesSafeRegex(pattern, sample), new RegExp(pattern).test(sample), JSON.stringify({pattern, sample}));
    }
  }
});

test("authoring, legacy and generic rule evaluation reject out-of-grammar syntax", () => {
  const predicate = { field: "error.message", op: "regex", value: "(?=draft)" } as const;
  assert.match(safeRegexIssue(predicate.value) ?? "", /不支持此正则表达式/);
  assert.equal(safeRegexIssue("["), "正则表达式无效");
  assert.equal(conditionGroupsSchema.safeParse([[predicate]]).success, false);
  assert.equal(matchConditions([[predicate]], "codex", "draft", []), false);
  assert.match(conditionValueIssue({ ...predicate, field: "agent.title" }) ?? "", /不支持此正则表达式/);
  assert.equal(testPredicate({ ...predicate, field: "agent.title" }, {"agent.title": "draft"}, "started"), false);
});

test("range conditions can match the end of a long tool message", () => {
  const log = "running".repeat(9_280) + ":complete";
  assert.equal(log.length, 64_969);
  const facts = failedToolDetails({ error: log });
  assert.equal(facts["tool.error.message"], log);
  assert.equal(testPredicate({ field: "tool.error.message", op: "regex", value: "[a-z]{20,60}:complete$" }, facts, "toolFailed"), true);
});

test("literal braces in existing patterns remain distinct from range quantifiers", () => {
  for (const [pattern, samples] of [
    ["^{draft}+$", ["{draft}", "{draft}}", "draft"]],
    ["^status{2,3}{done}$", ["statusss{done}", "status{done}", "statussss{done}"]],
    ["^a{draft}$", ["a{draft}", "adraft"]],
    ["^x{2,$", ["x{2,", "xx"]],
    ["^[{}]$", ["{", "}", "{}"]],
    ["^a{2,}$", ["a", "aa", "aaaa"]],
  ] as const) {
    assert.equal(safeRegexIssue(pattern), undefined, pattern);
    for (const value of samples) {
      assert.equal(matchesSafeRegex(pattern, value), new RegExp(pattern).test(value), pattern);
    }
  }
});

test("large benign inputs get a bounded, non-truncating evaluation", () => {
  const value = "a".repeat(65536) + "Z";
  assert.equal(matchesSafeRegex("Z$", value), true);
  assert.equal(matchesSafeRegex("^a+$", value), false);
  assert.equal(matchesSafeRegex("^.{100000}$", value), false); // rejected by the state cap
  assert.equal(matchesSafeRegex("Z$", "a".repeat(2_000_001) + "Z"), false); // exhausts the operation budget
});

test("a normal non-match stays distinct from running out of the selected test budget", () => {
  assert.equal(evaluateSafeRegex("complete$", "pending"), "unmatched");
  assert.equal(evaluateSafeRegex("complete$", "pending", new RegexWorkBudget(1)), "budget-exhausted");
  assert.equal(evaluateSafeRegex("complete$", "complete"), "matched");
  assert.equal(evaluateSafeRegex("[", "pending"), "unsupported");
});

test("hook rules share one work budget and do not fall through an undecided priority", () => {
  const hook = (id: string, value?: string) => hookRuleSchema.parse({
    id, enabled: true, event: "completed", providers: ["*"], actions: [{ type: "note", text: id }],
    tests: value ? [[{ field: "agent.title", op: "regex", value }]] : undefined,
  });
  const rules = [hook("first", "z"), hook("second", "y"), hook("fallback")];
  const facts = { "agent.title": "bb" };
  const select = (budget: number) => selectHookRule(rules, "completed", "codex", null, facts, [], undefined, new RegexWorkBudget(budget));
  assert.deepEqual(select(40), { status: "budget-exhausted", ruleId: "second" });
  assert.deepEqual(select(200), { status: "matched", rule: rules[2] });
});

test("failure selection shares the work budget across correlated error candidates", () => {
  const higher = recoveryRuleSchema.parse({ id: "first", enabled: true, providers: ["*"], trigger: {},
    actions: [{ type: "note", text: "first" }], conditions: [[{ field: "error.message", op: "regex", value: "z" }]] });
  const fallback = recoveryRuleSchema.parse({ id: "fallback", enabled: true, providers: ["*"], trigger: { messageContains: ["bb"] },
    actions: [{ type: "note", text: "fallback" }] });
  const errors = [{ message: "bb" }, { message: "cc" }];
  const evaluate = (limit: number) => evaluateRecoveryRule(higher, "codex", errors, null, {}, new RegexWorkBudget(limit));
  assert.deepEqual(evaluate(40), { matches: false, reason: REGEX_BUDGET_REASON, budgetExhausted: true });
  assert.deepEqual(selectRecoveryRule([higher, fallback], "codex", errors, null, {}, new RegexWorkBudget(40)),
    { status: "budget-exhausted", ruleId: higher.id });
  assert.deepEqual(selectRecoveryRule([higher, fallback], "codex", errors, null, {}, new RegexWorkBudget(200)),
    { status: "matched", rule: fallback });
});

test("one failure evidence scan can distinguish an undecided record from a non-match", () => {
  const rule = recoveryRuleSchema.parse({ id: "rule", enabled: true, providers: ["*"], trigger: {},
    actions: [{ type: "note", text: "rule" }], conditions: [[{ field: "error.message", op: "regex", value: "z" }]] });
  const budget = new RegexWorkBudget(40);
  assert.equal(matchesRuleError(rule, { message: "bb" }, "codex", {}, budget), false);
  assert.throws(() => matchesRuleError(rule, { message: "cc" }, "codex", {}, budget), { message: REGEX_BUDGET_REASON });
  assert.equal(matchesRuleError(rule, { message: "cc" }, "codex"), false);
});

test("old JS regex remains stored without disabling unaffected rules, but is diagnosed and never run", () => {
  const legacy = { field: "error.message", op: "regex", value: "(?=draft)" } as const;
  const hookLegacy = { ...legacy, field: "agent.title" };
  const rule = { id: "legacy", enabled: true, providers: ["*"], trigger: {}, actions: [{ type: "note", text: "legacy" }] };
  const hook = { id: "legacy-hook", enabled: true, providers: ["*"], event: "started", actions: [{ type: "note", text: "legacy" }] };
  const stored = preferences.schema.parse({
    rules: [{ ...rule, conditions: [[legacy]] }, { ...rule, id: "current", conditions: [[{ ...legacy, value: "^draft$" }]] }],
    hookRules: [{ ...hook, tests: [[hookLegacy]] }, { ...hook, id: "current-hook", tests: [[{ ...hookLegacy, value: "^draft$" }]] }],
  });
  const view = viewRecovery(stored);
  const { rules, hookRules } = view.values;
  assert.equal(rules[0].conditions?.[0][0].value, legacy.value);
  assert.equal(hookRules[0].tests?.[0][0].value, hookLegacy.value);
  assert.deepEqual(preferences.schema.parse(view.serialize(view.values)), stored);
  assert.equal(rules.find(row => evaluateRecoveryRule(row, "codex", [{ message: "draft" }]).matches)?.id, "current");
  assert.equal(hookRules.find(row => hookMatches(row, "started", "codex", null, { "agent.title": "draft" }))?.id, "current-hook");
  assert.equal(conditionSchema.safeParse(legacy).success, false);
  assert.match(ruleRegexIssue([[hookLegacy]]) ?? "", /不支持此正则表达式/);
  assert.equal(ruleRegexIssue([[hookLegacy]], [[hookLegacy]]), undefined);
  const editedUnrelated = structuredClone(view.values);
  editedUnrelated.rules[1].enabled = false;
  assert.ok(validateRuleSettings(editedUnrelated, [], view.values).values);
  const editedLegacy = structuredClone(view.values);
  editedLegacy.rules[0].conditions![0][0].value = "(?=other)";
  assert.match(validateRuleSettings(editedLegacy, [], view.values).error ?? "", /不支持此正则表达式/);
  const imported = parseImportedRulesConfig(JSON.stringify({ rules: [rules[0]] }), {
    currentRules: [], currentHookRules: [], currentActionLists: [], mode: "merge",
  });
  assert.equal(imported.ok, false);
  if (!imported.ok) assert.match(imported.error, /不支持此正则表达式/);
  const oldRow = explainRuleSample(view.values, [], "failed", { provider: "codex", error: { message: "draft" } }).rows[0];
  assert.equal(oldRow.status, "skipped");
  if (oldRow.status === "skipped") assert.equal(oldRow.conditionFailures?.[0].reason, "invalid-condition");
});
