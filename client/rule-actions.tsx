import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { canAppendAction, canPlaceActions, canonicalType, completionFor } from "../shared/action-bindings";
import { bindShortcut, shortcutIdFor, shortcutIssue, templateTimings, type ActionTemplate } from "../shared/action-templates";
import { builtinTools } from "../shared/builtin-tools";
import { eventNames, type HookEvent } from "../shared/event-catalog";
import { newHookAction, supportsAction, type HookAction, type Target } from "../shared/hook-actions";
import { newAction, newStepId, stepIdentity } from "../shared/rules";
import { actionLabels } from "./action-parameters";
import { stepIssue } from "./hook-draft";
import { RuleButton, RuleCard } from "./rule-form";
import { RuleSelect } from "./rule-select";
import { shortcutSummary } from "./shortcut-summary";
import { actionChoice } from "./select-copy";

type Timing = HookEvent | "failed";
type Choice = { value: string; label: string; description: string; action: HookAction; template?: ActionTemplate };

function systemActions(event: Timing): Choice[] {
  return [
    { value: "system:compact", label: "内置 · 压缩上下文", action: newAction("command") },
    { value: "system:continue", label: "内置 · 发送接续提示", action: event === "failed" ? newAction("continue") : newHookAction("continue") },
    { value: "system:note", label: "内置 · 添加时间线备注", action: newHookAction("note") },
    { value: "system:instruction", label: "内置 · 追加启动说明", action: newHookAction("instruction") },
    { value: "system:tool", label: "内置 · 添加会话信息工具", action: { type: "tool" as const, name: "session_context" as const }, toolDescription: builtinTools.session_context.description + " 工具名：session_context。" },
    { value: "system:tool:hook_metadata_get", label: "内置 · 添加读取元数据工具", action: { type: "tool" as const, name: "hook_metadata_get" as const }, toolDescription: builtinTools.hook_metadata_get.description + " 工具名：hook_metadata_get。" },
    { value: "system:tool:hook_metadata_set", label: "内置 · 添加更新元数据工具", action: { type: "tool" as const, name: "hook_metadata_set" as const }, toolDescription: builtinTools.hook_metadata_set.description + " 工具名：hook_metadata_set。" },
    { value: "system:tool:hook_notify", label: "内置 · 添加 Webhook 通知工具", action: { type: "tool" as const, name: "hook_notify" as const }, toolDescription: builtinTools.hook_notify.description + " 工具名：hook_notify。" },
    { value: "system:tool:hook_status", label: "内置 · 添加规则状态查询工具", action: { type: "tool" as const, name: "hook_status" as const }, toolDescription: builtinTools.hook_status.description + " 工具名：hook_status。" },
    { value: "system:deny", label: "内置 · 拒绝工具权限", action: newHookAction("permission") },
  ].map(({ toolDescription, ...choice }) => ({ ...choice, description: toolDescription ?? ((choice.value === "system:deny" ? "以拒绝应答当前工具权限请求。" : "") + actionChoice(choice.action.type).description) }));
}

// Only the fixed, scalar system defaults can be identified by their exact parameters.
// User shortcuts are always identified by their persisted ID.
function systemSignature(action: HookAction) {
  const normalized = action.type === "compact" ? { ...action, type: "command", command: "compact" } : action;
  const params = Object.entries(normalized).filter(([key, value]) => key !== "stepId" && value !== undefined &&
    !(key === "completion" && value === "turn_finished"));
  return JSON.stringify(params.sort(([left], [right]) => left.localeCompare(right)));
}

