import { z } from "zod";
import { configId as id, isFeedback, stepIdSchema, validateStepIds, recoveryActionSchemaFor, errorCodes, recoveryRuleSchema, type RecoveryRule, type RuleSample } from "./rules";

import { isStartup, eventActions, fieldKeys, fields as fieldCatalog, hookEvents, operators, isPresence, permissionBinding, readField, predicate, testPredicate, thresholdField, type Facts, type HookEvent, type ActionKind } from "./event-catalog";

export const targetSchema = z.object({ id, kind: z.enum(["webhook", "mcp"]), url: z.url({ protocol: /^https?$/ }) });
export type Target = z.infer<typeof targetSchema>;
export function hookActionSchemaFor(mode: "rule" | "template") {
  const textOptions = { text: z.string().trim().min(mode === "rule" ? 1 : 0).max(4000), substitute: z.boolean().optional() };
  const target = mode === "rule" ? id : id.or(z.literal(""));
  const envKey = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
  return z.union([recoveryActionSchemaFor(mode),
    z.object({ stepId: stepIdSchema, type: z.literal("instruction"), ...textOptions }),
    z.object({ stepId: stepIdSchema, type: z.literal("env"), key: mode === "rule" ? envKey : envKey.or(z.literal("")), value: z.string().max(4000) }),
    z.object({ stepId: stepIdSchema, type: z.literal("mcp"), target }),
    z.object({ stepId: stepIdSchema, type: z.literal("tool"), name: z.literal("session_context") }),
    z.object({ stepId: stepIdSchema, type: z.literal("permission"), decision: z.enum(["allow", "deny", "option"]), option: z.string().max(256).optional(), reason: z.string().max(1000).optional() }),
  ]);
}
export const hookActionSchema = hookActionSchemaFor("rule");
export type HookAction = z.infer<typeof hookActionSchema>;
export const actionListSchema = z.object({
  id, name: z.string().trim().min(1).max(128), revision: z.number().int().positive(),
  actions: z.array(hookActionSchema).min(1).max(8),
}).superRefine((list, ctx) => validateStepIds(list.actions, ctx));
export const hookRuleSchema = z.object({
  id, enabled: z.boolean().default(false), event: z.enum(hookEvents), tests: z.array(z.array(predicate).min(1).max(16)).max(32).optional(),
  providers: z.array(z.string().min(1)).min(1),
  workspaceIds: z.array(z.string().min(1)).min(1).optional(),
  actions: z.array(hookActionSchema).max(8).default([]), actionListId: id.optional(),
});
export type HookRule = z.infer<typeof hookRuleSchema>;
export type ActionList = z.infer<typeof actionListSchema>;
export type HookConfig = { rules: RecoveryRule[]; hookRules: HookRule[]; actionLists: ActionList[]; targets?: Target[] };
export type EventFields = Facts;
export function eventFields(agent: { id?: string; agentId?: string; provider: string; title?: string | null; workspaceId?: string | null }): EventFields {
  return { "agent.id": agent.id ?? agent.agentId, provider: agent.provider, "agent.title": agent.title, "workspace.id": agent.workspaceId };
}
export function failureFields(sample: RuleSample): EventFields {
  return { ...eventFields(sample),
    "error.code": sample.error.code ?? [...errorCodes(sample.error)][0], "error.message": sample.error.message };
}

function textOf(action: HookAction) {
  if ("text" in action) return action.text;
  if ("prompt" in action) return action.prompt;
  return "";
}

function unsupportedField(action: HookAction, event: HookEvent | "failed") {
  if (!("substitute" in action && action.substitute)) return;
  const allowed = fieldKeys(event);
  for (const match of textOf(action).matchAll(/\{\{([^{}]*)\}\}/g)) {
    if (!allowed.includes(match[1])) return match[1];
  }
}

export function supportsAction(event: HookEvent | "failed", action: HookAction) {
  const allowed: readonly string[] = eventActions[event];
  return allowed.includes(action.type === "compact" ? "command" : action.type) && unsupportedField(action, event) === undefined;
}

