import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { actionTypes, commandOptions } from "../shared/rules";
import { templateTimings } from "../shared/action-templates";
import { eventActions, extraActionNames, fieldKeys } from "../shared/event-catalog";
import type { HookAction, Target } from "../shared/hook-actions";
import { RuleInput } from "./rule-form";
import { RuleSelect } from "./rule-select";
import { MetadataEditor } from "./metadata-editor";
import { RadioGroup } from "./ui-primitives";
import { ValueSourceEditor } from "./value-source";
import { templateSpec, type ValueSpec, type ValueType } from "../shared/value-spec";

type Theme = PluginSurfaceProps["theme"];
export const actionLabels: Record<string, string> = { ...Object.fromEntries(actionTypes.map(t => [t.value, t.label])), ...extraActionNames };

export function Field({ label, value, onChange, theme, multi = false }: { label: string; value: string; onChange(v: string): void; theme: Theme; multi?: boolean }) {
  return <View style={{ gap: 4 }}>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
    <RuleInput theme={theme} label={label} value={value} onChange={onChange} multiline={multi} />
  </View>;
}

export function Picker({ label, value, choices, labels, theme, change }: {
  label: string; value: string; choices: readonly string[]; labels?: Record<string, string>; theme: Theme; change(value: string): void;
}) {
  return <RuleSelect label={label} value={value} options={choices.map(id => ({ value: id, label: labels?.[id] ?? id }))}
    theme={theme} onSelect={change} />;
}

function ReadOnlyField({ label, value, theme }: { label: string; value: string; theme: Theme }) {
  return <View style={{ minHeight: 44, justifyContent: "center", gap: 2, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 14 }}>{label}</Text>
    <Text style={{ color: theme.colors.foreground, fontSize: 13, lineHeight: 18 }}>{value}</Text>
  </View>;
}

export function ActionParameters({ action, theme, targets, change }: { action: HookAction; theme: Theme; targets: Target[]; change(a: HookAction): void }) {
  const input = (label: string, value: string, edit: (s: string) => void, multi = false) =>
    <Field label={label} value={value} theme={theme} onChange={edit} multi={multi} />;
  const keys = [...new Set(templateTimings
    .filter(timing => (eventActions[timing] as readonly string[]).includes(action.type))
    .flatMap(timing => fieldKeys(timing, "parameter")))];
  function source(label: string, key: "prompt" | "text" | "reason" | "value" | "maxPerHour", raw: string | number | undefined, type: ValueType, multi = false) {
    const parameters = "params" in action ? action.params : undefined;
    const spec: ValueSpec = parameters?.[key] ?? (("substitute" in action && action.substitute && (key === "prompt" || key === "text"))
      ? templateSpec(String(raw ?? "")) : { kind: "literal", value: raw ?? "" });
    const update = (next: ValueSpec | undefined, fixed?: string | number) => {
      const params = { ...parameters };
      if (next) params[key] = next;
      else delete params[key];
      const result: Record<string, unknown> = { ...action };
      if (fixed === undefined) delete result[key];
      else result[key] = fixed;
      if (Object.keys(params).length) result.params = params;
      else delete result.params;
      if (key === "prompt" || key === "text") delete result.substitute;
      change(result as HookAction);
    };
    const edit = (s: string) => {
      const scalar = type === "number" ? s.trim() ? Number(s) : undefined : s;
      update(undefined, scalar);
    };
    return <ValueSourceEditor label={label} value={spec} expectedType={type} fieldIds={keys} theme={theme}
      change={next => next.kind === "literal" ? update(undefined, typeof next.value === "number" ? next.value : String(next.value ?? "")) :
        update(next, key === "text" || key === "prompt" || key === "value" ? "" : undefined)}
      literalControl={input(label, String(spec.kind === "literal" ? spec.value ?? "" : raw ?? ""), edit, multi)} />;
  }
  const targetIds = targets.filter(t => t.kind === (action.type === "notify" ? "webhook" : "mcp")).map(t => t.id);
  return <View style={{ gap: 8 }}>
    {"text" in action && source(action.type === "note" ? "备注文本" : action.type === "notify" ? "通知正文" : "启动说明", "text", action.text, "string", true)}
    {"prompt" in action && source(action.type === "continue" ? "Continue 提示" : "Prompt 文本", "prompt", action.prompt, "string", true)}
    {(action.type === "prompt" || action.type === "continue") && <RadioGroup label="完成条件" value={action.completion ?? "turn_finished"}
      options={[
        { value: "turn_finished" as const, label: "等待对应轮次成功结束", description: "观察发送后的回合正常结束再继续后续步骤。" },
        { value: "accepted" as const, label: "SDK 接收即结束（仅限末步）", description: "SDK 确认接收消息后立即结束，不可再追加后续步骤。" },
      ]}
      theme={theme} onValueChange={completion => change({ ...action, completion })} />}
    {action.type === "metadata.set" && <MetadataEditor patch={action.patch} fieldIds={keys} theme={theme} change={patch => change({ ...action, patch })} />}
    {"target" in action && <>
      <RuleSelect label={action.type === "notify" ? "通知目标" : "MCP 服务"} value={action.target}
        options={targetIds.map(value => ({ value, label: value }))} disabled={!targetIds.length}
        displayValue={action.target && !targetIds.includes(action.target) ? action.target + "（已失效）" : !targetIds.length ? "尚无可选目标" : undefined}
        theme={theme} onSelect={target => change({ ...action, target })} />
      {!targetIds.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
        请先在动作管理的「管理通知目标和 MCP 服务」中登记{action.type === "notify" ? "通知目标" : "MCP 服务"}。
      </Text>}
    </>}
    {action.type === "notify" && source("每个会话每小时最多通知次数（可选）", "maxPerHour", action.maxPerHour, "number")}
    {action.type === "env" && <>{input("变量名", action.key, key => change({ ...action, key }))}{source("变量值", "value", action.value, "string")}</>}
    {action.type === "tool" && <ReadOnlyField label="工具" value="读取当前会话信息" theme={theme} />}
    {(action.type === "command" || action.type === "compact") && <ReadOnlyField label="命令参数" value={commandOptions[0]?.label ?? "/compact"} theme={theme} />}
    {action.type === "permission" && <>
      <Picker label="回应方式" theme={theme} value={action.decision} choices={["allow","deny","option"]} labels={{allow:"允许",deny:"拒绝",option:"选择请求提供的选项"}}
        change={value => change({ type: "permission", decision: value as typeof action.decision })} />
      {action.decision === "option" && input("选项 ID", action.option ?? "", option => change({ ...action, option }))}
      {action.decision === "option" && action.optionDenyReason !== undefined && input("旧选项的拒绝理由", action.optionDenyReason, optionDenyReason => change({ ...action, optionDenyReason }))}
      {action.decision === "deny" && source("拒绝理由（可选）", "reason", action.reason, "string")}
    </>}
  </View>;
}
