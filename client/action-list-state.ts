import { resolveShortcutSettings, templateTimings, type ActionTemplate } from "../shared/action-templates";
import { cloneJsonConfig } from "../shared/clone-json-config";
import { actionChainIssue, actionListSchema, denyReasonIssue, type ActionList, type HookAction, type HookConfig, type HookRule, type Target } from "../shared/hook-actions";
import { actionSchema, legacyActionOrderIssue, newStepId, type RecoveryRule } from "../shared/rules";
import { uniqueRuleId } from "../shared/rule-presets";

export type ActionListRule = RecoveryRule | HookRule;
export type ActionListProtection = { reservedIds?: readonly string[]; referencedIds?: readonly string[] };
export const actionListCopy = {
  title: "共享动作链",
  description: "将多个有序步骤保存为动作链，供多条规则共同引用。更改动作链会同时影响引用它的规则；应用后仍需保存规则。",
  empty: "暂无共享动作链。新建后可在失败规则或其他事件规则中选择绑定。",
  create: "新建动作链",
  edit: "编辑动作链",
  delete: "删除动作链",
  apply: "应用动作链",
  cancel: "取消此次编辑",
  name: "动作链名称",
  id: "动作链标识",
  timing: "编辑步骤的适用时机",
  timingHint: "切换时机只调整步骤编辑器；动作链可供所有兼容时机的规则使用。",
  source: "执行步骤来源",
  inline: "当前规则独立配置",
  inlineHint: "选择独立配置会复制当前链的步骤，之后不再跟随共享链更新。直接修改下方步骤也会转为独立配置。",
  done: "完成动作链管理",
  missing: "共享动作链已不存在，请重新选择。",
  limit: "共享动作链数量已达上限（40 条）。",
  duplicate: "动作链标识已被使用，请换用其他标识。",
  reserved: "该动作链标识已被高版本保留配置占用，请换用其他标识。",
  protected: "此动作链被高版本保留规则引用，请升级插件后再修改或删除。",
  fixedId: "已保存动作链的标识不可修改；可新建另一条链后更换引用。",
  stale: "此动作链已在其他位置更新，请重新打开后再编辑。",
  unsupported: "当前步骤没有共同适用的事件，请调整步骤或顺序。",
  noChange: "尚无更改",
};

export function actionListReferences(config: Pick<HookConfig, "rules" | "hookRules">, id: string) {
  return [...config.rules, ...config.hookRules].filter(rule => rule.actionListId === id);
}

function resolvedList(list: ActionList, templates: ActionTemplate[], targets: Target[]) {
  const resolved = resolveShortcutSettings({ rules: [], hookRules: [], actionLists: [list], targets }, templates);
  return resolved.issues.length ? { error: resolved.issues.map(issue => issue.reason).join("\n") }
    : { values: resolved.values.actionLists[0] };
}

/** Checks one consumer without letting unrelated broken/disabled rules block a repair. */
export function actionListBindingIssue(rule: ActionListRule, list: ActionList, templates: ActionTemplate[], targets: Target[]): string | undefined {
  const resolved = resolvedList(list, templates, targets);
  if (!resolved.values) return resolved.error ?? actionListCopy.missing;
  const actions = resolved.values.actions;
  const event = "event" in rule ? rule.event : "failed";
  const issue = actionChainIssue(event, actions, rule.workspaceIds, targets, { resolved: true });
  if (issue) return issue;
  if (!("event" in rule)) {
    if (!actions.every(action => actionSchema.safeParse(action).success)) return actionListCopy.unsupported;
    if (!rule.conditions) return legacyActionOrderIssue(actions);
  }
}

export function bindRuleActionList<R extends ActionListRule>(rule: R, list: ActionList, templates: ActionTemplate[], targets: Target[]): { values?: R; error?: string } {
  const error = actionListBindingIssue(rule, list, templates, targets);
  return error ? { error } : { values: { ...rule, actions: [], actionListId: list.id } };
}

