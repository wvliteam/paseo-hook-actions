import { uiText } from "../shared/i18n";
import { useI18n } from "./i18n";
import { useContext, useState } from "react";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { canAppendAction, canPlaceActions, canonicalType, mustEndChain } from "../shared/action-bindings";
import { bindShortcut, shortcutIdFor, shortcutIssue, templateTimings, type ActionTemplate } from "../shared/action-templates";
import { cloneJsonConfig } from "../shared/clone-json-config";
import { builtinToolNames, builtinTools } from "../shared/builtin-tools";
import { eventActions, eventNames, extraActionNames, type ActionKind, type HookEvent } from "../shared/event-catalog";
import { newHookAction, supportsAction, type HookAction, type Target } from "../shared/hook-actions";
import { isCompactAction, newAction, newStepId, stepIdentity } from "../shared/rules";
import { ActionParameters, actionLabels } from "./action-parameters";
import { initialMetadataKey } from "./metadata-editor";
import { clearPendingFields, pendingFieldId, PendingRuleInputContext } from "./modal-dirty-guard";
import { stepIssue } from "./hook-draft";
import { RuleButton, RuleCard } from "./rule-form";
import { ActionMenuButton, RuleSelect } from "./rule-select";
import { shortcutSummary } from "./shortcut-summary";
import { actionChoice } from "./select-copy";

type Timing = HookEvent | "failed";
type Choice = { value: string; label: string; description: string; action: HookAction; template?: ActionTemplate; openInline?: boolean };

const builtinToolMenuLabels: Record<typeof builtinToolNames[number], string> = {
  session_context: "内置 · 添加会话信息工具",
  hook_metadata_get: "内置 · 添加读取元数据工具",
  hook_metadata_set: "内置 · 添加更新元数据工具",
  hook_notify: "内置 · 添加 Webhook 通知工具",
  hook_status: "内置 · 添加规则状态查询工具",
};

function systemActions(event: Timing, targets: Target[], locale?: string): Choice[] {
  const tx = (source: string) => uiText(source, locale);
  const allowed = new Set<ActionKind>(eventActions[event]);
  const toolChoices = builtinToolNames.map(name => ({
    value: name === "session_context" ? "system:tool" : `system:tool:${name}`,
    label: tx(builtinToolMenuLabels[name]),
    action: { type: "tool" as const, name },
    toolDescription: tx(builtinTools[name].description) + tx(" 工具名：") + name + "。",
  }));
  const items: Array<{ value: string; label: string; action: HookAction; toolDescription?: string; openInline?: boolean }> = [
    { value: "system:compact", label: tx("内置 · 压缩上下文"), action: newAction("command") },
    { value: "system:continue", label: tx("内置 · 发送接续提示"), action: event === "failed" ? newAction("continue") : newHookAction("continue") },
    { value: "system:prompt", label: tx("自定义 · 发送提示"), action: newHookAction("prompt"), openInline: true },
    { value: "system:note", label: tx("内置 · 添加时间线备注"), action: newHookAction("note") },
    { value: "system:notify", label: tx("自定义 · 发送 Webhook 通知"), action: newHookAction("notify", targets), openInline: true },
    { value: "system:metadata.set", label: tx("自定义 · 更新元数据"), action: newHookAction("metadata.set"), openInline: true },
    { value: "system:instruction", label: tx("内置 · 追加启动说明"), action: newHookAction("instruction") },
    { value: "system:env", label: tx("自定义 · 设置环境变量"), action: newHookAction("env"), openInline: true },
    ...toolChoices,
    { value: "system:mcp", label: tx("自定义 · 添加 MCP 服务"), action: newHookAction("mcp", targets), openInline: true },
    { value: "system:permission", label: tx("内置 · 拒绝工具权限"), action: newHookAction("permission") },
    { value: "system:config", label: tx("自定义 · 设置会话配置"), action: newHookAction("config"), openInline: true },
    { value: "system:message", label: tx("内置 · 应答消息"), action: newHookAction("message"), openInline: true },
    { value: "system:workspaceTitle", label: tx("自定义 · 设置工作区标题"), action: newHookAction("workspaceTitle"), openInline: true },
    { value: "system:workspaceWarning", label: tx("自定义 · 显示归档警告"), action: newHookAction("workspaceWarning"), openInline: true },
    ...(["worktreeSet", "deny", "requirePath", "wrap"] as const).map(type => ({
      value: `system:${type}`,
      label: tx("自定义 · ") + tx(extraActionNames[type]),
      action: newHookAction(type),
      openInline: true,
    })),
  ];
  return items
    .filter(item => allowed.has(canonicalType(item.action) as ActionKind))
    .map(({ toolDescription, ...choice }) => ({
      ...choice,
      description: toolDescription ?? ((choice.action.type === "permission" ? tx("以拒绝应答当前工具权限请求。") : "") + actionChoice(choice.action.type, locale, event).description),
    }));
}

