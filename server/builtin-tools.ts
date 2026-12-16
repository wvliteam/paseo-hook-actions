import { randomUUID } from "node:crypto";
import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { builtinTools, isValidCustomToolMetadataKey, type BuiltinToolName } from "../shared/builtin-tools";
import type { HistoryPage, RecoverySettings } from "../shared/contracts";
import type { Execution } from "../shared/hook-actions";
import { metadataJsonValue } from "../shared/metadata";
import { CUSTOM_METADATA_PREFIX } from "../shared/plugin-id";
import { configId } from "../shared/rules";
import { deliverFeedback, NotificationNotSent, prepareNotification, refundNotificationQuota, type NotificationQuota } from "./feedback";
import type { JsonValue } from "./sdk-types";
import type { Store } from "./store";

const TOOL_NOTIFY_MAX_PER_HOUR = 20;
const MAX_STATUS_REASON_LENGTH = 240;

export function sanitizeStatusReason(reason: string): string {
  const scrubbed = reason
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi, "$1 [REDACTED]")
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[REDACTED]@")
    .replace(/\b(sk-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{10,})/g, "[REDACTED]")
    .replace(/([?&;\s](?:token|api[_-]?key|access[_-]?token|secret|password|auth)=)[^&\s;"']+/gi, "$1[REDACTED]");
  return scrubbed.length > MAX_STATUS_REASON_LENGTH
    ? scrubbed.slice(0, MAX_STATUS_REASON_LENGTH - 1) + "…"
    : scrubbed;
}

export type BuiltinToolDeps = {
  store: Store;
  settings: () => Promise<RecoverySettings>;
  history: (agentId: string) => Promise<Execution[]>;
  historyPage?: (agentId: string) => Promise<HistoryPage>;
  reserveNotification: (agentId: string, ruleId: string, limit: number) => Promise<boolean>;
  reserveNotificationAttempt?: (agentId: string, ruleId: string, limit: number) => Promise<NotificationQuota | undefined>;
};

const customKeySchema = z.string().refine(
  isValidCustomToolMetadataKey,
  "键名须为 1–128 位字母、数字、点、下划线或连字符，不能以点开头或包含保留属性名",
);

export function createBuiltinTools(deps: BuiltinToolDeps) {
  const session_context = defineAgentTool({
    name: "session_context",
    title: builtinTools.session_context.title,
    description: builtinTools.session_context.description,
    input: z.object({}),
    execute: (_input, { agent }) => ({
      structuredContent: {
        id: agent.id,
        workspaceId: agent.workspaceId,
        provider: agent.provider,
      },
    }),
  });

  const hook_metadata_get = defineAgentTool({
    name: "hook_metadata_get",
    title: builtinTools.hook_metadata_get.title,
    description: builtinTools.hook_metadata_get.description,
    input: z.object({
      key: customKeySchema.optional(),
    }),
    execute: async ({ key }, { agent, paseo }) => {
      const snapshot = await paseo.agents.ref(agent.id).refresh();
      const raw = (snapshot?.agent?.metadata ?? agent.metadata ?? {}) as Record<string, unknown>;
      if (key !== undefined) {
        const fullKey = CUSTOM_METADATA_PREFIX + key;
        const exists = Object.prototype.hasOwnProperty.call(raw, fullKey);
        return {
          structuredContent: {
            key,
            exists,
            value: exists ? raw[fullKey] : null,
          },
        };
      }
      const values: Record<string, unknown> = {};
      for (const [entryKey, entryValue] of Object.entries(raw)) {
        if (!entryKey.startsWith(CUSTOM_METADATA_PREFIX)) continue;
        const shortKey = entryKey.slice(CUSTOM_METADATA_PREFIX.length);
        if (!isValidCustomToolMetadataKey(shortKey)) continue;
        Object.defineProperty(values, shortKey, {
          value: entryValue,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      return { structuredContent: { values } };
    },
  });

  const hook_metadata_set = defineAgentTool({
    name: "hook_metadata_set",
    title: builtinTools.hook_metadata_set.title,
    description: builtinTools.hook_metadata_set.description,
    input: z.object({
      key: customKeySchema,
      value: metadataJsonValue,
    }),
    execute: async ({ key, value }, { agent, paseo }) => {
      const fullKey = CUSTOM_METADATA_PREFIX + key;
      await paseo.agents.ref(agent.id).setMetadata({ [fullKey]: value as JsonValue });
      return {
        structuredContent: {
          key,
          deleted: value === null,
          value,
        },
      };
    },
  });

  const hook_notify = defineAgentTool({
    name: "hook_notify",
    title: builtinTools.hook_notify.title,
    description: builtinTools.hook_notify.description,
    input: z.object({
      target: configId,
      text: z.string().trim().min(1).max(4000),
    }),
    execute: async ({ target, text }, { agent, signal }) => {
      const config = await deps.settings();
      if (!config.enabled) {
        return { isError: true, text: "插件自动规则已停用，无法发送通知。" };
      }
      const destination = config.targets.find(entry => entry.kind === "webhook" && entry.id === target);
      if (!destination) {
        return { isError: true, text: `未找到已登记的 Webhook 目标：${target}` };
      }
      const deliveryId = "tool-notify-" + randomUUID();
      const action = { type: "notify" as const, target, text };
      try {
        prepareNotification(action, deliveryId, config, "tool.hook_notify", agent.id);
      } catch (error) {
        return {
          isError: true,
          text: error instanceof Error ? error.message : "请求配置解析失败",
        };
      }
      let quota = await deps.reserveNotificationAttempt?.(agent.id, "tool:hook_notify", TOOL_NOTIFY_MAX_PER_HOUR);
      const allowed = deps.reserveNotificationAttempt ? !!quota
        : await deps.reserveNotification(agent.id, "tool:hook_notify", TOOL_NOTIFY_MAX_PER_HOUR);
      if (!allowed) {
        return { isError: true, text: `当前会话的 hook_notify 通知已达到每小时上限（${TOOL_NOTIFY_MAX_PER_HOUR} 次）。` };
      }
      let invoked = false;
      try {
        const latest = await deps.settings();
        if (!latest.enabled || signal.aborted) throw new NotificationNotSent("已停止通知投递");
        prepareNotification(action, deliveryId, latest, "tool.hook_notify", agent.id);
        invoked = true;
        const message = await deliverFeedback(
          action,
          deliveryId,
          latest,
          signal,
          "tool.hook_notify",
          agent.id,
          async () => {},
        );
        quota = undefined;
        return {
          structuredContent: {
            target,
            deliveryId,
            status: "delivered",
            message,
          },
        };
      } catch (error) {
        if (invoked && !(error instanceof NotificationNotSent)) quota = undefined;
        return {
          isError: true,
          text: error instanceof Error ? error.message : "通知发送失败",
        };
      } finally { await refundNotificationQuota(quota); }
    },
  });

  const hook_status = defineAgentTool({
    name: "hook_status",
    title: builtinTools.hook_status.title,
    description: builtinTools.hook_status.description,
    input: z.object({}),
    execute: async (_input, { agent }) => {
      const [readJournal, readHistory] = await Promise.allSettled([
        deps.store.read(agent.id),
        deps.historyPage
          ? deps.historyPage(agent.id)
          : deps.history(agent.id).then(records => ({ records, nextCursor: null, partial: false })),
      ]);
      const journal = readJournal.status === "fulfilled" ? readJournal.value : null;
      const executions = readHistory.status === "fulfilled" ? readHistory.value.records : [];
      const now = Date.now();
      const recentAttempts = journal ? journal.attempts.filter(at => now - at < 3600000).length : 0;
      return {
        structuredContent: {
          agentId: agent.id,
          recoveryReadStatus: readJournal.status === "rejected" ? "unavailable" : journal ? "ok" : "missing",
          historyReadStatus: readHistory.status === "rejected" ? "unavailable" : readHistory.value.partial ? "partial" : "ok",
          recovery: journal
            ? {
                incidentId: journal.incidentId,
                phase: journal.phase,
                reason: sanitizeStatusReason(journal.reason),
                ruleId: journal.rule?.id ?? null,
                attemptsInLastHour: recentAttempts,
                updatedAt: journal.updatedAt,
              }
            : null,
          recentExecutions: executions.slice(0, 10).map(item => ({
            id: item.id,
            event: item.event,
            ruleId: item.ruleId,
            state: item.state,
            reason: sanitizeStatusReason(item.reason),
            updatedAt: item.updatedAt,
          })),
        },
      };
    },
  });

  const registry = {
    session_context,
    hook_metadata_get,
    hook_metadata_set,
    hook_notify,
    hook_status,
  };

  return (name: BuiltinToolName) => registry[name];
}
