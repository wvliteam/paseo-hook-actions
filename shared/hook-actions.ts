import { shortcutIdSchema } from "./shortcut-id";
import { completionSchema, contractSnapshotSchema } from "./execution-contract";
import { definitionVersion } from "./catalog-version";
import { z } from "zod";
import { authoredParameterIssue, parameterBindings, parameterType, resolveValueSpec, templateSpec, templateText, valueSpecIssue } from "./value-spec";
import { metadataFieldIssue, renderMetadataPatch } from "./metadata";
import { canonicalType, chainIssue, needsWorkspace } from "./action-bindings";
import { configId as id, ruleDetails, ruleScopeSkipReason, stepIdSchema, validateStepIds, recoveryActionSchemaFor, recoveryRuleSchema, type RecoveryRule, type RuleSample } from "./rules";

import { eventActions, agentFieldKeys, fieldForKey, fieldDefinition, projectFields, hookEvents, conditionValueIssue, permissionBinding, storedPredicate, canonicalPredicate, testPredicate, thresholdField, readField, requestFieldKeys, isWorkspaceEvent, hasProviderScope, hasWorkspaceScope, eventSpecificKeys, workspaceSourceKinds, type Facts, type HookEvent, type LaunchEvent, type WorkspaceEvent, type ActionKind } from "./event-catalog";
import { toolFailureActionFacts } from "./event-projection";
import { RegexBudgetExceeded, RegexWorkBudget, REGEX_BUDGET_REASON, firstRuleWithRegexBudget } from "./safe-regex";
import { CUSTOM_METADATA_PREFIX } from "./plugin-id";
import { builtinToolNames } from "./builtin-tools";
import { targetSchema } from "./targets";
export { targetSchema } from "./targets";

export type Target = z.infer<typeof targetSchema>;
export const creationConfigKeys = ["model", "modeId", "thinkingOptionId"] as const;
export const worktreeConfigKeys = ["branch", "slug", "path"] as const;
export const MAX_DENY_REASON_LENGTH = 400;
const missingConfigValue = "请填写会话配置值";
const denyReasonLengthIssue = `拒绝理由最多 ${MAX_DENY_REASON_LENGTH} 个字符`;
const allowReasonIssue = "只有拒绝消息时可以填写理由";

function relativeWorktreePath(path: string) {
  if (!path.trim() || path.includes("\0")) return false;
  if (/^(?:[/\\]|[a-z]:)/i.test(path)) return false;
  return !path.split(/[/\\]/).includes("..");
}

function absoluteExecutable(path: string) {
  if (path.includes("\0")) return false;
  return path.startsWith("/") || /^[a-z]:[/\\]/i.test(path) || /^\\\\[^\\]+\\[^\\]+/.test(path);
}

