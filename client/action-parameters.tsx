import { createContext, useContext } from "react";
import { useI18n } from "./i18n";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { builtinToolNames, builtinTools, type BuiltinToolName } from "../shared/builtin-tools";
import { commandOptions, isCompactAction } from "../shared/rules";
import { templateTimings } from "../shared/action-templates";
import { eventActions, eventNames, fieldDefinition, fieldKeys, hasProviderScope, isWorkspaceEvent, type HookEvent } from "../shared/event-catalog";
import { creationConfigKeys, customFieldKeysFromActions, MAX_DENY_REASON_LENGTH, supportsAction, worktreeConfigKeys } from "../shared/hook-actions";
import type { HookAction, Target } from "../shared/hook-actions";
import { RuleButton, RuleInput, RuleStringListInput } from "./rule-form";
import { RuleSelect, type SelectOption } from "./rule-select";
import { MetadataEditor } from "./metadata-editor";
import { RadioGroup } from "./ui-primitives";
import { ValueSourceEditor } from "./value-source";
import type { PendingFieldScope } from "./modal-dirty-guard";
import type { TargetRegistration } from "./target-editor-state";
import { templateSpec, type ValueSpec, type ValueType } from "../shared/value-spec";
import { connectionChoice, environmentActionDescription, targetChoice } from "./select-copy";
export { actionLabels } from "./select-copy";

type Theme = PluginSurfaceProps["theme"];

export const RegisterDraftTarget = createContext<((request: TargetRegistration) => void) | null>(null);

const textLabels = {
  note: "备注文本",
  notify: "通知正文",
  instruction: "启动说明",
  workspaceTitle: "标题文本",
  workspaceWarning: "警告文本",
};

export function Field({ label, value, onChange, theme, multi = false, maxLength }: {
  label: string; value: string; onChange(v: string): void; theme: Theme; multi?: boolean; maxLength?: number;
}) {
  return <View style={{ gap: 4 }}>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
    <RuleInput theme={theme} label={label} value={value} onChange={onChange} multiline={multi} maxLength={maxLength} />
  </View>;
}

export function Picker({ label, value, choices, labels, choice, theme, change }: {
  label: string; value: string; choices: readonly string[]; labels?: Record<string, string>; choice?(value: string): SelectOption; theme: Theme; change(value: string): void;
}) {
  return <RuleSelect label={label} value={value} options={choices.map(id => choice?.(id) ?? ({ value: id, label: labels?.[id] ?? id }))}
    theme={theme} onSelect={change} />;
}

function ReadOnlyField({ label, value, theme }: { label: string; value: string; theme: Theme }) {
  return <View style={{ minHeight: 44, justifyContent: "center", gap: 2, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 14 }}>{label}</Text>
    <Text style={{ color: theme.colors.foreground, fontSize: 13, lineHeight: 18 }}>{value}</Text>
  </View>;
}

