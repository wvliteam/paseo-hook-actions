import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSection, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { canonicalType, chainIssue } from "../shared/action-bindings";
import { actionTemplates, resolveShortcutSettings, shortcutIdFor, templateLibrarySchema, viewTemplates } from "../shared/action-templates";
import { preferences, settingsSchema, viewRecovery, type RecoverySettings } from "../shared/contracts";
import { hookEvents, type HookEvent } from "../shared/event-catalog";
import type { HookConfig, HookRule, Target } from "../shared/hook-actions";
import { uniqueRuleId, type RulePreset } from "../shared/rule-presets";
import { isCompactAction, MAX_RECOVERY_RULES, newAction, newStepId, recoveryRuleSchema, type RecoveryRule, type RuleSample } from "../shared/rules";
import { ActionListsModal } from "./action-lists-editor";
import { actionLabels } from "./action-parameters";
import { ActionTemplatePanel } from "./action-template-panel";
import { catalogState } from "./catalog-state";
import { useExecutionGuardSettings } from "./execution-guards";
import { draftActions, eventFromRecovery, hookDraftIssues, recoveryDraftActions, recoveryFromEvent, stepIssue } from "./hook-draft";
import {
  buildRulePresetDraft,
  collectRuleIds,
  deleteHookRuleEntry,
  duplicateHookRuleEntry,
  hookRuleUndoHint,
  recoveryRuleUndoHint,
  ruleIdCollisionError,
  undoDeletedHookRule,
  undoDeletedRecoveryRule,
  type DeletedHookRuleEntry,
  type DeletedRecoveryRuleEntry,
} from "./hook-editor-state";
import { ActionButton, eventDraft, TimingPicker } from "./hook-settings";
import { useI18n } from "./i18n";
import { countRuleDraftChanges, hookRuleSearchHaystack, hookTimingCategory, ruleSearchHaystack, type RuleTimingCategory } from "./rule-condition-summary";
import { EditHookRuleModal, EditRuleModal, NewRuleModal } from "./rule-edit-modal";
import {
  applyEditedHookRuleToDraft,
  applyEditedRuleToDraft,
  createHookRuleEditSession,
  createRuleEditSession,
  resolveEditTargetIndex,
  type HookRuleEditSession,
  type RuleEditSession,
} from "./rule-edit-session";
import { RuleOrderModal } from "./rule-list-views";
import { isRuleDragDisabled, moveRuleToIndex } from "./rule-order";
import { useRuleDrag } from "./rule-order-control";
import { RulesSection } from "./rules-section";
import { DiscardRulesModal, DraftPreviewModal, RuleImportExportModal, TargetsModal } from "./settings-modals";
import { editableShortcutSettings, validateRuleSettings, validateShortcutChange } from "./shortcut-settings";
import { ActionListsSection, TargetsSection } from "./targets-section";
import { AlertBanner, isHovered, primaryButtonFill, SegmentedControl, SkeletonLines, useDelayedFlag, withAlpha } from "./ui-primitives";

