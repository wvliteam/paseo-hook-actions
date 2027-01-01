import { shortcutIdSchema } from "./shortcut-id";
import { definitionVersion } from "./catalog-version";
import { z } from "zod";
import { errorCodes } from "./error";
export { errorCodes } from "./error";
import { metadataActionSchemaFor } from "./metadata";
import { chainIssue } from "./action-bindings";
import { canonicalPredicate, type Facts } from "./event-catalog";
import { authoredParameterIssue, parameterBindings } from "./value-spec";
import { RegexBudgetExceeded, RegexWorkBudget, REGEX_BUDGET_REASON, firstRuleWithRegexBudget } from "./safe-regex";
import { storedConditionGroups, conditionsExpression, matchConditions, type RuleCondition } from "./conditions";

export const DEFAULT_CONTINUATION_PROMPT =
  "会话轮次上限触发后已执行上下文压缩。请依据压缩摘要、现有工作区状态和最近的用户要求，接续尚未完成的任务。先核对当前进度和已有修改，避免重复已完成的操作；遵守已有约束与权限要求。若任务已经完成，直接报告结果。";

export const commandOptions = [{ value: "compact", label: "/compact · 压缩上下文" }] as const;

export const stepIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/).optional();
export function stepIdentity(action: { stepId?: string }, index: number) {
  return action.stepId ?? `step-${index + 1}`;
}
export function newStepId() {
  // Some native clients lack Web Crypto. Step IDs only need to be unique within a rule.
  return "step-" + (globalThis.crypto?.randomUUID?.() ?? (Date.now().toString(36) + "-" + Math.random().toString(36).slice(2)));
}
export function validateStepIds(actions: { stepId?: string }[], ctx: z.RefinementCtx) {
  if (new Set(actions.map(stepIdentity)).size !== actions.length) {
    ctx.addIssue({ code: "custom", path: ["actions"], message: "动作的步骤标识必须唯一" });
  }
}

export const configId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
export function isFeedback<T extends { type: string }>(action: T): action is Extract<T, { type: "note" | "notify" }> {
  return action.type === "note" || action.type === "notify";
}

export function isSessionUpdate<T extends { type: string }>(action: T): action is Extract<T, { type: "note" | "notify" | "metadata.set" }> {
  return isFeedback(action) || action.type === "metadata.set";
}

export function recoveryActionSchemaFor(mode: "rule" | "template") {
  const prompt = z.string().trim().max(4000).default("");
  const completion = z.enum(["accepted", "turn_finished"]).optional();
  return z.discriminatedUnion("type", [
    metadataActionSchemaFor(mode, stepIdSchema).extend({ shortcutId: shortcutIdSchema.optional() }),
    z.object({ shortcutId: shortcutIdSchema.optional(), stepId: stepIdSchema, params: parameterBindings, type: z.literal("note"), text: prompt, substitute: z.boolean().optional() }),
    z.object({ shortcutId: shortcutIdSchema.optional(), stepId: stepIdSchema, params: parameterBindings, type: z.literal("notify"), text: prompt, substitute: z.boolean().optional(),
      target: mode === "rule" ? configId : configId.or(z.literal("")), maxPerHour: z.number().int().positive().optional() }),
    z.object({ shortcutId: shortcutIdSchema.optional(), stepId: stepIdSchema, params: z.never().optional(), type: z.literal("compact") }),
    z.object({ shortcutId: shortcutIdSchema.optional(), stepId: stepIdSchema, params: z.never().optional(), type: z.literal("command"), command: z.literal(commandOptions[0].value) }),
    z.object({ shortcutId: shortcutIdSchema.optional(), stepId: stepIdSchema, params: parameterBindings, type: z.literal("prompt"), completion, substitute: z.boolean().optional(), prompt: prompt.refine(text => !text.startsWith("/"), "提示不能是斜杠命令") }),
    z.object({ shortcutId: shortcutIdSchema.optional(), stepId: stepIdSchema, params: parameterBindings, type: z.literal("continue"), completion, substitute: z.boolean().optional(), prompt: prompt.refine(text => !text.startsWith("/"), "续执行提示不能是斜杠命令") }),
  ]).superRefine((action, ctx) => {
    const issue = authoredParameterIssue(action, mode);
    if (issue) ctx.addIssue({ code: "custom", message: issue });
  });
}
export const actionSchema = recoveryActionSchemaFor("rule");
export type RecoveryAction = z.infer<typeof actionSchema>;

