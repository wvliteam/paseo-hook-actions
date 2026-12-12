import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { DEFINITION_VERSION, definitionVersion, versionedCatalog } from "./catalog-version";
import { migrateLegacyParameters } from "./value-spec";
import { DEFAULT_RECOVERY_RULES, recoveryRulesSchema } from "./rules";
import { historyFilterSchema } from "./history-filter";

import { actionListSchema, hookRuleSchema, targetSchema, executionSchema, validateBindings } from "./hook-actions";

export { PLUGIN_ID, STATUS_KEY } from "./plugin-id";
export const phaseSchema = z.enum([
  "idle", "detected", "checking", "compact_dispatching", "compact_waiting",
  "settling", "resume_dispatching", "resume_waiting", "awaiting_permission",
  "recovered", "accepted", "paused", "uncertain", "tripped",
]);
export type Phase = z.infer<typeof phaseSchema>;
export const statusSchema = z.object({
  agentId: z.string(), incidentId: z.string(), phase: phaseSchema,
  updatedAt: z.number(), reason: z.string(), hookActive: z.boolean().optional(), workflowId: z.string().optional(),
  workflowKind: z.enum(["prompt", "threshold", "recovery"]).optional(),
});
export type RecoveryStatus = z.infer<typeof statusSchema>;
export const COMPACT_TIMEOUT_MIN_MS = 30000;
export const COMPACT_TIMEOUT_MAX_MS = 600000;
// Measured Codex /compact runs took up to about 7.5 minutes; the old 2-minute default gave up on compactions that later finished.
export const COMPACT_TIMEOUT_DEFAULT_MS = 600000;
export const COMPACT_ABSOLUTE_CAP_MS = 1800000;
const PREVIOUS_COMPACT_TIMEOUT_MS = 120000;

export function parseIntegerRange(raw: string, min: number, max: number, label: string, unit = ""): { value?: number; error?: string } {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return { error: `请输入 ${min}–${max} 之间的整数${unit}（${label}）。` };
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return { error: `${label}须在 ${min}–${max}${unit} 之间。` };
  }
  return { value };
}

export function parseCompactTimeoutSeconds(raw: string): { ms?: number; error?: string } {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return { error: "请输入 30–600 之间的整数秒（30 秒至 10 分钟）。" };
  const seconds = Number(trimmed);
  const ms = seconds * 1000;
  if (!Number.isSafeInteger(seconds) || ms < COMPACT_TIMEOUT_MIN_MS || ms > COMPACT_TIMEOUT_MAX_MS) {
    return { error: "压缩等待时长须在 30–600 秒之间（30 秒至 10 分钟）。" };
  }
  return { ms };
}

