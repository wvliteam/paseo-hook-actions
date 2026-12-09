import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Text } from "react-native";
import type { ActionTemplate } from "../shared/action-templates";
import type { RecoverySettings } from "../shared/contracts";
import { hookEvents, type HookEvent } from "../shared/event-catalog";
import { resolveFailure, type ActionList, type HookConfig, type HookRule, type Target } from "../shared/hook-actions";
import type { RulePreset } from "../shared/rule-presets";
import { editableActions, type RecoveryRule } from "../shared/rules";
import { ActionListBinding } from "./action-list-binding";
import { hookDraftIssues } from "./hook-draft";
import { ruleIdCollisionError } from "./hook-editor-state";
import { ActionButton, EventForm, TimingPicker } from "./hook-settings";
import { useI18n } from "./i18n";
import { RuleBuilder } from "./rule-builder";
import {
  inspectHookRuleEditConflict,
  inspectRuleEditConflict,
  resolveEditTargetIndex,
  resolveHookEditTargetIndex,
  type HookRuleEditSession,
  type RuleEditSession,
} from "./rule-edit-session";
import { RuleFooter } from "./rule-form";
import { RulePresetPicker } from "./rule-presets";
import { RuleEditorScroll } from "./rule-select";
import { editableShortcutSettings } from "./shortcut-settings";
import { AlertBanner } from "./ui-primitives";

type Theme = PluginSurfaceProps["theme"];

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
  return (
    <Modal title={tx("编辑规则")} open={editingRule !== null} onOpenChange={open => { if (!open) onClose(); }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        <RuleEditorScroll theme={theme} compact={compact}>
          {editingRule && (() => {
            const editConflict = inspectRuleEditConflict(editingRule, editableShortcutSettings(latestSettingsValues, templates), latestRevision);
            const targetIndex = resolveEditTargetIndex(rulesDraft, editingRule);
            return <>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
                {tx("修改条件和命中后的动作，确认后需点击“保存规则”生效。")}
              </Text>
              {editConflict.hasConflict && <AlertBanner tone="warning" theme={theme}>
                {editConflict.kind === "deleted"
                  ? tx("配置已在其他位置更新，此规则已被删除。当前保留你的本地输入；更新草稿后请核对冲突，切换到最新修订再保存才会覆盖外部修改。")
                  : editConflict.kind === "reordered"
                    ? tx("配置已在其他位置更新，此规则顺序已变更。当前保留你的本地输入；更新草稿后请核对冲突，切换到最新修订再保存才会覆盖外部修改。")
                    : tx("配置已在其他位置更新，当前编辑基于旧版本。当前保留你的本地输入；更新草稿后请核对冲突，切换到最新修订再保存才会覆盖外部修改。")}
              </AlertBanner>}
              <ActionListBinding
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
              />
              <RuleBuilder
                targets={targets}
                templates={templates}
                rule={editingRule.rule}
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
              <RuleFooter
                theme={theme}
                label={tx("更新草稿")}
                error={builtin(error || "")}
                disabled={saving}
                onCancel={onClose}
                onConfirm={onSave}
              />
            </>;
          })()}
        </RuleEditorScroll>
      </Modal.Content>
    </Modal>
  );
}

export function NewRuleModal({
  newRuleDraft,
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
  return (
    <Modal title={tx("新增规则")} open={newRuleDraft !== null} onOpenChange={open => { if (!open) onClose(); }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        <RuleEditorScroll theme={theme} compact={compact}>
          {newRuleDraft && <>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
              {tx("可先从常见场景预设一键填充，再按需修改条件和动作；添加后需点击“保存规则”生效。")}
            </Text>
            <RulePresetPicker selectedId={selectedPresetId} theme={theme} compact={compact} disabled={saving} onApply={onApplyPreset} />
            {timingPicker}
            {blockedItems.map((issue, i) => (
              <AlertBanner key={i} tone="danger" theme={theme}
                action={<ActionButton theme={theme} label={tx("移除失效项 {{p0}}", { p0: i + 1 })} onPress={() => onRemoveBlockedItem(i)} />}>
                {builtin(issue || "")}
              </AlertBanner>
            ))}
            {!newHook && (
              <ActionListBinding
                rule={newRuleDraft}
                lists={actionLists}
                templates={templates}
                targets={targets}
                theme={theme}
                disabled={saving || !libraryReady}
                change={onChangeActionListBinding}
              />
            )}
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
            <RuleFooter
              theme={theme}
              label={tx("添加到草稿")}
              error={builtin(error || "")}
              disabled={saving || confirmDisabled}
              onConfirm={onConfirm}
              onCancel={onClose}
            />
          </>}
        </RuleEditorScroll>
      </Modal.Content>
    </Modal>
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
  return (
    <Modal title={tx("编辑事件规则")} open={editingHook !== null} onOpenChange={open => { if (!open) onClose(); }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        <RuleEditorScroll theme={theme} compact={compact}>
          {editingHook && (() => {
            const editConflict = inspectHookRuleEditConflict(editingHook, editableShortcutSettings(latestSettingsValues, templates), latestRevision);
            const targetIndex = resolveHookEditTargetIndex(config.hookRules, editingHook);
            const currentHookIndex = targetIndex >= 0 ? targetIndex : editingHook.index;
            const hasDraftIssues = hookDraftIssues(editingHook.rule, config.actionLists, {
              rules: config.rules,
              hookRules: config.hookRules,
              reservedRuleIds,
              currentHookIndex,
            }).all.length > 0;
            return <>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
                {tx("修改触发时机、条件与执行步骤，确认后需点击“保存规则”生效。")}
              </Text>
              {editConflict.hasConflict && <AlertBanner tone="warning" theme={theme}>
                {editConflict.kind === "deleted"
                  ? tx("配置已在其他位置更新，此规则已被删除。当前保留你的本地输入；更新草稿后请核对冲突，切换到最新修订再保存才会覆盖外部修改。")
                  : editConflict.kind === "reordered"
                    ? tx("配置已在其他位置更新，此规则顺序已变更。当前保留你的本地输入；更新草稿后请核对冲突，切换到最新修订再保存才会覆盖外部修改。")
                    : tx("配置已在其他位置更新，当前编辑基于旧版本。当前保留你的本地输入；更新草稿后请核对冲突，切换到最新修订再保存才会覆盖外部修改。")}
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
              <RuleFooter
                theme={theme}
                label={tx("更新草稿")}
                error={builtin(error || "")}
                disabled={saving || hasDraftIssues}
                onCancel={onClose}
                onConfirm={onSave}
              />
            </>;
          })()}
        </RuleEditorScroll>
      </Modal.Content>
    </Modal>
  );
}