export const actionTypes = [
  { value: "command", label: "压缩上下文", parameters: ["command"], description: "发送 /compact，并等待压缩完成。" },
  { value: "prompt", label: "发送提示", parameters: ["prompt", "substitute?"], description: "向当前会话发送提示，支持固定文本、事件字段或文本模板。" },
  { value: "continue", label: "发送接续提示", parameters: ["prompt", "substitute?"], description: "预填可修改的接续提示，发送方式与“发送提示”相同。" },
] as const;
export type ActionType = typeof actionTypes[number]["value"];

export function newAction(type: ActionType): Extract<RecoveryAction, { type: ActionType }> {
  if (type === "command") return { type, command: commandOptions[0].value };
  return { type, prompt: type === "continue" ? DEFAULT_CONTINUATION_PROMPT : "" };
}

export function editableActions(actions: RecoveryAction[]): RecoveryAction[] {
  return actions.map((action, i) => ({ ...(action.type === "compact" ? { ...action, ...newAction("command") } : action), stepId: stepIdentity(action, i) }));
}

export function legacyActionOrderIssue(actions: readonly { type: string }[]) {
  if (actions.some(isSessionUpdate)) return;
  const compactCount = actions.filter(action => action.type === "compact").length;
  const continueIndex = actions.findIndex(action => action.type === "continue");
  if (compactCount > 1 || continueIndex !== actions.length - 1 || continueIndex < 0 ||
      actions.some((action, index) => action.type === "compact" && index > continueIndex)) {
    return "动作必须是可选的 compact，随后一个 continue";
  }
}

export const ruleDetails = {
  displayName: z.string().trim().max(80).optional(),
  description: z.string().trim().max(500).optional(),
};

export const recoveryRuleSchema = z.object({
  ...ruleDetails,
  definitionVersion,
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
  enabled: z.boolean().default(true),
  // Keep the provider values accepted by v1, including their exact spelling.
  providers: z.array(z.string().min(1)).min(1),
  workspaceIds: z.array(z.string().min(1)).min(1).optional(),
  conditions: storedConditionGroups.optional(),
  trigger: z.object({
    errorCodes: z.array(z.string().trim().min(1).max(128)).max(16).default([]),
    messageContains: z.array(z.string().trim().min(1).max(256)).max(16).default([]),
  }),
  actionListId: z.string().min(1).optional(),
  actions: z.array(actionSchema).max(8).default([]),
}).superRefine((rule, context) => {
  validateStepIds(rule.actions, context);
  const issue = rule.actions.length ? chainIssue("failed", rule.actions) : undefined;
  if (issue) context.addIssue({ code: "custom", path: ["actions"], message: issue });
  if (!rule.conditions && !rule.trigger.errorCodes.length && !rule.trigger.messageContains.length) {
    context.addIssue({ code: "custom", path: ["trigger"], message: "至少填写一个错误码或错误文本片段" });
  }
  if (rule.actionListId && rule.actions.length) context.addIssue({ code: "custom", path: ["actions"], message: "引用共享链时请移除内联动作" });
  if (!rule.actionListId && !rule.actions.length) context.addIssue({ code: "custom", path: ["actions"], message: "至少需要一个动作" });
  if (!rule.conditions && !rule.actionListId) {
    const order = legacyActionOrderIssue(rule.actions);
    if (order) context.addIssue({ code: "custom", path: ["actions"], message: order });
  }
}).transform((rule, ctx) => {
  if (!rule.conditions) return rule;
  const conditions = rule.conditions.map((group, i) => group.map((test, j) => {
    const normalized = canonicalPredicate(test);
    if (rule.definitionVersion !== undefined && normalized.value !== test.value)
      ctx.addIssue({ code: "custom", path: ["conditions", i, j, "value"], message: "比较值必须使用字段对应的数值或布尔类型" });
    return normalized;
  }));
  return { ...rule, conditions };
});
export type RecoveryRule = z.infer<typeof recoveryRuleSchema>;