// Only the fixed, scalar system defaults can be identified by their exact parameters.
// User shortcuts are always identified by their persisted ID.
function systemSignature(action: HookAction) {
  const normalized = isCompactAction(action) ? { ...action, type: "command", command: "compact" } : action;
  const params = Object.entries(normalized).filter(([key, value]) => key !== "stepId" && value !== undefined &&
    !(key === "completion" && value === "turn_finished"));
  return JSON.stringify(params.sort(([left], [right]) => left.localeCompare(right)));
}

import { detachShortcutStep } from "./hook-editor-state";

export function RuleActions({ actions, event, targets, templates, theme, disabled = false, compact, change }: {
  actions: HookAction[]; event: Timing; targets: Target[]; templates: ActionTemplate[];
  theme: PluginSurfaceProps["theme"]; disabled?: boolean; compact: boolean; change(actions: HookAction[]): void;
}) {
  const { tx, locale, builtin } = useI18n();
  const [editingStepId, setEditingStepId] = useState<string | null>(null);
  const pendingInputs = useContext(PendingRuleInputContext);
  const metadataKeyId = (stepId: string) => pendingFieldId(["metadata-key", event, stepId]);
  const setMetadataKey = (stepId: string, value: string | undefined) => pendingInputs?.set(metadataKeyId(stepId), value);
  const systems = systemActions(event, targets, locale);
  const library = new Map(templates.map(entry => [shortcutIdFor(entry), entry]));
  const stored = actions.map((action, index) => ({ ...action, stepId: stepIdentity(action, index) }));
  const steps = stored.map(step => {
    const entry = step.shortcutId && library.get(step.shortcutId);
    return entry ? bindShortcut(entry, step.stepId) : step;
  });
  const issues = stored.map((step, index) => {
    if (step.shortcutId) {
      const entry = library.get(step.shortcutId);
      if (!entry) return tx("引用的已保存动作已不可用，请重新选择。");
      const issue = shortcutIssue(entry, targets);
      if (issue) return issue;
    }
    const incompatible = stepIssue(event, steps[index]);
    return incompatible ?? (!step.shortcutId ? shortcutIssue({ name: "当前配置", action: step }, targets) : undefined);
  });
  const choices: Choice[] = [
    ...templates.filter(entry => !shortcutIssue(entry, targets) && !stepIssue(event, entry.action)).map(template => ({
      value: "user:" + shortcutIdFor(template), label: template.name, action: template.action, template,
      description: tx("已保存动作 · ") + actionChoice(template.action.type, locale, event).label + "。" + actionChoice(template.action.type, locale, event).description +
        tx(" 适用时机：") + templateTimings.filter(timing => supportsAction(timing, template.action)).map(timing => tx(eventNames[timing])).join("、") + "。",
    })),
    ...systems,
  ];
  const materialize = (choice: Choice, stepId: string) => choice.template
    ? bindShortcut(choice.template, stepId) : { ...cloneJsonConfig(choice.action), stepId };
  const appendChoices = choices.filter(choice => canAppendAction(event, steps, choice.action));
  const moved = <T,>(rows: T[], from: number, to: number): T[] => {
    const next = [...rows];
    [next[from], next[to]] = [next[to], next[from]];
    return next;
  };
  const replacements = (index: number) => choices.filter(choice => {
    const next = steps.map((action, i) => index === i ? choice.action : action);
    if (canPlaceActions(event, next)) return true;
    // A hook switch can invalidate multiple steps together. Permit one repair at
    // a time while checking the other valid steps and the terminal-step guard.
    const terminal = mustEndChain(choice.action);
    return !!issues[index] && (!terminal || index === steps.length - 1) &&
      canPlaceActions(event, next.filter((_, i) => i === index || !issues[i]));
  });
  return <>
    {steps.map((action, i) => {
      const step = stored[i];
      const inputScope = ["step", event, step.stepId];
      const entry = step.shortcutId && library.get(step.shortcutId);
      const system = !step.shortcutId && systems.find(choice => systemSignature(choice.action) === systemSignature(action));
      const selected = step.shortcutId ? "user:" + step.shortcutId : system ? system.value : "";
      const display = entry ? entry.name : step.shortcutId ? tx("已保存动作已不可用") :
        system ? system.label : tx("自定义 · ") + (tx(actionLabels[canonicalType(action)]) ?? action.type);
      const options = replacements(i);
      const inlineEditable = !step.shortcutId && !isCompactAction(action);
      const isExpanded = inlineEditable && editingStepId === step.stepId;
      // Metadata literals keep their input text and selected type locally while
      // the user types. Keep these controls mounted when folding the step.
      const mountParameters = isExpanded || (inlineEditable && action.type === "metadata.set");
      const invalidMetadata = action.type === "metadata.set" && !!issues[i];
      return <RuleCard theme={theme} key={step.stepId}>
        <View style={{ flexDirection: "row", flexWrap: compact ? "wrap" : "nowrap", alignItems: "center", gap: 10 }}>
          <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface0, alignItems: "center", justifyContent: "center" }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{i + 1}</Text>
          </View>
          <View style={{ flex: 1, minWidth: 150 }}>
            <RuleSelect label={tx("执行动作")} value={selected} displayValue={display} description={actionChoice(action.type, locale, event).description} options={options} disabled={disabled || !options.length} theme={theme}
              onSelect={id => {
                if (id === selected) return;
                const choice = options.find(item => item.value === id);
                if (choice) {
                  setMetadataKey(step.stepId, undefined);
                  clearPendingFields(pendingInputs, inputScope);
                  change(stored.map((old, n) => n === i ? materialize(choice, step.stepId) : old));
                  setEditingStepId(choice.openInline ? step.stepId : null);
                }
              }} />
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {inlineEditable && <RuleButton label={isExpanded ? tx("收起参数") : tx("编辑参数")} theme={theme} disabled={disabled}
              onPress={() => setEditingStepId(isExpanded ? null : step.stepId)} />}
            {!!step.shortcutId && !!entry && !isCompactAction(action) && <RuleButton label={tx("转为内联编辑")} theme={theme} disabled={disabled}
              onPress={() => {
                change(stored.map((old, n) => n === i ? detachShortcutStep(action, step.stepId) : old));
                setEditingStepId(step.stepId);
              }} />}
            {steps.length > 1 && <>
              <RuleButton label={tx("上移")} theme={theme} disabled={disabled || i === 0 || !canPlaceActions(event, moved(steps, i, i - 1))} onPress={() => change(moved(stored, i, i - 1))} />
              <RuleButton label={tx("下移")} theme={theme} disabled={disabled || i === steps.length - 1 || !canPlaceActions(event, moved(steps, i, i + 1))} onPress={() => change(moved(stored, i, i + 1))} />
            </>}
            {(steps.length > 1 || issues[i]) && <RuleButton label={tx("删除")} theme={theme} disabled={disabled} onPress={() => {
              if (editingStepId === step.stepId) setEditingStepId(null);
              setMetadataKey(step.stepId, undefined);
              clearPendingFields(pendingInputs, inputScope);
              change(stored.filter((_, n) => i !== n));
            }} />}
          </View>
        </View>
        {!!issues[i] && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{tx("步骤")}{i + 1} · {builtin(issues[i] || "")}</Text>}
        {mountParameters && <View style={{
          display: isExpanded ? "flex" : "none",
          paddingTop: 6,
          borderTopWidth: 1,
          borderColor: theme.colors.border,
        }}>
          <ActionParameters scope={inputScope} action={action} event={event} targets={targets} theme={theme}
            metadataKeyDraft={pendingInputs && action.type === "metadata.set" ? {
              value: pendingInputs.values.get(metadataKeyId(step.stepId)) ?? initialMetadataKey(action.patch),
              onChange: value => setMetadataKey(step.stepId, value === initialMetadataKey(action.patch) ? undefined : value),
              onAdded: () => setMetadataKey(step.stepId, undefined),
            } : undefined}
            change={updated => change(stored.map((old, n) => n === i ? { ...updated, stepId: step.stepId } : old))} />
        </View>}
        {!isExpanded && !invalidMetadata && (!step.shortcutId || entry) && <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 19 }}>{shortcutSummary(action, locale, event)}</Text>}
      </RuleCard>;
    })}
    {appendChoices.length > 0 && <ActionMenuButton label={tx("添加动作")} accessibilityLabel={tx("＋ 添加动作")} options={appendChoices} theme={theme} disabled={disabled}
      onSelect={id => {
        const choice = appendChoices.find(item => item.value === id);
        if (choice) {
          const nextId = newStepId();
          change([...stored, materialize(choice, nextId)]);
          if (choice.openInline) setEditingStepId(nextId);
        }
      }} />}
  </>;
}
