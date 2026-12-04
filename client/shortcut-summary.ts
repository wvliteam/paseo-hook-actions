import { uiText } from "../shared/i18n";
import { builtinTools } from "../shared/builtin-tools";
import type { HookAction } from "../shared/hook-actions";
import { templateText, type ValueSpec } from "../shared/value-spec";

function valueText(spec: ValueSpec, locale?: string) {
  const tx = (source: string) => uiText(source, locale);
  switch (spec.kind) {
    case "field": return tx("事件字段 ") + spec.fieldId;
    case "template": return tx("文本模板 ") + templateText(spec);
    case "literal": return JSON.stringify(spec.value);
  }
}

function parameter(action: HookAction, key: string, literal: string | number | undefined, missing = "待填写", locale?: string) {
  const tx = (source: string) => uiText(source, locale);
  const source = action.params?.[key];
  if (source) return valueText(source, locale);
  if (literal === undefined || literal === "") return tx(missing);
  if ("substitute" in action && action.substitute && (key === "text" || key === "prompt")) return tx("文本模板 ") + literal;
  return String(literal);
}

export function shortcutSummary(action: HookAction, locale?: string): string {
  const tx = (source: string) => uiText(source, locale);
  switch (action.type) {
    case "compact":
    case "command": return "/compact";
    case "prompt":
    case "continue": return [
      tx("提示内容 · ") + parameter(action, "prompt", action.prompt, undefined, locale),
      tx("完成条件 · ") + (action.completion === "accepted" ? tx("宿主接收后结束（仅末步）") : tx("等待该轮次成功结束")),
    ].join("\n");
    case "note": return tx("备注 · ") + parameter(action, "text", action.text, undefined, locale);
    case "instruction": return tx("启动说明 · ") + parameter(action, "text", action.text, undefined, locale);
    case "notify": return [
      tx("通知目标 · ") + (action.target || tx("待选择")),
      tx("正文 · ") + parameter(action, "text", action.text, undefined, locale),
      tx("通知上限（次/小时/规则/会话） · ") + parameter(action, "maxPerHour", action.maxPerHour, tx("不限"), locale),
    ].join("\n");
    case "env": return tx("变量名 · ") + (action.key || tx("待填写")) + tx("\n变量值 · ") + parameter(action, "value", action.value, '""', locale);
    case "mcp": return tx("MCP 服务 · ") + (action.target || tx("待选择"));
    case "tool": return tx("工具 · ") + ((builtinTools[action.name]?.title ? tx(builtinTools[action.name]?.title!) : undefined) ?? action.name) + "（" + action.name + "）";
    case "permission": {
      if (action.decision === "allow") return tx("处理方式 · 允许");
      if (action.decision === "deny") return tx("处理方式 · 拒绝\n拒绝理由 · ") + parameter(action, "reason", action.reason, tx("未设置"), locale);
      return [tx("处理方式 · 按选项 ID"), tx("选项 ID · ") + (action.option || tx("待填写")),
        ...(action.optionDenyReason ? [tx("选项拒绝时的理由 · ") + action.optionDenyReason] : []),
      ].join("\n");
    }
    case "metadata.set": return Object.entries(action.patch).map(([key, spec]) => key + " · " +
      (spec.kind === "literal" && spec.value === null ? tx("删除（null）") : valueText(spec, locale))).join("\n") || tx("待添加元数据键值");
  }
}
