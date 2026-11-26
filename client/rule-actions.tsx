import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { eventActions, isStartup, permissionBinding, type ActionKind, type HookEvent } from "../shared/event-catalog";
import { isFeedback, newAction, newStepId, stepIdentity } from "../shared/rules";
import { newHookAction, type HookAction, type Target } from "../shared/hook-actions";
import type { ActionTemplate } from "../shared/action-templates";
import { ActionParameters, ActionTemplatePicker, actionLabels } from "./action-parameters";
import { RuleButton, RuleCard } from "./rule-form";
import { RuleSelect } from "./rule-select";

export function RuleActions({ actions, event, targets, templates, theme, disabled = false, compact, change }: {
  actions: HookAction[]; event: HookEvent | "failed"; targets: Target[]; templates: ActionTemplate[];
  theme: PluginSurfaceProps["theme"]; disabled?: boolean; compact: boolean; change(actions: HookAction[]): void;
}) {
  const steps = actions.map((action, i) => ({ ...action, stepId: stepIdentity(action, i) }));
  const feedback = steps.every(isFeedback);
  const canCombine = isStartup(event) || event === "failed" || feedback;
  const fresh = (type: ActionKind) => event === "failed" && (type === "continue" || type === "command" || type === "prompt")
    ? newAction(type) : newHookAction(type, targets);
  const move = (from: number, to: number) => {
    const next = [...steps];
    [next[from], next[to]] = [next[to], next[from]];
    change(next);
  };
  return <>
    {steps.map((action, i) => {
      const type = action.type === "compact" ? "command" : action.type;
      const choices = eventActions[event].filter(kind => steps.length === 1 || isStartup(event) ||
        (isFeedback({ type: kind }) === feedback));
      const update = (next: HookAction) => change(steps.map((old, n) => i === n ? { ...next, stepId: old.stepId } : old));
      const select = (kind: ActionKind) => {
        if (kind === type) return;
        const next = fresh(kind);
        if (event !== "failed" && ("text" in action || "prompt" in action)) {
          const value = "text" in action ? action.text : action.prompt;
          if ("text" in next) { next.text = value; next.substitute = action.substitute; }
          if ("prompt" in next) { next.prompt = value; next.substitute = action.substitute; }
        }
        update(next);
      };
      const compatible = templates.filter(t => choices.some(kind => kind === (t.action.type === "compact" ? "command" : t.action.type)));
      return <RuleCard theme={theme} key={action.stepId}>
        <ActionTemplatePicker event={event} templates={compatible} targets={targets} theme={theme} disabled={disabled} onApply={update} />
        <View style={{ flexDirection: "row", flexWrap: compact ? "wrap" : "nowrap", alignItems: "center", gap: 8 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, minWidth: 16 }}>{i + 1}</Text>
          <View style={{ flex: 1, minWidth: 160 }}>
            <RuleSelect label="操作类型" value={type} options={choices.map(value => ({value, label: actionLabels[value]}))}
              disabled={disabled} theme={theme} onSelect={select} />
          </View>
          {canCombine && <View style={{ flexDirection: "row", gap: 6 }}>
            <RuleButton label="上移" theme={theme} disabled={disabled || i === 0} onPress={() => move(i, i - 1)} />
            <RuleButton label="下移" theme={theme} disabled={disabled || i === steps.length - 1} onPress={() => move(i, i + 1)} />
            <RuleButton label="删除" theme={theme} disabled={disabled || steps.length === 1} onPress={() => change(steps.filter((_, n) => i !== n))} />
          </View>}
        </View>
        {action.type === "permission" && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{permissionBinding.description}</Text>}
        <ActionParameters event={event} action={action} theme={theme} targets={targets} change={update} />
      </RuleCard>;
    })}
    {canCombine && <View style={{ flexDirection: "row" }}>
      <RuleButton theme={theme} label="＋ 添加动作" disabled={disabled || steps.length >= 8}
        onPress={() => change([...steps, { ...fresh(isStartup(event) ? "instruction" : feedback ? "notify" : "continue"), stepId: newStepId() }])} />
    </View>}
  </>;
}