export const settingsSchema = z.object({
  definitionVersion,
  enabled: z.boolean().default(true),
  rules: recoveryRulesSchema.default(DEFAULT_RECOVERY_RULES),
  hookRules: z.array(hookRuleSchema).max(20).default([]),
  actionLists: z.array(actionListSchema).max(40).default([]),
  targets: z.array(targetSchema).max(64).default([]),
  maxHookTurnsPerHour: z.number().int().min(1).max(20).default(3),
  compactTimeoutMs: z.number().int().min(COMPACT_TIMEOUT_MIN_MS).max(COMPACT_TIMEOUT_MAX_MS).default(COMPACT_TIMEOUT_DEFAULT_MS),
  settleWindowMs: z.number().int().min(500).max(5000).default(1000),
  resumeObservationTimeoutMs: z.number().int().min(30000).max(3600000).default(600000),
  maxRecoveriesPerHourPerAgent: z.number().int().min(1).max(20).default(3),
  maxConcurrentCompactions: z.number().int().min(1).max(8).default(2),
}).superRefine(validateBindings);
export type RecoverySettings = z.infer<typeof settingsSchema>;
const legacySettingsSchema = z.object({
  enabled: z.boolean().default(true),
  allowedProviders: z.array(z.string().min(1)).min(1).default(["codex"]),
  compactTimeoutMs: z.number().int().min(30000).max(600000).default(120000),
  settleWindowMs: z.number().int().min(500).max(5000).default(1000),
  resumeObservationTimeoutMs: z.number().int().min(30000).max(3600000).default(600000),
  maxRecoveriesPerHourPerAgent: z.number().int().min(1).max(20).default(3),
  maxConcurrentCompactions: z.number().int().min(1).max(8).default(2),
});
function isFrozenHigherVersion(values: unknown) {
  if (!values || typeof values !== "object" || Array.isArray(values)) return false;
  const version = (values as Record<string, unknown>).definitionVersion;
  return Number.isSafeInteger(version) && Number(version) > DEFINITION_VERSION;
}
export function migratePreferences(values: unknown, fromVersion: number) {
  if (isFrozenHigherVersion(values)) return values;
  let migrated = migrateDocument(values, fromVersion);
  if (fromVersion < 8) migrated = raiseCompactTimeout(migrated);
  if (fromVersion < 9) migrated = migrateTargetHeaders(migrated);
  return migrated;
}
// Stored settings hold every default explicitly, so only the old default is raised; other saved timeouts stay as chosen.
function raiseCompactTimeout(values: unknown) {
  if (!values || typeof values !== "object" || Array.isArray(values) || isFrozenHigherVersion(values)) return values;
  const stored = values as Record<string, unknown>;
  return stored.compactTimeoutMs === PREVIOUS_COMPACT_TIMEOUT_MS ? { ...stored, compactTimeoutMs: COMPACT_TIMEOUT_DEFAULT_MS } : values;
}
// Legacy v8 settings allowed case-insensitive duplicate HTTP headers; runtime connectionValues() normalized
// header names to lowercase with last-entry-wins. Preserve that exact semantics before strict v9 validation.
function migrateTargetHeaders(values: unknown) {
  if (!values || typeof values !== "object" || Array.isArray(values) || isFrozenHigherVersion(values)) return values;
  const stored = values as Record<string, unknown>;
  if (!Array.isArray(stored.targets)) return values;
  let changed = false;
  const targets = stored.targets.map(target => {
    if (!target || typeof target !== "object" || Array.isArray(target)) return target;
    const record = target as Record<string, unknown>;
    const rawHeaders = record.headers;
    if (!rawHeaders || typeof rawHeaders !== "object" || Array.isArray(rawHeaders)) return target;
    const entries = Object.entries(rawHeaders as Record<string, unknown>);
    const normalizedEntries = entries.map(([key, value]) => [key.toLowerCase(), value] as const);
    const normalized = Object.fromEntries(normalizedEntries);
    const needsUpdate =
      Object.keys(normalized).length !== entries.length ||
      entries.some(([key]) => key !== key.toLowerCase());
    if (!needsUpdate) return target;
    changed = true;
    return { ...record, headers: normalized };
  });
  return changed ? { ...stored, targets } : values;
}
function migrateDocument(values: unknown, fromVersion: number) {
  if (fromVersion >= 2) return fromVersion < 7 ? migrateLegacyParameters(values) : values;
  const legacy = legacySettingsSchema.parse(values);
  return {
    enabled: legacy.enabled,
    rules: DEFAULT_RECOVERY_RULES.map(rule => ({ ...rule, providers: legacy.allowedProviders })),
    compactTimeoutMs: legacy.compactTimeoutMs,
    settleWindowMs: legacy.settleWindowMs,
    resumeObservationTimeoutMs: legacy.resumeObservationTimeoutMs,
    maxRecoveriesPerHourPerAgent: legacy.maxRecoveriesPerHourPerAgent,
    maxConcurrentCompactions: legacy.maxConcurrentCompactions,
  };
}
export const recoveryCatalog = versionedCatalog(settingsSchema, [
  { name: "rules", key: "id", limit: 20 }, { name: "hookRules", key: "id", limit: 20 }, { name: "actionLists", key: "id", limit: 40 },
]);
export const viewRecovery = (data: Record<string, unknown>) => recoveryCatalog.view(data, { enabled: false, rules: [] });
export const preferences = defineSettings({ id: "recovery", scope: "host", version: 9, schema: recoveryCatalog.schema, migrate: migratePreferences });
const input = z.object({ agentId: z.string().min(1).max(256) });
export const inspectRpc = defineRpc({ name: "recovery.inspect", input, output: statusSchema });
export const retryRpc = defineRpc({ name: "recovery.retry", input, output: statusSchema });
export const releaseRpc = defineRpc({ name: "hooks.release", input: input.extend({ executionId: z.string().min(1).max(256) }), output: statusSchema });
export const cancelRpc = defineRpc({ name: "recovery.cancel", input, output: statusSchema });

export const phaseLabels: Record<Phase, string> = {
  idle: "没有恢复记录", detected: "错误命中恢复规则", checking: "正在检查恢复条件",
  compact_dispatching: "正在提交 /compact", compact_waiting: "等待上下文压缩结束",
  settling: "正在核对压缩结果", resume_dispatching: "正在提交续执行提示",
  resume_waiting: "已在原会话尝试继续", awaiting_permission: "等待处理权限请求",
  accepted: "SDK 已接收续执行提示", recovered: "已恢复并继续执行", paused: "自动恢复已暂停",
  uncertain: "结果尚未确认，未自动重发", tripped: "已触发恢复限制，自动恢复已停止",
};

export const historyRpc = defineRpc({
  name: "hooks.history",
  input: input.extend({ limit: z.number().int().min(1).max(200).optional() }),
  output: z.array(executionSchema),
});
export const historyPageSchema = z.object({
  records: z.array(executionSchema),
  nextCursor: z.string().nullable(),
  partial: z.boolean().optional(),
});
export type HistoryPage = z.infer<typeof historyPageSchema>;
export const historyPageRpc = defineRpc({
  name: "hooks.history-page",
  input: input.extend({
    limit: z.number().int().min(1).max(200).optional(),
    cursor: z.string().min(1).max(2048).optional(),
    rebuild: z.boolean().optional(),
    filter: historyFilterSchema.optional(),
  }),
  output: historyPageSchema,
});
export const userInputRpc = defineRpc({ name: "hooks.user-input", input, output: z.string() });
export const webhookTestResultSchema = z.object({
  ok: z.boolean(),
  status: z.number().int().optional(),
  durationMs: z.number().int().nonnegative(),
  message: z.string(),
});
export type WebhookTestResult = z.infer<typeof webhookTestResultSchema>;
export const testWebhookRpc = defineRpc({
  name: "targets.test-webhook",
  input: z.object({ target: targetSchema }),
  output: webhookTestResultSchema,
});
export const noteSchema = z.object({ text: z.string() });
export const hookExecutionStatusSchema = z.object({
  executionId: z.string().min(1).max(256),
  state: z.enum(["running", "waiting", "confirmed", "settled", "skipped", "failed", "canceled", "uncertain", "paused"]),
  updatedAt: z.number().int().nonnegative(),
  step: z.string().max(64).optional(),
  summary: z.string().max(240),
});
export type HookExecutionStatus = z.infer<typeof hookExecutionStatusSchema>;
export const timelineStatusSchema = z.union([hookExecutionStatusSchema, statusSchema]);
