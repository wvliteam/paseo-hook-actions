import { resolveShortcutSettings, type ActionTemplate } from "./action-templates";
import { conditionSchema, matchConditions } from "./conditions";
import { conditionValueIssue, fieldDefinition, hasIndependentThresholds, hasProviderScope, hasWorkspaceScope, isLaunchEvent, isWorkspaceEvent, readField, testPredicate, type Facts, type HookEvent, type Predicate } from "./event-catalog";
import { PERMISSION_FIELDS_VERSION } from "./event-projection";
import { errorCodes } from "./error";
import {
  actionChainIssue, customFieldKeysFromConfig, eventFields, failureFields, hookActions, evaluateHookRule, missingActionTargetId,
  resolveFailure, workspaceEventFields, type HookAction, type HookConfig, type HookRule,
} from "./hook-actions";
import { RegexWorkBudget, REGEX_BUDGET_REASON, RegexBudgetExceeded } from "./safe-regex";
import { evaluateRecoveryRule, matchesRuleError, type RecoveryRule, type RuleSample } from "./rules";

export type PreviewTiming = HookEvent | "failed";
type PreviewRule = RecoveryRule | HookRule;
type ConditionFailure = {
  group: number;
  position: number;
  predicate: Predicate;
  reason: "comparison" | "missing" | "unavailable" | "invalid" | "invalid-condition" | "error-code-evidence";
};
type PreviewIssue =
  | { kind: "named-action"; shortcutId: string; actionListId?: string; reason: string }
  | { kind: "shared-list"; id: string }
  | { kind: "target"; id: string; reason?: string }
  | { kind: "action-config"; reason: string };
type RuleEvaluation = { reason?: string; conditionFailures?: ConditionFailure[]; legacyMismatch?: "code" | "message" };
type PreviewRuleIdentity = Pick<PreviewRule, "id" | "displayName">;
export type RulePreviewRow = PreviewRuleIdentity & (
  | ({ status: "skipped" } & RuleEvaluation)
  | { status: "invalid"; issue: PreviewIssue }
  | { status: "first" | "due"; reason?: string }
  | { status: "shadowed"; winnerId: string; reason?: string }
);

// The runtime matcher decides eligibility. Inspect the first failed comparison
// in each OR group using the same predicate evaluator.
function firstFailures(groups: Predicate[][], matches: (test: Predicate) => boolean, facts: Facts, event: PreviewTiming, failureText?: string) {
  return groups.flatMap((group, groupIndex): ConditionFailure[] => {
    const index = group.findIndex(test => !matches(test));
    if (index === -1) return [];
    const predicate = group[index];
    const legacy = event === "failed" && ["provider", "error.code", "error.message"].includes(predicate.field);
    const field = readField(event, predicate.field, facts);
    // Test the error text alone through the same matcher that checks whole code tokens.
    if (failureText !== undefined && predicate.field === "error.code" && predicate.op === "not_equal" &&
        matchConditions([[{ ...predicate, op: "equal" }]], "", failureText, [])) {
      return [{ group: groupIndex + 1, position: index + 1, predicate, reason: "error-code-evidence" }];
    }
    const registeredEvent = fieldDefinition(event, predicate.field) ? event : undefined;
    const invalid = legacy ? !conditionSchema.safeParse(predicate).success : !!conditionValueIssue(predicate, "strict", registeredEvent);
    const reason = invalid ? "invalid-condition" :
      field.status === "value" ? "comparison" : field.status;
    return [{ group: groupIndex + 1, position: index + 1, predicate, reason }];
  });
}

type SampleEvaluation = RuleEvaluation & {
  matches: boolean;
  budgetExhausted?: true;
  explain?: () => ConditionFailure[];
};

function evaluateFailure(rule: RecoveryRule, sample: RuleSample, facts: Facts, budget: RegexWorkBudget): SampleEvaluation {
  const result = evaluateRecoveryRule(rule, sample.provider, [sample.error], sample.workspaceId, facts, budget);
  if (result.budgetExhausted) return result;
  if (result.reason === "没有条件组通过" && rule.conditions) {
    const codes = [...errorCodes(sample.error)];
    return { ...result, explain: () => firstFailures(rule.conditions!,
      test => matchConditions([[test]], sample.provider, sample.error.message, codes, facts, undefined, budget),
      facts, "failed", sample.error.message) };
  }
  if (result.reason === "错误码或文本条件不匹配") {
    const codesOnly = { ...rule, trigger: { ...rule.trigger, messageContains: [] } };
    return { ...result, legacyMismatch: matchesRuleError(codesOnly, sample.error) ? "message" : "code" };
  }
  return result;
}

function evaluateHook(rule: HookRule, sample: RuleSample, facts: Facts, lists: HookConfig["actionLists"], budget: RegexWorkBudget): SampleEvaluation {
  const providerScope = hasProviderScope(rule.event);
  const provider = providerScope ? sample.provider : undefined;
  const workspaceId = providerScope ? sample.workspaceId : undefined;
  const { groupIndex, ...result } = evaluateHookRule(rule, rule.event, provider, workspaceId, facts, lists, budget);
  if (result.budgetExhausted) return result;
  if (result.reason === "条件未命中") {
    const values = providerScope ? { ...facts, provider, "workspace.id": workspaceId } : facts;
    return { ...result, explain: () => firstFailures(rule.tests ?? [],
      test => testPredicate(test, values, rule.event, budget), values, rule.event) };
  }
  return { ...result, reason: groupIndex === undefined || groupIndex < 0 ? result.reason : `条件组 ${groupIndex + 1} 通过` };
}

