import { useI18n } from "./i18n";
import { useRef, useState } from "react";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { templateTimings, type ActionTemplate } from "../shared/action-templates";
import { cloneJsonConfig } from "../shared/clone-json-config";
import { eventNames } from "../shared/event-catalog";
import type { ActionList, HookConfig } from "../shared/hook-actions";
import { actionListCopy, actionListEditingTiming, actionListReferences, deleteActionListDraft, newActionList, saveActionListDraft, type ActionListProtection } from "./action-list-state";
import { serializeDirtySnapshot } from "./config-snapshot";
import { pendingActionIssue, useDirtyModalGuard } from "./modal-dirty-guard";
import { RuleActions } from "./rule-actions";
import { RuleButton, RuleCard, RuleFooter, RuleInput } from "./rule-form";
import { RuleEditorScroll, RuleSelect } from "./rule-select";
import { CountPill, UI_FONT } from "./ui-primitives";

type Edit = { originalId?: string; draft: ActionList; event: (typeof templateTimings)[number] };

export function ActionListsModal({ open, initialCreate = false, config, templates, protection, theme, compact, canApply, saving, change, close }: {
  open: boolean; initialCreate?: boolean; config: HookConfig; templates: ActionTemplate[]; protection: ActionListProtection; theme: PluginSurfaceProps["theme"]; compact: boolean;
  canApply: boolean; saving: boolean; change(lists: ActionList[]): void; close(): void;
}) {
  const { tx, builtin } = useI18n();
  const [edit, setEdit] = useState<Edit | null>(() => {
    if (!initialCreate) return null;
    const draft = newActionList(config.actionLists, protection.reservedIds);
    return { draft, event: actionListEditingTiming(draft, templates, config.targets ?? []) };
  });
  const [error, setError] = useState("");
  const disabled = saving || !canApply;
  const availabilityError = canApply ? "" : tx("动作库暂不可用，恢复后才能应用动作链。");
  const exitScopeRef = useRef<"subform" | "modal">("subform");
  const guard = useDirtyModalGuard({
    open: edit !== null,
    snapshot: edit ? serializeDirtySnapshot(edit.draft) : null,
    saving,
    onDiscard: () => {
      setEdit(null);
      setError("");
      if (exitScopeRef.current === "modal") close();
    },
  });
  const pendingIssue = edit ? pendingActionIssue(guard.pendingInputs, edit.event, edit.draft.actions) : "";
  const detail = [tx(pendingIssue), availabilityError || builtin(error || "")].filter(Boolean).join("\n");
  const begin = (list?: ActionList) => {
    const draft = list ? cloneJsonConfig(list) : newActionList(config.actionLists, protection.reservedIds);
    setError("");
    setEdit({ originalId: list?.id, draft, event: actionListEditingTiming(draft, templates, config.targets ?? []) });
  };
  const apply = () => {
    if (!edit || disabled || pendingIssue) return;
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
  const footer = edit ? (
    <RuleFooter
      theme={theme}
      bordered={false}
      label={tx(actionListCopy.apply)}
      error={detail}
      disabled={disabled || !!pendingIssue}
      cancelDisabled={saving}
      onConfirm={apply}
      onCancel={() => {
        if (!guard.showConfirm) exitScopeRef.current = "subform";
        guard.requestClose();
      }}
      discardPrompt={{
        visible: guard.showConfirm,
        onKeepEditing: guard.keepEditing,
        onDiscardChanges: guard.confirmDiscardClose,
      }}
    />
  ) : (
    <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
      <RuleButton label={tx(actionListCopy.create)} theme={theme} disabled={disabled || config.actionLists.length >= 40} onPress={() => begin()} />
      <RuleButton label={tx(actionListCopy.done)} theme={theme} disabled={saving} onPress={close} />
    </View>
  );
  return <Modal title={tx(actionListCopy.title)} open={open} onOpenChange={value => {
    if (!value && !saving) {
      if (edit) {
        if (!guard.showConfirm) exitScopeRef.current = "modal";
        guard.requestClose();
      } else {
        close();
      }
    }
  }}>
    <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
      <RuleEditorScroll theme={theme} compact={compact} footer={footer} errorDetails={edit ? detail : ""} pendingInputs={guard.pendingInputs}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>{tx(actionListCopy.description)}</Text>
        {!edit && !!detail && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{detail}</Text>}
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
        </View> : <>
          {!config.actionLists.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{tx(actionListCopy.empty)}</Text>}
          {config.actionLists.map(list => {
            const references = actionListReferences(config, list.id);
            const protectedReference = protection.referencedIds?.includes(list.id);
            return <RuleCard key={list.id} theme={theme}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
                <Text style={{ color: theme.colors.foreground, fontSize: UI_FONT.title, fontWeight: "600" }}>{list.name}</Text>
                <CountPill theme={theme}>{tx("修订 {{p0}}", { p0: list.revision })}</CountPill>
              </View>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper }}>{list.id} · {list.actions.length} {tx("个步骤 ·")}{references.length} {tx("条规则引用")}</Text>
              {!!references.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{references.map(rule => rule.id).join("、")}</Text>}
              {protectedReference && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx(actionListCopy.protected)}</Text>}
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <RuleButton label={tx(actionListCopy.edit)} theme={theme} disabled={disabled || protectedReference} onPress={() => begin(list)} />
                <RuleButton label={tx(actionListCopy.delete)} theme={theme} disabled={disabled || protectedReference || !!references.length} onPress={() => remove(list.id)} />
              </View>
            </RuleCard>;
          })}
        </>}
      </RuleEditorScroll>
    </Modal.Content>
  </Modal>;
}
