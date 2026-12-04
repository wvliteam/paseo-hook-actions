import { useI18n } from "./i18n";
import { useState } from "react";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { templateTimings, type ActionTemplate } from "../shared/action-templates";
import { eventNames } from "../shared/event-catalog";
import type { ActionList, HookConfig } from "../shared/hook-actions";
import { actionListCopy, actionListEditingTiming, actionListReferences, deleteActionListDraft, newActionList, saveActionListDraft, type ActionListProtection } from "./action-list-state";
import { RuleActions } from "./rule-actions";
import { RuleButton, RuleCard, RuleFooter, RuleInput } from "./rule-form";
import { RuleEditorScroll, RuleSelect } from "./rule-select";

type Edit = { originalId?: string; draft: ActionList; event: (typeof templateTimings)[number] };

export function ActionListsModal({ open, config, templates, protection, theme, compact, disabled, change, close }: {
  open: boolean; config: HookConfig; templates: ActionTemplate[]; protection: ActionListProtection; theme: PluginSurfaceProps["theme"]; compact: boolean;
  disabled: boolean; change(lists: ActionList[]): void; close(): void;
}) {
  const { tx, locale, builtin } = useI18n();
  const [edit, setEdit] = useState<Edit | null>(null);
  const [error, setError] = useState("");
  const begin = (list?: ActionList) => {
    const draft = list ? structuredClone(list) : newActionList(config.actionLists, protection.reservedIds);
    setError("");
    setEdit({ originalId: list?.id, draft, event: actionListEditingTiming(draft, templates, config.targets ?? []) });
  };
  const apply = () => {
    if (!edit || disabled) return;
    const result = saveActionListDraft(config, templates, edit.draft, edit.originalId, protection);
    if (!result.values) { setError(result.error ?? tx(actionListCopy.unsupported)); return; }
    change(result.values); setEdit(null); setError("");
  };
  const remove = (id: string) => {
    if (disabled) return;
    const result = deleteActionListDraft(config, id, protection);
    if (!result.values) { setError(result.error ?? tx(actionListCopy.missing)); return; }
    change(result.values); setError("");
  };
  return <Modal title={tx(actionListCopy.title)} open={open} onOpenChange={value => { if (!value && !disabled) close(); }}>
    <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
      <RuleEditorScroll theme={theme} compact={compact}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>{tx(actionListCopy.description)}</Text>
        {!!error && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{builtin(error || "")}</Text>}
        {edit ? <View style={{ gap: 14 }}>
          <View style={{ gap: 4 }}><Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx(actionListCopy.id)}</Text>
            <RuleInput label={tx(actionListCopy.id)} value={edit.draft.id} disabled={disabled || !!edit.originalId} theme={theme}
              onChange={id => { setError(""); setEdit({ ...edit, draft: { ...edit.draft, id } }); }} /></View>
          <View style={{ gap: 4 }}><Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx(actionListCopy.name)}</Text>
            <RuleInput label={tx(actionListCopy.name)} value={edit.draft.name} disabled={disabled} theme={theme}
              onChange={name => { setError(""); setEdit({ ...edit, draft: { ...edit.draft, name } }); }} /></View>
          <RuleSelect label={tx(actionListCopy.timing)} value={edit.event} theme={theme} disabled={disabled}
            options={templateTimings.map(event => ({ value: event, label: tx(eventNames[event]) }))}
            onSelect={event => setEdit({ ...edit, event: event as Edit["event"] })} />
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{tx(actionListCopy.timingHint)}</Text>
          <RuleActions actions={edit.draft.actions} event={edit.event} targets={config.targets ?? []} templates={templates} theme={theme} compact={compact} disabled={disabled}
            change={actions => { setError(""); setEdit({ ...edit, draft: { ...edit.draft, actions } }); }} />
          <RuleFooter theme={theme} label={tx(actionListCopy.apply)} error="" disabled={disabled} onConfirm={apply} onCancel={() => { setEdit(null); setError(""); }} />
        </View> : <>
          {!config.actionLists.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{tx(actionListCopy.empty)}</Text>}
          {config.actionLists.map(list => {
            const references = actionListReferences(config, list.id);
            const protectedReference = protection.referencedIds?.includes(list.id);
            return <RuleCard key={list.id} theme={theme}>
              <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>{list.name} · r{list.revision}</Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{list.id} · {list.actions.length} {tx("个步骤 ·")}{references.length} {tx("条规则引用")}</Text>
              {!!references.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{references.map(rule => rule.id).join("、")}</Text>}
              {protectedReference && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx(actionListCopy.protected)}</Text>}
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <RuleButton label={tx(actionListCopy.edit)} theme={theme} disabled={disabled || protectedReference} onPress={() => begin(list)} />
                <RuleButton label={tx(actionListCopy.delete)} theme={theme} disabled={disabled || protectedReference || !!references.length} onPress={() => remove(list.id)} />
              </View>
            </RuleCard>;
          })}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <RuleButton label={tx(actionListCopy.create)} theme={theme} disabled={disabled || config.actionLists.length >= 40} onPress={() => begin()} />
            <RuleButton label={tx(actionListCopy.done)} theme={theme} disabled={disabled} onPress={close} />
          </View>
        </>}
      </RuleEditorScroll>
    </Modal.Content>
  </Modal>;
}
