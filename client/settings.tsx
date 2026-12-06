import { useI18n } from "./i18n";
import { ActionButton, TimingPicker, eventDraft, EventForm } from "./hook-settings";
import { eventFromRecovery, hookDraftIssues, recoveryDraftActions, recoveryFromEvent, stepIssue } from "./hook-draft";
import { chainIssue } from "../shared/action-bindings";
import { RuleFooter } from "./rule-form";
import { ActionStepPills, RuleEnabledControl, RuleOrderModal, RuleStatusFilter } from "./rule-list-views";
import { accentTextColor, AlertBanner, blendHex, calibrateReadableColor, CountPill, isDarkSurface, isHovered, primaryButtonFill, SkeletonLines, useDelayedFlag, withAlpha } from "./ui-primitives";
import { ActionTemplatePanel } from "./action-template-panel";
import { editableShortcutSettings, validateRuleSettings, validateShortcutChange } from "./shortcut-settings";
import { settingsTableStyles } from "./settings-table";
import { catalogState } from "./catalog-state";
import { actionTemplates, resolveShortcutSettings, shortcutIdFor, templateLibrarySchema, viewTemplates } from "../shared/action-templates";
import { RuleEditorScroll } from "./rule-select";
import { actionLabels } from "./action-parameters";
import { type HookEvent, hookEvents } from "../shared/event-catalog";
import { resolveFailure, type Target, type HookRule, type HookConfig } from "../shared/hook-actions";
import type { RuleSample } from "../shared/rules";
import { uniqueRuleId, type RulePreset } from "../shared/rule-presets";
import { buildRulePresetDraft, collectRuleIds, recoveryRuleUndoHint, ruleIdCollisionError, undoDeletedRecoveryRule } from "./hook-editor-state";
import { RulePresetPicker } from "./rule-presets";
import { RuleBuilder } from "./rule-builder";
import { RuleOrderHandle, useRuleDrag } from "./rule-order-control";
import { isRuleDragDisabled, moveRuleToIndex } from "./rule-order";
import { countRuleDraftChanges, ruleSearchHaystack, summarizeFailureCondition } from "./rule-condition-summary";
import { applyEditedRuleToDraft, createRuleEditSession, inspectRuleEditConflict, resolveEditTargetIndex, type RuleEditSession } from "./rule-edit-session";
import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, Modal, SettingsCard, SettingsSection, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, TextInput, View, type ViewStyle } from "react-native";
import { preferences, settingsSchema, viewRecovery, type RecoverySettings } from "../shared/contracts";
import { editableActions, isCompactAction, newAction, newStepId, MAX_RECOVERY_RULES, recoveryRuleSchema, ruleProviderSummary, type RecoveryRule } from "../shared/rules";

import { useExecutionGuardSettings } from "./execution-guards";
import { ActionListBinding } from "./action-list-binding";
import { ActionListsModal } from "./action-lists-editor";
import { DiscardRulesModal, DraftPreviewModal, EventRulesModal, TargetsModal } from "./settings-modals";
import { actionListCopy } from "./action-list-state";

type EventSettings = Pick<RecoverySettings, "hookRules" | "actionLists" | "targets">;

