import { z } from "zod";
import { canonicalPredicate, comparisons, conditionValueIssue, fieldDefinition, fieldKeys, fields, isPresence, operators, storedPredicate, testPredicate, type Facts, type Predicate } from "./event-catalog";

const legacyFields = ["provider", "error.code", "error.message"];
const legacyOperators = ["equal", "not_equal", "contains", "wildcard", "regex"] as const;
export const FIELD_OPTIONS = [...legacyFields, ...fieldKeys("failed").filter(key => !legacyFields.includes(key))]
  .map(value => ({ value, label: fields[value].label }));
export function failureOperators(key: string) {
  const options = legacyFields.includes(key) ? legacyOperators : operators(key);
  return options.map(value => ({ value, label: value + " · " + comparisons[value] }));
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
    if (typeof condition.value !== "string" || !condition.value.length) {
      context.addIssue({ code: "custom", path: ["value"], message: "请输入目标值" });
      return;
    }
  }
  const issue = conditionValueIssue(condition);
  if (issue) context.addIssue({ code: "custom", path: ["value"], message: issue });
});
export const conditionSchema = storedCondition.transform(canonicalPredicate);
export type RuleCondition = Predicate;
// Read the original operand before validating the rule's catalog version.
export const storedConditionGroups = z.array(z.array(storedCondition).min(1).max(16)).min(1).max(256);
export const conditionGroupsSchema = z.array(z.array(conditionSchema).min(1).max(16)).min(1).max(256);

export function escapeRegex(value: string): string {
  return [...value].map(char => "\\^$.*+?()[]{}|".includes(char) ? "\\" + char : char).join("");
}

export function matchConditions(groups: RuleCondition[][], provider: string, message: string, codes: string[], facts: Facts = {}): boolean {
  return groups.some(group => group.every(condition => {
    if (!legacyFields.includes(condition.field)) return testPredicate(condition, facts, "failed");
    const target = condition.value;
    if (typeof target !== "string") return false;
    // Providers may wrap an error code in plain text instead of a structured code property.
    const tokenCode = condition.field === "error.code" && (condition.op === "equal" || condition.op === "not_equal") &&
      new RegExp("(^|[^a-zA-Z0-9_])" + escapeRegex(target) + "($|[^a-zA-Z0-9_])").test(message.slice(0, 65536));
    const values = condition.field === "error.code" ? [...codes, ...(tokenCode ? [target] : [])] :
      condition.field === "provider" ? [provider] : [message.slice(0, 65536)];
    const match = (value: string) => {
      switch (condition.op) {
        case "equal": return value === target;
        case "not_equal": return value !== target;
        case "contains": return value.toLocaleLowerCase().includes(target.toLocaleLowerCase());
        case "wildcard": return new RegExp("^" + target.split("*").map(escapeRegex).join(".*") + "$", "s").test(value);
        case "regex": try { return new RegExp(target).test(value); } catch { return false; }
      }
    };
    return condition.op === "not_equal" ? values.length > 0 && values.every(match) : values.some(match);
  }));
}

export function conditionsExpression(groups: RuleCondition[][]): string {
  return groups.map(group => "(" + group.map(condition => "$" + condition.field + " " + condition.op + (isPresence(condition.op) ? "" :
    (typeof condition.value === "string" ? " r" : " ") + JSON.stringify(condition.value))).join(" AND ") + ")").join(" OR ");
}
