import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { KeyboardAvoidingView, Modal as NativeModal, Platform, Pressable, Text, View } from "react-native";
import type { ActionTemplate } from "../shared/action-templates";
import type { RecoverySettings } from "../shared/contracts";
import { hookEvents, type HookEvent } from "../shared/event-catalog";
import { resolveFailure, type ActionList, type HookConfig, type HookRule, type Target } from "../shared/hook-actions";
import type { RulePreset } from "../shared/rule-presets";
import { editableActions, type RecoveryRule } from "../shared/rules";
import { ActionListBinding } from "./action-list-binding";
import { draftActions, hookDraftIssues } from "./hook-draft";
import { ruleIdCollisionError } from "./hook-editor-state";
import { ActionButton, EventForm, TimingPicker } from "./hook-settings";
import { UiLocaleProvider, useI18n } from "./i18n";
import { RuleBuilder } from "./rule-builder";
import {
  inspectHookRuleEditConflict,
  inspectRuleEditConflict,
  isHookEditDirty,
  resolveEditTargetIndex,
  resolveHookEditTargetIndex,
  type HookRuleEditSession,
  type RuleEditSession,
} from "./rule-edit-session";
import { RuleFooter } from "./rule-form";
import { serializeDirtySnapshot } from "./config-snapshot";
import { pendingRuleIssue, useDirtyModalGuard } from "./modal-dirty-guard";
import { RulePresetPicker } from "./rule-presets";
import { RuleEditorScroll } from "./rule-select";
import { editableShortcutSettings } from "./shortcut-settings";
import { AlertBanner, isDarkSurface, withAlpha } from "./ui-primitives";

type Theme = PluginSurfaceProps["theme"];