type EventSettings = Pick<RecoverySettings, "hookRules" | "actionLists" | "targets">;
type SettingsTab = "rules" | "actions" | "guards";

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
  const [activeTab, setActiveTab] = useState<SettingsTab>("rules");
  const [timingCategory, setTimingCategory] = useState<RuleTimingCategory>("all");
  const [rulesDraft, setRulesDraft] = useState<RecoveryRule[]>([]);
  const [hookDraft, setHookDraft] = useState<EventSettings>({ hookRules: [], actionLists: [], targets: [] });
  const [actionListsOpen, setActionListsOpen] = useState(false);
  const [targetEdit, setTargetEdit] = useState<{ targets: Target[]; revision: string } | null>(null);
  const [targetError, setTargetError] = useState("");
  const [dryOpen, setDryOpen] = useState(false);
  const [importExportOpen, setImportExportOpen] = useState(false);
  const [sample, setSample] = useState<RuleSample>({ provider: "codex", error: { code: "session_turn_limit_exceeded", message: "" } });
  const [rulesError, setRulesError] = useState("");
  const [importUndo, setImportUndo] = useState<{
    rules: RecoveryRule[]; extras: EventSettings;
    deletedRules: DeletedRecoveryRuleEntry[]; deletedHookRules: DeletedHookRuleEntry[];
    appliedRules: RecoveryRule[]; appliedExtras: EventSettings;
  } | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [editingRule, setEditingRule] = useState<RuleEditSession | null>(null);
  const [editingHook, setEditingHook] = useState<HookRuleEditSession | null>(null);
  const [editHookError, setEditHookError] = useState("");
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
  const [orderingHookRuleId, setOrderingHookRuleId] = useState<string | null>(null);
  const [deletedRules, setDeletedRules] = useState<DeletedRecoveryRuleEntry[]>([]);
  const [deletedHookRules, setDeletedHookRules] = useState<DeletedHookRuleEntry[]>([]);
  const lastDeleted = deletedRules.at(-1);
  const lastDeletedHook = deletedHookRules.at(-1);
  const atRuleLimit = rulesDraft.length >= MAX_RECOVERY_RULES;
  const savingRules = useRef(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const editingSessionActive = isEditing || editingRule !== null || editingHook !== null || newRuleDraft !== null || importExportOpen;
  const executionGuards = useExecutionGuardSettings(settings, editingSessionActive, theme, layout);
  const [screenWidth, setScreenWidth] = useState(0);
  const compactRules = layout.compact || (screenWidth > 0 && screenWidth < 720);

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
    setRulesError("");
  };

  const moveHookRule = (id: string, target: number) => {
    if (!isEditing || settings.status !== "ready" || settings.saving) return;
    const next = moveRuleToIndex(hookDraft.hookRules, id, target);
    if (next === hookDraft.hookRules) return;
    setHookDraft(prev => ({ ...prev, hookRules: next }));
    setRulesError("");
  };

  const actionSteps = (rule: RecoveryRule) => recoveryDraftActions(rule, hookDraft.actionLists).map(action => {
    if (action.shortcutId) return templates.find(entry => shortcutIdFor(entry) === action.shortcutId)?.name ?? tx("失效的已保存动作");
    return isCompactAction(action) ? "/compact" : tx(actionLabels[action.type]) ?? action.type;
  });

  const hookActionSteps = (rule: HookRule) => draftActions(rule, hookDraft.actionLists).map(action => {
    if (action.shortcutId) return templates.find(entry => shortcutIdFor(entry) === action.shortcutId)?.name ?? tx("失效的已保存动作");
    return isCompactAction(action) ? "/compact" : tx(actionLabels[canonicalType(action)]) ?? action.type;
  });

  const hasFilters = searchQuery.trim().length > 0 || statusFilter !== "all" || timingCategory !== "all";
  const allRulesFlat: Array<{ enabled: boolean }> = [...rulesDraft, ...hookDraft.hookRules];
  const statusCounts = {
    all: allRulesFlat.length,
    enabled: allRulesFlat.filter(rule => rule.enabled).length,
    disabled: allRulesFlat.filter(rule => !rule.enabled).length,
  };
  const timingCounts = {
    all: allRulesFlat.length,
    failed: rulesDraft.length,
    events: hookDraft.hookRules.filter(rule => hookTimingCategory(rule.event) === "events").length,
    startup: hookDraft.hookRules.filter(rule => hookTimingCategory(rule.event) === "startup").length,
  };
  const normalizedQuery = searchQuery.trim().toLocaleLowerCase();
  const visibleRules = rulesDraft.map((rule, index) => ({ rule, index })).filter(({ rule }) => {
    if (timingCategory !== "all" && timingCategory !== "failed") return false;
    const matchesStatus = statusFilter === "all" || (statusFilter === "enabled" ? rule.enabled : !rule.enabled);
    if (!matchesStatus) return false;
    if (!normalizedQuery) return true;
    return ruleSearchHaystack(rule, providerLabels, actionSteps(rule), locale).includes(normalizedQuery);
  });
  const visibleHookRules = hookDraft.hookRules.map((rule, index) => ({ rule, index })).filter(({ rule }) => {
    if (timingCategory === "failed") return false;
    if (timingCategory !== "all" && hookTimingCategory(rule.event) !== timingCategory) return false;
    const matchesStatus = statusFilter === "all" || (statusFilter === "enabled" ? rule.enabled : !rule.enabled);
    if (!matchesStatus) return false;
    if (!normalizedQuery) return true;
    return hookRuleSearchHaystack(rule, providerLabels, hookActionSteps(rule), locale, hookDraft.actionLists).includes(normalizedQuery);
  });

  const dragBlocked = !isEditing || settings.status !== "ready" || settings.saving || editingRule !== null || editingHook !== null || newRuleDraft !== null || orderingRuleId !== null || orderingHookRuleId !== null || confirmCancelOpen;

  const ruleDrag = useRuleDrag(
    visibleRules.map(({ rule }) => rule.id),
    isRuleDragDisabled({ ruleCount: rulesDraft.length, hasFilters, blocked: dragBlocked }),
    `${screenWidth}:${searchQuery}:${statusFilter}:${timingCategory}:${settings.status === "ready" ? settings.revision : "loading"}`,
    (id, targetId) => moveRule(id, rulesDraft.findIndex(rule => rule.id === targetId)),
  );

  const hookRuleDrag = useRuleDrag(
    visibleHookRules.map(({ rule }) => rule.id),
    isRuleDragDisabled({ ruleCount: hookDraft.hookRules.length, hasFilters, blocked: dragBlocked }),
    `hook:${screenWidth}:${searchQuery}:${statusFilter}:${timingCategory}:${hookDraft.hookRules.length}`,
    (id, targetId) => moveHookRule(id, hookDraft.hookRules.findIndex(rule => rule.id === targetId)),
  );

  const primaryFill = primaryButtonFill(theme);
  const buttonStyle = (primary = false) => ({
    minHeight: 38,
    justifyContent: "center" as const,
    paddingHorizontal: 14,
    borderRadius: 8,
    backgroundColor: primary ? primaryFill : theme.colors.surface0,
    borderWidth: primary ? 0 : 1,
    borderColor: theme.colors.border,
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

  const revisionConflict = !!(isEditing && draftBase && draftBase.revision !== settings.revision);
  const saveRules = async () => {
    if (savingRules.current || settings.saving || !draftBase || revisionConflict) return;
    const parsed = validateRuleSettings({ ...draftBase.values, ...hookDraft, rules: rulesDraft }, templates, settings.values, reservedRuleIds, settings.protectedActionListIds);
    if (!parsed.values) { setRulesError(parsed.error); return; }
    setRulesError("");
    savingRules.current = true;
    try {
      if (await settings.save(parsed.values, draftBase.revision)) {
        setImportUndo(null);
        setIsEditing(false);
        setDeletedRules([]);
        setDeletedHookRules([]);
        toast.show(tx("更改已保存"), { variant: "success" });
      }
    } finally {
      savingRules.current = false;
    }
  };

  const startEditing = () => {
    syncDraftFromSettings(settings.values, settings.revision);
    setDeletedRules([]);
    setDeletedHookRules([]);
    setImportUndo(null);
    setIsEditing(true);
  };

  const discardEditing = () => {
    syncDraftFromSettings(settings.values, settings.revision);
    setImportUndo(null);
    setEditingRule(null);
    setEditingHook(null);
    setNewRuleDraft(null);
    setOrderingRuleId(null);
    setOrderingHookRuleId(null);
    setActionListsOpen(false);
    setDeletedRules([]);
    setDeletedHookRules([]);
    setConfirmCancelOpen(false);
    setIsEditing(false);
  };

  const startNewRule = () => {
    if (settings.saving) return;
    if (!isEditing) syncDraftFromSettings(settings.values, settings.revision);
    newEventDrafts.current.clear();
    setBlockedItems([]);
    failedDraft.current = { edited: false, enabledEdited: false, blocked: [] };
    setSelectedPresetId(null);
    setNewRuleError("");
    const id = "rule-" + Date.now();
    const initialFailure: RecoveryRule = {
      id, enabled: true, providers: ["codex"],
      trigger: { errorCodes: [], messageContains: [] },
      conditions: [[{ field: "error.code", op: "equal", value: "" }]],
      actions: [{ ...newAction("continue"), stepId: newStepId() }],
    };
    setNewRuleDraft(initialFailure);
    if (timingCategory === "events" || timingCategory === "startup") {
      const initialEvent: HookEvent = timingCategory === "startup" ? "create" : "completed";
      const blank = eventDraft(initialEvent, id, hookDraft.targets);
      newEventDrafts.current.set(initialEvent, { rule: blank, initial: blank, blocked: [] });
      setNewHook(blank);
    } else {
      setNewHook(null);
    }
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
  const updateExtras = (patch: Partial<EventSettings>) => { setHookDraft(prev => ({ ...prev, ...patch })); setRulesError(""); };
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
      if (saved) { setNewHook(saved.rule); setBlockedItems(saved.blocked); }
      else if (newHook && editedEventContent) { setNewHook({ ...newHook, event: value }); }
      else if (!newHook && newRuleDraft && failedDraft.current.edited) { setNewHook(eventFromRecovery(newRuleDraft, value)); }
      else {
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
    ? hookDraftIssues(newHook, config.actionLists, { rules: rulesDraft, hookRules: hookDraft.hookRules, reservedRuleIds }).all.length > 0
    : !!failureOrderIssue || newFailureActions.some(action => !!stepIssue("failed", action)));

  const addNewRule = () => {
    if (!newRuleDraft || blockedItems.length || !draftBase) return;
    // Direct creation has no list edits to merge. Append to one consistent snapshot,
    // including external changes received since opening. Never rebase an existing draft.
    const base = !isEditing && draftBase.revision !== settings.revision
      ? { values: editableShortcutSettings(settings.values, templates), revision: settings.revision }
      : draftBase;
    const current = isEditing ? { ...base.values, ...hookDraft, rules: rulesDraft } : base.values;
    const listId = (newHook ?? newRuleDraft).actionListId;
    if (base !== draftBase && listId && JSON.stringify(current.actionLists.find(list => list.id === listId)) !==
        JSON.stringify(draftBase.values.actionLists.find(list => list.id === listId))) {
      setNewRuleError(tx("此动作链已在其他位置更新，请重新打开后再编辑。"));
      return;
    }
    const idIssue = ruleIdCollisionError((newHook ?? newRuleDraft).id, {
      rules: current.rules, hookRules: current.hookRules, reservedRuleIds,
    });
    if (idIssue) { setNewRuleError(idIssue); return; }
    let next: RecoverySettings;
    if (newHook) {
      next = { ...current, hookRules: [...current.hookRules, newHook] };
    } else {
      if (current.rules.length >= MAX_RECOVERY_RULES) { setNewRuleError(tx("恢复规则数量已达上限")); return; }
      const parsed = recoveryRuleSchema.safeParse(newRuleDraft);
      if (!parsed.success) { setNewRuleError(parsed.error.issues.map(issue => `${issue.path.join(".") || "rule"}: ${issue.message}`).join("\n")); return; }
      next = { ...current, rules: [...current.rules, parsed.data] };
    }
    const checked = validateRuleSettings(next, templates, base.values, reservedRuleIds);
    if (!checked.values) { setNewRuleError(checked.error); return; }
    if (!isEditing) {
      setDraftBase(base);
      setDeletedRules([]);
      setDeletedHookRules([]);
      setIsEditing(true);
    }
    const { rules, hookRules, actionLists, targets } = checked.values;
    setRulesDraft(rules);
    setHookDraft({ hookRules, actionLists, targets });
    setRulesError("");
    const category = newHook ? hookTimingCategory(newHook.event) : "failed";
    if (timingCategory !== category) setTimingCategory("all");
    setSearchQuery(""); setStatusFilter("all");
    setNewHook(null); setNewRuleDraft(null); setNewRuleError("");
  };

  const startEditRule = (index: number) => {
    const session = createRuleEditSession({
      rules: rulesDraft, index, actionLists: hookDraft.actionLists, isEditing, draftBase,
      latestValues: editableShortcutSettings(settings.values, templates), latestRevision: settings.revision,
    });
    if (!session) return;
    setEditRuleError("");
    setEditingRule(session);
  };

  const saveEditedRule = () => {
    if (!editingRule) return;
    const candidate = editingRule.sourceListId ? { ...editingRule.rule, actions: [], actionListId: editingRule.sourceListId } : editingRule.rule;
    const parsed = recoveryRuleSchema.safeParse(candidate);
    if (!parsed.success) { setEditRuleError(parsed.error.issues.map(issue => `${issue.path.join(".") || "rule"}: ${issue.message}`).join("\n")); return; }
    const targetIndex = resolveEditTargetIndex(rulesDraft, editingRule);
    const idIssue = ruleIdCollisionError(parsed.data.id, { rules: rulesDraft, hookRules: hookDraft.hookRules, reservedRuleIds, excludeRuleIndex: targetIndex >= 0 ? targetIndex : undefined });
    if (idIssue) { setEditRuleError(idIssue); return; }
    const { nextRules } = applyEditedRuleToDraft(rulesDraft, editingRule, parsed.data);
    const baseSnapshot = isEditing && draftBase ? draftBase : editingRule.openedBase;
    const checked = validateRuleSettings({ ...baseSnapshot.values, ...hookDraft, rules: nextRules }, templates, baseSnapshot.values, reservedRuleIds);
    if (!checked.values) { setEditRuleError(checked.error); return; }
    if (!isEditing) { setDraftBase(editingRule.openedBase); setIsEditing(true); }
    setRulesDraft(checked.values.rules);
    setRulesError(""); setEditingRule(null); setEditRuleError("");
  };

  const startEditHookRule = (index: number) => {
    const session = createHookRuleEditSession({
      hookRules: hookDraft.hookRules,
      index,
      isEditing,
      draftBase,
      latestValues: editableShortcutSettings(settings.values, templates),
      latestRevision: settings.revision,
    });
    if (!session) return;
    setEditHookError("");
    setEditingHook(session);
  };

  const saveEditedHookRule = () => {
    if (!editingHook) return;
    const { nextHookRules } = applyEditedHookRuleToDraft(hookDraft.hookRules, editingHook, editingHook.rule);
    const baseSnapshot = isEditing && draftBase ? draftBase : editingHook.openedBase;
    const parsed = validateRuleSettings({ ...baseSnapshot.values, ...hookDraft, rules: rulesDraft, hookRules: nextHookRules }, templates, baseSnapshot.values, reservedRuleIds);
    if (!parsed.values) { setEditHookError(parsed.error); return; }
    if (!isEditing) { setDraftBase(editingHook.openedBase); setIsEditing(true); }
    updateExtras({ hookRules: parsed.values.hookRules });
    setEditingHook(null); setEditHookError("");
  };

  const duplicateRuleAt = (index: number) => {
    if (atRuleLimit || settings.saving || !rulesDraft[index]) return;
    const target = rulesDraft[index];
    const copy: RecoveryRule = { ...structuredClone(target), id: uniqueRuleId(`${target.id}-copy`, collectRuleIds(rulesDraft, hookDraft.hookRules, reservedRuleIds)), enabled: false };
    setRulesDraft(current => { const next = [...current]; next.splice(index + 1, 0, copy); return next; });
    if (statusFilter === "enabled") setStatusFilter("all");
    setRulesError("");
  };

  const duplicateHookRuleAt = (index: number) => {
    if (settings.saving) return;
    const duplicated = duplicateHookRuleEntry(hookDraft.hookRules, rulesDraft, index, statusFilter, reservedRuleIds);
    if (!duplicated) return;
    updateExtras({ hookRules: duplicated.hookRules });
    if (duplicated.nextStatusFilter !== statusFilter) setStatusFilter(duplicated.nextStatusFilter);
  };

  const deleteRuleAt = (index: number) => {
    const target = rulesDraft[index];
    if (!target) return;
    setRulesError("");
    setDeletedRules(current => [...current, { rule: target, index }]);
    setRulesDraft(current => current.filter((_, i) => i !== index));
    if (editingRule && (editingRule.originalId === target.id || editingRule.index === index)) setEditingRule(null);
  };

  const deleteHookRuleAt = (index: number) => {
    const result = deleteHookRuleEntry(hookDraft.hookRules, index, editingHook?.index ?? null);
    if (!result) return;
    updateExtras({ hookRules: result.hookRules });
    setDeletedHookRules(current => [...current, result.deleted]);
    if (result.nextEditing === null) setEditingHook(null);
    else if (editingHook) setEditingHook({ ...editingHook, index: result.nextEditing });
  };

  const undoHint = recoveryRuleUndoHint(lastDeleted, rulesDraft, hookDraft.hookRules, reservedRuleIds);
  const undoLastDelete = () => {
    if (savingRules.current || settings.saving) return;
    const restored = undoDeletedRecoveryRule(deletedRules, rulesDraft, hookDraft.hookRules, reservedRuleIds);
    if (!restored) return;
    setRulesDraft(restored.rules); setDeletedRules(restored.deletedRules); setRulesError("");
  };

  const undoHookHint = hookRuleUndoHint(lastDeletedHook, hookDraft.hookRules, rulesDraft, reservedRuleIds);
  const undoLastHookDelete = () => {
    if (savingRules.current || settings.saving) return;
    const restored = undoDeletedHookRule(deletedHookRules, hookDraft.hookRules, rulesDraft, editingHook?.index ?? null, reservedRuleIds);
    if (!restored) return;
    updateExtras({ hookRules: restored.hookRules });
    setDeletedHookRules(restored.deletedRules);
    if (editingHook && restored.nextEditing !== null) setEditingHook({ ...editingHook, index: restored.nextEditing });
  };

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

  const activeError = rulesError ? builtin(rulesError) : settings.saveError ? String(settings.saveError) : "";
  const draftChangeCount = isEditing && draftBase
    ? countRuleDraftChanges(rulesDraft, draftBase.values.rules, hookDraft, {
        hookRules: draftBase.values.hookRules, actionLists: draftBase.values.actionLists, targets: draftBase.values.targets,
      })
    : 0;
  const hasUnsavedChanges = draftChangeCount > 0;
  const requestCancelEditing = () => (hasUnsavedChanges ? setConfirmCancelOpen(true) : discardEditing());
  // Immutable draft references make undo available only until the next edit.
  const canUndoImport = importUndo && rulesDraft === importUndo.appliedRules && hookDraft === importUndo.appliedExtras;
  const undoImport = () => {
    if (!canUndoImport || settings.saving) return;
    setRulesDraft(importUndo.rules);
    setHookDraft(importUndo.extras);
    setDeletedRules(importUndo.deletedRules);
    setDeletedHookRules(importUndo.deletedHookRules);
    setImportUndo(null);
    setRulesError("");
  };
  const execution = resolveShortcutSettings(config, templates);

  const tabOptions: Array<{ value: SettingsTab; label: string }> = [
    { value: "rules", label: `${tx("规则")} (${rulesDraft.length + hookDraft.hookRules.length})` },
    { value: "actions", label: `${tx("动作与目标")} (${templates.length + hookDraft.actionLists.length + settings.values.targets.length})` },
    { value: "guards", label: tx("执行保护") },
  ];

  return (
    <View onLayout={event => setScreenWidth(event.nativeEvent.layout.width)} style={{ gap: compactRules ? 16 : 20, minWidth: 0 }}>
      {executionGuards?.activationSection}

      {[settings.notice, library.notice].filter(Boolean).map(message => <AlertBanner key={message} tone="warning" theme={theme}>{message}</AlertBanner>)}

      <SegmentedControl<SettingsTab>
        label={tx("设置分区")}
        value={activeTab}
        options={tabOptions}
        fullWidth={compactRules}
        theme={theme}
        onValueChange={setActiveTab}
      />

      {activeTab === "rules" && (
        <RulesSection
          theme={theme}
          compactRules={compactRules}
          isEditing={isEditing}
          saving={settings.saving}
          rulesDraft={rulesDraft}
          visibleRules={visibleRules}
          hookRules={hookDraft.hookRules}
          visibleHookRules={visibleHookRules}
          actionLists={hookDraft.actionLists}
          reservedRuleIds={reservedRuleIds}
          timingCategory={timingCategory}
          timingCounts={timingCounts}
          searchQuery={searchQuery}
          statusFilter={statusFilter}
          statusCounts={statusCounts}
          hasFilters={hasFilters}
          executionIssues={library.status === "ready" ? execution.issues : []}
          lastDeleted={lastDeleted}
          deletedCount={deletedRules.length}
          undoHint={undoHint}
          undoDisabled={settings.saving || !!undoHint}
          lastDeletedHook={lastDeletedHook}
          deletedHookCount={deletedHookRules.length}
          undoHookHint={undoHookHint}
          undoHookDisabled={settings.saving || !!undoHookHint}
          atRuleLimit={atRuleLimit}
          ruleDrag={ruleDrag}
          hookRuleDrag={hookRuleDrag}
          providerLabels={providerLabels}
          actionSteps={actionSteps}
          hookActionSteps={hookActionSteps}
          onTimingCategoryChange={setTimingCategory}
          onSearchChange={setSearchQuery}
          onStatusFilterChange={setStatusFilter}
          onClearFilters={() => { setSearchQuery(""); setStatusFilter("all"); setTimingCategory("all"); }}
          onStartEditing={startEditing}
          onRequestCancelEditing={requestCancelEditing}
          onStartNewRule={startNewRule}
          onOpenDryRun={() => setDryOpen(true)}
          onOpenImportExport={() => {
            if (!isEditing) syncDraftFromSettings(settings.values, settings.revision);
            setImportExportOpen(true);
          }}
          onStartEditRule={startEditRule}
          onDuplicateRule={duplicateRuleAt}
          onDeleteRule={deleteRuleAt}
          onToggleRule={index => { setRulesDraft(current => current.map((rule, i) => i === index ? { ...rule, enabled: !rule.enabled } : rule)); setRulesError(""); }}
          onChooseOrder={setOrderingRuleId}
          onStartEditHookRule={startEditHookRule}
          onDuplicateHookRule={duplicateHookRuleAt}
          onDeleteHookRule={deleteHookRuleAt}
          onToggleHookRule={index => updateExtras({ hookRules: hookDraft.hookRules.map((rule, i) => i === index ? { ...rule, enabled: !rule.enabled } : rule) })}
          onChooseHookOrder={setOrderingHookRuleId}
          onUndoDelete={undoLastDelete}
          onDismissDelete={() => setDeletedRules(current => current.slice(0, -1))}
          onUndoHookDelete={undoLastHookDelete}
          onDismissHookDelete={() => setDeletedHookRules(current => current.slice(0, -1))}
        />
      )}

      {activeTab === "actions" && (
        <View style={{ gap: compactRules ? 16 : 20, minWidth: 0 }}>
          <ActionTemplatePanel
            state={library}
            theme={theme}
            compact={layout.compact}
            compactTable={compactRules}
            targets={settings.values.targets}
            validateChange={(previous, next) => validateShortcutChange(previous, next, templates, [settings.values, ...(isEditing ? [config] : [])])}
          />
          <ActionListsSection
            actionLists={hookDraft.actionLists}
            config={{ rules: [...rulesDraft, ...deletedRules.map(entry => entry.rule)], hookRules: [...hookDraft.hookRules, ...deletedHookRules.map(entry => entry.rule)] }}
            theme={theme}
            compact={compactRules}
            disabled={settings.saving || library.status !== "ready"}
            onManage={() => { if (!isEditing) startEditing(); setActionListsOpen(true); }}
          />
          <TargetsSection
            targets={settings.values.targets}
            theme={theme}
            compact={compactRules}
            disabled={editingSessionActive || settings.saving}
            blockedByDraft={editingSessionActive}
            onManage={() => { setTargetError(""); setTargetEdit({ targets: settings.values.targets, revision: settings.revision }); }}
          />
        </View>
      )}

      {activeTab === "guards" && executionGuards?.executionSettingsSection}

      {!!activeError && (isEditing || activeTab === "rules") && (
        <AlertBanner tone="danger" theme={theme}>
          {tx("规则保存失败")} · {activeError}{isEditing ? ` ${tx("草稿已保留，请重试保存。")}` : ""}
        </AlertBanner>
      )}
      {revisionConflict && (
        <AlertBanner tone="warning" theme={theme}
          action={<ActionButton theme={theme} label={tx("切换到最新修订")} disabled={settings.saving} onPress={() => {
            setDraftBase({ values: editableShortcutSettings(settings.values, templates), revision: settings.revision });
            setRulesError("");
          }} />}>
          {tx("配置已在其他位置更新，当前草稿基于旧版本。切换到最新修订后点击「保存规则」，将以当前草稿覆盖其他位置对失败规则、事件规则、共享动作链与目标的修改；若不想覆盖，请点击「取消」放弃草稿。")}
        </AlertBanner>
      )}
      {isEditing && (
        <View
          testID="draft-savebar"
          style={{
            flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10,
            paddingHorizontal: compactRules ? 12 : 16, paddingVertical: 11, borderRadius: 12, borderWidth: 1,
            borderColor: hasUnsavedChanges ? withAlpha(theme.colors.accent, 0.4) : theme.colors.border,
            backgroundColor: theme.colors.surface0,
            ...(Platform.OS === "web" ? ({ position: "sticky", bottom: 12, zIndex: 15, boxShadow: `0 6px 20px ${withAlpha(theme.colors.foreground, 0.12)}` } as unknown as ViewStyle) : undefined),
          }}
        >
          <View style={{ gap: 2 }}>
            <Text style={{ color: hasUnsavedChanges ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: 13, fontWeight: "600" }}>
              {settings.saving ? tx("正在保存…") : hasUnsavedChanges ? tx("{{p0}} 处更改未保存", { p0: draftChangeCount }) : tx("尚无更改")}
            </Text>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5 }}>{tx("保存规则后生效")}</Text>
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            {canUndoImport && <ActionButton theme={theme} label={tx("撤销导入")} disabled={settings.saving} onPress={undoImport} />}
            <Pressable accessibilityRole="button" accessibilityLabel={tx("放弃")} disabled={settings.saving} onPress={requestCancelEditing}
              style={s => [buttonStyle(), { backgroundColor: s.pressed ? theme.colors.surface2 : isHovered(s) ? theme.colors.surface1 : theme.colors.surface0 }]}>
              <Text style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: "500" }}>{tx("放弃")}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={tx("保存规则")} disabled={settings.saving || revisionConflict || !hasUnsavedChanges} onPress={() => void saveRules()}
              style={s => [buttonStyle(true), { opacity: settings.saving || revisionConflict || !hasUnsavedChanges ? 0.45 : s.pressed ? 0.85 : isHovered(s) ? 0.92 : 1 }]}>
              <Text style={{ color: theme.colors.accentForeground, fontSize: 12.5, fontWeight: "600" }}>
                {settings.saving ? tx("正在保存…") : activeError ? tx("重试保存") : tx("保存规则")}
              </Text>
            </Pressable>
          </View>
        </View>
      )}

      {actionListsOpen && <ActionListsModal open config={{ ...config, rules: [...rulesDraft, ...deletedRules.map(entry => entry.rule)], hookRules: [...hookDraft.hookRules, ...deletedHookRules.map(entry => entry.rule)] }} templates={templates} protection={actionListProtection}
        theme={theme} compact={layout.compact} disabled={settings.saving || library.status !== "ready"}
        change={actionLists => updateExtras({ actionLists })} close={() => setActionListsOpen(false)} />}

      <TargetsModal state={targetEdit} error={builtin(targetError || "")} disabled={settings.saving} theme={theme} compact={layout.compact}
        change={targets => { setTargetError(""); setTargetEdit(current => current && { ...current, targets }); }} close={() => setTargetEdit(null)} save={() => void saveTargets()} />
      <DraftPreviewModal open={dryOpen} config={execution.values} sample={sample} change={setSample} onOpenChange={setDryOpen} theme={theme} compact={layout.compact} />
      {importExportOpen && draftBase && <RuleImportExportModal
        open
        rules={rulesDraft}
        hookRules={hookDraft.hookRules}
        actionLists={hookDraft.actionLists}
        reservedRuleIds={reservedRuleIds}
        reservedActionListIds={actionListProtection.reservedIds}
        validation={{
          baseSettings: draftBase.values,
          savedSettings: settings.values,
          protectedActionListIds: settings.protectedActionListIds,
          templates,
          targets: hookDraft.targets,
        }}
        disabled={settings.saving}
        theme={theme}
        compact={layout.compact}
        onOpenChange={setImportExportOpen}
        onImport={({ rules, hookRules, actionLists }) => {
          const appliedExtras = { ...hookDraft, hookRules, actionLists };
          setImportUndo({ rules: rulesDraft, extras: hookDraft, deletedRules, deletedHookRules, appliedRules: rules, appliedExtras });
          setIsEditing(true);
          setDeletedRules([]);
          setDeletedHookRules([]);
          setRulesDraft(rules);
          setHookDraft(appliedExtras);
          setRulesError("");
        }}
      />}
      <DiscardRulesModal open={confirmCancelOpen} disabled={settings.saving} theme={theme} onOpenChange={setConfirmCancelOpen} discard={discardEditing} />
      <RuleOrderModal orderingRuleId={orderingRuleId} rules={rulesDraft} saving={settings.saving} theme={theme} onClose={() => setOrderingRuleId(null)} onMove={moveRule} />
      <RuleOrderModal orderingRuleId={orderingHookRuleId} rules={hookDraft.hookRules} saving={settings.saving} theme={theme} title={tx("调整事件规则顺序")} onClose={() => setOrderingHookRuleId(null)} onMove={moveHookRule} />

      <EditRuleModal
        editingRule={editingRule}
        rulesDraft={rulesDraft}
        hookRules={hookDraft.hookRules}
        actionLists={hookDraft.actionLists}
        targets={hookDraft.targets}
        templates={templates}
        reservedRuleIds={reservedRuleIds}
        latestSettingsValues={settings.values}
        latestRevision={settings.revision}
        libraryReady={library.status === "ready"}
        saving={settings.saving}
        error={editRuleError}
        theme={theme}
        compact={layout.compact}
        onClose={() => { setEditingRule(null); setEditRuleError(""); }}
        onChangeSession={updater => { setEditRuleError(""); setEditingRule(updater); }}
        onSave={saveEditedRule}
      />

      <EditHookRuleModal
        editingHook={editingHook}
        config={config}
        templates={templates}
        reservedRuleIds={reservedRuleIds}
        latestSettingsValues={settings.values}
        latestRevision={settings.revision}
        maxHookTurnsPerHour={settings.values.maxHookTurnsPerHour}
        saving={settings.saving}
        error={editHookError}
        theme={theme}
        compact={layout.compact}
        onClose={() => { setEditingHook(null); setEditHookError(""); }}
        onChangeEvent={event => {
          setEditHookError("");
          setEditingHook(current => {
            if (!current || current.rule.event === event) return current;
            const drafts = new Map(current.drafts);
            drafts.set(current.rule.event, current.rule);
            const next = drafts.get(event) ?? { ...current.rule, event };
            return { ...current, rule: next, drafts };
          });
        }}
        onChangeRule={next => {
          setEditHookError("");
          setEditingHook(current => current ? { ...current, rule: next } : current);
        }}
        onSave={saveEditedHookRule}
      />

      <NewRuleModal
        newRuleDraft={newRuleDraft}
        newHook={newHook}
        newFailureActions={newFailureActions}
        selectedPresetId={selectedPresetId}
        timingPicker={timingPicker}
        blockedItems={blockedItems}
        config={config}
        rulesDraft={rulesDraft}
        hookRules={hookDraft.hookRules}
        actionLists={hookDraft.actionLists}
        targets={hookDraft.targets}
        templates={templates}
        reservedRuleIds={reservedRuleIds}
        libraryReady={library.status === "ready"}
        saving={settings.saving}
        error={newRuleError || failureOrderIssue || ""}
        confirmDisabled={newRuleBlocked}
        theme={theme}
        compact={layout.compact}
        onClose={() => { setNewHook(null); setNewRuleDraft(null); setSelectedPresetId(null); setNewRuleError(""); }}
        onApplyPreset={applyRulePreset}
        onRemoveBlockedItem={index => setBlockedItems(items => items.filter((_, n) => n !== index))}
        onChangeActionListBinding={rule => { setNewRuleError(""); failedDraft.current.edited = true; setNewRuleDraft(rule); }}
        onChangeHook={next => { setNewRuleError(""); setNewHook(next); }}
        onChangeFailureRule={update => {
          if (update.actions || update.conditions) failedDraft.current.edited = true;
          if (update.enabled !== undefined) failedDraft.current.enabledEdited = true;
          setNewRuleError("");
          setNewRuleDraft(current => current ? { ...current, ...update, ...(update.actions && { actionListId: undefined }) } : current);
        }}
        onConfirm={addNewRule}
      />
    </View>
  );
}
