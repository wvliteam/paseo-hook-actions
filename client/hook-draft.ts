import { conditionSchema, type RuleCondition } from "../shared/conditions";
import { initialConditions, type RecoveryAction, type RecoveryRule } from "../shared/rules";
import { canonicalType, chainIssue, needsWorkspace } from "../shared/action-bindings";
import { actionParameterIssue, denyReasonIssue, type HookAction, type HookRule, type ActionList } from "../shared/hook-actions";
import { canonicalPredicate, conditionValueIssue, defaultTests, eventActions, fieldDefinition, hasProviderScope, hasWorkspaceScope, operators, timings, type HookEvent, type Predicate } from "../shared/event-catalog";
import { ruleIdCollisionError } from "./hook-editor-state";

export function conditionIssue(event: HookEvent, test: Predicate) {
  if (!fieldDefinition(event, test.field)) return `此时机不提供字段 ${test.field}，请选择其他字段或删除条件。`;
  if (!operators(test.field, event).includes(test.op)) return `字段 ${test.field} 不支持运算符 ${test.op}，请选择其他运算符。`;
}

export function stepIssue(event: HookEvent | "failed", action: HookAction) {
  const type = canonicalType(action);
  if (!(eventActions[event] as readonly string[]).includes(type)) return `${timings[event].label} 不支持动作 ${type}，请更换或删除此步骤。`;
  return denyReasonIssue(action) ?? actionParameterIssue(action, event);
}

export function draftActions(rule: HookRule, lists: ActionList[]) {
  return (rule.actionListId ? lists.find(list => list.id === rule.actionListId)?.actions : rule.actions) ?? [];
}

export function withHookTiming(rule: HookRule, event: HookEvent): HookRule {
  return {
    ...rule,
    event,
    providers: hasProviderScope(event) ? rule.providers : ["*"],
    workspaceIds: hasWorkspaceScope(event) ? rule.workspaceIds : undefined,
  };
}

export function missingThreshold(group: Predicate[], required: Predicate) {
  return !group.some(t => t.field === required.field && t.op === required.op && Number(t.value) > 0);
}

export type HookDraftIdScope = {
  rules?: readonly { id: string }[];
  hookRules?: readonly { id: string }[];
  reservedRuleIds?: readonly string[];
  currentHookIndex?: number;
};

export function hookDraftIssues(rule: HookRule, lists: ActionList[], idScope?: HookDraftIdScope) {
  const idIssue = idScope
    ? ruleIdCollisionError(rule.id, {
        rules: idScope.rules,
        hookRules: idScope.hookRules,
        reservedRuleIds: idScope.reservedRuleIds,
        excludeHookIndex: idScope.currentHookIndex,
      })
    : undefined;
  const conditions = (rule.tests ?? []).flatMap((group, i) => group.flatMap((test, j) => {
    const issue = conditionIssue(rule.event, test) ?? conditionValueIssue(test, "strict", rule.event);
    return issue ? [`条件组 ${i + 1} 第 ${j + 1} 项：${issue}`] : [];
  }));
  const actions = draftActions(rule, lists);
  const scopeIssue = !rule.workspaceIds?.length && actions.some(action => needsWorkspace(rule.event, action))
    ? "请指定适用工作区" : undefined;
  const steps = actions.flatMap((action, i) => {
    const issue = stepIssue(rule.event, action);
    return issue ? [`步骤 ${i + 1}：${issue}`] : [];
  });
  const form: string[] = [];
  if (!rule.providers.length) form.push("请填写会话引擎范围（填写 * 表示全部）。");
  const groups = rule.tests ?? [];
  const threshold = defaultTests(rule.event)[0]?.[0];
  if (threshold) {
    if (!groups.length) form.push(`此时机需要 ${threshold.field} 阈值条件。`);
    groups.forEach((group, i) => {
      if (missingThreshold(group, threshold)) form.push(`条件组 ${i + 1} 需要正数阈值 ${threshold.field}。`);
    });
  }
  if (!actions.length) form.push(rule.actionListId ? `找不到可用的共享动作链 ${rule.actionListId}。` : "请添加动作。");
  else if (!steps.length) {
    const order = chainIssue(rule.event, actions);
    if (order) form.push(order);
  }
  return {
    all: [...(idIssue ? [idIssue] : []), ...(scopeIssue ? [scopeIssue] : []), ...conditions, ...steps, ...form],
    form,
    idIssue,
  };
}

