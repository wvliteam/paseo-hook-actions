import { DEFINITION_VERSION, definitionVersion, versionedCatalog } from "./catalog-version";
import { migrateLegacyParameters } from "./value-spec";
import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { hookEvents, type HookEvent } from "./event-catalog";
import { actionSchema, legacyActionOrderIssue } from "./rules";
import { shortcutIdFor, shortcutIdSchema } from "./shortcut-id";
export { shortcutIdFor, newShortcutId } from "./shortcut-id";
import {
  actionChainIssue, denyReasonIssue, findActionTarget, hookActionSchema, hookActionSchemaFor, missingActionTargetId, supportsAction,
  type HookAction, type HookConfig, type Target,
} from "./hook-actions";
import { targetConnectionIssue } from "./targets";
import { cloneJsonConfig } from "./clone-json-config";

type ExecutableConfig = Pick<HookConfig, "rules" | "hookRules" | "actionLists"> & { enabled: boolean };

export function executableRules(config: ExecutableConfig) {
  return config.enabled ? [...config.rules, ...config.hookRules].filter(rule => rule.enabled) : [];
}

/** Only dependencies consumed by enabled rules can make automatic execution unsafe. */
export function hasShortcutReference(config: ExecutableConfig): boolean {
  const lists = new Map(config.actionLists.map(list => [list.id, list]));
  return executableRules(config).some(rule =>
    (lists.get(rule.actionListId ?? "")?.actions ?? rule.actions).some(action => Boolean(action.shortcutId)));
}

export const templateTimings: ("failed" | HookEvent)[] = ["failed", ...hookEvents];

const templateSchema = z.object({
  definitionVersion, id: shortcutIdSchema.optional(),
  name: z.string().trim().min(1, "请填写动作名称").max(128),
  action: hookActionSchemaFor("template"),
}).superRefine(({ action, id }, ctx) => {
  if (action.shortcutId) ctx.addIssue({ code: "custom", path: ["action"], message: "命名动作只能基于内置动作创建" });
  if (id) {
    const parsed = hookActionSchema.safeParse(action);
    if (!parsed.success) ctx.addIssue({ code: "custom", path: ["action"], message: "命名动作参数不完整：" + parsed.error.issues[0].message });
  }
  if (!templateTimings.some(event => supportsAction(event, action))) {
    ctx.addIssue({ code: "custom", path: ["action"], message: "没有 Hook 同时支持此动作及所填事件字段" });
  }
});

export const templateLibrarySchema = z.object({ definitionVersion, templates: z.array(templateSchema).default([]) }).superRefine(({ templates }, ctx) => {
  const names = new Set<string>();
  const ids = new Set<string>();
  templates.forEach((entry, i) => {
    const { name } = entry;
    const id = shortcutIdFor(entry);
    if (ids.has(id)) ctx.addIssue({ code: "custom", path: ["templates", i, "id"], message: "动作 ID 重复" });
    ids.add(id);
    if (names.has(name)) ctx.addIssue({ code: "custom", path: ["templates", i, "name"], message: "动作名称已存在" });
    names.add(name);
  });
});
export type ActionTemplate = z.infer<typeof templateSchema>;
export const templateCatalog = versionedCatalog(templateLibrarySchema, [{ name: "templates", key: "name",
  identity: entry => typeof entry.id === "string" ? entry.id : typeof entry.name === "string" ? shortcutIdFor({ name: entry.name.trim() }) : undefined,
}]);
export const viewTemplates = (data: Record<string, unknown>) => templateCatalog.view(data, {});
export const actionTemplates = defineSettings({ id: "action-templates", scope: "host", version: 2, schema: templateCatalog.schema,
  migrate: values => migrateLegacyParameters(values) });

function shortcutDefinitionIssue(entry: ActionTemplate, targets: readonly Target[]): string | undefined {
  if (entry.definitionVersion !== undefined && entry.definitionVersion > DEFINITION_VERSION) return "动作目录版本不兼容";
  if (entry.action.shortcutId) return "命名动作不能引用其他命名动作";
  if (entry.action.type === "notify" && !entry.action.target) return "请选择已登记的通知目标";
  if (entry.action.type === "mcp" && !entry.action.target) return "请选择已登记的 MCP 服务";
  const checked = hookActionSchema.safeParse(entry.action);
  if (!checked.success) return "动作参数不完整：" + checked.error.issues[0].message;
  const action = checked.data;
  if (!templateTimings.some(event => supportsAction(event, action))) return "没有 Hook 支持此动作的参数";
  if (missingActionTargetId(action, targets) !== undefined) return "此动作引用的目标不存在";
}