export function hookActionSchemaFor(mode: "rule" | "template") {
  const textOptions = { params: parameterBindings, text: z.string().trim().max(4000).default(""), substitute: z.boolean().optional() };
  const workspaceTextOptions = { params: parameterBindings, text: z.string().trim().max(4000).default("") };
  const staticActionOptions = { shortcutId: shortcutIdSchema.optional(), stepId: stepIdSchema, params: z.never().optional() };
  const target = mode === "rule" ? id : id.or(z.literal(""));
  const envKey = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
  return z.union([recoveryActionSchemaFor(mode),
    z.object({ shortcutId: shortcutIdSchema.optional(), stepId: stepIdSchema, type: z.literal("instruction"), ...textOptions }),
    z.object({ shortcutId: shortcutIdSchema.optional(), stepId: stepIdSchema, params: parameterBindings, type: z.literal("env"), key: mode === "rule" ? envKey : envKey.or(z.literal("")), value: z.string().max(4000).default("") }),
    z.object({ shortcutId: shortcutIdSchema.optional(), stepId: stepIdSchema, params: z.never().optional(), type: z.literal("mcp"), target }),
    z.object({ shortcutId: shortcutIdSchema.optional(), stepId: stepIdSchema, params: z.never().optional(), type: z.literal("tool"), name: z.enum(builtinToolNames) }),
    z.object({ shortcutId: shortcutIdSchema.optional(), stepId: stepIdSchema, params: parameterBindings, type: z.literal("permission"), decision: z.enum(["allow", "deny", "option"]), option: z.string().max(256).optional(), reason: z.string().max(1000).optional(), optionDenyReason: z.string().max(1000).optional() }),
    z.object({
      shortcutId: shortcutIdSchema.optional(), stepId: stepIdSchema, params: z.never().optional(),
      type: z.literal("config"), key: z.enum(creationConfigKeys), value: z.string().trim().min(1, missingConfigValue),
    }),
    z.object({
      shortcutId: shortcutIdSchema.optional(), stepId: stepIdSchema, params: z.never().optional(),
      type: z.literal("message"), decision: z.enum(["allow", "deny"]),
      reason: z.string().max(MAX_DENY_REASON_LENGTH, denyReasonLengthIssue).optional(),
    }),
    z.object({ shortcutId: shortcutIdSchema.optional(), stepId: stepIdSchema, type: z.literal("workspaceTitle"), ...workspaceTextOptions }),
    z.object({ shortcutId: shortcutIdSchema.optional(), stepId: stepIdSchema, type: z.literal("workspaceWarning"), ...workspaceTextOptions }),
    z.object({
      shortcutId: shortcutIdSchema.optional(), stepId: stepIdSchema, params: parameterBindings,
      type: z.literal("worktreeSet"), key: z.enum(worktreeConfigKeys), value: z.string().max(4000).default(""),
    }),
    z.strictObject({
      ...staticActionOptions, type: z.literal("deny"),
      text: z.string().trim(),
    }),
    z.strictObject({
      ...staticActionOptions, type: z.literal("requirePath"),
      path: z.string(),
    }),
    z.strictObject({
      ...staticActionOptions, type: z.literal("wrap"),
      executable: z.string(), args: z.array(z.string()),
    }),
  ]).superRefine((action, ctx) => {
    const issue = authoredParameterIssue(action, mode) ?? staticLaunchActionIssue(action);
    if (issue) ctx.addIssue({ code: "custom", message: issue });
    if (action.type === "message" && action.decision === "allow" && action.reason !== undefined) {
      ctx.addIssue({ code: "custom", path: ["reason"], message: allowReasonIssue });
    }
  });
}
export const hookActionSchema = hookActionSchemaFor("rule");
export type HookAction = z.infer<typeof hookActionSchema>;

function staticLaunchActionIssue(action: HookAction): string | undefined {
  if (action.type === "deny") {
    const text = action.text.trim();
    if (!text) return "请填写拒绝理由";
    if (text.length > MAX_DENY_REASON_LENGTH) return denyReasonLengthIssue;
  }
  if (action.type === "requirePath" && !relativeWorktreePath(action.path)) return "请输入 Worktree 内不含 .. 的相对路径";
  if (action.type === "wrap") {
    if (!absoluteExecutable(action.executable)) return "请输入包装程序的绝对路径";
    if (action.args.some(arg => arg.includes("\0"))) return "包装程序参数不能包含空字符";
  }
}
export const actionListSchema = z.object({
  definitionVersion,
  id, name: z.string().trim().min(1).max(128), revision: z.number().int().positive(),
  actions: z.array(hookActionSchema).min(1).max(8),
}).superRefine((list, ctx) => validateStepIds(list.actions, ctx));

function eventScopeIssue(rule: { event: HookEvent; providers: readonly string[]; workspaceIds?: readonly string[] }) {
  if (!hasProviderScope(rule.event) && (rule.providers.length !== 1 || rule.providers[0] !== "*")) {
    const message = isWorkspaceEvent(rule.event) ? "工作区事件不支持按 Provider 筛选" : "此事件不支持按 Provider 筛选";
    return { field: "providers", message };
  }
  if (!hasWorkspaceScope(rule.event) && rule.workspaceIds !== undefined) {
    const message = rule.event === "workspaceCreating" ? "工作区创建前不支持按工作区筛选" : "此事件不支持按工作区筛选";
    return { field: "workspaceIds", message };
  }
}

