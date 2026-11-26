import { z } from "zod";
import { conditionGroupsSchema, conditionsExpression, matchConditions, type RuleCondition } from "./conditions";

export const DEFAULT_CONTINUATION_PROMPT =
  "会话轮次上限触发后已执行上下文压缩。请依据压缩摘要、现有工作区状态和最近的用户要求，接续尚未完成的任务。先核对当前进度和已有修改，避免重复已完成的操作；遵守已有约束与权限要求。若任务已经完成，直接报告结果。";

const actionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("compact") }),
  z.object({ type: z.literal("command"), command: z.literal("compact") }),
  z.object({ type: z.literal("prompt"), prompt: z.string().trim().min(1).max(4000).refine(text => !text.startsWith("/"), "提示不能是斜杠命令") }),
  z.object({ type: z.literal("continue"), prompt: z.string().trim().min(1).max(4000).refine(text => !text.startsWith("/"), "续执行提示不能是斜杠命令") }),
]);
export type RecoveryAction = z.infer<typeof actionSchema>;

export const recoveryRuleSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
  enabled: z.boolean().default(true),
  // Keep the provider values accepted by v1, including their exact spelling.
  providers: z.array(z.string().min(1)).min(1),
  conditions: conditionGroupsSchema.optional(),
  trigger: z.object({
    errorCodes: z.array(z.string().trim().min(1).max(128)).max(16).default([]),
    messageContains: z.array(z.string().trim().min(1).max(256)).max(16).default([]),
  }),
  actions: z.array(actionSchema).min(1).max(8),
}).superRefine((rule, context) => {
  if (!rule.conditions && !rule.trigger.errorCodes.length && !rule.trigger.messageContains.length) {
    context.addIssue({ code: "custom", path: ["trigger"], message: "至少填写一个错误码或错误文本片段" });
  }
  if (!rule.conditions) {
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

function errorCodes(error: { code?: string; message: string }): Set<string> {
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

export function matchRecoveryRule(
  rules: RecoveryRule[], provider: string, error: { code?: string; message: string } | readonly { code?: string; message: string }[],
): RecoveryRule | undefined {
  const errors = Array.isArray(error) ? error as readonly { code?: string; message: string }[] : [error as { code?: string; message: string }];
  return rules.find(rule => rule.enabled &&
    (rule.conditions || rule.providers.includes("*") || rule.providers.includes(provider)) &&
    errors.some(candidate => matchesRuleError(rule, candidate, provider)));
}

export function isCompactAction(action: RecoveryAction): boolean {
  return action.type === "compact" || (action.type === "command" && action.command === "compact");
}

export function ruleExpression(rule: RecoveryRule): string {
  const condition = conditionsExpression(initialConditions(rule));
  const actions = rule.actions.map(action => isCompactAction(action) ? 'command("/compact")' :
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