function blockedActionTarget(actions: HookAction[], targets: readonly Target[]) {
  for (const action of actions) {
    const target = findActionTarget(action, targets);
    if (!target) continue;
    const reason = targetConnectionIssue(target);
    if (reason) return { shortcutId: action.shortcutId, targetId: target.id, reason };
  }
}

/** A partial legacy template stays readable. It can be linked only after it passes the executable contract. */
export function shortcutIssue(entry: ActionTemplate, targets: readonly Target[]) {
  return shortcutDefinitionIssue(entry, targets) ?? denyReasonIssue(entry.action) ?? blockedActionTarget([entry.action], targets)?.reason;
}

export function bindShortcut(entry: ActionTemplate, stepId?: string): HookAction {
  const { stepId: _oldStep, ...action } = cloneJsonConfig(entry.action);
  const binding = { shortcutId: shortcutIdFor(entry), ...(stepId !== undefined && { stepId }) };
  if (action.type === "compact") return { type: "command", command: "compact", ...binding };
  return { ...action, ...binding };
}

type BindingIssue =
  | { shortcutId: string; targetId?: never; reason: string }
  | { shortcutId?: string; targetId: string; reason: string };
export type ShortcutIssue = BindingIssue & { ruleId: string; actionListId?: string };

export function resolveShortcutSettings<T extends HookConfig>(config: T, entries: readonly ActionTemplate[]): { values: T; issues: ShortcutIssue[] } {
  const issues: ShortcutIssue[] = [];
  const definitions = new Map<string, ActionTemplate | null>();
  for (const entry of entries) {
    const id = shortcutIdFor(entry);
    definitions.set(id, definitions.has(id) ? null : entry);
  }
  const targets = config.targets ?? [];
  type ResolvedSteps = { actions: HookAction[]; error?: BindingIssue };
  function resolveSteps(original: HookAction[]): ResolvedSteps {
    const actions: HookAction[] = [];
    for (const step of original) {
      const { shortcutId } = step;
      let action = step;
      if (shortcutId) {
        const entry = definitions.get(shortcutId);
        if (!entry) {
          const reason = entry === null ? "动作 ID 重复" : "动作已删除或不可用";
          return { actions: [], error: { shortcutId, reason } };
        }
        const reason = shortcutDefinitionIssue(entry, targets);
        if (reason) return { actions: [], error: { shortcutId, reason } };
        action = bindShortcut(entry, step.stepId);
      }
      actions.push(action);
    }
    // Keep the resolved steps for compatibility checks even if a connection is blocked.
    return { actions, error: blockedActionTarget(actions, targets) };
  }

  const sharedSteps = new Map<string, ResolvedSteps>();
  const actionLists = config.actionLists.flatMap(list => {
    const result = resolveSteps(list.actions);
    sharedSteps.set(list.id, result);
    if (result.error) return [];
    return [{ ...list, actions: result.actions }];
  });
  function resolvedRule<R extends T["rules"][number] | T["hookRules"][number]>(rule: R): R[] {
    const { actionListId } = rule;
    const shared = actionListId ? sharedSteps.get(actionListId) : undefined;
    const { actions, error } = shared ?? resolveSteps(rule.actions);
    const shortcutId = actions.find(action => action.shortcutId)?.shortcutId;
    if (shortcutId) {
      const event = "event" in rule ? rule.event : "failed";
      let reason = actionChainIssue(event, actions, rule.workspaceIds, targets, { resolved: true });
      if (!reason && !("event" in rule) && !rule.conditions) reason = legacyActionOrderIssue(actions);
      if (reason) {
        issues.push({ ruleId: rule.id, shortcutId, actionListId, reason });
        return [];
      }
    }
    if (error) {
      issues.push({ ruleId: rule.id, actionListId, ...error });
      return [];
    }
    if (!shortcutId || shared) return [rule];
    if ("event" in rule) return [{ ...rule, actions }];
    const compatible = z.array(actionSchema).safeParse(actions);
    if (compatible.success) return [{ ...rule, actions: compatible.data }];
    issues.push({ ruleId: rule.id, shortcutId, reason: "动作与失败规则不兼容" });
    return [];
  }
  const rules = config.rules.flatMap(rule => resolvedRule(rule));
  const hookRules = config.hookRules.flatMap(rule => resolvedRule(rule));
  for (const [actionListId, { error }] of sharedSteps) {
    if (!error || issues.some(issue => issue.actionListId === actionListId)) continue;
    issues.push({ ruleId: "", actionListId, ...error });
  }
  return { values: { ...config, rules, hookRules, actionLists }, issues };
}