export function renderActions<T extends HookAction>(actions: T[], fields: EventFields, event: HookEvent | "failed" = "failed"): T[] {
  return actions.map((action, index) => {
    if (!("substitute" in action && action.substitute)) return action;
    const result = textOf(action).replace(/\{\{([^{}]*)\}\}/g, (_, field: string) => {
      const result = readField(event, field, fields);
      if (result.status === "invalid" || result.status === "unavailable") {
        throw new Error(`步骤 ${index + 1} 字段 ${field} ${result.status === "invalid" ? "值无效" : "不可用"}`);
      }
      if (result.status !== "value" || result.value === null) throw new Error(`步骤 ${index + 1} 缺少字段 ${field}`);
      return String(result.value);
    });
    const rendered = "prompt" in action ? { ...action, prompt: result } : { ...action, text: result };
    const checked = hookActionSchema.safeParse(rendered);
    if (!checked.success) throw new Error(`步骤 ${index + 1} 替换后的文本无效`);
    return checked.data as T;
  });
}

export function boundList(rule: { actionListId?: string }, lists: ActionList[]) {
  if (!rule.actionListId) return;
  const list = lists.find(item => item.id === rule.actionListId);
  if (!list) throw new Error(`找不到共享动作链 ${rule.actionListId}`);
  return list;
}
export function resolveFailure(rule: RecoveryRule, lists: ActionList[]) {
  const list = boundList(rule, lists);
  if (!list) return rule;
  const { actionListId, ...inline } = rule;
  return recoveryRuleSchema.parse({ ...inline, actions: list.actions });
}
export function hookActions(rule: HookRule, lists: ActionList[]) {
  return boundList(rule, lists)?.actions ?? rule.actions;
}
export function hookSkipReason(rule: HookRule, event: HookRule["event"], provider: string, workspace?: string | null, facts: Facts = {}, lists: ActionList[] = []) {
  if (!rule.enabled) return "已停用";
  if (rule.event !== event) return "事件不匹配";
  if (!rule.providers.includes("*") && !rule.providers.includes(provider)) return "Provider 不匹配";
  if (rule.workspaceIds && !rule.workspaceIds.includes(workspace ?? "")) return "工作区不匹配";
  const values = { ...facts, provider, "workspace.id": workspace };
  if (event === "permission" && hookActions(rule, lists)[0]?.type === "permission" &&
      !testPredicate(permissionBinding.condition, values, event)) return permissionBinding.description;
  if (rule.tests?.length && !rule.tests.some(group => group.every(test => testPredicate(test, values, event)))) return "条件未命中";
}
export function hookMatches(rule: HookRule, event: HookRule["event"], provider: string, workspace?: string | null, facts: Facts = {}, lists: ActionList[] = []) {
  return !hookSkipReason(rule, event, provider, workspace, facts, lists);
}

