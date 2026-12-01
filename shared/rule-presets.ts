import { eventNames, type HookEvent } from "./event-catalog";
import type { HookRule } from "./hook-actions";
import { DEFAULT_CONTINUATION_PROMPT, newAction, newStepId, type RecoveryRule } from "./rules";

export type RulePresetDraft =
  | { kind: "failed"; rule: RecoveryRule }
  | { kind: "event"; rule: HookRule };

export type RulePreset = {
  id: string;
  baseRuleId: string;
  title: string;
  summary: string;
  event: "failed" | HookEvent;
  eventLabel: string;
  hint?: string;
  build(existingIds: Iterable<string>): RulePresetDraft;
};

export function uniqueRuleId(baseId: string, existingIds: Iterable<string>): string {
  const taken = new Set(existingIds);
  const clean = baseId.slice(0, 64);
  if (!taken.has(clean)) return clean;
  for (let index = 2; index < 1000; index++) {
    const suffix = `-${index}`;
    const candidate = clean.slice(0, 64 - suffix.length) + suffix;
    if (!taken.has(candidate)) return candidate;
  }
  return `${clean.slice(0, 50)}-${Date.now().toString(36)}`.slice(0, 64);
}

export const rulePresets: readonly RulePreset[] = [
  {
    id: "codex-turn-limit",
    baseRuleId: "codex-turn-limit",
    title: "Codex 轮次上限压缩续跑",
    summary: "命中 session_turn_limit_exceeded 时先 /compact，再发送一次接续提示。",
    event: "failed",
    eventLabel: eventNames.failed,
    build(existingIds) {
      return {
        kind: "failed",
        rule: {
          id: uniqueRuleId(this.baseRuleId, existingIds),
          enabled: true,
          providers: ["codex"],
          trigger: { errorCodes: [], messageContains: [] },
          conditions: [[
            { field: "provider", op: "equal", value: "codex" },
            { field: "error.code", op: "equal", value: "session_turn_limit_exceeded" },
          ]],
          actions: [
            { ...newAction("command"), stepId: newStepId() },
            { type: "continue", prompt: DEFAULT_CONTINUATION_PROMPT, stepId: newStepId() },
          ],
        },
      };
    },
  },
  {
    id: "transient-error-retry",
    baseRuleId: "transient-error-retry",
    title: "临时网络或限流错误续跑",
    summary: "匹配 timeout / 429 / temporarily unavailable 等错误后自动发送一次续跑提示。",
    event: "failed",
    eventLabel: eventNames.failed,
    hint: "默认停用，确认条件后再启用。",
    build(existingIds) {
      return {
        kind: "failed",
        rule: {
          id: uniqueRuleId(this.baseRuleId, existingIds),
          enabled: false,
          providers: ["*"],
          trigger: { errorCodes: [], messageContains: [] },
          conditions: [[
            { field: "error.message", op: "regex", value: "timeout|temporarily unavailable|rate limit|429" },
          ]],
          actions: [{
            type: "continue",
            prompt: "上次请求因临时网络或限流错误中断。请先核对当前进度和已有改动，继续未完成的任务，避免重复操作。",
            stepId: newStepId(),
          }],
        },
      };
    },
  },
  {
    id: "context-high-compact",
    baseRuleId: "context-high-compact",
    title: "上下文达 80% 自动压缩",
    summary: "当会话上下文用量达到 80% 时自动发送 /compact，避免临近上限时中断。",
    event: "contextHigh",
    eventLabel: eventNames.contextHigh,
    hint: "默认停用，启用前可按需调整阈值百分比。",
    build(existingIds) {
      return {
        kind: "event",
        rule: {
          id: uniqueRuleId(this.baseRuleId, existingIds),
          enabled: false,
          event: "contextHigh",
          providers: ["*"],
          tests: [[{ field: "context.percent", op: "gte", value: 80 }]],
          actions: [{ ...newAction("command"), stepId: newStepId() }],
        },
      };
    },
  },
  {
    id: "slow-tool-request-note",
    baseRuleId: "slow-tool-request-note",
    title: "工具权限等待 5 分钟提醒",
    summary: "工具权限请求等待满 5 分钟时写入时间线提醒，也可替换为已保存的 Webhook 通知动作。",
    event: "slowRequest",
    eventLabel: eventNames.slowRequest,
    hint: "默认停用；若已配置 Webhook，可在下方切换为通知动作。",
    build(existingIds) {
      return {
        kind: "event",
        rule: {
          id: uniqueRuleId(this.baseRuleId, existingIds),
          enabled: false,
          event: "slowRequest",
          providers: ["*"],
          tests: [[
            { field: "wait.minutes", op: "gte", value: 5 },
            { field: "request.kind", op: "equal", value: "tool" },
          ]],
          actions: [{
            type: "note",
            text: "工具权限请求已等待超过 5 分钟，请及时处理。",
            stepId: newStepId(),
          }],
        },
      };
    },
  },
  {
    id: "deny-git-push",
    baseRuleId: "deny-git-push",
    title: "拦截 git push 工具权限",
    summary: "当工具权限命令包含 git push 时自动拒绝并附带提示理由，防止误推远端。",
    event: "permission",
    eventLabel: eventNames.permission,
    hint: "默认停用，启用前请核对命令匹配条件和工作区范围。",
    build(existingIds) {
      return {
        kind: "event",
        rule: {
          id: uniqueRuleId(this.baseRuleId, existingIds),
          enabled: false,
          event: "permission",
          providers: ["*"],
          tests: [[
            { field: "request.kind", op: "equal", value: "tool" },
            { field: "request.command", op: "contains", value: "git push" },
          ]],
          actions: [{
            type: "permission",
            decision: "deny",
            reason: "已配置自动规则拦截 git push，请由人工确认后再推送。",
            stepId: newStepId(),
          }],
        },
      };
    },
  },
  {
    id: "startup-session-context",
    baseRuleId: "startup-session-context",
    title: "新会话启动注入说明与上下文工具",
    summary: "新交互式会话启动前追加工作区说明，并附加 session_context 会话信息工具。",
    event: "create",
    eventLabel: eventNames.create,
    hint: "套用后请在下方「工作区范围」选择至少一个工作区。",
    build(existingIds) {
      return {
        kind: "event",
        rule: {
          id: uniqueRuleId(this.baseRuleId, existingIds),
          enabled: false,
          event: "create",
          providers: ["*"],
          tests: [],
          actions: [
            { type: "instruction", text: "修改代码前先确认当前工作区与分支状态，改动完成后运行相关测试。", stepId: newStepId() },
            { type: "tool", name: "session_context", stepId: newStepId() },
          ],
        },
      };
    },
  },
];
