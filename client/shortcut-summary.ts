import type { HookAction } from "../shared/hook-actions";
import { templateText, type ValueSpec } from "../shared/value-spec";

function valueText(spec: ValueSpec) {
  switch (spec.kind) {
    case "field": return "事件字段 " + spec.fieldId;
    case "template": return "文本模板 " + templateText(spec);
    case "literal": return JSON.stringify(spec.value);
  }
}

function parameter(action: HookAction, key: string, literal: string | number | undefined, missing = "待填写") {
  const source = action.params?.[key];
  if (source) return valueText(source);
  if (literal === undefined || literal === "") return missing;
  if ("substitute" in action && action.substitute && (key === "text" || key === "prompt")) return "文本模板 " + literal;
  return String(literal);
}

export function shortcutSummary(action: HookAction): string {
  switch (action.type) {
    case "compact":
    case "command": return "/compact";
    case "prompt":
    case "continue": return [
      "提示内容 · " + parameter(action, "prompt", action.prompt),
      "完成条件 · " + (action.completion === "accepted" ? "SDK 接收即结束（仅限末步）" : "等待对应轮次成功结束"),
    ].join("\n");
    case "note": return "备注 · " + parameter(action, "text", action.text);
    case "instruction": return "启动说明 · " + parameter(action, "text", action.text);
    case "notify": return [
      "通知目标 · " + (action.target || "待选择"),
      "正文 · " + parameter(action, "text", action.text),
      "每会话每小时最多通知次数 · " + parameter(action, "maxPerHour", action.maxPerHour, "不限"),
    ].join("\n");
    case "env": return "变量名 · " + (action.key || "待填写") + "\n变量值 · " + parameter(action, "value", action.value, '""');
    case "mcp": return "MCP 服务 · " + (action.target || "待选择");
    case "tool": return "工具 · " + action.name;
    case "permission": {
      if (action.decision === "allow") return "回应方式 · 允许";
      if (action.decision === "deny") return "回应方式 · 拒绝\n拒绝理由 · " + parameter(action, "reason", action.reason, "未设置");
      return ["回应方式 · 选择请求提供的选项", "选项 ID · " + (action.option || "待填写"),
        ...(action.optionDenyReason ? ["选项拒绝时的理由 · " + action.optionDenyReason] : []),
      ].join("\n");
    }
    case "metadata.set": return Object.entries(action.patch).map(([key, spec]) => key + " · " +
      (spec.kind === "literal" && spec.value === null ? "删除（null）" : valueText(spec))).join("\n") || "待添加元数据键值";
  }
}
