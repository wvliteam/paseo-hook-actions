import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { actionTypes, commandOptions } from "../shared/rules";
import { templateTimings, copyTemplateAction, type ActionTemplate } from "../shared/action-templates";
import { eventActions, extraActionNames, fieldKeys, type HookEvent } from "../shared/event-catalog";
import { supportsAction, type HookAction, type Target } from "../shared/hook-actions";
import { RuleInput, TemplateFields } from "./rule-form";
import { RuleSelect } from "./rule-select";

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

export function ActionParameters({ action, event, theme, targets, change }: { action: HookAction; event?: HookEvent | "failed"; theme: Theme; targets: Target[]; change(a: HookAction): void }) {
  const input = (label: string, value: string, edit: (s: string) => void, multi = false) =>
    <Field label={label} value={value} theme={theme} onChange={edit} multi={multi} />;
  const keys = event ? fieldKeys(event) : [...new Set(templateTimings
    .filter(timing => (eventActions[timing] as readonly string[]).includes(action.type))
    .flatMap(timing => fieldKeys(timing)))];
  const targetIds = targets.filter(t => t.kind === (action.type === "notify" ? "webhook" : "mcp")).map(t => t.id);
  return <View style={{ gap: 8 }}>
    {"text" in action && input(action.type === "note" ? "备注文本" : action.type === "notify" ? "通知正文" : "启动说明",
      action.text, text => change({ ...action, text }), true)}
    {"prompt" in action && input(action.type === "continue" ? "Continue 提示" : "Prompt 文本", action.prompt, prompt => change({ ...action, prompt }), true)}
    {("text" in action || "prompt" in action) && <TemplateFields keys={keys} theme={theme} substitute={action.substitute}
      onToggle={() => change({ ...action, substitute: !action.substitute })}
      onInsert={token => change("prompt" in action ? { ...action, prompt: action.prompt + token } : { ...action, text: action.text + token })} />}
    {"target" in action && <RuleSelect label={action.type === "notify" ? "通知目标" : "MCP 服务"} value={action.target}
      options={[...(!event ? [{ value: "", label: "使用时选择" }] : []),
        ...targetIds.map(value => ({ value, label: value }))]}
      displayValue={action.target && !targetIds.includes(action.target) ? action.target + "（已失效）" : undefined}
      theme={theme} onSelect={target => change({ ...action, target })} />}
    {action.type === "notify" && input("每个会话每小时最多通知次数（可选）", action.maxPerHour === undefined ? "" : String(action.maxPerHour),
      value => change({ ...action, maxPerHour: value.trim() ? Number(value) : undefined }))}
    {action.type === "env" && <>{input("变量名", action.key, key => change({ ...action, key }))}{input("变量值", action.value, value => change({ ...action, value }))}</>}
    {action.type === "tool" && <Picker label="工具" value={action.name} choices={["session_context"]} labels={{ session_context: "读取当前会话信息" }} theme={theme} change={() => {}} />}
    {(action.type === "command" || action.type === "compact") && <RuleSelect label="命令参数" value="compact" options={commandOptions} theme={theme}
      onSelect={command => change({ type: "command", command })} />}
    {action.type === "permission" && <>
      <Picker label="回应方式" theme={theme} value={action.decision} choices={["allow","deny","option"]} labels={{allow:"允许",deny:"拒绝",option:"选择请求提供的选项"}}
        change={value => change({ type: "permission", decision: value as typeof action.decision })} />
      {action.decision === "option" && input("选项 ID", action.option ?? "", option => change({ ...action, option }))}
      {action.decision === "deny" && input("拒绝理由（可选）", action.reason ?? "", reason => change({ ...action, reason }))}
    </>}
  </View>;
}

export function ActionTemplatePicker({ templates, event, theme, targets = [], disabled = false, onApply }: {
  templates: ActionTemplate[]; event: HookEvent | "failed"; theme: Theme; targets?: Target[]; disabled?: boolean; onApply(action: HookAction): void;
}) {
  const compatible = templates.filter(template => supportsAction(event, template.action));
  if (!compatible.length) return null;
  return <RuleSelect label="套用动作模板" value="" displayValue="选择模板以填入参数" theme={theme} disabled={disabled}
    options={compatible.map(t => ({ value: t.name, label: t.name }))}
    onSelect={name => {
      const template = compatible.find(t => t.name === name);
      if (template) onApply(copyTemplateAction(template, targets));
    }} />;
}
