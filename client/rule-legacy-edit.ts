import type { RuleCondition } from "../shared/conditions";
import { initialConditions, legacyActionOrderIssue, type RecoveryRule } from "../shared/rules";

export function editableFailureConditions(rule: RecoveryRule): RuleCondition[][] {
  if (rule.conditions) return rule.conditions;
  const providers = rule.providers.includes("*") ? [] : [...new Set(rule.providers)];
  const codes = [...new Set(rule.trigger.errorCodes)];
  const messages = [...new Set(rule.trigger.messageContains)];
  if (Math.max(providers.length, 1) * Math.max(codes.length, 1) * Math.max(messages.length, 1) <= 256) {
    // The budget above counts distinct alternatives. Expand those same
    // alternatives so a legacy list with repeats cannot still overflow it.
    return initialConditions({ ...rule, providers: providers.length ? providers : ["*"],
      trigger: { errorCodes: codes, messageContains: messages } });
  }
  const alternatives = (field: "provider" | "error.code", values: string[]): RuleCondition[][] => {
    if (!values.length) return [[]];
    const rows: RuleCondition[][] = [];
    const compatible = values.filter(value => value.trim().length > 0 && value.length <= 256);
    for (let index = 0; index < compatible.length; index += 64) {
      const chunk = compatible.slice(index, index + 64);
      rows.push([chunk.length === 1 ? { field, op: "equal", value: chunk[0] } : { field, op: "in", value: chunk }]);
    }
    for (const value of values.filter(value => !compatible.includes(value))) rows.push([{ field, op: "equal", value }]);
    return rows;
  };
  const textGroups: RuleCondition[][] = messages.length ? messages.map(value => [{ field: "error.message", op: "contains", value }]) : [[]];
  return alternatives("provider", providers).flatMap(provider =>
    alternatives("error.code", codes).flatMap(code => textGroups.map(text => [...provider, ...code, ...text])));
}

export function editFailureActions(rule: RecoveryRule, actions: RecoveryRule["actions"]): Partial<RecoveryRule> {
  if (rule.conditions || !legacyActionOrderIssue(actions)) return { actions };
  return { actions, conditions: editableFailureConditions(rule), providers: ["*"], trigger: { errorCodes: [], messageContains: [] } };
}