export function validateBindings(config: HookConfig, ctx: z.RefinementCtx) {
  if (new Set(config.targets?.map(t => t.id)).size !== (config.targets?.length ?? 0)) ctx.addIssue({ code: "custom", path: ["targets"], message: "目标 ID 重复" });
  const ids = new Set<string>();
  const listIds = new Set<string>();
  config.actionLists.forEach((list, i) => {
    if (listIds.has(list.id)) ctx.addIssue({ code: "custom", path: ["actionLists", i], message: "动作链 ID 重复" });
    listIds.add(list.id);
  });
  for (const collection of ["rules", "hookRules"] as const) {
    config[collection].forEach((rule, index) => {
      try {
        if (ids.has(rule.id)) throw new Error("规则 ID 重复");
        ids.add(rule.id);
        const event = "event" in rule ? rule.event : "failed";
        if (rule.actionListId && rule.actions.length) throw new Error("引用共享链时请移除内联动作");
        const actions = "event" in rule ? hookActions(rule, config.actionLists) : resolveFailure(rule, config.actionLists).actions;
        validateStepIds(actions, ctx);
        if (!actions.length) throw new Error("至少需要一个动作");
        if (event !== "failed" && actions.length > 1 && !isStartup(event) && !actions.every(isFeedback))
          throw new Error("只有启动配置或纯备注、通知支持组合执行");
        const startupKeys = new Set<string>();
        for (const action of actions) {
          const key = action.type === "env" ? "env." + action.key : action.type === "mcp" ? "mcp." + action.target : undefined;
          if (key && startupKeys.has(key)) throw new Error("启动配置键重复：" + key);
          if (key) startupKeys.add(key);
        }
        if ("event" in rule) {
          const threshold = thresholdField(rule.event);
          if (threshold && !rule.tests?.length) throw new Error("请设置事件阈值");
          for (const [groupIndex, group] of (rule.tests ?? []).entries()) {
            if (threshold && !group.some(t => t.field === threshold && t.op === "gte" && Number(t.value) > 0)) throw new Error("每组需设置正数阈值（大于等于）");
            for (const [index, t] of group.entries()) {
              const where = `条件组 ${groupIndex + 1} 第 ${index + 1} 项`;
              const field = fieldCatalog[t.field];
              if (!fieldKeys(rule.event).includes(t.field) || !operators(t.field).includes(t.op)) throw new Error(`${where} 与事件或字段不兼容`);
              if (isPresence(t.op)) continue;
              if (!t.value) throw new Error(`${where} 需要匹配值`);
              if (field.numeric && (!Number.isFinite(Number(t.value)) || Number(t.value) < 0 ||
                (t.field === "context.percent" && Number(t.value) > 100))) throw new Error(`${where} 数值无效`);
              if (field.values && !field.values.includes(t.value)) throw new Error(`${where} 枚举值无效`);
            }
          }
        }
        for (const action of actions) {
          if (!(eventActions[event] as readonly string[]).includes(action.type === "compact" ? "command" : action.type)) throw new Error("此事件不支持所选动作");
          if ((isStartup(event) || (event === "completed" && !isFeedback(action))) && !rule.workspaceIds?.length) throw new Error("请指定适用工作区");
          if ((action.type === "notify" || action.type === "mcp") && !config.targets?.some(t => t.id === action.target && t.kind === (action.type === "notify" ? "webhook" : "mcp"))) throw new Error("请选择已登记的目标");
          if (action.type === "permission" && action.decision === "option" && !action.option?.trim()) throw new Error("请填写请求选项 ID");
          const field = unsupportedField(action, event);
          if (field !== undefined) throw new Error(`此事件不支持字段 ${field}`);
        }
      } catch (error) {
        ctx.addIssue({ code: "custom", path: [collection, index], message: `${rule.id} · ${(error as Error).message}` });
      }
    });
  }
}

const permissionResult = z.object({ behavior: z.enum(["allow", "deny"]), selectedActionId: z.string().optional() });
export const permissionEvidence = z.object({
  requestId: z.string(), decision: z.enum(["allow", "deny", "option"]).optional(), option: z.string().optional(),
  submission: z.enum(["not_sent", "unknown", "accepted"]), attempted: permissionResult.optional(), final: permissionResult.optional(),
});
export type PermissionResult = z.infer<typeof permissionResult>;
export const executionStepSchema = z.object({ stepId: stepIdSchema, type: z.string(), state: z.string(), deliveryId: z.string().optional(), submission: z.enum(["unknown", "accepted"]).optional() });
export const executionSchema = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2)]).optional(),
  id: z.string(), ruleId: z.string(), event: z.enum(["failed", ...hookEvents]),
  source: z.enum(["user", "automatic", "unknown", "creation", "event"]), turnId: z.string().nullable(),
  configHash: z.string(), actionListId: z.string().optional(), revision: z.number().optional(),
  permission: permissionEvidence.optional(),
  state: z.enum(["skipped", "pending", "confirmed", "failed", "canceled", "settled"]), reason: z.string(),
  updatedAt: z.number(), startedAt: z.number(), deliveryId: z.string().optional(),
  steps: z.array(executionStepSchema),
});
export type Execution = z.infer<typeof executionSchema>;

export function newHookAction(type: ActionKind, targets: Target[] = []): HookAction {
  switch (type) {
    case "note": return { type, text: "事件已触发。" };
    case "instruction": return { type, text: "请先阅读本工作区说明。" };
    case "notify": return { type, text: "需要关注会话。", target: targets.find(t => t.kind === "webhook")?.id ?? "" };
    case "env": return { type, key: "", value: "" };
    case "tool": return { type, name: "session_context" };
    case "mcp": return { type, target: targets.find(t => t.kind === "mcp")?.id ?? "" };
    case "permission": return { type, decision: "deny" };
    case "command": return { type, command: "compact" };
    case "prompt": return { type, prompt: "" };
    case "continue": return { type, prompt: "请依据本轮结果，接续尚未完成的任务。" };
  }
}