export const hookRuleSchema = z.object({
  ...ruleDetails,
  definitionVersion,
  id, enabled: z.boolean().default(false), event: z.enum(hookEvents), tests: z.array(z.array(storedPredicate).min(1).max(16)).max(32).optional(),
  providers: z.array(z.string().min(1)).min(1),
  workspaceIds: z.array(z.string().min(1)).min(1).optional(),
  actions: z.array(hookActionSchema).max(8).default([]), actionListId: id.optional(),
}).transform((rule, ctx) => {
  const scope = eventScopeIssue(rule);
  if (scope) ctx.addIssue({ code: "custom", path: [scope.field], message: scope.message });
  if (!rule.tests) return rule;
  const tests = rule.tests.map((group, i) => group.map((test, j) => {
    const normalized = canonicalPredicate(test);
    if (rule.definitionVersion !== undefined && normalized.value !== test.value) {
      ctx.addIssue({ code: "custom", path: ["tests", i, j, "value"], message: "比较值必须使用字段对应的数值或布尔类型" });
    }
    return normalized;
  }));
  return { ...rule, tests };
});
export type HookRule = z.infer<typeof hookRuleSchema>;
export type ActionList = z.infer<typeof actionListSchema>;
export type HookConfig = { rules: RecoveryRule[]; hookRules: HookRule[]; actionLists: ActionList[]; targets?: Target[] };
export type EventFields = Facts;
type AgentFields = { id?: string; agentId?: string; provider: string; title?: string | null; workspaceId?: string | null;
  parentAgentId?: string | null; cwd?: string; background?: boolean; metadata?: Readonly<Record<string, unknown>> };
const customFieldTypes = ["string", "number", "boolean", "json"] as const;
function customMetadataFieldKeys(metadata: Readonly<Record<string, unknown>> | undefined) {
  const customKeys: string[] = [];
  if (!metadata || typeof metadata !== "object") return customKeys;
  for (const entryKey of Object.keys(metadata)) {
    if (!entryKey.startsWith(CUSTOM_METADATA_PREFIX)) continue;
    const name = entryKey.slice(CUSTOM_METADATA_PREFIX.length);
    for (const type of customFieldTypes) {
      const key = `metadata.custom.${type}.${name}`;
      if (fieldForKey(key)) customKeys.push(key);
    }
  }
  return customKeys;
}

export function eventFields(agent: AgentFields): EventFields {
  const facts = projectFields({ agent }, [...agentFieldKeys, ...customMetadataFieldKeys(agent.metadata)]);
  if (facts["agent.id"] === undefined && agent.agentId !== undefined) facts["agent.id"] = agent.agentId;
  return facts;
}

type WorkspaceFields = {
  id?: string; name?: string | null; cwd?: string; projectId?: string | null; archivedAt?: string | null; untrusted?: boolean;
  sourceKind?: typeof workspaceSourceKinds[number]; metadata?: Readonly<Record<string, unknown>>;
  hasRunningAgents?: boolean; hasPendingPermissions?: boolean; hasActiveRecovery?: boolean; hasUncertainRecovery?: boolean;
};

export function workspaceEventFields(event: WorkspaceEvent, payload: { workspace: WorkspaceFields }): EventFields {
  return projectFields(payload, [...eventSpecificKeys(event), ...customMetadataFieldKeys(payload.workspace.metadata)], event);
}

export function launchEventFields(event: LaunchEvent, payload: { request: object } | { worktree: object }): EventFields {
  return projectFields(payload, eventSpecificKeys(event), event);
}

function collectCustomFieldKeysFromSpec(spec: unknown, out: Set<string>) {
  if (!spec || typeof spec !== "object") return;
  const s = spec as { kind?: unknown; fieldId?: unknown; parts?: unknown };
  if (s.kind === "field" && typeof s.fieldId === "string" && s.fieldId.startsWith("metadata.custom.") && fieldForKey(s.fieldId)) {
    out.add(s.fieldId);
  } else if (s.kind === "template" && Array.isArray(s.parts)) {
    for (const part of s.parts) collectCustomFieldKeysFromSpec(part, out);
  }
}

