export const builtinToolNames = [
  "session_context",
  "hook_metadata_get",
  "hook_metadata_set",
  "hook_notify",
  "hook_status",
] as const;

export type BuiltinToolName = typeof builtinToolNames[number];

export type BuiltinToolMeta = {
  name: BuiltinToolName;
  title: string;
  label: string;
  description: string;
};

export const builtinTools: Record<BuiltinToolName, BuiltinToolMeta> = {
  session_context: {
    name: "session_context",
    title: "当前会话信息",
    label: "读取当前会话信息",
    description: "只读获取当前 Agent ID、工作区 ID 和 provider 标识。",
  },
  hook_metadata_get: {
    name: "hook_metadata_get",
    title: "读取插件元数据",
    label: "读取插件自定义元数据",
    description: "只读获取当前会话在 paseo-turn-limit-recovery.custom.* 命名空间下的自定义键值。",
  },
  hook_metadata_set: {
    name: "hook_metadata_set",
    title: "更新插件元数据",
    label: "更新插件自定义元数据",
    description: "在当前会话的 paseo-turn-limit-recovery.custom.* 命名空间写入、更新或删除（null）单个键值，供后续 Hook 条件读取。",
  },
  hook_notify: {
    name: "hook_notify",
    title: "发送 Webhook 通知",
    label: "通过已登记 Webhook 发送通知",
    description: "向插件已登记的 Webhook 目标发送通知正文，不暴露目标 URL 或凭据，并受每小时限频保护。",
  },
  hook_status: {
    name: "hook_status",
    title: "查看规则执行状态",
    label: "查看恢复与规则执行状态",
    description: "只读查看当前会话的恢复阶段、近期恢复次数和最近 10 条规则执行摘要。",
  },
};

export const customToolMetadataKeyPattern = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;

export function isValidCustomToolMetadataKey(key: string): boolean {
  if (!customToolMetadataKeyPattern.test(key)) return false;
  return !key.split(".").some(part => part === "__proto__" || part === "constructor" || part === "prototype");
}