export function ActionParameters({ action, event, theme, targets, change, metadataKeyDraft, scope }: {
  action: HookAction; theme: Theme; targets: Target[]; change(a: HookAction): void; scope: PendingFieldScope;
  event?: HookEvent | "failed";
  metadataKeyDraft?: { value: string; onChange(value: string): void; onAdded?(): void };
}) {
  const { tx, locale } = useI18n();
  const registerTarget = useContext(RegisterDraftTarget);
  const input = (label: string, value: string, edit: (s: string) => void, multi = false) =>
    <Field label={label} value={value} theme={theme} onChange={edit} multi={multi} />;
  const workspaceEvent = event && isWorkspaceEvent(event);
  const fieldEvent = event && event !== "failed" && !hasProviderScope(event) ? event : undefined;
  const timingsForFields = fieldEvent ? [fieldEvent] : templateTimings;
  const keys = [...new Set([
    ...timingsForFields
      .filter(timing => (eventActions[timing] as readonly string[]).includes(action.type))
      .flatMap(timing => fieldKeys(timing, "parameter")),
    ...customFieldKeysFromActions([action]).filter(key => !fieldEvent || fieldDefinition(fieldEvent, key, "parameter")),
  ])];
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
    return <ValueSourceEditor scope={[...scope, key]} label={label} value={spec} expectedType={type} fieldIds={keys} event={fieldEvent} theme={theme}
      change={next => next.kind === "literal" ? update(undefined, typeof next.value === "number" ? next.value : String(next.value ?? "")) :
        update(next, key === "text" || key === "prompt" || key === "value" ? "" : undefined)}
      literalControl={<RuleInput label={label} value={String(spec.kind === "literal" ? spec.value ?? "" : raw ?? "")} theme={theme}
        onChange={edit} multiline={multi} maxLength={key === "reason" ? MAX_DENY_REASON_LENGTH : undefined} />} />;
  }
  const targetOptions = targets.filter(t => t.kind === (action.type === "notify" ? "webhook" : "mcp")).map(target => targetChoice(target, locale));
  const targetIds = targetOptions.map(target => target.value);
  return <View style={{ gap: 8 }}>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
      {tx("适用时机：")}{templateTimings.filter(event => supportsAction(event, action)).map(event => tx(eventNames[event])).join("、") || tx("当前字段组合没有共同适用的触发时机，请调整值来源。")}
    </Text>
    {"text" in action && action.type !== "deny" && source(tx(textLabels[action.type]), "text", action.text, "string", true)}
    {"prompt" in action && source(action.type === "continue" ? tx("接续提示内容") : tx("提示内容"), "prompt", action.prompt, "string", true)}
    {(action.type === "prompt" || action.type === "continue") && <RadioGroup label={tx("此步何时完成")} value={action.completion ?? "turn_finished"}
      options={[
        { value: "turn_finished" as const, label: tx("等待该轮次成功结束"), description: tx("该轮次成功结束后再执行下一步。") },
        { value: "accepted" as const, label: tx("宿主接收消息后结束（仅末步）"), description: tx("仅等待消息接收回执，不等待执行结果；不能追加后续步骤。") },
      ]}
      theme={theme} onValueChange={completion => change({ ...action, completion })} />}
    {action.type === "metadata.set" && <MetadataEditor scope={[...scope, "metadata"]} patch={action.patch} fieldIds={keys} event={fieldEvent} theme={theme} keyDraft={metadataKeyDraft} change={patch => change({ ...action, patch })} />}
    {"target" in action && <>
      <RuleSelect label={action.type === "notify" ? tx("通知目标") : tx("MCP 服务")} value={action.target}
        options={targetOptions} disabled={!targetIds.length}
        displayValue={action.target && !targetIds.includes(action.target) ? action.target + tx("（已失效）") : !targetIds.length ? tx("尚无可选目标") : undefined}
        theme={theme} onSelect={target => change({ ...action, target })} />
      {!targetIds.length && registerTarget && (
        <RuleButton
          theme={theme}
          label={action.type === "notify" ? tx("登记目标") : tx("登记 MCP 服务")}
          onPress={() => registerTarget({
            kind: action.type === "notify" ? "webhook" : "mcp",
            select: target => change({ ...action, target }),
          })}
        />
      )}
      {!targetIds.length && !registerTarget && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
        {tx("请先在「动作与目标 → 通知与 MCP」中登记")}{action.type === "notify" ? tx("通知目标") : tx("MCP 服务")}。
      </Text>}
    </>}
    {action.type === "notify" && source(tx("每小时通知上限（可选）"), "maxPerHour", action.maxPerHour, "number")}
    {action.type === "notify" && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{tx(workspaceEvent
      ? "每条规则、每个工作区独立计数，同规则的通知步骤共用额度。提交前预留次数，失败也可能计数；留空不设此上限。"
      : "每条规则、每个会话独立计数，同规则的通知步骤共用额度。提交前预留次数，失败也可能计数；留空不设此上限。")}</Text>}
    {(action.type === "instruction" || action.type === "tool") && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{tx("仅用于本次前台交互式启动，规则必须指定工作区。")}</Text>}
    {(action.type === "env" || action.type === "mcp") && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{tx(action.type === "env"
      ? environmentActionDescription(event)
      : "作用于本次会话创建或启动，规则必须指定工作区。")}</Text>}
    {action.type === "permission" && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{tx("仅应答当前工具权限请求，必须放在最后一步；选项 ID 使用该请求提供的允许或拒绝行为。")}</Text>}
    {action.type === "env" && <>{input(tx("变量名"), action.key, key => change({ ...action, key }))}{source(tx("变量值"), "value", action.value, "string")}</>}
    {action.type === "config" && <>
      <RuleSelect label={tx("会话配置项")} value={action.key}
        options={creationConfigKeys.map(value => connectionChoice("creationConfig", value, locale))}
        theme={theme} onSelect={key => change({ ...action, key })} />
      {input(tx("配置值 ID"), action.value, value => change({ ...action, value }))}
    </>}
    {action.type === "worktreeSet" && <>
      <RuleSelect label={tx("Worktree 配置项")} value={action.key}
        options={worktreeConfigKeys.map(value => connectionChoice("worktreeConfig", value, locale))}
        theme={theme} onSelect={key => change({ ...action, key })} />
      {source(tx("Worktree 配置值"), "value", action.value, "string")}
    </>}
    {action.type === "deny" && <Field label={tx("拒绝理由")} value={action.text} theme={theme} multi maxLength={MAX_DENY_REASON_LENGTH}
      onChange={text => change({ ...action, text })} />}
    {action.type === "requirePath" && input(tx("Worktree 内相对路径"), action.path, path => change({ ...action, path }))}
    {action.type === "wrap" && <>
      {input(tx("启动包装程序绝对路径"), action.executable, executable => change({ ...action, executable }))}
      <RuleStringListInput label={tx("包装参数")} values={action.args} theme={theme} allowEmpty monospace maxItems={Infinity}
        addLabel={tx("添加包装参数")} hint={tx("每项作为原样参数传入，Paseo 在其后追加原程序及参数。")}
        onChange={args => change({ ...action, args })} />
    </>}
    {action.type === "tool" && <Picker label={tx("内置工具")} theme={theme} value={action.name} choices={builtinToolNames}
      choice={value => {
        const tool = builtinTools[value as BuiltinToolName];
        return { value, label: tool ? tx(tool.label) : value, description: (tool ? tx(tool.description) : "") + tx(" 工具名：") + value + "。" };
      }}
      change={name => change({ ...action, name: name as BuiltinToolName })} />}
    {isCompactAction(action) && <ReadOnlyField label={tx("命令")} value={tx(commandOptions[0]?.label) ?? "/compact"} theme={theme} />}
    {action.type === "permission" && <>
      <Picker label={tx("处理方式")} theme={theme} value={action.decision} choices={["allow","deny","option"]} choice={value => connectionChoice("decision", value, locale)}
        change={value => change({ type: "permission", decision: value as typeof action.decision })} />
      {action.decision === "option" && input(tx("选项 ID"), action.option ?? "", option => change({ ...action, option }))}
      {action.decision === "option" && action.optionDenyReason !== undefined && input(tx("兼容配置：选项拒绝说明"), action.optionDenyReason, optionDenyReason => change({ ...action, optionDenyReason }))}
      {action.decision === "deny" && source(tx("拒绝理由（可选）"), "reason", action.reason, "string")}
    </>}
    {action.type === "message" && <>
      <RuleSelect label={tx("处理方式")} value={action.decision}
        options={(["allow", "deny"] as const).map(value => connectionChoice("messageDecision", value, locale))}
        theme={theme} onSelect={decision => change({ ...action, decision, reason: decision === "deny" ? action.reason : undefined })} />
      {action.decision === "deny" && <Field label={tx("拒绝理由（可选）")} value={action.reason ?? ""}
        theme={theme} maxLength={MAX_DENY_REASON_LENGTH} onChange={reason => change({ ...action, reason: reason || undefined })} />}
    </>}
    {(action.type === "permission" || action.type === "message") && action.decision === "deny" &&
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("拒绝理由最多 {{limit}} 字符。", { limit: MAX_DENY_REASON_LENGTH })}</Text>}
  </View>;
}