export function customFieldKeysFromActions(actions: readonly HookAction[]): string[] {
  const out = new Set<string>();
  for (const action of actions) {
    if ("params" in action && action.params) {
      for (const spec of Object.values(action.params)) collectCustomFieldKeysFromSpec(spec, out);
    }
    if (action.type === "metadata.set" && action.patch) {
      for (const spec of Object.values(action.patch)) collectCustomFieldKeysFromSpec(spec, out);
    }
    if ("substitute" in action && action.substitute) {
      collectCustomFieldKeysFromSpec(templateSpec(textOf(action)), out);
    }
  }
  return [...out];
}

export function customFieldKeysFromConfig(config: Pick<HookConfig, "rules" | "hookRules" | "actionLists">): string[] {
  const out = new Set<string>();
  const addPredicateField = (field: string) => {
    if (field.startsWith("metadata.custom.") && fieldForKey(field)) out.add(field);
  };
  for (const rule of config.rules) {
    for (const group of rule.conditions ?? []) for (const cond of group) addPredicateField(cond.field);
    for (const key of customFieldKeysFromActions(rule.actions)) out.add(key);
  }
  for (const rule of config.hookRules) {
    for (const group of rule.tests ?? []) for (const test of group) addPredicateField(test.field);
    for (const key of customFieldKeysFromActions(rule.actions)) out.add(key);
  }
  for (const list of config.actionLists) {
    for (const key of customFieldKeysFromActions(list.actions)) out.add(key);
  }
  return [...out];
}
export function failureFields(sample: RuleSample & AgentFields & { turnId?: string | null }): EventFields {
  const turn = projectFields({ turnId: sample.turnId, outcome: { kind: "failed", error: sample.error } },
    ["turn.id", "outcome.kind", "outcome.error.code", "error.code", "error.message"]);
  return { ...eventFields(sample), ...turn };
}

function textOf(action: HookAction) {
  if ("text" in action) return action.text;
  if ("prompt" in action) return action.prompt;
  return "";
}

export function actionParameterIssue(action: HookAction, event: HookEvent | "failed"): string | undefined {
  if (action.type === "config" && !action.value.trim()) return missingConfigValue;
  if (action.type === "message" && action.decision === "allow" && action.reason !== undefined) return allowReasonIssue;
  if (action.type === "metadata.set") return metadataFieldIssue(action.patch, event);
  const launchIssue = action.type === "worktreeSet" ? authoredParameterIssue(action, "rule") : staticLaunchActionIssue(action);
  if (launchIssue) return launchIssue;
  for (const [key, spec] of Object.entries(action.params ?? {})) {
    const type = parameterType(action.type, key);
    if (!type) return "不支持绑定参数 " + key;
    const issue = valueSpecIssue(spec, event, type);
    if (issue) return key + " · " + issue;
  }
  if ("substitute" in action && action.substitute) return valueSpecIssue(templateSpec(textOf(action)), event, "string");
}

// Validate old permission rows when editing or executing them so the rest of the catalog remains readable.
export function denyReasonIssue(action: HookAction): string | undefined {
  if ((action.type !== "message" && action.type !== "permission") || action.decision !== "deny") return;
  const binding = action.params?.reason;
  let reason = action.reason;
  if (binding?.kind === "field") return;
  if (binding?.kind === "template") {
    if (binding.parts.some(part => part.kind === "field")) return;
    reason = templateText(binding);
  }
  if (binding?.kind === "literal" && typeof binding.value === "string") reason = binding.value;
  if (reason !== undefined && reason.length > MAX_DENY_REASON_LENGTH) return denyReasonLengthIssue;
}

export function supportsAction(event: HookEvent | "failed", action: HookAction) {
  const allowed: readonly string[] = eventActions[event];
  return allowed.includes(canonicalType(action)) && !actionParameterIssue(action, event);
}