export const MAX_RECOVERY_RULES = 20;
export const recoveryRulesSchema = z.array(recoveryRuleSchema).max(MAX_RECOVERY_RULES).superRefine((rules, context) => {
  const seen = new Set<string>();
  rules.forEach((rule, index) => {
    if (seen.has(rule.id)) context.addIssue({ code: "custom", path: [index, "id"], message: "规则 ID 必须唯一" });
    seen.add(rule.id);
  });
});

export const DEFAULT_RECOVERY_RULES: RecoveryRule[] = [{
  id: "codex-turn-limit",
  enabled: true,
  providers: ["codex"],
  trigger: { errorCodes: ["session_turn_limit_exceeded"], messageContains: [] },
  actions: [
    { type: "compact" },
    { type: "continue", prompt: DEFAULT_CONTINUATION_PROMPT },
  ],
}];

function containsCode(message: string, code: string) {
  const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-zA-Z0-9_])${escaped}($|[^a-zA-Z0-9_])`).test(message);
}

export function matchesRuleError(rule: RecoveryRule, error: { code?: string; message: string }, provider = "",
  facts: Facts = {}, budget?: RegexWorkBudget,
): boolean {
  if (rule.conditions) return matchConditions(rule.conditions, provider, error.message, [...errorCodes(error)], facts, undefined, budget);
  error = { ...error, message: error.message.slice(0, 65536) };
  const codes = errorCodes(error);
  const codeMatched = rule.trigger.errorCodes.length === 0 || rule.trigger.errorCodes.some(code =>
    codes.has(code) || containsCode(error.message, code));
  const messageMatched = rule.trigger.messageContains.length === 0 || rule.trigger.messageContains.some(part =>
    error.message.toLocaleLowerCase().includes(part.toLocaleLowerCase()));
  return codeMatched && messageMatched;
}

export type RuleError = { code?: string; message: string };
export type RuleSample = { provider: string; workspaceId?: string | null; title?: string | null; error: RuleError };

export function ruleScopeSkipReason(
  rule: { providers: readonly string[]; workspaceIds?: readonly string[] },
  provider: string | undefined,
  workspaceId?: string | null,
): string | undefined {
  if (!rule.providers.includes("*") && (provider === undefined || !rule.providers.includes(provider))) return "Provider 不匹配";
  if (rule.workspaceIds && !rule.workspaceIds.includes(workspaceId ?? "")) return "工作区不匹配";
}

export function ruleInScope(
  rule: { providers: readonly string[]; workspaceIds?: readonly string[] },
  provider: string,
  workspaceId?: string | null,
): boolean {
  return !ruleScopeSkipReason(rule, provider, workspaceId);
}

export function evaluateRecoveryRule(rule: RecoveryRule, provider: string, errors: readonly RuleError[], workspaceId?: string | null,
  facts: Facts = {}, budget = new RegexWorkBudget(),
): { matches: boolean; reason: string; budgetExhausted?: true } {
  if (!rule.enabled) return { matches: false, reason: "已停用" };
  if (rule.workspaceIds && !rule.workspaceIds.includes(workspaceId ?? "")) return { matches: false, reason: "工作区不匹配" };
  if (rule.conditions) {
    // Only correlated representations of one failure enter this matcher.
    // Keep positive comparisons and message predicates local to each candidate.
    const candidates = errors.map(error => ({ message: error.message, codes: [...errorCodes(error)] }));
    try {
      for (const { message, codes } of candidates) {
        const index = rule.conditions.findIndex(group => matchConditions([group], provider, message, codes, facts, candidates, budget));
        if (index >= 0) return { matches: true, reason: `条件组 ${index + 1} 通过` };
      }
    } catch (error) {
      if (!(error instanceof RegexBudgetExceeded)) throw error;
      return { matches: false, reason: REGEX_BUDGET_REASON, budgetExhausted: true };
    }
    return { matches: false, reason: "没有条件组通过" };
  }
  const scopeReason = ruleScopeSkipReason(rule, provider, workspaceId);
  if (scopeReason) return { matches: false, reason: scopeReason };
  const matches = errors.some(error => matchesRuleError(rule, error, provider));
  return { matches, reason: matches ? "Provider 和旧版错误条件通过" : "错误码或文本条件不匹配" };
}

export function selectRecoveryRule(rules: readonly RecoveryRule[], provider: string, errors: readonly RuleError[],
  workspaceId?: string | null, facts: Facts = {}, budget = new RegexWorkBudget(),
  observe?: (rule: RecoveryRule, result: ReturnType<typeof evaluateRecoveryRule>) => void,
) {
  return firstRuleWithRegexBudget(rules, rule => {
    const result = evaluateRecoveryRule(rule, provider, errors, workspaceId, facts, budget);
    try { observe?.(rule, result); } catch { /* Observation cannot affect rule selection. */ }
    return result;
  });
}

export function explainRecoveryRules(rules: RecoveryRule[], sample: RuleSample, facts: Facts = { "workspace.id": sample.workspaceId, "agent.title": sample.title, "outcome.kind": "failed", "outcome.error.code": sample.error.code }) {
  let winner: RecoveryRule | undefined, blocked = false;
  const budget = new RegexWorkBudget();
  const rows = rules.map(rule => {
    if (blocked) return { id: rule.id, outcome: "跳过", reason: REGEX_BUDGET_REASON };
    const result = evaluateRecoveryRule(rule, sample.provider, [sample.error], sample.workspaceId, facts, budget);
    if (result.budgetExhausted && !winner) blocked = true;
    const outcome = !result.matches ? "跳过" : winner ? "匹配，优先级较低" : "首条命中";
    if (result.matches && !winner) winner = rule;
    return { id: rule.id, outcome, reason: result.reason };
  });
  return { rows, winner };
}

export function isCompactAction(action: { type: string; command?: string }): boolean {
  return action.type === "compact" || (action.type === "command" && action.command === "compact");
}

export function ruleExpression(rule: RecoveryRule): string {
  const condition = conditionsExpression(initialConditions(rule));
  const actions = rule.actions.map(action => isFeedback(action) ? action.type + "(" + JSON.stringify(action.text) + ")" : action.type === "metadata.set" ? "metadata.set(" + Object.keys(action.patch).join(", ") + ")" : isCompactAction(action) ? 'command("/compact")' :
    action.type === "prompt" || action.type === "continue" ? action.type + "(r" + JSON.stringify(action.prompt) + ")" : "").join(" -> ");
  return "[" + condition + "] -> (" + actions + ")";
}

export function ruleProviderSummary(rule: RecoveryRule, labels = { all: "全部", unconfigured: "未配置", conditional: "按条件匹配" }): string {
  if (!rule.conditions) {
    if (rule.providers.includes("*")) return labels.all;
    return rule.providers.join(", ") || labels.unconfigured;
  }
  const hasAnyProviderCondition = rule.conditions.some(group => group.some(condition => condition.field === "provider"));
  if (!hasAnyProviderCondition) return labels.all;
  const providers: string[] = [];
  for (const group of rule.conditions) {
    const providerConditions = group.filter(condition => condition.field === "provider");
    if (!providerConditions.length) return labels.conditional;
    if (providerConditions.some(condition => condition.op !== "equal")) return labels.conditional;
    const uniqueInGroup = new Set(providerConditions.map(condition => condition.value));
    if (uniqueInGroup.size !== 1) return labels.conditional;
    const [value] = uniqueInGroup;
    if (typeof value !== "string") return labels.conditional;
    if (!providers.includes(value)) providers.push(value);
  }
  return providers.length ? providers.join(", ") : labels.conditional;
}

// Legacy matching is retained until the user explicitly edits its conditions.
export function initialConditions(rule: RecoveryRule): RuleCondition[][] {
  if (rule.conditions) return rule.conditions;
  const providers = rule.providers.includes("*") ? [null] : rule.providers;
  const codes = rule.trigger.errorCodes.length ? rule.trigger.errorCodes : [null];
  const messages = rule.trigger.messageContains.length ? rule.trigger.messageContains : [null];
  return providers.flatMap(provider => codes.flatMap(code => messages.map(message => {
    const group: RuleCondition[] = [];
    if (provider) group.push({ field: "provider", op: "equal", value: provider });
    if (code) group.push({ field: "error.code", op: "equal", value: code });
    if (message) group.push({ field: "error.message", op: "contains", value: message });
    return group;
  })));
}