// The failed-turn form has its own condition language. Keep anything it cannot
// represent visible in the target draft until the user removes that item.
export function eventFromRecovery(rule: RecoveryRule, event: HookEvent) {
  return { id: rule.id, displayName: rule.displayName, description: rule.description, definitionVersion: rule.definitionVersion, enabled: rule.enabled, event, workspaceIds: rule.workspaceIds, providers: rule.conditions ? ["*"] : rule.providers,
    tests: initialConditions(rule).map(group => group.map(test => canonicalPredicate(
      test.op === "is_null" || test.op === "not_null" ? { ...test, value: null } : test))), actions: rule.actions, actionListId: rule.actionListId } satisfies HookRule;
}

function recoveryAction(action: HookAction): action is RecoveryAction {
  return (eventActions.failed as readonly string[]).includes(canonicalType(action));
}

export function recoveryDraftActions(rule: RecoveryRule, lists: ActionList[]) {
  return rule.actionListId ? (lists.find(list => list.id === rule.actionListId)?.actions.filter(recoveryAction) ?? []) : rule.actions;
}

function failureScope(rule: HookRule, groups: RuleCondition[][]) {
  const { id, displayName, description, definitionVersion, enabled, workspaceIds, providers } = rule;
  // Conditional failure rules ignore the legacy providers array. Include the
  // scope in every OR group; an empty selection must stay visibly invalid.
  const scope: RuleCondition[] = providers.includes("*") ? [] : [providers.length > 1
    ? { field: "provider", op: "in", value: providers }
    : { field: "provider", op: "equal", value: providers[0] ?? "" }];
  const conditions = groups.map(group => [...scope, ...group]).filter(group => group.length);
  return { id, displayName, description, definitionVersion, enabled, workspaceIds, providers: ["*"], conditions };
}

export function blankRecoveryFromEvent(rule: HookRule, blank: RecoveryRule): RecoveryRule {
  // Do not carry event-specific default tests/actions or a previous provider
  // conversion into a fresh failure form.
  return { ...blank, ...failureScope(rule, [[{ field: "error.code", op: "equal", value: "" }]]) };
}

export function recoveryFromEvent(rule: HookRule, lists: ActionList[]) {
  const blocked: string[] = [];
  const predicates = rule.tests?.length ? rule.tests : [[]];
  const groups = predicates.map((group, i) => group.flatMap((test, j): RuleCondition[] => {
    const parsed = conditionSchema.safeParse(test);
    if (parsed.success) return [parsed.data];
    blocked.push(`条件组 ${i + 1} 第 ${j + 1} 项 · ${test.field} ${test.op} ${JSON.stringify(test.value)}：失败恢复条件不支持此写法。`);
    return [];
  }));
  const list = lists.find(item => item.id === rule.actionListId);
  const source = draftActions(rule, lists);
  const actions = source.filter((action, i): action is RecoveryAction => {
    if (recoveryAction(action)) return true;
    blocked.push(`步骤 ${i + 1} · ${action.type}：失败恢复规则不支持此动作。参数保留在原时机草稿中。`);
    return false;
  });
  if (rule.actionListId && (!list || actions.length !== source.length)) {
    const chain = list ? `${list.id} · 修订 ${list.revision}` : rule.actionListId;
    blocked.push(`共享动作链 ${chain} 无法原样用于失败恢复。移除此引用后，适用步骤将独立保存在当前规则中。`);
  }
  const retainList = !!list && actions.length === source.length;
  return { rule: { ...failureScope(rule, groups), trigger: { errorCodes: [], messageContains: [] }, actionListId: retainList ? list.id : undefined,
    actions: retainList ? [] : actions } satisfies RecoveryRule, blocked };
}
