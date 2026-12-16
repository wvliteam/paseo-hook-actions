import { z } from "zod";
import { matchesSafeRegex, RegexBudgetExceeded, RegexWorkBudget, safeRegexIssue } from "./safe-regex";
import { canonicalPredicate, comparisons, conditionValueIssue, fieldDefinition, fieldKeys, fields, isPresence, matchWildcard, operators, readField, storedPredicate, testPredicate, type Facts, type Predicate } from "./event-catalog";

const legacyFields = ["provider", "error.code", "error.message"];
const legacyOperators = ["equal", "not_equal", "contains", "wildcard", "regex", "in", "exists", "not_exists"] as const;
export const FIELD_OPTIONS = [...legacyFields, ...fieldKeys("failed").filter(key => !legacyFields.includes(key))]
  .map(value => ({ value, label: fields[value].label }));
export function failureOperators(key: string) {
  const options = legacyFields.includes(key) ? legacyOperators : operators(key);
  return options.map(value => ({ value, label: comparisons[value] }));
}

const storedCondition = storedPredicate.superRefine((condition, context) => {
  if (!fieldDefinition("failed", condition.field)) {
    context.addIssue({ code: "custom", path: ["field"], message: "当前事件不支持此字段" });
    return;
  }
  if (legacyFields.includes(condition.field)) {
    if (!legacyOperators.some(op => op === condition.op)) {
      context.addIssue({ code: "custom", path: ["op"], message: "字段不支持该运算符" });
      return;
    }
    if (isPresence(condition.op)) return;
    if (condition.op === "in") {
      if (!Array.isArray(condition.value) || !condition.value.length || !condition.value.every(value => value.trim().length > 0)) {
        context.addIssue({ code: "custom", path: ["value"], message: "请填写至少一个非空文本值" });
      }
      return;
    }
    if (typeof condition.value !== "string" || !condition.value.length) {
      context.addIssue({ code: "custom", path: ["value"], message: "请输入目标值" });
      return;
    }
  }
  const issue = conditionValueIssue(condition, "stored");
  if (issue) context.addIssue({ code: "custom", path: ["value"], message: issue });
});
export const conditionSchema = storedCondition.superRefine((condition, context) => {
  if (condition.op === "regex" && typeof condition.value === "string") {
    const issue = safeRegexIssue(condition.value);
    if (issue) context.addIssue({ code: "custom", path: ["value"], message: issue });
  }
}).transform(canonicalPredicate);

export function ruleRegexIssue(groups: Predicate[][] | undefined, stored?: Predicate[][]) {
  for (const [i, group] of (groups ?? []).entries()) {
    for (const [j, condition] of group.entries()) {
      if (condition.op !== "regex") continue;
      const previous = stored?.[i]?.[j];
      if (previous?.op === condition.op && previous.field === condition.field && previous.value === condition.value) continue;
      const issue = typeof condition.value === "string" ? safeRegexIssue(condition.value) : "需要字符串";
      if (issue) return `条件组 ${i + 1} 第 ${j + 1} 项：${issue}`;
    }
  }
}
export type RuleCondition = Predicate;
// Read the original operand before validating the rule's catalog version.
export const storedConditionGroups = z.array(z.array(storedCondition).min(1).max(16)).min(1).max(256);
export const conditionGroupsSchema = z.array(z.array(conditionSchema).min(1).max(16)).min(1).max(256);

export function escapeRegex(value: string): string {
  return [...value].map(char => "\\^$.*+?()[]{}|".includes(char) ? "\\" + char : char).join("");
}

export function matchConditions(
  groups: RuleCondition[][], provider: string, message: string, codes: string[], facts: Facts = {},
  candidates: readonly { message: string; codes: string[] }[] = [{ message, codes }],
  sharedBudget?: RegexWorkBudget,
): boolean {
  const budget = sharedBudget ?? new RegexWorkBudget();
  try { return matchGroups(groups, provider, message, codes, facts, candidates, budget); }
  catch (error) {
    if (sharedBudget || !(error instanceof RegexBudgetExceeded)) throw error;
    return false;
  }
}

