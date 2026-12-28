import { useI18n } from "./i18n";
import { useContext, useState } from "react";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import type { ActionTemplate } from "../shared/action-templates";
import type { ActionList, Target } from "../shared/hook-actions";
import { actionListBindingIssue, actionListCopy, bindRuleActionList, detachRuleActionList, type ActionListRule } from "./action-list-state";
import { RuleSelect } from "./rule-select";
import { clearPendingFields, PendingRuleInputContext } from "./modal-dirty-guard";

export function ActionListBinding<R extends ActionListRule>({ rule, lists, templates, targets, theme, disabled, change }: {
  rule: R; lists: ActionList[]; templates: ActionTemplate[]; targets: Target[]; theme: PluginSurfaceProps["theme"]; disabled?: boolean; change(rule: R): void;
}) {
  const { tx, locale, builtin } = useI18n();
  const [error, setError] = useState("");
  const pendingInputs = useContext(PendingRuleInputContext);
  const current = lists.find(list => list.id === rule.actionListId);
  const compatible = lists.filter(list => !actionListBindingIssue(rule, list, templates, targets));
  const issue = rule.actionListId ? current ? actionListBindingIssue(rule, current, templates, targets) : tx(actionListCopy.missing) : undefined;
  return <View style={{ gap: 6 }}>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx(actionListCopy.source)}</Text>
    <RuleSelect label={tx(actionListCopy.source)} value={rule.actionListId ?? ""} displayValue={current?.name ?? (rule.actionListId || tx(actionListCopy.inline))} theme={theme} disabled={disabled}
      options={[
        { value: "", label: tx(actionListCopy.inline) },
        ...compatible.map(list => ({
          value: list.id,
          label: list.name,
          subtitle: `${list.id} · ${tx("修订 {{p0}}", { p0: list.revision })}`,
        })),
      ]}
      onSelect={id => {
        setError("");
        if (id === (rule.actionListId ?? "")) return;
        const selected = lists.find(list => list.id === id);
        const result = id ? selected ? bindRuleActionList(rule, selected, templates, targets) : { error: tx(actionListCopy.missing) } : detachRuleActionList(rule, lists);
        if (result.values) {
          if (id) {
            const timing = "event" in rule ? rule.event : "failed";
            clearPendingFields(pendingInputs, ["step", timing]);
            clearPendingFields(pendingInputs, ["metadata-key", timing]);
          }
          change(result.values);
        }
        else setError(result.error ?? tx(actionListCopy.missing));
      }} />
    {rule.actionListId && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{tx(actionListCopy.inlineHint)}</Text>}
    {!!(error || issue) && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{builtin(error || issue || "")}</Text>}
  </View>;
}