export function detachRuleActionList<R extends ActionListRule>(rule: R, lists: ActionList[]): { values?: R; error?: string } {
  if (!rule.actionListId) return { values: rule };
  const list = lists.find(item => item.id === rule.actionListId);
  if (!list) return { error: actionListCopy.missing };
  const actions = cloneJsonConfig(list.actions);
  if (!("event" in rule) && !actions.every(action => actionSchema.safeParse(action).success)) {
    return { error: actionListCopy.unsupported };
  }
  return { values: { ...rule, actions, actionListId: undefined } as R };
}

export function newActionList(lists: readonly ActionList[], reservedIds: readonly string[] = []): ActionList {
  return { id: uniqueRuleId("shared-actions", [...lists.map(list => list.id), ...reservedIds]), name: "", revision: 1,
    actions: [{ type: "note", text: "事件已触发。", stepId: newStepId() }] };
}

export function saveActionListDraft(config: HookConfig, templates: ActionTemplate[], draft: ActionList, originalId?: string, protection: ActionListProtection = {}): { values?: ActionList[]; error?: string } {
  const previous = originalId ? config.actionLists.find(list => list.id === originalId) : undefined;
  if (originalId && !previous) return { error: actionListCopy.missing };
  if (previous && draft.revision !== previous.revision) return { error: actionListCopy.stale };
  if (previous && draft.id !== previous.id) return { error: actionListCopy.fixedId };
  if (protection.reservedIds?.includes(draft.id)) return { error: actionListCopy.reserved };
  if (previous && protection.referencedIds?.includes(previous.id)) return { error: actionListCopy.protected };
  if (config.actionLists.some(list => list.id === draft.id && list.id !== originalId)) return { error: actionListCopy.duplicate };
  if (!previous && config.actionLists.length >= 40) return { error: actionListCopy.limit };
  const checked = actionListSchema.safeParse({ ...draft, revision: previous ? previous.revision + 1 : 1 });
  if (!checked.success) return { error: checked.error.issues.map(item => `${item.path.join(".")} · ${item.message}`).join("\n") };
  const next = checked.data;
  const resolved = resolvedList(next, templates, config.targets ?? []);
  if (!resolved.values) return { error: resolved.error ?? actionListCopy.missing };
  const { actions } = resolved.values;
  for (const action of actions) {
    const issue = denyReasonIssue(action);
    if (issue) return { error: issue };
  }
  const canUse = templateTimings.some(event =>
    !actionChainIssue(event, actions, ["editor-preview"], config.targets ?? [], { resolved: true }));
  if (!canUse) return { error: actionListCopy.unsupported };
  for (const rule of actionListReferences(config, originalId ?? next.id)) {
    const issue = actionListBindingIssue(rule, next, templates, config.targets ?? []);
    if (issue) return { error: `${rule.id} · ${issue}` };
  }
  return { values: previous ? config.actionLists.map(list => list.id === originalId ? next : list) : [...config.actionLists, next] };
}

export function deleteActionListDraft(config: HookConfig, id: string, protection: ActionListProtection = {}): { values?: ActionList[]; error?: string } {
  if (protection.reservedIds?.includes(id)) return { error: actionListCopy.reserved };
  if (protection.referencedIds?.includes(id)) return { error: actionListCopy.protected };
  const references = actionListReferences(config, id);
  if (references.length) return { error: "此动作链仍被规则引用：" + references.map(rule => rule.id).join("、") + "。请先更换引用并保存草稿。" };
  if (!config.actionLists.some(list => list.id === id)) return { error: actionListCopy.missing };
  return { values: config.actionLists.filter(list => list.id !== id) };
}

export function actionListEditingTiming(list: ActionList, templates: ActionTemplate[], targets: Target[]) {
  const actions: HookAction[] = resolvedList(list, templates, targets).values?.actions ?? list.actions;
  return templateTimings.find(event =>
    !actionChainIssue(event, actions, ["editor-preview"], targets, { resolved: true })) ?? "failed";
}