function matchGroups(groups: RuleCondition[][], provider: string, message: string, codes: string[], facts: Facts,
  candidates: readonly { message: string; codes: string[] }[], budget: RegexWorkBudget,
): boolean {
  return groups.some(group => group.every(condition => {
    if (!legacyFields.includes(condition.field)) return testPredicate(condition, facts, "failed", budget);
    if (condition.op === "exists" || condition.op === "not_exists") {
      const result = readField("failed", condition.field, facts);
      if (result.status === "invalid" || result.status === "unavailable") return false;
      if (result.status === "value") return condition.op === "exists";
      // The legacy arguments are field evidence too. An empty default provider is
      // unknown; malformed code/message evidence must never count as absence.
      const actual = condition.field === "provider" ? provider : message;
      if (typeof actual !== "string" || condition.field === "provider" && !actual) return false;
      if (condition.field !== "error.code") return condition.op === "exists";
      const rawCode = readField("failed", "outcome.error.code", facts);
      const errorMessage = readField("failed", "error.message", facts);
      if (rawCode.status === "invalid" || rawCode.status === "unavailable" ||
          errorMessage.status === "invalid" || errorMessage.status === "unavailable" ||
          !Array.isArray(codes) || !codes.every(code => typeof code === "string" && code.length > 0)) return false;
      const present = codes.length > 0 || rawCode.status === "value";
      return condition.op === "exists" ? present : !present;
    }
    const target = condition.value;
    if (condition.op === "in") {
      if (!Array.isArray(target) || !target.length || !target.every(value => typeof value === "string" && value.trim().length > 0)) return false;
      if (condition.field !== "error.code") return target.includes(condition.field === "provider" ? provider : message.slice(0, 65536));
      return codes.some(code => target.includes(code)) || target.some(code =>
        new RegExp("(^|[^a-zA-Z0-9_])" + escapeRegex(code) + "($|[^a-zA-Z0-9_])").test(message.slice(0, 65536)));
    }
    if (typeof target !== "string") return false;
    // Providers may wrap an error code in plain text instead of a structured code property.
    if (condition.field === "error.code" && condition.op === "not_equal") {
      // Veto on any evidence from this same failure, even if a shorter wrapper
      // by itself would have satisfied the inequality. Absence is not inequality.
      for (const key of ["error.code", "outcome.error.code", "error.message"]) {
        const { status } = readField("failed", key, facts);
        if (status === "invalid" || status === "unavailable") return false;
      }
      const token = new RegExp("(^|[^a-zA-Z0-9_])" + escapeRegex(target) + "($|[^a-zA-Z0-9_])");
      return candidates.every(({ message, codes }) => typeof message === "string" && !token.test(message.slice(0, 65536)) &&
        Array.isArray(codes) && codes.every(code => typeof code === "string" && code.length > 0 && code !== target)) &&
        candidates.some(candidate => candidate.codes.length > 0);
    }
    const tokenCode = condition.field === "error.code" && condition.op === "equal" &&
      new RegExp("(^|[^a-zA-Z0-9_])" + escapeRegex(target) + "($|[^a-zA-Z0-9_])").test(message.slice(0, 65536));
    const values = condition.field === "error.code" ? [...codes, ...(tokenCode ? [target] : [])] :
      condition.field === "provider" ? [provider] : [message.slice(0, 65536)];
    const match = (value: string) => {
      switch (condition.op) {
        case "equal": return value === target;
        case "not_equal": return value !== target;
        case "contains": return value.toLocaleLowerCase().includes(target.toLocaleLowerCase());
        case "wildcard": return matchWildcard(value, target);
        case "regex": return matchesSafeRegex(target, value, budget);
      }
    };
    return condition.op === "not_equal" ? values.length > 0 && values.every(match) : values.some(match);
  }));
}

export function conditionsExpression(groups: RuleCondition[][]): string {
  return groups.map(group => "(" + group.map(condition => "$" + condition.field + " " + condition.op + (isPresence(condition.op) ? "" :
    (typeof condition.value === "string" ? " r" : " ") + JSON.stringify(condition.value))).join(" AND ") + ")").join(" OR ");
}
