import {
  canonicalPredicate, fieldForKey, hasIndependentThresholds, isPresence, type Predicate,
} from "../shared/event-catalog";
import type { HookConfig, HookRule } from "../shared/hook-actions";
import type { RecoveryRule } from "../shared/rules";
import { draftActions } from "./hook-draft";
import { editableFailureConditions } from "./rule-legacy-edit";

export type RuleWarning =
  | { kind: "duplicate" | "covered" | "independent"; ruleId: string; earlierId: string }
  | { kind: "bounds"; ruleId: string; group: number; field: string };

function conflictingFields(group: Predicate[]) {
  const ranges = new Map<string, { lower: number; upper: number; excluded: Set<number> }>();
  for (const condition of group) {
    const { field, op, value } = canonicalPredicate(condition);
    if (typeof value !== "number" || !Number.isFinite(value) || !fieldForKey(field)?.numeric) continue;
    const range = ranges.get(field) ?? { lower: -Infinity, upper: Infinity, excluded: new Set<number>() };
    if (op === "gt" || op === "gte" || op === "equal") range.lower = Math.max(range.lower, value);
    if (op === "lt" || op === "lte" || op === "equal") range.upper = Math.min(range.upper, value);
    if (op === "gt" || op === "lt" || op === "not_equal") range.excluded.add(value);
    ranges.set(field, range);
  }
  const fields: string[] = [];
  for (const [field, { lower, upper, excluded }] of ranges) {
    if (field === "tool.failures" || field === "request.optionCount") {
      let first = Math.max(0, Math.ceil(lower));
      while (excluded.has(first) && Number.isSafeInteger(first)) first++;
      if (first > upper) fields.push(field);
    } else if (lower > upper || (lower === upper && excluded.has(lower))) fields.push(field);
  }
  return fields;
}

function conditionKey(groups: Predicate[][], event: HookRule["event"] | "failed") {
  // Regex work has a shared budget, so keep evaluation order for those rules.
  const ordered = groups.some(group => group.some(test => test.op === "regex"));
  const alternatives = groups.map(group => {
    const comparisons = group.map(test => {
      const { field, op, value } = canonicalPredicate(test);
      if (isPresence(op)) return JSON.stringify({ field, op });
      let operand = Array.isArray(value) ? [...value].sort() : value;
      if (op === "contains" && typeof operand === "string") {
        const legacy = event === "failed" && ["provider", "error.message", "error.code"].includes(field);
        operand = legacy ? operand.toLocaleLowerCase() : operand.toLowerCase();
      }
      return JSON.stringify({ field, op, value: operand });
    });
    return JSON.stringify(ordered ? comparisons : comparisons.sort());
  });
  return ordered ? alternatives : alternatives.sort();
}

function matchingCriteria(rule: RecoveryRule | HookRule, lists: HookConfig["actionLists"]) {
  const workspaceIds = rule.workspaceIds?.slice().sort();

  if (!("event" in rule)) {
    const conditions = conditionKey(editableFailureConditions(rule), "failed");
    return { event: "failed", workspaceIds, conditions };
  }
  const providers = rule.providers.includes("*") ? ["*"] : [...rule.providers].sort();
  const permissionReply = rule.event === "permission" && draftActions(rule, lists).some(action => action.type === "permission");
  return { event: rule.event, workspaceIds, providers, permissionReply, conditions: conditionKey(rule.tests ?? [], rule.event) };
}

function coversEvent(earlier: HookRule, later: HookRule) {
  if (earlier.tests?.length) return false;
  if (!earlier.providers.includes("*") && !later.providers.every(provider => earlier.providers.includes(provider))) return false;
  const workspaces = earlier.workspaceIds;
  return !workspaces || later.workspaceIds?.every(id => workspaces.includes(id));
}

export function checkDraftRules({ rules, hookRules, actionLists }: HookConfig) {
  const warnings: RuleWarning[] = [];
  const firstByCriteria = new Map<string, string>();
  const unconditional: HookRule[] = [];
  for (const rule of [...rules, ...hookRules]) {
    if (!rule.enabled) continue;
    const groups = "event" in rule ? rule.tests : rule.conditions;
    groups?.forEach((group, index) => {
      for (const field of conflictingFields(group)) {
        warnings.push({ kind: "bounds", ruleId: rule.id, group: index + 1, field });
      }
    });
    const criteria = matchingCriteria(rule, actionLists);
    const key = JSON.stringify(criteria);
    const earlierId = firstByCriteria.get(key);
    if (earlierId) {
      const kind = hasIndependentThresholds(criteria.event) ? "independent" : "duplicate";
      warnings.push({ kind, ruleId: rule.id, earlierId });
      continue;
    }
    firstByCriteria.set(key, rule.id);
    if (!("event" in rule) || hasIndependentThresholds(rule.event)) continue;
    const covering = unconditional.find(previous => previous.event === rule.event && coversEvent(previous, rule));
    if (covering) {
      warnings.push({ kind: "covered", ruleId: rule.id, earlierId: covering.id });
    } else if (!rule.tests?.length && !criteria.permissionReply) {
      unconditional.push(rule);
    }
  }
  return warnings;
}
