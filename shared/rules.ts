import { z } from "zod";
import { conditionGroupsSchema, conditionsExpression, matchConditions, type RuleCondition } from "./conditions";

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

export function recoveryActionSchemaFor(mode: "rule" | "template") {
  const prompt = z.string().trim().min(mode === "rule" ? 1 : 0).max(4000);
  return z.discriminatedUnion("type", [
    z.object({ stepId: stepIdSchema, type: z.literal("note"), text: prompt, substitute: z.boolean().optional() }),
    z.object({ stepId: stepIdSchema, type: z.literal("notify"), text: prompt, substitute: z.boolean().optional(),
      target: mode === "rule" ? configId : configId.or(z.literal("")), maxPerHour: z.number().int().positive().optional() }),
    z.object({ stepId: stepIdSchema, type: z.literal("compact") }),
    z.object({ stepId: stepIdSchema, type: z.literal("command"), command: z.literal(commandOptions[0].value) }),
    z.object({ stepId: stepIdSchema, type: z.literal("prompt"), substitute: z.boolean().optional(), prompt: prompt.refine(text => !text.startsWith("/"), "提示不能是斜杠命令") }),
    z.object({ stepId: stepIdSchema, type: z.literal("continue"), substitute: z.boolean().optional(), prompt: prompt.refine(text => !text.startsWith("/"), "续执行提示不能是斜杠命令") }),
  ]);
}
export const actionSchema = recoveryActionSchemaFor("rule");
export type RecoveryAction = z.infer<typeof actionSchema>;

export const actionTypes = [
  { value: "command", label: "command · 执行命令", parameters: ["command"], description: "选择要执行的命令，当前支持 /compact。" },
  { value: "prompt", label: "prompt · 发送提示", parameters: ["prompt", "substitute?"], description: "填写提示文本，可开启事件字段替换。" },
  { value: "continue", label: "continue · 继续任务", parameters: ["prompt", "substitute?"], description: "预填续执行提示，可修改文本或开启事件字段替换。" },
] as const;
export type ActionType = typeof actionTypes[number]["value"];

export function newAction(type: ActionType): Extract<RecoveryAction, { type: ActionType }> {
  if (type === "command") return { type, command: commandOptions[0].value };
  return { type, prompt: type === "continue" ? DEFAULT_CONTINUATION_PROMPT : "" };
}

export function editableActions(actions: RecoveryAction[]): RecoveryAction[] {
  return actions.map((action, i) => ({ ...(action.type === "compact" ? newAction("command") : action), stepId: stepIdentity(action, i) }));
}