export function RecoverySettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const { tx, locale, builtin } = useI18n();
  const providerLabels = { all: tx("全部引擎"), unconfigured: tx("未配置"), conditional: tx("按条件匹配") };
  const settings = catalogState<typeof settingsSchema>(useSettings(preferences), viewRecovery);
  const reservedRuleIds = (settings.unavailable ?? [])
    .filter(entry => entry.collection === "rules" || entry.collection === "hookRules")
    .map(entry => entry.key);
  const actionListProtection = {
    reservedIds: (settings.unavailable ?? []).filter(entry => entry.collection === "actionLists").map(entry => entry.key),
    referencedIds: settings.protectedActionListIds,
  };
  const library = catalogState<typeof templateLibrarySchema>(useSettings(actionTemplates), viewTemplates);
  const templates = library.status === "ready" ? library.values.templates : [];
  const toast = useToast();
  const [rulesDraft, setRulesDraft] = useState<RecoveryRule[]>([]);
  const [hookDraft, setHookDraft] = useState<EventSettings>({ hookRules: [], actionLists: [], targets: [] });
  const [editingEvents, setEditingEvents] = useState<EventSettings | null>(null);
  const [actionListsOpen, setActionListsOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [eventError, setEventError] = useState("");
  const [targetEdit, setTargetEdit] = useState<{ targets: Target[]; revision: string } | null>(null);
  const [targetError, setTargetError] = useState("");
  const [dryOpen, setDryOpen] = useState(false);
  const [sample, setSample] = useState<RuleSample>({ provider: "codex", error: { code: "session_turn_limit_exceeded", message: "" } });
  const [rulesError, setRulesError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editingRule, setEditingRule] = useState<RuleEditSession | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [draftBase, setDraftBase] = useState<{ values: RecoverySettings; revision: string } | null>(null);
  const [newRuleDraft, setNewRuleDraft] = useState<RecoveryRule | null>(null);
  const [newHook, setNewHook] = useState<HookRule | null>(null);
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const newEventDrafts = useRef(new Map<HookEvent, { rule: HookRule; initial?: HookRule; blocked: string[] }>());
  const failedDraft = useRef({ edited: false, enabledEdited: false, blocked: [] as string[] });
  const [blockedItems, setBlockedItems] = useState<string[]>([]);
  const [newRuleError, setNewRuleError] = useState("");
  const [editRuleError, setEditRuleError] = useState("");
  const [orderingRuleId, setOrderingRuleId] = useState<string | null>(null);
  const [deletedRules, setDeletedRules] = useState<{ rule: RecoveryRule; index: number }[]>([]);
  const lastDeleted = deletedRules.at(-1);
  const atRuleLimit = rulesDraft.length >= MAX_RECOVERY_RULES;
  const savingRules = useRef(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const editingSessionActive = isEditing || editingRule !== null || newRuleDraft !== null;
  const executionGuards = useExecutionGuardSettings(settings, editingSessionActive, theme, layout);
  const [ruleWidth, setRuleWidth] = useState(0);
  const compactRules = layout.compact || (ruleWidth > 0 && ruleWidth < 720);

  const syncDraftFromSettings = (rawValues: RecoverySettings, revision: string) => {
    const values = editableShortcutSettings(rawValues, templates);
    setDraftBase({ values, revision });
    setRulesDraft(values.rules);
    setHookDraft({ hookRules: values.hookRules, actionLists: values.actionLists, targets: values.targets });
    setRulesError("");
  };

  useEffect(() => {
    if (settings.status === "ready" && !editingSessionActive) syncDraftFromSettings(settings.values, settings.revision);
  }, [settings.status === "ready" ? settings.revision : settings.status, library.status === "ready" ? library.revision : library.status, editingSessionActive]);

  const moveRule = (id: string, target: number) => {
    if (!isEditing || settings.status !== "ready" || settings.saving || moveRuleToIndex(rulesDraft, id, target) === rulesDraft) return;
    setRulesDraft(current => moveRuleToIndex(current, id, target));
    setDirty(true);
    setRulesError("");
  };

  const actionSteps = (rule: RecoveryRule) => recoveryDraftActions(rule, hookDraft.actionLists).map(action => {
    if (action.shortcutId) return templates.find(entry => shortcutIdFor(entry) === action.shortcutId)?.name ?? tx("失效的已保存动作");
    return isCompactAction(action) ? "/compact" : tx(actionLabels[action.type]) ?? action.type;
  });

  const hasFilters = searchQuery.trim().length > 0 || statusFilter !== "all";
  const statusCounts = {
    all: rulesDraft.length,
    enabled: rulesDraft.filter(rule => rule.enabled).length,
    disabled: rulesDraft.filter(rule => !rule.enabled).length,
  };
  const normalizedQuery = searchQuery.trim().toLocaleLowerCase();
  const visibleRules = rulesDraft.map((rule, index) => ({ rule, index })).filter(({ rule }) => {
    const matchesStatus = statusFilter === "all" || (statusFilter === "enabled" ? rule.enabled : !rule.enabled);
    if (!matchesStatus) return false;
    if (!normalizedQuery) return true;
    const haystack = ruleSearchHaystack(rule, providerLabels, actionSteps(rule), locale);
    return haystack.includes(normalizedQuery);
  });

  const ruleDrag = useRuleDrag(
    visibleRules.map(({ rule }) => rule.id),
    isRuleDragDisabled({
      ruleCount: rulesDraft.length,
      hasFilters,
      blocked: !isEditing || settings.status !== "ready" || settings.saving || editingRule !== null || newRuleDraft !== null || orderingRuleId !== null || confirmCancelOpen,
    }),
    `${ruleWidth}:${searchQuery}:${statusFilter}:${settings.status === "ready" ? settings.revision : "loading"}`,
    (id, targetId) => moveRule(id, rulesDraft.findIndex(rule => rule.id === targetId)),
  );

  const primaryFill = primaryButtonFill(theme);
  const linkAccent = accentTextColor(theme);
  const buttonStyle = (primary = false) => ({
    minHeight: 38, justifyContent: "center" as const, paddingHorizontal: 14, borderRadius: 8,
    backgroundColor: primary ? primaryFill : theme.colors.surface0,
    borderWidth: primary ? 0 : 1, borderColor: theme.colors.border,
    opacity: settings.saving ? 0.5 : 1,
  });

  const showSettingsSkeleton = useDelayedFlag(settings.status === "loading", 300, 500, settings.status === "error" || settings.status === "invalid");

  if (settings.status !== "ready" || showSettingsSkeleton) {
    const isError = settings.status === "error" || settings.status === "invalid";
    return <View style={{ gap: 20 }}>
      <SettingsSection title={tx("规则配置")}><SettingsCard>
        <View style={{ padding: layout.compact ? 16 : 20, gap: 12, minHeight: 84 }} aria-busy={!isError || undefined}>
          {isError ? <>
            <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, lineHeight: 20 }}>
              {settings.status === "invalid"
                ? tx("已保存的规则配置无效：{{p0}}", { p0: settings.error })
                : tx("无法读取规则设置：{{p0}}", { p0: settings.error || "请检查插件连接和日志。" })}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Pressable accessibilityRole="button" onPress={() => void settings.reload()} style={buttonStyle(true)}>
                <Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" }}>{tx("重试读取")}</Text>
              </Pressable>
            </View>
          </> : showSettingsSkeleton ? <SkeletonLines theme={theme} rows={3} /> : null}
        </View>
      </SettingsCard></SettingsSection>
    </View>;
  }

  const saveRules = async () => {
    if (savingRules.current || settings.saving || !draftBase) return;
    const parsed = validateRuleSettings({ ...draftBase.values, ...hookDraft, rules: rulesDraft }, templates, settings.values, reservedRuleIds);
    if (!parsed.values) {
      setRulesError(parsed.error);
      return;
    }
    setRulesError("");
    savingRules.current = true;
    try {
      if (await settings.save(parsed.values, draftBase.revision)) {
        setDirty(false);
        setIsEditing(false);
        setDeletedRules([]);
        toast.show(tx("更改已保存"), { variant: "success" });
      }
    } finally {
      savingRules.current = false;
    }
  };

  const startEditing = () => {
    syncDraftFromSettings(settings.values, settings.revision);
    setDeletedRules([]);
    setDirty(false);
    setIsEditing(true);
  };

  const discardEditing = () => {
    syncDraftFromSettings(settings.values, settings.revision);
    setDirty(false);
    setEditingRule(null);
    setNewRuleDraft(null);
    setOrderingRuleId(null);
    setActionListsOpen(false);
    setDeletedRules([]);
    setConfirmCancelOpen(false);
    setIsEditing(false);
  };

  const requestCancelEditing = () => {
    if (dirty) {
      setConfirmCancelOpen(true);
      return;
    }
    discardEditing();
  };

  const startNewRule = () => {
    if (settings.saving) return;
    newEventDrafts.current.clear();
    setBlockedItems([]);
    failedDraft.current = { edited: false, enabledEdited: false, blocked: [] };
    setNewHook(null);
    setSelectedPresetId(null);
    if (!isEditing) startEditing();
    setNewRuleError("");
    setNewRuleDraft({
      id: "rule-" + Date.now(), enabled: true, providers: ["codex"],
      trigger: { errorCodes: [], messageContains: [] },
      conditions: [[{ field: "error.code", op: "equal", value: "" }]],
      actions: [{ ...newAction("continue"), stepId: newStepId() }],
    });
  };

  const applyRulePreset = (preset: RulePreset) => {
    if (settings.saving) return;
    const draft = buildRulePresetDraft(preset, rulesDraft, hookDraft.hookRules, reservedRuleIds);
    newEventDrafts.current.clear();
    setBlockedItems([]);
    setNewRuleError("");
    setSelectedPresetId(preset.id);
    if (draft.kind === "failed") {
      failedDraft.current = { edited: true, enabledEdited: true, blocked: [] };
      setNewHook(null);
      setNewRuleDraft(draft.rule);
    } else {
      failedDraft.current = { edited: false, enabledEdited: false, blocked: [] };
      newEventDrafts.current.set(draft.rule.event, { rule: draft.rule, initial: undefined, blocked: [] });
      setNewHook(draft.rule);
      setNewRuleDraft({
        id: draft.rule.id, enabled: draft.rule.enabled, providers: ["codex"],
        trigger: { errorCodes: [], messageContains: [] },
        conditions: [[{ field: "error.code", op: "equal", value: "" }]],
        actions: [{ ...newAction("continue"), stepId: newStepId() }],
      });
    }
  };

  const config: HookConfig = { ...hookDraft, rules: rulesDraft };
  const updateExtras = (patch: Partial<EventSettings>) => { setHookDraft(prev => ({ ...prev, ...patch })); setDirty(true); setRulesError(""); };
  const timingPicker = <TimingPicker value={newHook?.event ?? "failed"} choices={["failed", ...hookEvents]} theme={theme} change={value => {
    if (!newRuleDraft || value === (newHook?.event ?? "failed")) return;
    setSelectedPresetId(null);
    setNewRuleError("");
    const defaultDraft = newHook && newEventDrafts.current.get(newHook.event)?.initial;
    if (newHook) newEventDrafts.current.set(newHook.event, { rule: newHook, initial: defaultDraft ?? undefined, blocked: blockedItems });
    else failedDraft.current.blocked = blockedItems;
    const editedEventContent = !!newHook && (!defaultDraft || blockedItems.length > 0 ||
      JSON.stringify([newHook.tests, newHook.actions]) !== JSON.stringify([defaultDraft.tests, defaultDraft.actions]));
    if (value === "failed") {
      if (newHook && !failedDraft.current.edited && editedEventContent) {
        const converted = recoveryFromEvent(newHook, config.actionLists);
        setNewRuleDraft(converted.rule); setBlockedItems([...blockedItems, ...converted.blocked]);
        failedDraft.current.edited = true;
      } else setBlockedItems(failedDraft.current.blocked);
      setNewHook(null);
    } else {
      const saved = newEventDrafts.current.get(value);
      if (saved) {
        setNewHook(saved.rule); setBlockedItems(saved.blocked);
      } else if (newHook && editedEventContent) {
        setNewHook({ ...newHook, event: value });
      } else if (!newHook && newRuleDraft && failedDraft.current.edited) {
        setNewHook(eventFromRecovery(newRuleDraft, value));
      } else {
        const blank = eventDraft(value, newHook?.id ?? newRuleDraft.id, hookDraft.targets);
        blank.workspaceIds = newHook?.workspaceIds ?? newRuleDraft.workspaceIds;
        if (!newHook && failedDraft.current.enabledEdited) blank.enabled = newRuleDraft.enabled;
        if (newHook) Object.assign(blank, { enabled: newHook.enabled, workspaceIds: newHook.workspaceIds, providers: newHook.providers });
        newEventDrafts.current.set(value, { rule: blank, initial: blank, blocked: [] });
        setNewHook(blank);
        setBlockedItems([]);
      }
    }
  }} />;
  const newFailureActions = newRuleDraft ? recoveryDraftActions(newRuleDraft, config.actionLists) : [];
  const failureOrderIssue = newRuleDraft && !newHook ? chainIssue("failed", newFailureActions) : undefined;
  const newRuleBlocked = blockedItems.length > 0 || (newHook
    ? hookDraftIssues(newHook, config.actionLists, {
        rules: rulesDraft,
        hookRules: hookDraft.hookRules,
        reservedRuleIds,
      }).all.length > 0
    : !!failureOrderIssue || newFailureActions.some(action => !!stepIssue("failed", action)));
  const addEventRule = () => {
    if (!newHook || !draftBase || blockedItems.length) return;
    const hookRules = [...hookDraft.hookRules, newHook];
    const parsed = validateRuleSettings({ ...draftBase.values, ...hookDraft, rules: rulesDraft, hookRules }, templates, settings.values, reservedRuleIds);
    if (!parsed.values) { setNewRuleError(parsed.error); return; }
    updateExtras({ hookRules: parsed.values.hookRules }); setNewHook(null); setNewRuleDraft(null); setNewRuleError("");
  };
  const startEditRule = (index: number) => {
    const session = createRuleEditSession({
      rules: rulesDraft,
      index,
      actionLists: hookDraft.actionLists,
      isEditing,
      draftBase,
      latestValues: editableShortcutSettings(settings.values, templates),
      latestRevision: settings.revision,
    });
    if (!session) return;
    setEditRuleError("");
    setEditingRule(session);
  };

  const addNewRule = () => {
    if (!newRuleDraft || blockedItems.length) return;
    if (atRuleLimit) { setNewRuleError(tx("恢复规则数量已达上限")); return; }
    const parsed = recoveryRuleSchema.safeParse(newRuleDraft);
    if (!parsed.success) {
      setNewRuleError(parsed.error.issues.map(issue => `${issue.path.join(".") || "rule"}: ${issue.message}`).join("\n"));
      return;
    }
    const idIssue = ruleIdCollisionError(parsed.data.id, {
      rules: rulesDraft,
      hookRules: hookDraft.hookRules,
      reservedRuleIds,
    });
    if (idIssue) {
      setNewRuleError(idIssue);
      return;
    }
    const checked = validateRuleSettings({ ...settings.values, ...hookDraft, rules: [...rulesDraft, parsed.data] }, templates, settings.values, reservedRuleIds);
    if (!checked.values) { setNewRuleError(checked.error); return; }
    setRulesDraft(checked.values.rules);
    setDirty(true);
    setRulesError("");
    setSearchQuery("");
    setStatusFilter("all");
    setNewRuleDraft(null);
    setNewRuleError("");
  };

  const saveEditedRule = () => {
    if (!editingRule) return;
    const candidate = editingRule.sourceListId
      ? { ...editingRule.rule, actions: [], actionListId: editingRule.sourceListId } : editingRule.rule;
    const parsed = recoveryRuleSchema.safeParse(candidate);
    if (!parsed.success) {
      setEditRuleError(parsed.error.issues.map(issue => `${issue.path.join(".") || "rule"}: ${issue.message}`).join("\n"));
      return;
    }
    const targetIndex = resolveEditTargetIndex(rulesDraft, editingRule);
    const idIssue = ruleIdCollisionError(parsed.data.id, {
      rules: rulesDraft,
      hookRules: hookDraft.hookRules,
      reservedRuleIds,
      excludeRuleIndex: targetIndex >= 0 ? targetIndex : undefined,
    });
    if (idIssue) {
      setEditRuleError(idIssue);
      return;
    }
    const { nextRules } = applyEditedRuleToDraft(rulesDraft, editingRule, parsed.data);
    const baseSnapshot = isEditing && draftBase ? draftBase : editingRule.openedBase;
    const checked = validateRuleSettings({ ...baseSnapshot.values, ...hookDraft, rules: nextRules }, templates, baseSnapshot.values, reservedRuleIds);
    if (!checked.values) { setEditRuleError(checked.error); return; }
    if (!isEditing) {
      setDraftBase(editingRule.openedBase);
      setIsEditing(true);
    }
    setRulesDraft(checked.values.rules);
    setDirty(true);
    setRulesError("");
    setEditingRule(null);
    setEditRuleError("");
  };

  const duplicateRuleAt = (index: number) => {
    if (atRuleLimit || settings.saving) return;
    const target = rulesDraft[index];
    if (!target) return;
    const existingIds = collectRuleIds(rulesDraft, hookDraft.hookRules, reservedRuleIds);
    const copy: RecoveryRule = {
      ...structuredClone(target),
      id: uniqueRuleId(`${target.id}-copy`, existingIds),
      enabled: false,
    };
    setRulesDraft(current => {
      const next = [...current];
      next.splice(index + 1, 0, copy);
      return next;
    });
    if (statusFilter === "enabled") setStatusFilter("all");
    setDirty(true);
    setRulesError("");
  };

  const deleteRuleAt = (index: number) => {
    const target = rulesDraft[index];
    if (!target) return;
    setDirty(true);
    setRulesError("");
    setDeletedRules(current => [...current, { rule: target, index }]);
    setRulesDraft(current => current.filter((_, i) => i !== index));
    if (editingRule && (editingRule.originalId === target.id || editingRule.index === index)) setEditingRule(null);
  };

  const undoHint = recoveryRuleUndoHint(lastDeleted, rulesDraft, hookDraft.hookRules, reservedRuleIds);
  const undoDisabled = settings.saving || !!undoHint;
  const dismissLastDelete = () => setDeletedRules(current => current.slice(0, -1));
  const undoLastDelete = () => {
    if (savingRules.current || settings.saving) return;
    const restored = undoDeletedRecoveryRule(deletedRules, rulesDraft, hookDraft.hookRules, reservedRuleIds);
    if (!restored) return;
    setRulesDraft(restored.rules);
    setDeletedRules(restored.deletedRules);
    setDirty(true);
    setRulesError("");
  };

  const toggleRule = (index: number) => {
    setRulesDraft(current => current.map((rule, i) => i === index ? { ...rule, enabled: !rule.enabled } : rule));
    setDirty(true);
    setRulesError("");
  };

  const clearFilters = () => {
    setSearchQuery("");
    setStatusFilter("all");
  };

  const dropMarker = (id: string) => ruleDrag.drag?.targetId === id && ruleDrag.drag.id !== id ? <View pointerEvents="none"
    style={{ position: "absolute", left: 0, right: 0, height: 2, opacity: 0.9, backgroundColor: theme.colors.accent, ...(ruleDrag.drag.after ? { bottom: 0 } : { top: 0 }) }} /> : null;

  const table = settingsTableStyles(theme, settings.saving);

  const rowActions = (rule: RecoveryRule, index: number) => isEditing ? (
    <View style={{ width: compactRules ? undefined : 156, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 4 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={tx("编辑规则 ") + rule.id} accessibilityHint={tx("打开规则编辑器")}
        disabled={settings.saving} onPress={() => startEditRule(index)} style={table.action}>
        <Icon name="Pencil" size={15} color={linkAccent} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={tx("复制规则 ") + rule.id} accessibilityHint={tx("复制一份停用的规则草稿")}
        disabled={settings.saving || atRuleLimit} onPress={() => duplicateRuleAt(index)}
        style={s => [table.action(s), { opacity: settings.saving || atRuleLimit ? 0.4 : table.action(s).opacity }]}>
        <Icon name="Copy" size={15} color={theme.colors.foregroundMuted} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={tx("删除规则 ") + rule.id} accessibilityHint={tx("从待保存的规则列表中删除")}
        disabled={settings.saving} onPress={() => deleteRuleAt(index)} style={table.action}>
        <Icon name="Trash2" size={15} color={theme.colors.statusDanger} />
      </Pressable>
      <RuleOrderHandle id={rule.id} index={index} total={rulesDraft.length} theme={theme}
        disabled={settings.saving || rulesDraft.length < 2} active={ruleDrag.drag?.id === rule.id}
        onChoosePosition={() => setOrderingRuleId(rule.id)} onStart={() => ruleDrag.start(rule.id)}
        onMove={ruleDrag.move} onEnd={ruleDrag.end} />
    </View>
  ) : (
    <View style={{ width: compactRules ? undefined : 40, flexDirection: "row", alignItems: "center", justifyContent: "flex-end" }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tx("查看规则 ") + rule.id}
        disabled={settings.saving}
        onPress={() => startEditRule(index)}
        style={table.action}
      >
        <Icon name="ChevronRight" size={16} color={theme.colors.foregroundMuted} />
      </Pressable>
    </View>
  );

  const activeError = rulesError ? builtin(rulesError) : settings.saveError ? String(settings.saveError) : "";
  const draftChangeCount = isEditing && draftBase
    ? countRuleDraftChanges(rulesDraft, draftBase.values.rules, hookDraft, {
        hookRules: draftBase.values.hookRules,
        actionLists: draftBase.values.actionLists,
        targets: draftBase.values.targets,
      })
    : 0;
  const hasUnsavedChanges = dirty || draftChangeCount > 0;
  const displayChangeCount = draftChangeCount || (dirty ? 1 : 0);

  const resultSummary = hasFilters
    ? `${visibleRules.length} / ${rulesDraft.length} ${tx("条")}`
      + (statusFilter === "enabled" ? ` · ${tx("仅启用")}` : statusFilter === "disabled" ? ` · ${tx("仅停用")}` : "")
      + (visibleRules.length === 0 ? ` · ${tx("未找到匹配规则")}` : "")
    : `${rulesDraft.length} ${tx("条")} · ${tx("从上到下，仅执行首条匹配规则")}`;

  const emptyState = !visibleRules.length && (
    <View style={{ paddingVertical: 30, paddingHorizontal: 16, alignItems: "center", gap: 10 }}>
      <Icon name="Search" size={24} color={theme.colors.foregroundMuted} />
      <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>
        {rulesDraft.length ? tx("未找到匹配规则") : tx("暂无失败规则")}
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, textAlign: "center", lineHeight: 18, maxWidth: 300 }}>
        {!rulesDraft.length
          ? tx("新增规则，设置匹配条件与执行步骤。")
          : searchQuery.trim()
            ? tx("没有符合“{{p0}}”的规则。试试其他关键词，或重置筛选。", { p0: searchQuery.trim() })
            : tx("当前状态下没有规则。可以切回全部，查看其他规则。")}
      </Text>
      {rulesDraft.length > 0 && hasFilters ? (
        <Pressable accessibilityRole="button" onPress={clearFilters} style={buttonStyle()}>
          <Text style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: "500" }}>{tx("重置筛选")}</Text>
        </Pressable>
      ) : !rulesDraft.length ? (
        <Pressable accessibilityRole="button" disabled={settings.saving} onPress={startNewRule} style={buttonStyle(true)}>
          <Text style={{ color: theme.colors.accentForeground, fontSize: 12.5, fontWeight: "600" }}>{tx("新增规则")}</Text>
        </Pressable>
      ) : null}
    </View>
  );

  const execution = resolveShortcutSettings(config, templates);

  const saveTargets = async () => {
    if (!targetEdit || settings.saving) return;
    const removedTarget = templates.find(({ action }) => {
      if (!("target" in action) || !action.target) return false;
      const matches = (target: Target) => target.id === action.target && target.kind === (action.type === "notify" ? "webhook" : "mcp");
      return settings.values.targets.some(matches) && !targetEdit.targets.some(matches);
    });
    if (removedTarget) { setTargetError(tx("已保存动作「") + removedTarget.name + tx("」正在使用此目标，请先更换该动作的目标。")); return; }
    const result = validateRuleSettings({ ...settings.values, targets: targetEdit.targets }, templates, settings.values, reservedRuleIds);
    if (!result.values) { setTargetError(result.error); return; }
    if (await settings.save(result.values, targetEdit.revision)) {
      setTargetEdit(null);
      toast.show(tx("目标已保存"), { variant: "success" });
    } else setTargetError(tx("目标保存失败，请重新打开并核对当前配置。"));
  };

  const dark = isDarkSurface(theme.colors.surface0);
  const draftBannerBg = blendHex(theme.colors.statusWarning, theme.colors.surface0, dark ? 0.16 : 0.08);
  const draftBannerInk = calibrateReadableColor(theme.colors.statusWarning, draftBannerBg, 4.5);

  const searchInputBox = (
    <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, minHeight: 40, paddingHorizontal: 11, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, backgroundColor: theme.colors.surface0 }}>
      <Icon name="Search" size={15} color={theme.colors.foregroundMuted} />
      <TextInput
        accessibilityLabel={tx("搜索规则")}
        value={searchQuery}
        onChangeText={setSearchQuery}
        placeholder={tx("搜索标识、引擎或错误条件")}
        placeholderTextColor={theme.colors.foregroundMuted}
        style={{ flex: 1, minWidth: 0, paddingVertical: 6, color: theme.colors.foreground, fontSize: 13 }}
      />
      {!!searchQuery && <Pressable accessibilityRole="button" accessibilityLabel={tx("清空搜索")} onPress={() => setSearchQuery("")}
        style={s => {
          const hovered = isHovered(s);
          return { width: 28, height: 28, alignItems: "center", justifyContent: "center", borderRadius: 6, backgroundColor: s.pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : "transparent" };
        }}>
        <Icon name="X" size={14} color={theme.colors.foregroundMuted} />
      </Pressable>}
    </View>
  );

  const moreMenuButton = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={tx("更多规则操作")}
      accessibilityState={{ expanded: moreMenuOpen, disabled: settings.saving }}
      aria-expanded={moreMenuOpen}
      aria-haspopup="menu"
      disabled={settings.saving}
      onPress={() => setMoreMenuOpen(true)}
      style={s => {
        const hovered = isHovered(s);
        return {
          width: compactRules ? 42 : 40,
          height: compactRules ? 42 : 40,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: s.pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : theme.colors.surface0,
          opacity: settings.saving ? 0.5 : 1,
        };
      }}
    >
      <Icon name="MoreHorizontal" size={16} color={theme.colors.foreground} />
    </Pressable>
  );

  return <View style={{ gap: compactRules ? 16 : 20 }}>
    {executionGuards?.activationSection}

    {[settings.notice, library.notice].filter(Boolean).map(message => <AlertBanner key={message} tone="warning" theme={theme}>{message}</AlertBanner>)}

    <SettingsSection
      title={tx("失败规则")}
      info={<CountPill theme={theme}>{rulesDraft.length} {tx("条")}</CountPill>}
      trailing={
        <View style={{ flexDirection: "row", alignItems: "center", gap: compactRules ? 4 : 8 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isEditing ? tx("退出编辑") : tx("编辑规则列表")}
            disabled={settings.saving}
            onPress={isEditing ? requestCancelEditing : startEditing}
            style={s => {
              const hovered = isHovered(s);
              return {
                minHeight: compactRules ? 38 : 36,
                justifyContent: "center",
                paddingHorizontal: compactRules ? 8 : 11,
                borderRadius: 8,
                backgroundColor: s.pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : "transparent",
                opacity: settings.saving ? 0.5 : 1,
              };
            }}
          >
            <Text style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: "500" }}>
              {isEditing ? tx("退出编辑") : tx("编辑")}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tx("新增规则")}
            accessibilityState={{ disabled: settings.saving }}
            disabled={settings.saving}
            onPress={startNewRule}
            style={s => {
              const hovered = isHovered(s);
              return {
                minHeight: compactRules ? 38 : 36,
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: compactRules ? 10 : 12,
                borderRadius: 8,
                backgroundColor: primaryFill,
                opacity: settings.saving ? 0.5 : s.pressed ? 0.85 : hovered ? 0.92 : 1,
              };
            }}
          >
            <Icon name="Plus" size={14} color={theme.colors.accentForeground} />
            <Text style={{ color: theme.colors.accentForeground, fontSize: 12.5, fontWeight: "600" }}>{tx("新增规则")}</Text>
          </Pressable>
        </View>
      }
    >
      <SettingsCard>
        <View testID="rules-content" onLayout={event => setRuleWidth(event.nativeEvent.layout.width)} style={{ padding: compactRules ? 12 : 16, gap: compactRules ? 10 : 12, minWidth: 0 }}>
          {compactRules ? (
            <View style={{ gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                {searchInputBox}
                {moreMenuButton}
              </View>
              <RuleStatusFilter value={statusFilter} counts={statusCounts} fullWidth disabled={settings.saving} theme={theme} onValueChange={setStatusFilter} />
            </View>
          ) : (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              {searchInputBox}
              <RuleStatusFilter value={statusFilter} counts={statusCounts} disabled={settings.saving} theme={theme} onValueChange={setStatusFilter} />
              {moreMenuButton}
            </View>
          )}

          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6, minHeight: 24 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: compactRules ? 11.5 : 12, fontWeight: "500" }}>
              {resultSummary}
            </Text>
            {hasFilters && visibleRules.length > 0 && (
              <Pressable accessibilityRole="button" onPress={clearFilters} style={{ paddingVertical: 2 }}>
                <Text style={{ color: linkAccent, fontSize: 12, fontWeight: "500" }}>{tx("重置筛选")}</Text>
              </Pressable>
            )}
          </View>

          {isEditing && (
            <View style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 6,
              paddingHorizontal: 11,
              paddingVertical: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: withAlpha(theme.colors.statusWarning, 0.3),
              backgroundColor: draftBannerBg,
            }}>
              <Text style={{ color: draftBannerInk, fontSize: 12, fontWeight: "600" }}>
                {hasUnsavedChanges
                  ? tx("{{p0}} 处更改未保存", { p0: displayChangeCount })
                  : tx("正在编辑 · 尚无更改")}
              </Text>
              {!compactRules && (
                <Text style={{ color: draftBannerInk, fontSize: 11.5 }}>
                  {tx("仅修改草稿，保存规则后生效")}
                </Text>
              )}
            </View>
          )}

          {library.status === "ready" && execution.issues.map(issue => (
            <AlertBanner key={JSON.stringify([issue.ruleId, issue.actionListId, issue.shortcutId])} tone="danger" theme={theme}>
              {tx("配置「")}{issue.ruleId || issue.actionListId}{tx("」无法执行 ·")}{builtin(issue.reason || "")}
            </AlertBanner>
          ))}

          {isEditing && draftBase && draftBase.revision !== settings.revision && (
            <AlertBanner tone="warning" theme={theme}
              action={<ActionButton theme={theme} label={tx("切换到最新修订")} disabled={settings.saving} onPress={() => {
                const latest = editableShortcutSettings(settings.values, templates);
                setDraftBase({ values: latest, revision: settings.revision });
                setRulesError("");
              }} />}>
              {tx("配置已在其他位置更新，当前草稿基于旧版本。切换到最新修订后点击「保存规则」，将以当前草稿覆盖其他位置对失败规则、事件规则、共享动作链与目标的修改；若不想覆盖，请点击「取消」放弃草稿。")}
            </AlertBanner>
          )}

          {!!activeError && (
            <AlertBanner tone="danger" theme={theme}>
              {tx("规则保存失败")} · {activeError}{isEditing ? ` ${tx("草稿已保留，请重试保存。")}` : ""}
            </AlertBanner>
          )}

          {lastDeleted && isEditing && <View accessibilityRole="alert" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 9, borderWidth: 1, borderColor: withAlpha(theme.colors.accent, 0.3), backgroundColor: withAlpha(theme.colors.accent, 0.06) }}>
            <View style={{ gap: 3 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>{tx("已从草稿移除规则“")}{lastDeleted.rule.id}”</Text>
              {!!undoHint && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{builtin(undoHint || "")}</Text>}
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Pressable accessibilityRole="button" accessibilityLabel={tx("撤销删除")} disabled={undoDisabled} accessibilityState={{ disabled: undoDisabled }} onPress={undoLastDelete} style={({ pressed }) => [buttonStyle(true), { minHeight: 32, paddingHorizontal: 12, opacity: undoDisabled ? 0.5 : pressed ? 0.85 : 1 }]}>
                <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" }}>{tx("撤销")}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={deletedRules.length > 1 ? tx("保留此次删除，查看上一条") : tx("关闭提示")} disabled={settings.saving} onPress={dismissLastDelete} style={({ pressed }) => ({ minWidth: 32, minHeight: 32, alignItems: "center", justifyContent: "center", borderRadius: 6, backgroundColor: pressed ? theme.colors.surface2 : "transparent" })}>
                {deletedRules.length > 1 ? <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{tx("保留删除，查看上一条")}</Text> : <Icon name="X" size={14} color={theme.colors.foregroundMuted} />}
              </Pressable>
            </View>
          </View>}

          {compactRules ? <View style={{ gap: 10 }}>
            {visibleRules.map(({ rule, index }) => {
              const summary = summarizeFailureCondition(rule, locale);
              const steps = actionSteps(rule);
              const dimStyle = rule.enabled ? undefined : { opacity: 0.72 };
              return <View key={rule.id} ref={node => ruleDrag.register(rule.id, node)} collapsable={false}
                style={[{ borderWidth: 1, borderColor: ruleDrag.drag?.id === rule.id ? theme.colors.accent : theme.colors.border, borderRadius: 10, overflow: "hidden", backgroundColor: theme.colors.surface0 }, ruleDrag.rowStyle(rule.id, theme)]}>
                <View style={{ padding: 12, gap: 10 }}>
                  <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                    <View style={[{ flex: 1, minWidth: 0, gap: 3 }, dimStyle]}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 5, backgroundColor: theme.colors.surface1, borderWidth: 1, borderColor: theme.colors.border }}>
                          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10.5, fontWeight: "600", fontVariant: ["tabular-nums"] }}>#{index + 1}</Text>
                        </View>
                        <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontWeight: "600", fontSize: 14, lineHeight: 20 }}>{rule.id || tx("规则 ") + (index + 1)}</Text>
                      </View>
                      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, paddingLeft: 29 }}>{tx("会话引擎：")}{ruleProviderSummary(rule, providerLabels)}</Text>
                    </View>
                    <RuleEnabledControl rule={rule} isEditing={isEditing} disabled={settings.saving} theme={theme} onToggle={() => toggleRule(index)} />
                  </View>
                  <View style={[{ paddingHorizontal: 10, paddingVertical: 8, borderRadius: 7, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1, gap: 3 }, dimStyle]}>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{summary.caption}</Text>
                    {!!summary.value && <Text numberOfLines={3} style={{ color: theme.colors.foreground, fontFamily: "monospace", fontSize: 12, lineHeight: 18 }}>{summary.value}</Text>}
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <ActionStepPills steps={steps} theme={theme} muted={!rule.enabled} />
                    </View>
                    {rowActions(rule, index)}
                  </View>
                </View>
                {dropMarker(rule.id)}
              </View>;
            })}
            {emptyState}
          </View> : <View style={table.frame}>
            <View style={table.header}>
              <Text style={[table.heading, { flex: 1.25 }]}>{tx("规则标识 / 引擎")}</Text>
              <Text style={[table.heading, { flex: 1.55 }]}>{tx("匹配条件")}</Text>
              <Text style={[table.heading, { flex: 1.05 }]}>{tx("执行步骤")}</Text>
              <Text style={[table.heading, { width: 82 }]}>{tx("状态")}</Text>
              <Text style={[table.heading, { width: isEditing ? 156 : 40, textAlign: "right" }]}>{isEditing ? tx("操作") : ""}</Text>
            </View>
            {visibleRules.map(({ rule, index }) => {
              const summary = summarizeFailureCondition(rule, locale);
              const steps = actionSteps(rule);
              const dragging = ruleDrag.drag?.id === rule.id;
              const dimStyle = rule.enabled ? undefined : { opacity: 0.72 };
              return <View key={rule.id} ref={node => ruleDrag.register(rule.id, node)} collapsable={false}
                style={[{ borderTopWidth: index || dragging ? 1 : 0, borderBottomWidth: dragging ? 1 : 0, borderColor: dragging ? theme.colors.accent : theme.colors.border }, ruleDrag.rowStyle(rule.id, theme)]}>
                <View style={table.row}>
                  <View style={[{ flex: 1.25, minWidth: 0, gap: 3 }, dimStyle]}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                      <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 5, backgroundColor: theme.colors.surface1, borderWidth: 1, borderColor: theme.colors.border }}>
                        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10.5, fontWeight: "600", fontVariant: ["tabular-nums"] }}>#{index + 1}</Text>
                      </View>
                      <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontWeight: "600", fontSize: 14 }}>{rule.id || tx("规则 ") + (index + 1)}</Text>
                    </View>
                    <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12, paddingLeft: 29 }}>{tx("会话引擎：")}{ruleProviderSummary(rule, providerLabels)}</Text>
                  </View>
                  <View style={[{ flex: 1.55, minWidth: 0, gap: 2 }, dimStyle]}>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{summary.caption}</Text>
                    {!!summary.value && <Text numberOfLines={2} style={{ color: theme.colors.foreground, fontFamily: "monospace", fontSize: 12, lineHeight: 18 }}>{summary.value}</Text>}
                  </View>
                  <View style={[{ flex: 1.05, minWidth: 0 }, dimStyle]}>
                    <ActionStepPills steps={steps} theme={theme} muted={!rule.enabled} />
                  </View>
                  <View style={{ width: 82 }}>
                    <RuleEnabledControl rule={rule} isEditing={isEditing} disabled={settings.saving} theme={theme} onToggle={() => toggleRule(index)} />
                  </View>
                  {rowActions(rule, index)}
                </View>
                {dropMarker(rule.id)}
              </View>;
            })}
            {emptyState}
          </View>}

          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7, paddingTop: 2 }}>
            <View style={{ marginTop: 2 }}>
              <Icon name="ShieldCheck" size={14} color={theme.colors.foregroundMuted} />
            </View>
            <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: 11.5, lineHeight: 18 }}>
              {tx("重复命中时停止恢复；用户新消息优先；结果不确定时不自动重发。")}
            </Text>
          </View>
        </View>
      </SettingsCard>
    </SettingsSection>

    <View style={{ flexDirection: compactRules ? "column" : "row", alignItems: compactRules ? "stretch" : "flex-start", gap: compactRules ? 16 : 20 }}>
      <View style={{ flex: compactRules ? undefined : 1, minWidth: 0 }}>
        <ActionTemplatePanel state={library} theme={theme} compact={layout.compact} compactTable={compactRules || ruleWidth < 1260} targets={settings.values.targets}
          targetsDisabled={editingSessionActive || settings.saving} onManageTargets={() => {
            setTargetError(""); setTargetEdit({ targets: settings.values.targets, revision: settings.revision });
          }} validateChange={(previous, next) => validateShortcutChange(previous, next, templates, [settings.values, ...(isEditing ? [config] : [])])} />
      </View>
      <View style={{ flex: compactRules ? undefined : 1, minWidth: 0 }}>
        {executionGuards?.executionSettingsSection}
      </View>
    </View>

    {isEditing && <View
      testID="draft-savebar"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
        paddingHorizontal: compactRules ? 12 : 16,
        paddingVertical: 11,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: hasUnsavedChanges ? withAlpha(theme.colors.accent, 0.4) : theme.colors.border,
        backgroundColor: theme.colors.surface0,
        ...(Platform.OS === "web" ? ({
          position: "sticky",
          bottom: 12,
          zIndex: 15,
          boxShadow: `0 6px 20px ${withAlpha(theme.colors.foreground, 0.12)}`,
        } as unknown as ViewStyle) : undefined),
      }}
    >
      <View style={{ gap: 2 }}>
        <Text style={{ color: hasUnsavedChanges ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: 13, fontWeight: "600" }}>
          {settings.saving ? tx("正在保存…") : hasUnsavedChanges ? tx("{{p0}} 处更改未保存", { p0: displayChangeCount }) : tx("尚无更改")}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5 }}>{tx("保存规则后生效")}</Text>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={tx("放弃")} disabled={settings.saving} onPress={requestCancelEditing}
          style={s => {
            const hovered = isHovered(s);
            return [buttonStyle(), { backgroundColor: s.pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : theme.colors.surface0 }];
          }}>
          <Text style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: "500" }}>{tx("放弃")}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={tx("保存规则")} disabled={settings.saving || !hasUnsavedChanges} onPress={() => void saveRules()}
          style={s => {
            const hovered = isHovered(s);
            return [buttonStyle(true), { opacity: settings.saving || !hasUnsavedChanges ? 0.45 : s.pressed ? 0.85 : hovered ? 0.92 : 1 }];
          }}>
          <Text style={{ color: theme.colors.accentForeground, fontSize: 12.5, fontWeight: "600" }}>
            {settings.saving ? tx("正在保存…") : activeError ? tx("重试保存") : tx("保存规则")}
          </Text>
        </Pressable>
      </View>
    </View>}

    <Modal title={tx("更多规则操作")} open={moreMenuOpen} onOpenChange={setMoreMenuOpen}>
      <Modal.Content>
        <View style={{ gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tx("预览匹配")}
            onPress={() => { setMoreMenuOpen(false); setDryOpen(true); }}
            style={s => ({
              minHeight: 44,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 12,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: s.pressed ? theme.colors.surface2 : isHovered(s) ? theme.colors.surface1 : theme.colors.surface0,
            })}
          >
            <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>{tx("预览匹配")}</Text>
            <Icon name="ChevronRight" size={15} color={theme.colors.foregroundMuted} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tx("其他事件规则（{{p0}}）", { p0: hookDraft.hookRules.length })}
            disabled={settings.saving}
            onPress={() => {
              setMoreMenuOpen(false);
              if (!isEditing) startEditing();
              setEventError("");
              setEditingEvents(hookDraft);
            }}
            style={s => ({
              minHeight: 44,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 12,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: s.pressed ? theme.colors.surface2 : isHovered(s) ? theme.colors.surface1 : theme.colors.surface0,
              opacity: settings.saving ? 0.5 : 1,
            })}
          >
            <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>{tx("其他事件规则")}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <CountPill theme={theme}>{hookDraft.hookRules.length}</CountPill>
              <Icon name="ChevronRight" size={15} color={theme.colors.foregroundMuted} />
            </View>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${tx(actionListCopy.title)}（${hookDraft.actionLists.length}）`}
            disabled={settings.saving || library.status !== "ready"}
            onPress={() => {
              setMoreMenuOpen(false);
              if (!isEditing) startEditing();
              setActionListsOpen(true);
            }}
            style={s => ({
              minHeight: 44,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 12,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: s.pressed ? theme.colors.surface2 : isHovered(s) ? theme.colors.surface1 : theme.colors.surface0,
              opacity: settings.saving || library.status !== "ready" ? 0.5 : 1,
            })}
          >
            <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>{tx(actionListCopy.title)}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <CountPill theme={theme}>{hookDraft.actionLists.length}</CountPill>
              <Icon name="ChevronRight" size={15} color={theme.colors.foregroundMuted} />
            </View>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>

    {actionListsOpen && <ActionListsModal open config={{ ...config, rules: [...rulesDraft, ...deletedRules.map(entry => entry.rule)] }} templates={templates} protection={actionListProtection}
      theme={theme} compact={layout.compact} disabled={settings.saving || library.status !== "ready"}
      change={actionLists => updateExtras({ actionLists })} close={() => setActionListsOpen(false)} />}

    <TargetsModal state={targetEdit} error={builtin(targetError || "")} disabled={settings.saving} theme={theme} compact={layout.compact}
      change={targets => { setTargetError(""); setTargetEdit(current => current && { ...current, targets }); }} close={() => setTargetEdit(null)} save={() => void saveTargets()} />
    <DraftPreviewModal open={dryOpen} config={execution.values} sample={sample} change={setSample} onOpenChange={setDryOpen} theme={theme} compact={layout.compact} />
    <EventRulesModal state={editingEvents} rules={rulesDraft} templates={templates} reservedRuleIds={reservedRuleIds} maxHookTurnsPerHour={settings.values.maxHookTurnsPerHour}
      error={builtin(eventError || "")} disabled={settings.saving} theme={theme} compact={layout.compact}
      change={patch => { setEventError(""); setEditingEvents(current => current && { ...current, ...patch }); }} close={() => setEditingEvents(null)}
      apply={() => {
        if (!editingEvents) return;
        const parsed = validateRuleSettings({ ...settings.values, ...editingEvents, rules: rulesDraft }, templates, settings.values, reservedRuleIds);
        if (!parsed.values) { setEventError(parsed.error); return; }
        updateExtras({ ...editingEvents, hookRules: parsed.values.hookRules }); setEditingEvents(null);
      }} />
    <DiscardRulesModal open={confirmCancelOpen} disabled={settings.saving} theme={theme} onOpenChange={setConfirmCancelOpen} discard={discardEditing} />

    <RuleOrderModal orderingRuleId={orderingRuleId} rules={rulesDraft} saving={settings.saving} theme={theme} onClose={() => setOrderingRuleId(null)} onMove={moveRule} />

    <Modal title={tx("编辑规则")} open={editingRule !== null} onOpenChange={open => { if (!open) { setEditingRule(null); setEditRuleError(""); } }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        <RuleEditorScroll theme={theme} compact={layout.compact}>
          {editingRule && (() => {
            const editConflict = inspectRuleEditConflict(editingRule, editableShortcutSettings(settings.values, templates), settings.revision);
            const targetIndex = resolveEditTargetIndex(rulesDraft, editingRule);
            return <>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>{tx("修改条件和命中后的动作，确认后需点击“保存规则”生效。")}</Text>
              {editConflict.hasConflict && <AlertBanner tone="warning" theme={theme}>
                {editConflict.kind === "deleted"
                  ? tx("配置已在其他位置更新，此规则已被删除。当前保留你的本地输入；更新草稿后请核对冲突，切换到最新修订再保存才会覆盖外部修改。")
                  : editConflict.kind === "reordered"
                    ? tx("配置已在其他位置更新，此规则顺序已变更。当前保留你的本地输入；更新草稿后请核对冲突，切换到最新修订再保存才会覆盖外部修改。")
                    : tx("配置已在其他位置更新，当前编辑基于旧版本。当前保留你的本地输入；更新草稿后请核对冲突，切换到最新修订再保存才会覆盖外部修改。")}
              </AlertBanner>}
              <ActionListBinding rule={editingRule.sourceListId ? { ...editingRule.rule, actions: [], actionListId: editingRule.sourceListId } : editingRule.rule}
                lists={hookDraft.actionLists} templates={templates} targets={hookDraft.targets} theme={theme} disabled={settings.saving || library.status !== "ready"}
                change={rule => {
                  setEditRuleError("");
                  const resolved = resolveFailure(rule, hookDraft.actionLists);
                  setEditingRule({ ...editingRule, sourceListId: rule.actionListId, rule: { ...resolved, actions: editableActions(resolved.actions) } });
                }} />
              <RuleBuilder targets={hookDraft.targets} templates={templates} rule={editingRule.rule}
                idError={ruleIdCollisionError(editingRule.rule.id, {
                  rules: rulesDraft,
                  hookRules: hookDraft.hookRules,
                  reservedRuleIds,
                  excludeRuleIndex: targetIndex >= 0 ? targetIndex : undefined,
                })}
                theme={theme} disabled={settings.saving} compact={layout.compact}
                onChange={update => {
                  setEditRuleError("");
                  setEditingRule(current => current ? { ...current, sourceListId: update.actions ? undefined : current.sourceListId,
                    rule: { ...current.rule, ...update } } : current);
                }} />
              <RuleFooter theme={theme} label={tx("更新草稿")} error={builtin(editRuleError || "")} disabled={settings.saving}
                onCancel={() => { setEditingRule(null); setEditRuleError(""); }} onConfirm={saveEditedRule} />
            </>;
          })()}
        </RuleEditorScroll>
      </Modal.Content>
    </Modal>

    <Modal title={tx("新增规则")} open={newRuleDraft !== null} onOpenChange={open => { if (!open) { setNewRuleDraft(null); setNewHook(null); setSelectedPresetId(null); setNewRuleError(""); } }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        <RuleEditorScroll theme={theme} compact={layout.compact}>
          {newRuleDraft && <>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>{tx("可先从常见场景预设一键填充，再按需修改条件和动作；添加后需点击“保存规则”生效。")}</Text>
            <RulePresetPicker selectedId={selectedPresetId} theme={theme} compact={layout.compact} disabled={settings.saving} onApply={applyRulePreset} />
            {timingPicker}
            {blockedItems.map((issue, i) => <AlertBanner key={i} tone="danger" theme={theme}
              action={<ActionButton theme={theme} label={tx("移除失效项 {{p0}}", { p0: i + 1 })} onPress={() => setBlockedItems(items => items.filter((_, n) => n !== i))} />}>
              {builtin(issue || "")}
            </AlertBanner>)}
            {!newHook && <ActionListBinding rule={newRuleDraft} lists={hookDraft.actionLists} templates={templates} targets={hookDraft.targets} theme={theme} disabled={settings.saving || library.status !== "ready"}
              change={rule => { setNewRuleError(""); failedDraft.current.edited = true; setNewRuleDraft(rule); }} />}
            {newHook
              ? <EventForm templates={templates} rule={newHook} theme={theme} compact={layout.compact} config={config} reservedRuleIds={reservedRuleIds} change={next => { setNewRuleError(""); setNewHook(next); }} />
              : <RuleBuilder targets={hookDraft.targets} templates={templates} rule={newRuleDraft.actionListId ? { ...newRuleDraft, actions: newFailureActions } : newRuleDraft}
                  idError={ruleIdCollisionError(newRuleDraft.id, {
                    rules: rulesDraft,
                    hookRules: hookDraft.hookRules,
                    reservedRuleIds,
                  })}
                  theme={theme} disabled={settings.saving} compact={layout.compact}
                  onChange={update => {
                    if (update.actions || update.conditions) failedDraft.current.edited = true;
                    if (update.enabled !== undefined) failedDraft.current.enabledEdited = true;
                    setNewRuleError(""); setNewRuleDraft(current => current ? { ...current, ...update, ...(update.actions && { actionListId: undefined }) } : current);
                  }} />}
            <RuleFooter theme={theme} label={tx("添加到草稿")} error={newRuleError || failureOrderIssue || ""} disabled={settings.saving || newRuleBlocked} onConfirm={newHook ? addEventRule : addNewRule}
              onCancel={() => { setNewHook(null); setNewRuleDraft(null); setSelectedPresetId(null); setNewRuleError(""); }} />
          </>}
        </RuleEditorScroll>
      </Modal.Content>
    </Modal>
  </View>;
}