function previewActions(rule: PreviewRule, config: HookConfig): { actions: HookAction[] } | { issue: PreviewIssue } {
  if (rule.actionListId && !config.actionLists.some(list => list.id === rule.actionListId)) {
    return { issue: { kind: "shared-list", id: rule.actionListId } };
  }
  const event = "event" in rule ? rule.event : "failed";
  let actions: HookAction[];
  try {
    actions = "event" in rule ? hookActions(rule, config.actionLists) : resolveFailure(rule, config.actionLists).actions;
  } catch {
    return { issue: { kind: "action-config", reason: "共享动作链与失败规则不兼容" } };
  }
  const targets = config.targets ?? [];
  for (const action of actions) {
    const id = missingActionTargetId(action, targets);
    if (id !== undefined) return { issue: { kind: "target", id } };
  }
  const reason = actions.length ? actionChainIssue(event, actions, rule.workspaceIds, targets, { resolved: true }) : "至少需要一个动作";
  return reason ? { issue: { kind: "action-config", reason } } : { actions };
}

export function explainRuleSample(config: HookConfig, templates: readonly ActionTemplate[], event: PreviewTiming, sample: RuleSample, extra: Facts = {}, budget = new RegexWorkBudget()) {
  const { values, issues } = resolveShortcutSettings(config, templates);
  const candidates = event === "failed" ? config.rules : config.hookRules;
  const resolvedRules = new Map((event === "failed" ? values.rules : values.hookRules).map(rule => [rule.id, rule]));
  const issuesByRule = new Map(issues.filter(issue => issue.ruleId).map(issue => [issue.ruleId, issue]));
  const independent = hasIndependentThresholds(event);
  let facts: Facts;
  if (event === "failed") {
    facts = { ...failureFields(sample), ...extra };
  } else if (isWorkspaceEvent(event)) {
    const payload = { workspace: { id: sample.workspaceId ?? undefined } };
    facts = { ...workspaceEventFields(event, payload), ...extra };
  } else if (isLaunchEvent(event)) {
    facts = hasWorkspaceScope(event) && sample.workspaceId !== undefined
      ? { "workspace.id": sample.workspaceId, ...extra }
      : { ...extra };
  } else {
    facts = {
      ...eventFields(sample),
      "$requestFieldsVersion": PERMISSION_FIELDS_VERSION,
      ...(event === "completed" || event === "canceled" ? { "outcome.kind": event } : {}),
      ...extra,
    };
  }
  const background = readField(event, "agent.background", facts);
  const isBackground = background.status === "value" && background.value === true;
  const firing: { id: string; actions: HookAction[] }[] = [];
  let matchCount = 0;
  let winnerUnresolved = false;
  const details: { index: number; explain: () => ConditionFailure[] }[] = [];
  const rows = candidates.map((original, index): RulePreviewRow => {
    const { id, displayName } = original;
    const identity = { id, displayName };
    if (!original.enabled) return { ...identity, status: "skipped", reason: "已停用" };
    if ("event" in original && original.event !== event) return { ...identity, status: "skipped", reason: "事件不匹配" };
    if (isBackground) return { ...identity, status: "skipped",
      reason: independent ? "后台会话跳过超时提醒" : "后台会话跳过自动规则" };
    const binding = issuesByRule.get(id);
    if (binding) {
      const { shortcutId, actionListId, targetId, reason } = binding;
      if (targetId !== undefined) {
        return { ...identity, status: "invalid", issue: { kind: "target", id: targetId, reason } };
      }
      return { ...identity, status: "invalid", issue: { kind: "named-action", shortcutId, actionListId, reason } };
    }
    const rule = resolvedRules.get(id) ?? original;
    const preview = previewActions(rule, values);
    if ("issue" in preview) return { ...identity, status: "invalid", issue: preview.issue };
    if (winnerUnresolved) return { ...identity, status: "skipped", reason: REGEX_BUDGET_REASON };
    const { matches, budgetExhausted, explain, ...evaluation } = "event" in rule
      ? evaluateHook(rule, sample, facts, values.actionLists, budget) : evaluateFailure(rule, sample, facts, budget);
    if (budgetExhausted) {
      // A budget-limited higher-priority rule is not a confirmed non-match.
      if (!independent && !firing.length) winnerUnresolved = true;
      return { ...identity, status: "skipped", reason: REGEX_BUDGET_REASON };
    }
    if (!matches) {
      if (explain) details.push({ index, explain });
      return { ...identity, ...evaluation, status: "skipped" };
    }
    matchCount++;
    const winner = firing[0];
    if (!independent && winner) return { ...identity, status: "shadowed", winnerId: winner.id, reason: evaluation.reason };
    firing.push({ id, actions: preview.actions });
    return { ...identity, status: independent ? "due" : "first", reason: evaluation.reason };
  });
  // Decide priority first. Optional details share the remaining budget, but
  // cannot turn a definite non-match into an uncertain dispatch decision.
  for (const { index, explain } of details) {
    const row = rows[index];
    if (row.status !== "skipped") continue;
    try { row.conditionFailures = explain(); }
    catch (error) {
      if (!(error instanceof RegexBudgetExceeded)) throw error;
      break;
    }
  }
  const customFields = [...new Set([...customFieldKeysFromConfig(config), ...customFieldKeysFromConfig(values)])];
  return { rows, firing, matchCount, independent, facts, customFields };
}