export function RuleActions({ actions, event, targets, templates, theme, disabled = false, compact, change }: {
  actions: HookAction[]; event: Timing; targets: Target[]; templates: ActionTemplate[];
  theme: PluginSurfaceProps["theme"]; disabled?: boolean; compact: boolean; change(actions: HookAction[]): void;
}) {
  const systems = systemActions(event);
  const library = new Map(templates.map(entry => [shortcutIdFor(entry), entry]));
  const stored = actions.map((action, index) => ({ ...action, stepId: stepIdentity(action, index) }));
  const steps = stored.map(step => {
    const entry = step.shortcutId && library.get(step.shortcutId);
    return entry ? bindShortcut(entry, step.stepId) : step;
  });
  const issues = stored.map((step, index) => {
    if (step.shortcutId) {
      const entry = library.get(step.shortcutId);
      if (!entry) return "引用的已保存动作已不可用，请重新选择。";
      const issue = shortcutIssue(entry, targets);
      if (issue) return issue;
    }
    const incompatible = stepIssue(event, steps[index]);
    return incompatible ?? (!step.shortcutId ? shortcutIssue({ name: "当前配置", action: step }, targets) : undefined);
  });
  const choices: Choice[] = [
    ...templates.filter(entry => !shortcutIssue(entry, targets)).map(template => ({
      value: "user:" + shortcutIdFor(template), label: template.name, action: template.action, template,
      description: "已保存动作 · " + actionChoice(template.action.type).label + "。" + actionChoice(template.action.type).description +
        " 适用时机：" + templateTimings.filter(timing => supportsAction(timing, template.action)).map(timing => eventNames[timing]).join("、") + "。",
    })),
    ...systems,
  ].filter(choice => !stepIssue(event, choice.action));
  const materialize = (choice: Choice, stepId: string) => choice.template
    ? bindShortcut(choice.template, stepId) : { ...choice.action, stepId };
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
    const terminal = ["accepted", "request_submitted"].includes(completionFor(choice.action));
    return !!issues[index] && (!terminal || index === steps.length - 1) &&
      canPlaceActions(event, next.filter((_, i) => i === index || !issues[i]));
  });
  return <>
    {steps.map((action, i) => {
      const step = stored[i];
      const entry = step.shortcutId && library.get(step.shortcutId);
      const system = !step.shortcutId && systems.find(choice => systemSignature(choice.action) === systemSignature(action));
      const selected = step.shortcutId ? "user:" + step.shortcutId : system ? system.value : "";
      const display = entry ? entry.name : step.shortcutId ? "已保存动作已不可用" :
        system ? system.label : "当前配置 · " + (actionLabels[canonicalType(action)] ?? action.type);
      const options = replacements(i);
      return <RuleCard theme={theme} key={step.stepId}>
        <View style={{ flexDirection: "row", flexWrap: compact ? "wrap" : "nowrap", alignItems: "center", gap: 10 }}>
          <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface0, alignItems: "center", justifyContent: "center" }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{i + 1}</Text>
          </View>
          <View style={{ flex: 1, minWidth: 150 }}>
            <RuleSelect label="执行动作" value={selected} displayValue={display} description={actionChoice(action.type).description} options={options} disabled={disabled || !options.length} theme={theme}
              onSelect={id => {
                if (id === selected) return;
                const choice = options.find(item => item.value === id);
                if (choice) change(stored.map((old, n) => n === i ? materialize(choice, step.stepId) : old));
              }} />
          </View>
          {(steps.length > 1 || issues[i]) && <View style={{ flexDirection: "row", gap: 6 }}>
            {steps.length > 1 && <>
              <RuleButton label="上移" theme={theme} disabled={disabled || i === 0 || !canPlaceActions(event, moved(steps, i, i - 1))} onPress={() => change(moved(stored, i, i - 1))} />
              <RuleButton label="下移" theme={theme} disabled={disabled || i === steps.length - 1 || !canPlaceActions(event, moved(steps, i, i + 1))} onPress={() => change(moved(stored, i, i + 1))} />
            </>}
            <RuleButton label="删除" theme={theme} disabled={disabled} onPress={() => change(stored.filter((_, n) => i !== n))} />
          </View>}
        </View>
        {!!issues[i] && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>步骤 {i + 1} · {issues[i]}</Text>}
        {(!step.shortcutId || entry) && <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 19 }}>{shortcutSummary(action)}</Text>}
      </RuleCard>;
    })}
    {appendChoices.length > 0 && <RuleSelect label="添加动作" buttonText="＋ 添加动作" value="" options={appendChoices} theme={theme} disabled={disabled}
      onSelect={id => {
        const choice = appendChoices.find(item => item.value === id);
        if (choice) change([...stored, materialize(choice, newStepId())]);
      }} />}
  </>;
}