function RuleEditorModal({ title, theme, open, onClose, onBack, children }: {
  title: string;
  theme: Theme;
  open: boolean;
  onClose(): void;
  onBack(): void;
  children: ReactNode;
}) {
  const { locale } = useI18n();
  // Paseo's host portal restores its own contexts, not plugin-local contexts.
  const content = <UiLocaleProvider locale={locale}>{children}</UiLocaleProvider>;

  if (Platform.OS !== "android") {
    return <Modal title={title} open={open} onOpenChange={next => { if (!next) onClose(); }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        {content}
      </Modal.Content>
    </Modal>;
  }

  // The native dialog requests closure before dismissing and its window resizes
  // for the Android IME where the host allows it. Avoid the keyboard explicitly
  // on edge-to-edge Android, where the dialog can keep its full window height.
  const colors = theme.colors;
  // This dismisses a dialog; the shared “关闭” catalog entry names a switch state (Off).
  const closeLabel = locale === "en" ? "Close" : "关闭";
  const scrim = withAlpha(isDarkSurface(colors.surface0) ? colors.surface0 : colors.foreground, 0.45);
  return <NativeModal accessibilityLabel={title} visible={open} transparent animationType="fade" onRequestClose={onBack}>
    <KeyboardAvoidingView behavior="height" style={{ flex: 1, justifyContent: "flex-end", alignItems: "center" }}>
      <Pressable importantForAccessibility="no" onPress={onClose}
        style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: scrim }} />
      <View style={{ height: "92%", width: "100%", maxWidth: 660, minHeight: 0, overflow: "hidden",
        borderTopLeftRadius: 18, borderTopRightRadius: 18, backgroundColor: colors.surface0 }}>
        <View style={{ flexShrink: 0, minHeight: 52, paddingHorizontal: 16, flexDirection: "row", alignItems: "center",
          gap: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
          <Text accessibilityRole="header" style={{ flex: 1, color: colors.foreground, fontSize: 17, fontWeight: "600" }}>{title}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={closeLabel} onPress={onClose}
            style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
            <Icon name="X" size={18} color={colors.foregroundMuted} />
          </Pressable>
        </View>
        <View style={{ flex: 1, minHeight: 0 }}>{content}</View>
      </View>
    </KeyboardAvoidingView>
  </NativeModal>;
}

export function EditRuleModal({
  editingRule,
  rulesDraft,
  hookRules,
  actionLists,
  targets,
  templates,
  reservedRuleIds,
  latestSettingsValues,
  latestRevision,
  libraryReady,
  saving,
  error,
  theme,
  compact,
  onClose,
  onChangeSession,
  onSave,
}: {
  editingRule: RuleEditSession | null;
  rulesDraft: RecoveryRule[];
  hookRules: HookRule[];
  actionLists: ActionList[];
  targets: Target[];
  templates: ActionTemplate[];
  reservedRuleIds: readonly string[];
  latestSettingsValues: RecoverySettings;
  latestRevision: string;
  libraryReady: boolean;
  saving: boolean;
  error: string;
  theme: Theme;
  compact: boolean;
  onClose(): void;
  onChangeSession(updater: (current: RuleEditSession | null) => RuleEditSession | null): void;
  onSave(): void;
}) {
  const { tx, builtin } = useI18n();
  const guard = useDirtyModalGuard({
    open: editingRule !== null,
    snapshot: editingRule ? serializeDirtySnapshot({ rule: editingRule.rule, sourceListId: editingRule.sourceListId }) : null,
    initialSnapshot: editingRule?.initialSnapshot,
    saving,
    onDiscard: onClose,
  });
  const editConflict = editingRule
    ? inspectRuleEditConflict(editingRule, editableShortcutSettings(latestSettingsValues, templates), latestRevision)
    : null;
  const targetIndex = editingRule ? resolveEditTargetIndex(rulesDraft, editingRule) : -1;
  const pendingIssue = editingRule ? pendingRuleIssue(guard.pendingInputs, "failed", editingRule.rule.actions) : "";
  const submitError = [tx(pendingIssue), builtin(error || "")].filter(Boolean).join("\n");
  return (
    <RuleEditorModal title={tx("编辑规则")} theme={theme} open={editingRule !== null} onClose={guard.requestClose}
      onBack={guard.showConfirm ? guard.keepEditing : guard.requestClose}>
        <RuleEditorScroll
          theme={theme}
          compact={compact}
          pendingInputs={guard.pendingInputs}
          errorDetails={editingRule ? submitError : ""}
          footer={editingRule && (
            <RuleFooter
              theme={theme}
              bordered={false}
              androidImeActions
              label={tx("更新草稿")}
              error={submitError}
              disabled={saving || !!pendingIssue}
              cancelDisabled={saving}
              onCancel={guard.requestClose}
              onConfirm={onSave}
              discardPrompt={{
                visible: guard.showConfirm,
                onKeepEditing: guard.keepEditing,
                onDiscardChanges: guard.confirmDiscardClose,
              }}
            />
          )}
        >
          {editingRule && editConflict && (
            <>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
                {tx("修改条件和命中后的动作，确认后需点击“保存规则”生效。")}
              </Text>
              {editConflict.hasConflict && <AlertBanner tone="warning" theme={theme}>
                {editConflict.kind === "deleted"
                  ? tx("配置已在其他位置更新，此规则已被删除。当前保留你的本地输入；更新草稿后请核对差异并确认覆盖，才会覆盖外部修改。")
                  : editConflict.kind === "reordered"
                    ? tx("配置已在其他位置更新，此规则顺序已变更。当前保留你的本地输入；更新草稿后请核对差异并确认覆盖，才会覆盖外部修改。")
                    : tx("配置已在其他位置更新，当前编辑基于旧版本。当前保留你的本地输入；更新草稿后请核对差异并确认覆盖，才会覆盖外部修改。")}
              </AlertBanner>}
              <TimingPicker value="failed" choices={["failed"]} theme={theme} />
              <RuleBuilder
                targets={targets}
                templates={templates}
                rule={editingRule.rule}
                actionBinding={<ActionListBinding
                  rule={editingRule.sourceListId ? { ...editingRule.rule, actions: [], actionListId: editingRule.sourceListId } : editingRule.rule}
                  lists={actionLists}
                  templates={templates}
                  targets={targets}
                  theme={theme}
                  disabled={saving || !libraryReady}
                  change={rule => {
                    const resolved = resolveFailure(rule, actionLists);
                    onChangeSession(() => ({ ...editingRule, sourceListId: rule.actionListId, rule: { ...resolved, actions: editableActions(resolved.actions) } }));
                  }}
                />}
                idError={ruleIdCollisionError(editingRule.rule.id, {
                  rules: rulesDraft,
                  hookRules,
                  reservedRuleIds,
                  excludeRuleIndex: targetIndex >= 0 ? targetIndex : undefined,
                })}
                theme={theme}
                disabled={saving}
                compact={compact}
                onChange={update => {
                  onChangeSession(current => current ? {
                    ...current,
                    sourceListId: update.actions ? undefined : current.sourceListId,
                    rule: { ...current.rule, ...update },
                  } : current);
                }}
              />
            </>
          )}
        </RuleEditorScroll>
    </RuleEditorModal>
  );
}

export function NewRuleModal({
  newRuleDraft,
  dirty,
  newHook,
  newFailureActions,
  selectedPresetId,
  timingPicker,
  blockedItems,
  config,
  rulesDraft,
  hookRules,
  actionLists,
  targets,
  templates,
  reservedRuleIds,
  libraryReady,
  saving,
  error,
  confirmDisabled,
  theme,
  compact,
  onClose,
  onApplyPreset,
  onRemoveBlockedItem,
  onChangeActionListBinding,
  onChangeHook,
  onChangeFailureRule,
  onConfirm,
}: {
  newRuleDraft: RecoveryRule | null;
  dirty: boolean;
  newHook: HookRule | null;
  newFailureActions: RecoveryRule["actions"];
  selectedPresetId: string | null;
  timingPicker: ReactNode;
  blockedItems: string[];
  config: HookConfig;
  rulesDraft: RecoveryRule[];
  hookRules: HookRule[];
  actionLists: ActionList[];
  targets: Target[];
  templates: ActionTemplate[];
  reservedRuleIds: readonly string[];
  libraryReady: boolean;
  saving: boolean;
  error: string;
  confirmDisabled: boolean;
  theme: Theme;
  compact: boolean;
  onClose(): void;
  onApplyPreset(preset: RulePreset): void;
  onRemoveBlockedItem(index: number): void;
  onChangeActionListBinding(rule: RecoveryRule): void;
  onChangeHook(rule: HookRule): void;
  onChangeFailureRule(update: Partial<RecoveryRule>): void;
  onConfirm(): void;
}) {
  const { tx, builtin } = useI18n();
  const guard = useDirtyModalGuard({
    open: newRuleDraft !== null,
    dirty,
    saving,
    onDiscard: onClose,
  });
  const pendingIssue = newHook
    ? pendingRuleIssue(guard.pendingInputs, newHook.event, draftActions(newHook, actionLists))
    : pendingRuleIssue(guard.pendingInputs, "failed", newFailureActions);
  const submitError = [tx(pendingIssue), builtin(error || "")].filter(Boolean).join("\n");
  return (
    <RuleEditorModal title={tx("新增规则")} theme={theme} open={newRuleDraft !== null} onClose={guard.requestClose}
      onBack={guard.showConfirm ? guard.keepEditing : guard.requestClose}>
        <RuleEditorScroll
          theme={theme}
          compact={compact}
          pendingInputs={guard.pendingInputs}
          errorDetails={newRuleDraft ? submitError : ""}
          footer={newRuleDraft && (
            <RuleFooter
              theme={theme}
              bordered={false}
              androidImeActions
              label={tx("添加到草稿")}
              error={submitError}
              disabled={saving || confirmDisabled || !!pendingIssue}
              cancelDisabled={saving}
              onConfirm={onConfirm}
              onCancel={guard.requestClose}
              discardPrompt={{
                visible: guard.showConfirm,
                onKeepEditing: guard.keepEditing,
                onDiscardChanges: guard.confirmDiscardClose,
              }}
            />
          )}
        >
          {newRuleDraft && <>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
              {tx("可先从常见场景预设一键填充，再按需修改条件和动作；添加后需点击“保存规则”生效。")}
            </Text>
            <RulePresetPicker selectedId={selectedPresetId} theme={theme} compact={compact} disabled={saving} onApply={preset => { guard.clearPending(); onApplyPreset(preset); }} />
            {timingPicker}
            {blockedItems.map((issue, i) => (
              <AlertBanner key={i} tone="danger" theme={theme}
                action={<ActionButton theme={theme} label={tx("移除失效项 {{p0}}", { p0: i + 1 })} onPress={() => onRemoveBlockedItem(i)} />}>
                {builtin(issue || "")}
              </AlertBanner>
            ))}
            {newHook ? (
              <EventForm
                templates={templates}
                rule={newHook}
                theme={theme}
                compact={compact}
                config={config}
                reservedRuleIds={reservedRuleIds}
                change={onChangeHook}
              />
            ) : (
              <RuleBuilder
                targets={targets}
                templates={templates}
                rule={newRuleDraft.actionListId ? { ...newRuleDraft, actions: newFailureActions } : newRuleDraft}
                actionBinding={<ActionListBinding
                  rule={newRuleDraft}
                  lists={actionLists}
                  templates={templates}
                  targets={targets}
                  theme={theme}
                  disabled={saving || !libraryReady}
                  change={onChangeActionListBinding}
                />}
                idError={ruleIdCollisionError(newRuleDraft.id, {
                  rules: rulesDraft,
                  hookRules,
                  reservedRuleIds,
                })}
                theme={theme}
                disabled={saving}
                compact={compact}
                onChange={onChangeFailureRule}
              />
            )}
          </>}
        </RuleEditorScroll>
    </RuleEditorModal>
  );
}

export function EditHookRuleModal({
  editingHook,
  config,
  templates,
  reservedRuleIds,
  latestSettingsValues,
  latestRevision,
  maxHookTurnsPerHour,
  saving,
  error,
  theme,
  compact,
  onClose,
  onChangeEvent,
  onChangeRule,
  onSave,
}: {
  editingHook: HookRuleEditSession | null;
  config: HookConfig;
  templates: ActionTemplate[];
  reservedRuleIds: readonly string[];
  latestSettingsValues: RecoverySettings;
  latestRevision: string;
  maxHookTurnsPerHour: number;
  saving: boolean;
  error: string;
  theme: Theme;
  compact: boolean;
  onClose(): void;
  onChangeEvent(event: HookEvent): void;
  onChangeRule(rule: HookRule): void;
  onSave(): void;
}) {
  const { tx, builtin } = useI18n();
  const guard = useDirtyModalGuard({
    open: editingHook !== null,
    dirty: editingHook !== null && isHookEditDirty(editingHook),
    saving,
    onDiscard: onClose,
  });
  const editConflict = editingHook
    ? inspectHookRuleEditConflict(editingHook, editableShortcutSettings(latestSettingsValues, templates), latestRevision)
    : null;
  const targetIndex = editingHook ? resolveHookEditTargetIndex(config.hookRules, editingHook) : -1;
  const currentHookIndex = editingHook ? (targetIndex >= 0 ? targetIndex : editingHook.index) : 0;
  const hasDraftIssues = editingHook
    ? hookDraftIssues(editingHook.rule, config.actionLists, {
      rules: config.rules,
      hookRules: config.hookRules,
      reservedRuleIds,
      currentHookIndex,
    }).all.length > 0
    : false;
  const pendingIssue = editingHook
    ? pendingRuleIssue(guard.pendingInputs, editingHook.rule.event, draftActions(editingHook.rule, config.actionLists))
    : "";
  const submitError = [tx(pendingIssue), builtin(error || "")].filter(Boolean).join("\n");
  return (
    <RuleEditorModal title={tx("编辑事件规则")} theme={theme} open={editingHook !== null} onClose={guard.requestClose}
      onBack={guard.showConfirm ? guard.keepEditing : guard.requestClose}>
        <RuleEditorScroll
          theme={theme}
          compact={compact}
          pendingInputs={guard.pendingInputs}
          errorDetails={editingHook ? submitError : ""}
          footer={editingHook && (
            <RuleFooter
              theme={theme}
              bordered={false}
              androidImeActions
              label={tx("更新草稿")}
              error={submitError}
              disabled={saving || hasDraftIssues || !!pendingIssue}
              cancelDisabled={saving}
              onCancel={guard.requestClose}
              onConfirm={onSave}
              discardPrompt={{
                visible: guard.showConfirm,
                onKeepEditing: guard.keepEditing,
                onDiscardChanges: guard.confirmDiscardClose,
              }}
            />
          )}
        >
          {editingHook && editConflict && (
            <>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
                {tx("修改触发时机、条件与执行步骤，确认后需点击“保存规则”生效。")}
              </Text>
              {editConflict.hasConflict && <AlertBanner tone="warning" theme={theme}>
                {editConflict.kind === "deleted"
                  ? tx("配置已在其他位置更新，此规则已被删除。当前保留你的本地输入；更新草稿后请核对差异并确认覆盖，才会覆盖外部修改。")
                  : editConflict.kind === "reordered"
                    ? tx("配置已在其他位置更新，此规则顺序已变更。当前保留你的本地输入；更新草稿后请核对差异并确认覆盖，才会覆盖外部修改。")
                    : tx("配置已在其他位置更新，当前编辑基于旧版本。当前保留你的本地输入；更新草稿后请核对差异并确认覆盖，才会覆盖外部修改。")}
              </AlertBanner>}
              <TimingPicker value={editingHook.rule.event} choices={hookEvents} theme={theme} change={onChangeEvent} />
              <EventForm
                templates={templates}
                compact={compact}
                config={config}
                rule={editingHook.rule}
                reservedRuleIds={reservedRuleIds}
                currentHookIndex={currentHookIndex}
                theme={theme}
                change={onChangeRule}
              />
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
                {tx("成功后提示上限（当前")}{maxHookTurnsPerHour} {tx("次/小时）请在「执行保护 → 高级执行保护」中统一调整。")}
              </Text>
            </>
          )}
        </RuleEditorScroll>
    </RuleEditorModal>
  );
}