export function renderActions<T extends HookAction>(actions: T[], fields: EventFields, event: HookEvent | "failed" = "failed"): T[] {
  const actionFields = event === "toolFailed" ? toolFailureActionFacts(fields) : fields;
  return actions.map((action, index) => {
    try {
      if (action.type === "metadata.set") return { ...action, patch: renderMetadataPatch(action.patch, event, actionFields) };
      const { params, ...resolved } = action;
      if (params) {
        for (const [key, spec] of Object.entries(params)) {
          const expected = parameterType(action.type, key);
          if (!expected) throw new Error("不支持绑定参数 " + key);
          (resolved as Record<string, unknown>)[key] = resolveValueSpec(spec, event, actionFields, expected);
        }
      }
      if ("substitute" in action && action.substitute) {
        const key = "prompt" in action ? "prompt" : "text";
        (resolved as Record<string, unknown>)[key] = resolveValueSpec(templateSpec(textOf(action)), event, actionFields, "string");
        delete (resolved as { substitute?: boolean }).substitute;
      }
      const checked = hookActionSchema.safeParse(resolved);
      if (!checked.success) throw new Error("解析后的参数或替换后的文本无效：" + checked.error.issues[0].message);
      if (checked.data.type === "permission") {
        const denyIssue = denyReasonIssue(checked.data);
        if (denyIssue) throw new Error(denyIssue);
      }
      return checked.data as T;
    } catch (error) {
      throw new Error(`步骤 ${index + 1} ${(error as Error).message}`);
    }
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
export function evaluateHookRule(rule: HookRule, event: HookRule["event"], provider: string | undefined, workspace?: string | null,
  facts: Facts = {}, lists: ActionList[] = [], budget = new RegexWorkBudget(),
): { matches: boolean; reason?: string; groupIndex?: number; budgetExhausted?: true } {
  const skip = (reason: string) => ({ matches: false, reason });
  if (!rule.enabled) return skip("已停用");
  if (rule.event !== event) return skip("事件不匹配");
  const invalidScope = eventScopeIssue(rule);
  if (invalidScope) return skip(invalidScope.message);
  let values = facts;
  const providerScope = hasProviderScope(event);
  if (providerScope) values = { ...facts, provider, "workspace.id": workspace };
  else if (hasWorkspaceScope(event) && workspace !== undefined) values = { ...facts, "workspace.id": workspace };
  let workspaceId = workspace;
  if (!providerScope && hasWorkspaceScope(event) && workspaceId === undefined) {
    const projectedId = facts["workspace.id"];
    if (typeof projectedId === "string") workspaceId = projectedId;
  }
  const scopeReason = ruleScopeSkipReason(rule, provider, workspaceId);
  if (scopeReason) return skip(scopeReason);
  if (event === "permission" && hookActions(rule, lists).some(a => a.type === "permission")) {
    if (!testPredicate(permissionBinding.condition, values, event)) return skip(permissionBinding.description);
    if (requestFieldKeys.some(key => readField(event, key, values).status === "invalid")) return skip("请求字段无效或超限，自动权限应答已跳过");
  }
  if (!rule.tests?.length) return { matches: true };
  try {
    const groupIndex = rule.tests.findIndex(group => group.every(test => testPredicate(test, values, event, budget)));
    return groupIndex >= 0 ? { matches: true, groupIndex } : skip("条件未命中");
  } catch (error) {
    if (!(error instanceof RegexBudgetExceeded)) throw error;
    return { ...skip(REGEX_BUDGET_REASON), budgetExhausted: true };
  }
}

export function selectHookRule(rules: readonly HookRule[], event: HookRule["event"], provider: string | undefined, workspace?: string | null,
  facts: Facts = {}, lists: ActionList[] = [], ruleId?: string, budget = new RegexWorkBudget(),
  observe?: (rule: HookRule, result: ReturnType<typeof evaluateHookRule>) => void,
) {
  return firstRuleWithRegexBudget(rules, rule => {
    if (ruleId && rule.id !== ruleId) return { matches: false };
    const result = evaluateHookRule(rule, event, provider, workspace, facts, lists, budget);
    if (rule.event === event) {
      try { observe?.(rule, result); } catch { /* Observation cannot affect rule selection. */ }
    }
    return result;
  });
}

export function hookSkipReason(rule: HookRule, event: HookRule["event"], provider: string | undefined, workspace?: string | null, facts: Facts = {}, lists: ActionList[] = []) {
  return evaluateHookRule(rule, event, provider, workspace, facts, lists).reason;
}
export function hookMatches(rule: HookRule, event: HookRule["event"], provider: string | undefined, workspace?: string | null, facts: Facts = {}, lists: ActionList[] = []) {
  return !hookSkipReason(rule, event, provider, workspace, facts, lists);
}

export function actionTargetKind(action: Extract<HookAction, { target: string }>): Target["kind"] {
  return action.type === "notify" ? "webhook" : "mcp";
}

export function findActionTarget(action: HookAction, targets: readonly Target[]) {
  if (!("target" in action)) return;
  const kind = actionTargetKind(action);
  return targets.find(target => target.id === action.target && target.kind === kind);
}

export function missingActionTargetId(action: HookAction, targets: readonly Target[]): string | undefined {
  if ("target" in action && !findActionTarget(action, targets)) return action.target;
}

export function actionChainIssue(event: HookEvent | "failed", actions: HookAction[], workspaces: string[] | undefined,
  targets: Target[], { resolved = false }: { resolved?: boolean } = {}): string | undefined {
  const issue = chainIssue(event, actions);
  if (issue) return issue;
  const startupKeys = new Set<string>();
  for (const action of actions) {
    let key: string | undefined;
    if (action.type === "env") key = "env." + action.key;
    if (action.type === "mcp") key = "mcp." + action.target;
    if (action.type === "tool") key = "tool." + action.name;
    if (action.type === "config") key = "config." + action.key;
    if (key && startupKeys.has(key)) return "启动配置键重复：" + key;
    if (key) startupKeys.add(key);
    if (needsWorkspace(event, action) && !workspaces?.length) return "请指定适用工作区";
    // Persisted named steps can outlive their old target. Check the live definition during resolution.
    if ((resolved || !action.shortcutId) && missingActionTargetId(action, targets) !== undefined) return "请选择已登记的目标";
    if (action.type === "permission" && action.decision === "option" && !action.option?.trim()) return "请填写请求选项 ID";
    const parameter = actionParameterIssue(action, event);
    if (parameter) return parameter;
  }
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
        const issue = actionChainIssue(event, actions, rule.workspaceIds, config.targets ?? []);
        if (issue) throw new Error(issue);
        if ("event" in rule) {
          const threshold = thresholdField(rule.event);
          if (threshold && !rule.tests?.length) throw new Error("请设置事件阈值");
          for (const [groupIndex, group] of (rule.tests ?? []).entries()) {
            if (threshold && !group.some(t => t.field === threshold && t.op === "gte" && Number(t.value) > 0)) throw new Error("每组需设置正数阈值（大于等于）");
            for (const [index, t] of group.entries()) {
              const where = `条件组 ${groupIndex + 1} 第 ${index + 1} 项`;
              if (!fieldDefinition(rule.event, t.field)) throw new Error(`${where} 与事件不兼容`);
              const issue = conditionValueIssue(t, "stored", event);
              if (issue) throw new Error(`${where} ${issue}`);
            }
          }
        }
      } catch (error) {
        const reason = (error as Error).message;
        ctx.addIssue({
          code: "custom", path: [collection, index], message: `${rule.id} · ${reason}`,
          params: { ruleId: rule.id, reason },
        });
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
export const executionStepSchema = z.object({
  stepId: stepIdSchema, type: z.string(), completion: completionSchema.optional(), state: z.string(), deliveryId: z.string().optional(),
  submission: z.enum(["unknown", "accepted"]).optional(),
  durationMs: z.number().int().nonnegative().optional(),
  failed: z.boolean().optional(),
  observation: z.object({ epoch: z.string().optional(), baselineSeq: z.number().optional(), inputSeq: z.number().optional(),
    turnId: z.string().optional(), outcome: z.enum(["completed", "failed", "canceled"]).optional() }).optional(),
});
const executionRecordSchema = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  contract: contractSnapshotSchema.optional(),
  cursor: z.object({ epoch: z.string(), baselineSeq: z.number(), observedTurnId: z.string().nullable().optional(), inputSeq: z.number().nullable().optional() }).optional(),
  id: z.string(), ruleId: z.string(), event: z.enum(["failed", ...hookEvents]),
  source: z.enum(["user", "automatic", "unknown", "creation", "event"]), turnId: z.string().nullable(),
  configHash: z.string(), actionListId: z.string().optional(), revision: z.number().optional(),
  permission: permissionEvidence.optional(),
  prompt: z.object({
    deadlineAt: z.number(), epoch: z.string().optional(), baselineSeq: z.number().optional(),
    observedTurnId: z.string().optional(), laterUserTurnId: z.string().optional(), laterUserEpoch: z.string().optional(),
    submittedAt: z.number().optional(),
    outcomes: z.array(z.object({ turnId: z.string(), kind: z.enum(["completed", "failed", "canceled"]), observedAt: z.number().optional() })).max(8).optional(),
  }).optional(),
  state: z.enum(["skipped", "pending", "uncertain", "confirmed", "failed", "canceled", "settled"]), reason: z.string(),
  updatedAt: z.number(), startedAt: z.number(), deliveryId: z.string().optional(),
  deliveryFinishedUnconfirmed: z.literal(true).optional(),
  steps: z.array(executionStepSchema),
});
export type Execution = z.infer<typeof executionRecordSchema>;

const ordinaryDeliveryEvents: readonly Execution["event"][] = [
  "completed", "created", "started", "canceled", "resolved", "toolFailed", "closed", "archived",
  "workspaceCreated", "workspaceArchived",
];
const legacyUnknownReasons = new Map([
  ["note", "备注写入结果待确认"], ["notify", "通知送达结果待确认"],
  ["metadata.set", "元数据提交结果待确认"],
]);

export function isOrdinaryDeliveryExecution(record: Execution): boolean {
  return ordinaryDeliveryEvents.includes(record.event) && !record.permission && !record.prompt &&
    record.steps.length > 0 && record.steps.every(step => legacyUnknownReasons.has(step.type) &&
      (!step.completion || step.completion === "acknowledged") && !step.observation) &&
    (!record.contract || (record.contract.actions.length === record.steps.length &&
      record.contract.actions.every((action, i) => action.action === record.steps[i].type && action.completion === "acknowledged")));
}

export function isFinishedUnknownDelivery(record: Execution): boolean {
  return record.state === "uncertain" && record.deliveryFinishedUnconfirmed === true &&
    isOrdinaryDeliveryExecution(record) && record.steps.some(step => step.submission === "unknown");
}

export const executionSchema = executionRecordSchema.transform((record): Execution => {
  // Older runners persisted the catch-path reason on the one unknown step
  // after aborting the chain, but unfortunately left the record pending.
  if (record.state !== "pending" || !isOrdinaryDeliveryExecution(record) ||
      (record.source !== "event" && record.source !== "user")) return record;
  const unknown = record.steps.filter(step => step.submission === "unknown");
  if (unknown.length !== 1 || record.reason !== unknown[0].state ||
      record.reason !== legacyUnknownReasons.get(unknown[0].type)) return record;
  return { ...record, state: "uncertain", deliveryFinishedUnconfirmed: true };
});

export function newHookAction(type: ActionKind, targets: Target[] = []): HookAction {
  switch (type) {
    case "metadata.set": return { type, patch: {} };
    case "note": return { type, text: "事件已触发。" };
    case "instruction": return { type, text: "请先阅读本工作区说明。" };
    case "notify": return { type, text: "需要关注会话。", target: targets.find(t => t.kind === "webhook")?.id ?? "" };
    case "env": return { type, key: "", value: "" };
    case "tool": return { type, name: "session_context" };
    case "mcp": return { type, target: targets.find(t => t.kind === "mcp")?.id ?? "" };
    case "permission": return { type, decision: "deny" };
    case "config": return { type, key: "model", value: "" };
    case "message": return { type, decision: "allow" };
    case "workspaceTitle": return { type, text: "新工作区" };
    case "workspaceWarning": return { type, text: "归档前请检查工作区内尚未完成的任务。" };
    case "worktreeSet": return { type, key: "branch", value: "" };
    case "deny": return { type, text: "" };
    case "requirePath": return { type, path: "" };
    case "wrap": return { type, executable: "", args: [] };
    case "command": return { type, command: "compact" };
    case "prompt": return { type, prompt: "" };
    case "continue": return { type, prompt: "请依据本轮结果，接续尚未完成的任务。" };
  }
}