export const recoveryRuleSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
  enabled: z.boolean().default(true),
  // Keep the provider values accepted by v1, including their exact spelling.
  providers: z.array(z.string().min(1)).min(1),
  workspaceIds: z.array(z.string().min(1)).min(1).optional(),
  conditions: conditionGroupsSchema.optional(),
  trigger: z.object({
    errorCodes: z.array(z.string().trim().min(1).max(128)).max(16).default([]),
    messageContains: z.array(z.string().trim().min(1).max(256)).max(16).default([]),
  }),
  actionListId: z.string().min(1).optional(),
  actions: z.array(actionSchema).max(8).default([]),
}).superRefine((rule, context) => {
  validateStepIds(rule.actions, context);
  if (rule.actions.some(isFeedback) && !rule.actions.every(isFeedback)) {
    context.addIssue({ code: "custom", path: ["actions"], message: "失败反馈可组合备注和通知，恢复动作请单独配置" });
  }
  if (!rule.conditions && !rule.trigger.errorCodes.length && !rule.trigger.messageContains.length) {
    context.addIssue({ code: "custom", path: ["trigger"], message: "至少填写一个错误码或错误文本片段" });
  }
  if (rule.actionListId && rule.actions.length) context.addIssue({ code: "custom", path: ["actions"], message: "引用共享链时请移除内联动作" });
  if (!rule.actionListId && !rule.actions.length) context.addIssue({ code: "custom", path: ["actions"], message: "至少需要一个动作" });
  if (!rule.conditions && !rule.actionListId && !rule.actions.every(isFeedback)) {
    const compactCount = rule.actions.filter(action => action.type === "compact").length;
    const continueIndex = rule.actions.findIndex(action => action.type === "continue");
    if (compactCount > 1 || continueIndex !== rule.actions.length - 1 || continueIndex < 0 ||
        rule.actions.some((action, index) => action.type === "compact" && index > continueIndex)) {
      context.addIssue({ code: "custom", path: ["actions"], message: "动作必须是可选的 compact，随后一个 continue" });
    }
  }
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

export function errorCodes(error: { code?: string; message: string }): Set<string> {
  const codes = new Set<string>();
  if (error.code) codes.add(error.code);
  const message = error.message.slice(0, 65536);
  try {
    const parsed: unknown = JSON.parse(message);
    const visit = (value: unknown, depth: number) => {
      if (depth > 12 || !value || typeof value !== "object") return;
      if (Array.isArray(value)) { for (const item of value) visit(item, depth + 1); return; }
      for (const [key, child] of Object.entries(value)) {
        if (key === "code" && typeof child === "string") codes.add(child);
        else visit(child, depth + 1);
      }
    };
    visit(parsed, 0);
  } catch { /* Wrapped provider errors are matched against their raw text below. */ }
  for (const match of message.matchAll(/"code"\s*:\s*"([^"]{1,128})"/g)) codes.add(match[1]);
  return codes;
}

function containsCode(message: string, code: string) {
  const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-zA-Z0-9_])${escaped}($|[^a-zA-Z0-9_])`).test(message);
}

export function matchesRuleError(rule: RecoveryRule, error: { code?: string; message: string }, provider = ""): boolean {
  if (rule.conditions) return matchConditions(rule.conditions, provider, error.message, [...errorCodes(error)]);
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

function evaluateRule(rule: RecoveryRule, provider: string, errors: readonly RuleError[], workspaceId?: string | null) {
  if (!rule.enabled) return { matches: false, reason: "已停用" };
  if (rule.workspaceIds && !rule.workspaceIds.includes(workspaceId ?? "")) return { matches: false, reason: "工作区不匹配" };
  if (rule.conditions) {
    for (const error of errors) {
      const codes = [...errorCodes(error)];
      const index = rule.conditions.findIndex(group => matchConditions([group], provider, error.message, codes));
      if (index >= 0) return { matches: true, reason: `条件组 ${index + 1} 通过` };
    }
    return { matches: false, reason: "没有条件组通过" };
  }
  if (!rule.providers.includes("*") && !rule.providers.includes(provider)) return { matches: false, reason: "Provider 不匹配" };
  const matches = errors.some(error => matchesRuleError(rule, error, provider));
  return { matches, reason: matches ? "Provider 和旧版错误条件通过" : "错误码或文本条件不匹配" };
}

export function explainRecoveryRules(rules: RecoveryRule[], sample: RuleSample) {
  let winner: RecoveryRule | undefined;
  const rows = rules.map(rule => {
    const result = evaluateRule(rule, sample.provider, [sample.error], sample.workspaceId);
    const outcome = !result.matches ? "跳过" : winner ? "匹配，优先级较低" : "首条命中";
    if (result.matches && !winner) winner = rule;
    return { id: rule.id, outcome, reason: result.reason };
  });
  return { rows, winner };
}

export function matchRecoveryRule(
  rules: RecoveryRule[], provider: string, error: RuleError | readonly RuleError[], workspaceId?: string | null,
): RecoveryRule | undefined {
  const errors = "message" in error ? [error] : error;
  return rules.find(rule => evaluateRule(rule, provider, errors, workspaceId).matches);
}

export function isCompactAction(action: RecoveryAction): boolean {
  return action.type === "compact" || (action.type === "command" && action.command === "compact");
}

export function ruleExpression(rule: RecoveryRule): string {
  const condition = conditionsExpression(initialConditions(rule));
  const actions = rule.actions.map(action => isFeedback(action) ? action.type + "(" + JSON.stringify(action.text) + ")" : isCompactAction(action) ? 'command("/compact")' :
    action.type === "prompt" || action.type === "continue" ? action.type + "(r" + JSON.stringify(action.prompt) + ")" : "").join(" -> ");
  return "[" + condition + "] -> (" + actions + ")";
}

export function ruleProviderSummary(rule: RecoveryRule): string {
  if (!rule.conditions) {
    if (rule.providers.includes("*")) return "全部";
    return rule.providers.join(", ") || "未配置";
  }
  const hasAnyProviderCondition = rule.conditions.some(group => group.some(condition => condition.field === "provider"));
  if (!hasAnyProviderCondition) return "全部";
  const providers: string[] = [];
  for (const group of rule.conditions) {
    const providerConditions = group.filter(condition => condition.field === "provider");
    if (!providerConditions.length) return "按条件匹配";
    if (providerConditions.some(condition => condition.op !== "equal")) return "按条件匹配";
    const uniqueInGroup = new Set(providerConditions.map(condition => condition.value));
    if (uniqueInGroup.size !== 1) return "按条件匹配";
    const [value] = uniqueInGroup;
    if (!providers.includes(value)) providers.push(value);
  }
  return providers.length ? providers.join(", ") : "按条件匹配";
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
