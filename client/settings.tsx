import { ActionButton, DryRun, HookEditor, TimingPicker, eventDraft, EventForm, TargetEditor } from "./hook-settings";
import { eventFromRecovery, hookDraftIssues, recoveryDraftActions, recoveryFromEvent, stepIssue } from "./hook-draft";
import { chainIssue } from "../shared/action-bindings";
import { RuleFooter, RuleInput } from "./rule-form";
import { ActionStepPills, RuleEnabledControl, RuleOrderModal, RuleStatusFilter } from "./rule-list-views";
import { AlertBanner, CountPill, isHovered, SkeletonLines, StatusPill, useDelayedFlag, withAlpha } from "./ui-primitives";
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
import { RulePresetPicker } from "./rule-presets";
import { RuleBuilder } from "./rule-builder";
import { RuleOrderHandle, useRuleDrag } from "./rule-order-control";
import { moveRuleToIndex } from "./rule-order";
import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, Modal, SettingsCard, SettingsSection, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, TextInput, View, type ViewStyle } from "react-native";
import { conditionsExpression } from "../shared/conditions";
import { parseCompactTimeoutSeconds, parseIntegerRange, preferences, settingsSchema, viewRecovery, type RecoverySettings } from "../shared/contracts";
import { editableActions, isCompactAction, newAction, newStepId, MAX_RECOVERY_RULES, recoveryRuleSchema, ruleExpression, ruleProviderSummary, type RecoveryRule } from "../shared/rules";

import {
  advancedDraftEqual,
  advancedDraftFromSettings,
  reconcileAdvancedDraft,
  reconcileStandaloneDraft,
  type AdvancedGuardDraft,
} from "./settings-draft";

type EventSettings = Pick<RecoverySettings, "hookRules" | "actionLists" | "targets" | "maxHookTurnsPerHour">;
const advancedGuardLabels: Record<keyof AdvancedGuardDraft, string> = {
  maxRecoveriesPerHourPerAgent: "每小时单会话恢复上限",
  maxConcurrentCompactions: "全局最大并发压缩数",
  resumeObservationTimeoutSec: "续执行观察超时",
  settleWindowMs: "压缩稳定核对窗口",
  maxHookTurnsPerHour: "成功后提示上限",
};

export function RecoverySettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = catalogState<typeof settingsSchema>(useSettings(preferences), viewRecovery);
  const reservedRuleIds = (settings.unavailable ?? [])
    .filter(entry => entry.collection === "rules" || entry.collection === "hookRules")
    .map(entry => entry.key);
  const library = catalogState<typeof templateLibrarySchema>(useSettings(actionTemplates), viewTemplates);
  const templates = library.status === "ready" ? library.values.templates : [];
  const toast = useToast();
  const [rulesDraft, setRulesDraft] = useState<RecoveryRule[]>([]);
  const [hookDraft, setHookDraft] = useState<EventSettings>({ hookRules: [], actionLists: [], targets: [], maxHookTurnsPerHour: 3 });
  const [editingEvents, setEditingEvents] = useState<EventSettings | null>(null);
  const [eventError, setEventError] = useState("");
  const [targetEdit, setTargetEdit] = useState<{ targets: Target[]; revision: string } | null>(null);
  const [targetError, setTargetError] = useState("");
  const [dryOpen, setDryOpen] = useState(false);
  const [sample, setSample] = useState<RuleSample>({ provider: "codex", error: { code: "session_turn_limit_exceeded", message: "" } });
  const [rulesError, setRulesError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editingRule, setEditingRule] = useState<{ index: number; rule: RecoveryRule; sourceListId?: string } | null>(null);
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
  const [ruleWidth, setRuleWidth] = useState(0);
  const compactRules = layout.compact || ruleWidth < 720;
  const [compactTimeoutInput, setCompactTimeoutInput] = useState("");
  const [compactTimeoutBase, setCompactTimeoutBase] = useState<string | null>(null);
  const [compactTimeoutConflict, setCompactTimeoutConflict] = useState(false);
  const [compactTimeoutError, setCompactTimeoutError] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [advancedInputs, setAdvancedInputs] = useState<AdvancedGuardDraft>({
    maxRecoveriesPerHourPerAgent: "3",
    maxConcurrentCompactions: "2",
    resumeObservationTimeoutSec: "600",
    settleWindowMs: "1000",
    maxHookTurnsPerHour: "3",
  });
  const [advancedBase, setAdvancedBase] = useState<AdvancedGuardDraft | null>(null);
  const [advancedError, setAdvancedError] = useState("");

  const syncDraftFromSettings = (rawValues: RecoverySettings, revision: string) => {
    const values = editableShortcutSettings(rawValues, templates);
    setDraftBase({ values, revision });
    setRulesDraft(values.rules);
    setHookDraft({ hookRules: values.hookRules, actionLists: values.actionLists, targets: values.targets, maxHookTurnsPerHour: values.maxHookTurnsPerHour });
    setRulesError("");
  };

  useEffect(() => {
    if (settings.status === "ready" && !isEditing) syncDraftFromSettings(settings.values, settings.revision);
  }, [settings.status === "ready" ? settings.revision : settings.status, library.status === "ready" ? library.revision : library.status, isEditing]);

  useEffect(() => {
    if (settings.status !== "ready") return;
    const remoteCompact = String(Math.round(settings.values.compactTimeoutMs / 1000));
    const nextCompact = reconcileStandaloneDraft({
      draft: compactTimeoutInput,
      base: compactTimeoutBase,
      remote: remoteCompact,
      equals: (a, b) => a.trim() === b.trim(),
    });
    if (nextCompact.draft !== compactTimeoutInput) setCompactTimeoutInput(nextCompact.draft);
    if (nextCompact.base !== compactTimeoutBase) setCompactTimeoutBase(nextCompact.base);
    setCompactTimeoutConflict(nextCompact.conflict);
    if (!nextCompact.conflict && nextCompact.draft === remoteCompact) setCompactTimeoutError("");
  }, [settings.status === "ready" ? settings.revision : settings.status]);

  useEffect(() => {
    if (settings.status !== "ready") return;
    const remoteAdvanced = advancedDraftFromSettings(settings.values);
    const nextAdvanced = reconcileAdvancedDraft({
      draft: advancedInputs,
      base: advancedBase,
      remote: remoteAdvanced,
    });
    if (!advancedDraftEqual(nextAdvanced.draft, advancedInputs)) setAdvancedInputs(nextAdvanced.draft);
    if (!advancedBase || !advancedDraftEqual(nextAdvanced.base, advancedBase)) setAdvancedBase(nextAdvanced.base);
    if (!nextAdvanced.conflicts.length && advancedDraftEqual(nextAdvanced.draft, remoteAdvanced)) setAdvancedError("");
  }, [settings.status === "ready" ? settings.revision : settings.status, advancedInputs, advancedBase]);

  const moveRule = (id: string, target: number) => {
    if (!isEditing || settings.status !== "ready" || settings.saving || moveRuleToIndex(rulesDraft, id, target) === rulesDraft) return;
    setRulesDraft(current => moveRuleToIndex(current, id, target));
    setDirty(true);
    setRulesError("");
  };

  const visibleRules = rulesDraft.map((rule, index) => ({ rule, index })).filter(({ rule }) => {
    const matchesStatus = statusFilter === "all" || (statusFilter === "enabled" ? rule.enabled : !rule.enabled);
    const text = (rule.id + " " + ruleProviderSummary(rule) + " " + ruleExpression(rule)).toLocaleLowerCase();
    return matchesStatus && text.includes(searchQuery.trim().toLocaleLowerCase());
  });

  const ruleDrag = useRuleDrag(
    visibleRules.map(({ rule }) => rule.id),
    !isEditing || settings.status !== "ready" || settings.saving || editingRule !== null || newRuleDraft !== null || orderingRuleId !== null || confirmCancelOpen,
    `${ruleWidth}:${searchQuery}:${statusFilter}:${settings.status === "ready" ? settings.revision : "loading"}`,
    (id, targetId) => moveRule(id, rulesDraft.findIndex(rule => rule.id === targetId)),
  );

  const buttonStyle = (primary = false) => ({
    minHeight: 38, justifyContent: "center" as const, paddingHorizontal: 14, borderRadius: 8,
    backgroundColor: primary ? theme.colors.accent : theme.colors.surface0,
    borderWidth: primary ? 0 : 1, borderColor: theme.colors.border,
    opacity: settings.saving ? 0.5 : 1,
  });

  const showSettingsSkeleton = useDelayedFlag(settings.status === "loading", 300, 500, settings.status === "error" || settings.status === "invalid");

  if (settings.status !== "ready" || showSettingsSkeleton) {
    const isError = settings.status === "error" || settings.status === "invalid";
    return <View style={{ gap: 22 }}>
      <SettingsSection title="规则配置"><SettingsCard>
        <View style={{ padding: layout.compact ? 16 : 20, gap: 12, minHeight: 84 }} aria-busy={!isError || undefined}>
          {isError ? <>
            <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, lineHeight: 20 }}>
              {settings.status === "invalid"
                ? `已保存的规则配置无效：${settings.error}`
                : `无法读取规则设置：${settings.error || "请检查插件连接和日志。"}`}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Pressable accessibilityRole="button" onPress={() => void settings.reload()} style={buttonStyle(true)}>
                <Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" }}>重试读取</Text>
              </Pressable>
            </View>
          </> : showSettingsSkeleton ? <SkeletonLines theme={theme} rows={3} /> : null}
        </View>
      </SettingsCard></SettingsSection>
    </View>;
  }

  const save = (patch: Partial<typeof settings.values>) => { void settings.save({ ...settings.values, ...patch }, settings.revision); };

  const remoteCompactTimeout = String(Math.round(settings.values.compactTimeoutMs / 1000));
  const parsedCompactTimeout = parseCompactTimeoutSeconds(compactTimeoutInput);
  const compactTimeoutDirty = compactTimeoutBase !== null && compactTimeoutInput.trim() !== compactTimeoutBase.trim();
  const saveCompactTimeout = async () => {
    if (settings.saving || isEditing) return;
    if (parsedCompactTimeout.error || parsedCompactTimeout.ms === undefined) {
      setCompactTimeoutError(parsedCompactTimeout.error ?? "请输入 30–600 之间的整数秒（30 秒至 10 分钟）。");
      return;
    }
    setCompactTimeoutError("");
    if (await settings.save({ ...settings.values, compactTimeoutMs: parsedCompactTimeout.ms }, settings.revision)) {
      const saved = String(Math.round(parsedCompactTimeout.ms / 1000));
      setCompactTimeoutInput(saved);
      setCompactTimeoutBase(saved);
      setCompactTimeoutConflict(false);
      toast.show("压缩等待时长已保存", { variant: "success" });
    }
  };

  const remoteAdvanced = advancedDraftFromSettings(settings.values);
  const advancedState = reconcileAdvancedDraft({ draft: advancedInputs, base: advancedBase, remote: remoteAdvanced });
  const mergedAdvancedInputs = advancedState.draft;
  const advancedConflicts = advancedState.conflicts;
  const adoptLatestAdvancedConflicts = () => {
    const draft = { ...advancedState.draft };
    const base = { ...advancedState.base };
    for (const field of advancedConflicts) {
      draft[field] = remoteAdvanced[field];
      base[field] = remoteAdvanced[field];
    }
    setAdvancedInputs(draft);
    setAdvancedBase(base);
    setAdvancedError("");
  };
  const parsedMaxRecoveries = parseIntegerRange(mergedAdvancedInputs.maxRecoveriesPerHourPerAgent, 1, 20, "每小时恢复上限", "次");
  const parsedMaxConcurrent = parseIntegerRange(mergedAdvancedInputs.maxConcurrentCompactions, 1, 8, "最大并发压缩数", "个");
  const parsedResumeObs = parseIntegerRange(mergedAdvancedInputs.resumeObservationTimeoutSec, 30, 3600, "续执行观察超时", "秒");
  const parsedSettleWindow = parseIntegerRange(mergedAdvancedInputs.settleWindowMs, 500, 5000, "压缩稳定窗口", "毫秒");
  const parsedMaxHookTurns = parseIntegerRange(mergedAdvancedInputs.maxHookTurnsPerHour, 1, 20, "成功后提示上限", "次");
  const advancedValidationError = parsedMaxRecoveries.error ?? parsedMaxConcurrent.error ?? parsedResumeObs.error ?? parsedSettleWindow.error ?? parsedMaxHookTurns.error ?? "";
  const advancedDirty = advancedBase !== null && !advancedDraftEqual(mergedAdvancedInputs, advancedState.base);
  const saveAdvancedGuards = async () => {
    if (settings.saving || isEditing) return;
    if (advancedValidationError) {
      setAdvancedError(advancedValidationError);
      return;
    }
    setAdvancedError("");
    const nextSaved: AdvancedGuardDraft = {
      maxRecoveriesPerHourPerAgent: String(parsedMaxRecoveries.value!),
      maxConcurrentCompactions: String(parsedMaxConcurrent.value!),
      resumeObservationTimeoutSec: String(parsedResumeObs.value!),
      settleWindowMs: String(parsedSettleWindow.value!),
      maxHookTurnsPerHour: String(parsedMaxHookTurns.value!),
    };
    if (await settings.save({
      ...settings.values,
      maxRecoveriesPerHourPerAgent: parsedMaxRecoveries.value!,
      maxConcurrentCompactions: parsedMaxConcurrent.value!,
      resumeObservationTimeoutMs: parsedResumeObs.value! * 1000,
      settleWindowMs: parsedSettleWindow.value!,
      maxHookTurnsPerHour: parsedMaxHookTurns.value!,
    }, settings.revision)) {
      setAdvancedInputs(nextSaved);
      setAdvancedBase(nextSaved);
      toast.show("高级执行保护设置已保存", { variant: "success" });
    }
  };

  const saveRules = async () => {
    if (savingRules.current || settings.saving || !draftBase) return;
    const parsed = validateRuleSettings({ ...draftBase.values, ...hookDraft, rules: rulesDraft }, templates, settings.values);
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
        toast.show("更改已保存", { variant: "success" });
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
    const existingIds = [
      ...rulesDraft.map(rule => rule.id),
      ...hookDraft.hookRules.map(rule => rule.id),
    ];
    const draft = preset.build(existingIds);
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
    ? hookDraftIssues(newHook, config.actionLists).all.length > 0
    : !!failureOrderIssue || newFailureActions.some(action => !!stepIssue("failed", action)));
  const addEventRule = () => {
    if (!newHook || !draftBase || blockedItems.length) return;
    const hookRules = [...hookDraft.hookRules, newHook];
    const parsed = validateRuleSettings({ ...draftBase.values, ...hookDraft, rules: rulesDraft, hookRules }, templates, settings.values);
    if (!parsed.values) { setNewRuleError(parsed.error); return; }
    updateExtras({ hookRules: parsed.values.hookRules }); setNewHook(null); setNewRuleDraft(null); setNewRuleError("");
  };
  const startEditRule = (index: number) => {
    const rule = rulesDraft[index];
    if (!rule) return;
    setEditRuleError("");
    const resolved = resolveFailure(rule, hookDraft.actionLists);
    setEditingRule({ index, sourceListId: rule.actionListId, rule: { ...resolved, actions: editableActions(resolved.actions) } });
  };

  const addNewRule = () => {
    if (!newRuleDraft || blockedItems.length) return;
    if (atRuleLimit) { setNewRuleError("恢复规则数量已达上限"); return; }
    const parsed = recoveryRuleSchema.safeParse(newRuleDraft);
    if (!parsed.success) {
      setNewRuleError(parsed.error.issues.map(issue => `${issue.path.join(".") || "rule"}: ${issue.message}`).join("\n"));
      return;
    }
    if (rulesDraft.some(rule => rule.id === parsed.data.id)) {
      setNewRuleError("规则标识必须唯一");
      return;
    }
    const checked = validateRuleSettings({ ...settings.values, ...hookDraft, rules: [...rulesDraft, parsed.data] }, templates, settings.values);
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
    if (rulesDraft.some((rule, index) => index !== editingRule.index && rule.id === parsed.data.id)) {
      setEditRuleError("规则标识必须唯一");
      return;
    }
    const next = rulesDraft.map((rule, i) => i === editingRule.index ? parsed.data : rule);
    const checked = validateRuleSettings({ ...settings.values, ...hookDraft, rules: next }, templates, settings.values);
    if (!checked.values) { setEditRuleError(checked.error); return; }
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
    const existingIds = [...rulesDraft.map(r => r.id), ...hookDraft.hookRules.map(r => r.id), ...reservedRuleIds];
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
    if (editingRule?.index === index) setEditingRule(null);
  };

  const undoHint = atRuleLimit
    ? `列表已满（${MAX_RECOVERY_RULES} 条），腾出位置后可撤销。`
    : lastDeleted && rulesDraft.some(rule => rule.id === lastDeleted.rule.id)
      ? "规则标识已被使用，修改同名规则的标识后可撤销。"
      : "";
  const undoDisabled = settings.saving || !!undoHint;
  const dismissLastDelete = () => setDeletedRules(current => current.slice(0, -1));
  const undoLastDelete = () => {
    if (!lastDeleted || savingRules.current || undoDisabled) return;
    setRulesDraft(current => {
      const next = [...current];
      const insertAt = Math.min(lastDeleted.index, next.length);
      next.splice(insertAt, 0, lastDeleted.rule);
      return next;
    });
    setDirty(true);
    setRulesError("");
    dismissLastDelete();
  };

  const toggleRule = (index: number) => {
    setRulesDraft(current => current.map((rule, i) => i === index ? { ...rule, enabled: !rule.enabled } : rule));
    setDirty(true);
  };

  const clearFilters = () => {
    setSearchQuery("");
    setStatusFilter("all");
  };

  const dropMarker = (id: string) => ruleDrag.drag?.targetId === id && ruleDrag.drag.id !== id ? <View pointerEvents="none"
    style={{ position: "absolute", left: 0, right: 0, height: 2, opacity: 0.9, backgroundColor: theme.colors.accent, ...(ruleDrag.drag.after ? { bottom: 0 } : { top: 0 }) }} /> : null;

  const table = settingsTableStyles(theme, settings.saving);

  const rowActions = (rule: RecoveryRule, index: number) => isEditing && (
    <View style={{ width: compactRules ? undefined : 156, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 4 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={"编辑规则 " + rule.id} accessibilityHint="打开规则编辑器"
        disabled={settings.saving} onPress={() => startEditRule(index)} style={table.action}>
        <Icon name="Pencil" size={15} color={theme.colors.accent} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={"复制规则 " + rule.id} accessibilityHint="复制一份停用的规则草稿"
        disabled={settings.saving || atRuleLimit} onPress={() => duplicateRuleAt(index)}
        style={s => [table.action(s), { opacity: settings.saving || atRuleLimit ? 0.4 : table.action(s).opacity }]}>
        <Icon name="Copy" size={15} color={theme.colors.foregroundMuted} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={"删除规则 " + rule.id} accessibilityHint="从待保存的规则列表中删除"
        disabled={settings.saving} onPress={() => deleteRuleAt(index)} style={table.action}>
        <Icon name="Trash2" size={15} color={theme.colors.statusDanger} />
      </Pressable>
      <RuleOrderHandle id={rule.id} index={index} total={rulesDraft.length} theme={theme}
        disabled={settings.saving || rulesDraft.length < 2} active={ruleDrag.drag?.id === rule.id}
        onChoosePosition={() => setOrderingRuleId(rule.id)} onStart={() => ruleDrag.start(rule.id)}
        onMove={ruleDrag.move} onEnd={ruleDrag.end} />
    </View>
  );

  const activeError = rulesError || (settings.saveError ? String(settings.saveError) : "");
  const hasFilters = searchQuery.trim().length > 0 || statusFilter !== "all";
  const emptyState = !visibleRules.length && (
    <View style={{ paddingVertical: 32, paddingHorizontal: 20, alignItems: "center", gap: 10 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
        {rulesDraft.length ? "没有符合筛选条件的失败规则" : "暂无失败规则"}
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, textAlign: "center", lineHeight: 18 }}>
        {rulesDraft.length ? "尝试调整搜索关键词或切换状态筛选。" : "点击「新增规则」创建失败规则；其他触发时机的规则在「其他事件规则」中查看。"}
      </Text>
      {rulesDraft.length > 0 && hasFilters && <Pressable accessibilityRole="button" onPress={clearFilters} style={buttonStyle()}>
        <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "500" }}>清空筛选</Text>
      </Pressable>}
    </View>
  );

  const execution = resolveShortcutSettings(config, templates);
  const actionSteps = (rule: RecoveryRule) => recoveryDraftActions(rule, hookDraft.actionLists).map(action => {
    if (action.shortcutId) return templates.find(entry => shortcutIdFor(entry) === action.shortcutId)?.name ?? "失效的已保存动作";
    return isCompactAction(action) ? "/compact" : actionLabels[action.type] ?? action.type;
  });

  const saveTargets = async () => {
    if (!targetEdit || settings.saving) return;
    const removedTarget = templates.find(({ action }) => {
      if (!("target" in action) || !action.target) return false;
      const matches = (target: Target) => target.id === action.target && target.kind === (action.type === "notify" ? "webhook" : "mcp");
      return settings.values.targets.some(matches) && !targetEdit.targets.some(matches);
    });
    if (removedTarget) { setTargetError("已保存动作「" + removedTarget.name + "」正在使用此目标，请先更换该动作的目标。"); return; }
    const result = validateRuleSettings({ ...settings.values, targets: targetEdit.targets }, templates, settings.values);
    if (!result.values) { setTargetError(result.error); return; }
    if (await settings.save(result.values, targetEdit.revision)) {
      setTargetEdit(null);
      toast.show("目标已保存", { variant: "success" });
    } else setTargetError("目标保存失败，请重新打开并核对当前配置。");
  };

  return <View style={{ gap: 22 }}>
    <SettingsSection title="插件设置" trailing={<StatusPill label={settings.values.enabled ? "已启用" : "已停用"} color={settings.values.enabled ? theme.colors.statusSuccess : theme.colors.foregroundMuted} muted={!settings.values.enabled} theme={theme} />}><SettingsCard>
      <SettingsSwitch label="启用自动规则" value={settings.values.enabled}
        disabled={settings.saving || isEditing} onValueChange={enabled => save({ enabled })}
        hint="按事件和优先级匹配启用的规则。" />
      <View style={{ paddingHorizontal: layout.compact ? 16 : 20, paddingVertical: 14, borderTopWidth: 1, borderColor: theme.colors.border, gap: 10 }}>
        <View style={{ flexDirection: layout.compact ? "column" : "row", alignItems: layout.compact ? "stretch" : "center", justifyContent: "space-between", gap: 12 }}>
          <View style={{ flex: layout.compact ? undefined : 1, gap: 4 }}>
            <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "500" }}>压缩等待时长（秒）</Text>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>发送 /compact 后等待压缩开始或完成的基础时长（默认 600 秒，范围 30–600 秒）；检测到压缩仍在进行时自动延长至最长 30 分钟，保存后对之后的恢复生效。</Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View style={{ width: layout.compact ? 120 : 108 }}>
              <RuleInput label="压缩等待时长（秒）" value={compactTimeoutInput} placeholder="600" theme={theme}
                disabled={settings.saving || isEditing} invalid={!!compactTimeoutError}
                onChange={value => {
                  setCompactTimeoutInput(value);
                  setCompactTimeoutError(parseCompactTimeoutSeconds(value).error ?? "");
                }} />
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="保存压缩等待时长"
              disabled={settings.saving || isEditing || !compactTimeoutDirty || !!compactTimeoutError}
              onPress={() => void saveCompactTimeout()}
              style={s => {
                const disabled = settings.saving || isEditing || !compactTimeoutDirty || !!compactTimeoutError;
                const hovered = isHovered(s);
                return [buttonStyle(true), { minHeight: 42, opacity: disabled ? 0.45 : s.pressed ? 0.85 : hovered ? 0.92 : 1 }];
              }}>
              <Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" }}>保存</Text>
            </Pressable>
          </View>
        </View>
        {!!compactTimeoutError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12, lineHeight: 18 }}>{compactTimeoutError}</Text>}
        {compactTimeoutConflict && <AlertBanner tone="warning" theme={theme} action={<ActionButton theme={theme} label="采用最新值" onPress={() => { setCompactTimeoutInput(remoteCompactTimeout); setCompactTimeoutBase(remoteCompactTimeout); setCompactTimeoutConflict(false); setCompactTimeoutError(""); }} />}>压缩等待时长已在其他位置更新为 {remoteCompactTimeout} 秒，当前保留你的未保存输入；点击「保存」将覆盖，或采用最新值。</AlertBanner>}
      </View>
      <View style={{ paddingHorizontal: layout.compact ? 16 : 20, paddingVertical: 14, borderTopWidth: 1, borderColor: theme.colors.border, gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "500" }}>高级执行保护</Text>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>调整单会话恢复限频、压缩并发数、续执行观察超时与稳定窗口。</Text>
          </View>
          <ActionButton theme={theme} label={advancedOpen ? "收起" : "展开设置"} onPress={() => setAdvancedOpen(v => !v)} />
        </View>
        {advancedOpen && <View style={{ gap: 12, paddingTop: 4 }}>
          <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 12 }}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>每小时单会话恢复上限（1–20 次）</Text>
              <RuleInput label="每小时单会话恢复上限" value={advancedInputs.maxRecoveriesPerHourPerAgent} placeholder="3" theme={theme}
                disabled={settings.saving || isEditing} invalid={!!parsedMaxRecoveries.error}
                onChange={v => { setAdvancedError(""); setAdvancedInputs(prev => ({ ...prev, maxRecoveriesPerHourPerAgent: v })); }} />
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>全局最大并发压缩数（1–8 个）</Text>
              <RuleInput label="全局最大并发压缩数" value={advancedInputs.maxConcurrentCompactions} placeholder="2" theme={theme}
                disabled={settings.saving || isEditing} invalid={!!parsedMaxConcurrent.error}
                onChange={v => { setAdvancedError(""); setAdvancedInputs(prev => ({ ...prev, maxConcurrentCompactions: v })); }} />
            </View>
          </View>
          <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 12 }}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>续执行观察超时（30–3600 秒）</Text>
              <RuleInput label="续执行观察超时（秒）" value={advancedInputs.resumeObservationTimeoutSec} placeholder="600" theme={theme}
                disabled={settings.saving || isEditing} invalid={!!parsedResumeObs.error}
                onChange={v => { setAdvancedError(""); setAdvancedInputs(prev => ({ ...prev, resumeObservationTimeoutSec: v })); }} />
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>压缩稳定核对窗口（500–5000 毫秒）</Text>
              <RuleInput label="压缩稳定核对窗口（毫秒）" value={advancedInputs.settleWindowMs} placeholder="1000" theme={theme}
                disabled={settings.saving || isEditing} invalid={!!parsedSettleWindow.error}
                onChange={v => { setAdvancedError(""); setAdvancedInputs(prev => ({ ...prev, settleWindowMs: v })); }} />
            </View>
          </View>
          <View style={{ flexDirection: layout.compact ? "column" : "row", alignItems: layout.compact ? "stretch" : "flex-end", gap: 12 }}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>成功后提示上限（1–20 次/小时）</Text>
              <RuleInput label="成功后提示上限（次/小时）" value={advancedInputs.maxHookTurnsPerHour} placeholder="3" theme={theme}
                disabled={settings.saving || isEditing} invalid={!!parsedMaxHookTurns.error}
                onChange={v => { setAdvancedError(""); setAdvancedInputs(prev => ({ ...prev, maxHookTurnsPerHour: v })); }} />
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="保存高级执行保护设置"
              disabled={settings.saving || isEditing || !advancedDirty || !!advancedValidationError}
              onPress={() => void saveAdvancedGuards()}
              style={s => {
                const disabled = settings.saving || isEditing || !advancedDirty || !!advancedValidationError;
                const hovered = isHovered(s);
                return [buttonStyle(true), { minHeight: 42, opacity: disabled ? 0.45 : s.pressed ? 0.85 : hovered ? 0.92 : 1 }];
              }}>
              <Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" }}>保存保护参数</Text>
            </Pressable>
          </View>
          {!!(advancedError || (advancedDirty && advancedValidationError)) && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12, lineHeight: 18 }}>{advancedError || advancedValidationError}</Text>}
          {!!advancedConflicts.length && <AlertBanner tone="warning" theme={theme} action={<ActionButton theme={theme} label="采用最新值" onPress={adoptLatestAdvancedConflicts} />}>{advancedConflicts.map(field => advancedGuardLabels[field]).join("、")}已在其他位置更新，当前保留你的未保存输入；点击「保存保护参数」将覆盖这些冲突字段，或采用最新值。其他字段的修改已合并。</AlertBanner>}
        </View>}
      </View>
    </SettingsCard></SettingsSection>

    {[settings.notice, library.notice].filter(Boolean).map(message => <AlertBanner key={message} tone="warning" theme={theme}>{message}</AlertBanner>)}
    <ActionTemplatePanel state={library} theme={theme} compact={layout.compact} compactTable={compactRules} targets={settings.values.targets}
      targetsDisabled={isEditing || settings.saving} onManageTargets={() => {
        setTargetError(""); setTargetEdit({ targets: settings.values.targets, revision: settings.revision });
      }} validateChange={(previous, next) => validateShortcutChange(previous, next, templates, [settings.values, ...(isEditing ? [config] : [])])} />

    <SettingsSection title="失败规则" trailing={<CountPill theme={theme}>{rulesDraft.length} 条失败规则</CountPill>}><SettingsCard>
      <View testID="rules-content" onLayout={event => setRuleWidth(event.nativeEvent.layout.width)} style={{ padding: compactRules ? 16 : 20, gap: 14, minWidth: 0 }}>
        <View style={{ flexDirection: compactRules ? "column" : "row", alignItems: compactRules ? "stretch" : "center", justifyContent: "space-between", gap: 10 }}>
          <Text style={{ flex: compactRules ? undefined : 1, color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
            失败事件按优先级执行首条匹配规则。其他事件通过独立入口管理，等待提醒可按阈值逐级触发。{isEditing ? "拖动或点击手柄可调整优先级；修改需点击“保存规则”后生效。" : "点击编辑可启停、调整顺序或删除规则。"}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <ActionButton label="预览匹配" theme={theme} onPress={() => setDryOpen(true)} />
            <ActionButton label={`其他事件规则（${hookDraft.hookRules.length}）`} theme={theme} disabled={settings.saving} onPress={() => { if (!isEditing) startEditing(); setEventError(""); setEditingEvents(hookDraft); }} />
          </View>
        </View>

        <View style={{ flexDirection: compactRules ? "column" : "row", alignItems: compactRules ? "stretch" : "center", gap: 10 }}>
          <View style={{ flex: compactRules ? undefined : 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, minHeight: 40, paddingHorizontal: 12, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, backgroundColor: theme.colors.surface0 }}>
            <Icon name="Search" size={15} color={theme.colors.foregroundMuted} />
            <TextInput accessibilityLabel="搜索规则" value={searchQuery} onChangeText={setSearchQuery} placeholder="搜索规则标识、会话引擎、条件…" placeholderTextColor={theme.colors.foregroundMuted} style={{ flex: 1, minWidth: 0, paddingVertical: 6, color: theme.colors.foreground, fontSize: 13 }} />
            {!!searchQuery && <Pressable accessibilityRole="button" accessibilityLabel="清空搜索" onPress={() => setSearchQuery("")}
              style={s => {
                const hovered = isHovered(s);
                return { width: 26, height: 26, alignItems: "center", justifyContent: "center", borderRadius: 6, backgroundColor: s.pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : "transparent" };
              }}>
              <Icon name="X" size={14} color={theme.colors.foregroundMuted} />
            </Pressable>}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 0, flexWrap: "wrap", gap: 8 }}>
            <RuleStatusFilter value={statusFilter} disabled={settings.saving} theme={theme} onValueChange={setStatusFilter} />
            {!isEditing && <Pressable accessibilityRole="button" accessibilityLabel="编辑规则列表" disabled={settings.saving} onPress={startEditing}
              style={s => {
                const hovered = isHovered(s);
                return [buttonStyle(), { minHeight: 40, paddingVertical: 8, backgroundColor: s.pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : theme.colors.surface0, opacity: settings.saving ? 0.5 : 1 }];
              }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>编辑</Text>
            </Pressable>}
            <Pressable accessibilityRole="button" accessibilityLabel="新增规则" accessibilityState={{ disabled: settings.saving }} disabled={settings.saving} onPress={startNewRule}
              style={s => {
                const hovered = isHovered(s);
                return [buttonStyle(true), { minHeight: 40, paddingVertical: 8, opacity: settings.saving ? 0.5 : s.pressed ? 0.85 : hovered ? 0.92 : 1 }];
              }}>
              <Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" }}>＋ 新增规则</Text>
            </Pressable>
          </View>
        </View>

        {lastDeleted && isEditing && <View accessibilityRole="alert" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 9, borderWidth: 1, borderColor: withAlpha(theme.colors.accent, 0.3), backgroundColor: withAlpha(theme.colors.accent, 0.06) }}>
          <View style={{ gap: 3 }}>
            <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>已从草稿移除规则“{lastDeleted.rule.id}”</Text>
            {!!undoHint && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{undoHint}</Text>}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Pressable accessibilityRole="button" accessibilityLabel="撤销删除" disabled={undoDisabled} accessibilityState={{ disabled: undoDisabled }} onPress={undoLastDelete} style={({ pressed }) => [buttonStyle(true), { minHeight: 32, paddingHorizontal: 12, opacity: undoDisabled ? 0.5 : pressed ? 0.85 : 1 }]}>
              <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" }}>撤销</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={deletedRules.length > 1 ? "保留此次删除，查看上一条" : "关闭提示"} disabled={settings.saving} onPress={dismissLastDelete} style={({ pressed }) => ({ minWidth: 32, minHeight: 32, alignItems: "center", justifyContent: "center", borderRadius: 6, backgroundColor: pressed ? theme.colors.surface2 : "transparent" })}>
              {deletedRules.length > 1 ? <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>保留删除，查看上一条</Text> : <Icon name="X" size={14} color={theme.colors.foregroundMuted} />}
            </Pressable>
          </View>
        </View>}

        {compactRules ? <View style={{ gap: 12 }}>
          {visibleRules.map(({ rule, index }) => {
            const condition = rule.conditions ? "[" + conditionsExpression(rule.conditions) + "]" : rule.trigger.errorCodes.length ? rule.trigger.errorCodes.join(", ") : "任意错误码";
            const steps = actionSteps(rule);
            return <View key={rule.id} ref={node => ruleDrag.register(rule.id, node)} collapsable={false}
              style={[{ borderWidth: 1, borderColor: ruleDrag.drag?.id === rule.id ? theme.colors.accent : theme.colors.border, borderRadius: 10, overflow: "hidden", backgroundColor: theme.colors.surface0 }, ruleDrag.rowStyle(rule.id, theme)]}>
              <View style={{ padding: 14, gap: 10 }}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <View style={{ flex: 1, minWidth: 150, gap: 4, opacity: rule.enabled ? 1 : 0.72 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 5, backgroundColor: theme.colors.surface1, borderWidth: 1, borderColor: theme.colors.border }}>
                        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"] }}>#{index + 1}</Text>
                      </View>
                      <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontWeight: "600", fontSize: 14 }}>{rule.id || "规则 " + (index + 1)}</Text>
                    </View>
                    <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>会话引擎：{ruleProviderSummary(rule)}</Text>
                  </View>
                  <RuleEnabledControl rule={rule} isEditing={isEditing} disabled={settings.saving} theme={theme} onToggle={() => toggleRule(index)} />
                </View>
                <View style={{ paddingHorizontal: 10, paddingVertical: 7, borderRadius: 7, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1, opacity: rule.enabled ? 1 : 0.72 }}>
                  <Text numberOfLines={3} style={{ color: theme.colors.foreground, fontFamily: "monospace", fontSize: 11.5, lineHeight: 17 }}>{condition}</Text>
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
            <Text style={[table.heading, { flex: 1.35 }]}>规则标识</Text>
            <Text style={[table.heading, { flex: 0.75 }]}>会话引擎</Text>
            <Text style={[table.heading, { flex: 1.7 }]}>匹配条件</Text>
            <Text style={[table.heading, { flex: 1.05 }]}>执行步骤</Text>
            <Text style={[table.heading, { width: 88 }]}>状态</Text>
            {isEditing && <Text style={[table.heading, { width: 156, textAlign: "right" }]}>操作</Text>}
          </View>
          {visibleRules.map(({ rule, index }) => {
            const codes = rule.conditions ? "[" + conditionsExpression(rule.conditions) + "]" : rule.trigger.errorCodes.length ? rule.trigger.errorCodes.join(", ") : "任意错误码";
            const phrases = rule.trigger.messageContains.length ? rule.trigger.messageContains.join(", ") : "任意错误文本";
            const steps = actionSteps(rule);
            const dragging = ruleDrag.drag?.id === rule.id;
            const dimStyle = rule.enabled ? undefined : { opacity: 0.72 };
            return <View key={rule.id} ref={node => ruleDrag.register(rule.id, node)} collapsable={false}
              style={[{ borderTopWidth: index || dragging ? 1 : 0, borderBottomWidth: dragging ? 1 : 0, borderColor: dragging ? theme.colors.accent : theme.colors.border }, ruleDrag.rowStyle(rule.id, theme)]}>
              <View style={table.row}>
                <View style={[{ flex: 1.35, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 }, dimStyle]}>
                  <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: theme.colors.surface1, borderWidth: 1, borderColor: theme.colors.border }}>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"] }}>#{index + 1}</Text>
                  </View>
                  <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontWeight: "600", fontSize: 13 }}>{rule.id || "规则 " + (index + 1)}</Text>
                </View>
                <View style={[{ flex: 0.75, minWidth: 0, alignItems: "flex-start" }, dimStyle]}>
                  <View style={{ maxWidth: "100%", paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
                    <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "500" }}>{ruleProviderSummary(rule)}</Text>
                  </View>
                </View>
                <View style={[{ flex: 1.7, minWidth: 0 }, dimStyle]}>
                  <View style={{ paddingHorizontal: 9, paddingVertical: 6, borderRadius: 7, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
                    <Text numberOfLines={2} style={{ color: theme.colors.foreground, fontFamily: "monospace", fontSize: 11.5, lineHeight: 16 }}>
                      {codes}{rule.trigger.messageContains.length ? " · " + phrases : ""}
                    </Text>
                  </View>
                </View>
                <View style={[{ flex: 1.05, minWidth: 0 }, dimStyle]}>
                  <ActionStepPills steps={steps} theme={theme} muted={!rule.enabled} />
                </View>
                <View style={{ width: 88 }}>
                  <RuleEnabledControl rule={rule} isEditing={isEditing} disabled={settings.saving} theme={theme} onToggle={() => toggleRule(index)} />
                </View>
                {rowActions(rule, index)}
              </View>
              {dropMarker(rule.id)}
            </View>;
          })}
          {emptyState}
        </View>}
      </View>
    </SettingsCard></SettingsSection>

    {library.status === "ready" && execution.issues.map(issue => <AlertBanner key={JSON.stringify([issue.ruleId, issue.actionListId, issue.shortcutId])} tone="danger" theme={theme}>配置「{issue.ruleId || issue.actionListId}」无法执行 · {issue.reason}</AlertBanner>)}
    {isEditing && draftBase && draftBase.revision !== settings.revision && <AlertBanner tone="warning" theme={theme}
      action={<ActionButton theme={theme} label="切换到最新修订" disabled={settings.saving} onPress={() => {
        const latest = editableShortcutSettings(settings.values, templates);
        setDraftBase({ values: latest, revision: settings.revision });
        setRulesError("");
      }} />}>
      配置已在其他位置更新，当前草稿基于旧版本。切换到最新修订后点击「保存规则」，将以当前草稿覆盖其他位置对失败规则、事件规则、共享动作链、目标与成功后提示上限的修改；若不想覆盖，请点击「取消」放弃草稿。
    </AlertBanner>}
    {!!activeError && <AlertBanner tone="danger" theme={theme}>{activeError}</AlertBanner>}
    {isEditing && <View style={{
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 12,
      paddingHorizontal: 16,
      paddingVertical: 12,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: dirty ? withAlpha(theme.colors.accent, 0.4) : theme.colors.border,
      backgroundColor: theme.colors.surface0,
      ...(Platform.OS === "web" ? ({ boxShadow: `0 4px 16px ${withAlpha(theme.colors.foreground, 0.08)}` } as ViewStyle) : undefined),
    }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dirty ? theme.colors.accent : theme.colors.foregroundMuted }} />
        <Text style={{ color: dirty ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: 13, fontWeight: dirty ? "600" : "500" }}>
          {dirty ? "有未保存的规则更改" : "正在编辑规则列表"}
        </Text>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Pressable accessibilityRole="button" disabled={settings.saving} onPress={requestCancelEditing}
          style={s => {
            const hovered = isHovered(s);
            return [buttonStyle(), { backgroundColor: s.pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : theme.colors.surface0 }];
          }}>
          <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>取消</Text>
        </Pressable>
        <Pressable accessibilityRole="button" disabled={settings.saving || !dirty} onPress={() => void saveRules()}
          style={s => {
            const hovered = isHovered(s);
            return [buttonStyle(true), { opacity: settings.saving || !dirty ? 0.45 : s.pressed ? 0.85 : hovered ? 0.92 : 1 }];
          }}>
          <Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" }}>{settings.saving ? "正在保存…" : "保存规则"}</Text>
        </Pressable>
      </View>
    </View>}

    <Modal title="通知目标和 MCP 服务" open={!!targetEdit} onOpenChange={open => { if (!open && !settings.saving) setTargetEdit(null); }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        {targetEdit && <RuleEditorScroll theme={theme} compact={layout.compact}>
          <TargetEditor expanded targets={targetEdit.targets} theme={theme} change={targets => { setTargetError(""); setTargetEdit({ ...targetEdit, targets }); }} />
          <RuleFooter theme={theme} label="保存目标" error={targetError} disabled={settings.saving}
            onCancel={() => setTargetEdit(null)} onConfirm={() => void saveTargets()} />
        </RuleEditorScroll>}
      </Modal.Content>
    </Modal>
    <Modal title="草稿预览匹配" open={dryOpen} onOpenChange={setDryOpen}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        <RuleEditorScroll theme={theme} compact={layout.compact}>
          <DryRun config={execution.values} sample={sample} change={setSample} theme={theme} />
        </RuleEditorScroll>
      </Modal.Content>
    </Modal>
    <Modal title="其他事件规则" open={editingEvents !== null} onOpenChange={open => { if (!open) setEditingEvents(null); }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        {editingEvents && <RuleEditorScroll theme={theme} compact={layout.compact} testID={editingEvents.hookRules.length ? undefined : "compact-modal-viewport"}>
          <HookEditor templates={templates} compact={layout.compact} reservedRuleIds={reservedRuleIds} config={{ ...editingEvents, rules: rulesDraft }} theme={theme} change={patch => {
            setEventError(""); setEditingEvents({ ...editingEvents, ...patch });
          }} />
          <View style={{ gap: 6 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>成功后提示上限（次/小时）</Text>
            <RuleInput label="成功后提示上限（次/小时）" value={String(editingEvents.maxHookTurnsPerHour || "")} theme={theme}
              onChange={v => { setEventError(""); setEditingEvents({ ...editingEvents, maxHookTurnsPerHour: Number(v) }); }} />
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>每条规则、每个会话独立计数，发送提示和接续提示共用；提交前预留次数。默认 3，范围 1–20。</Text>
          </View>
          <RuleFooter theme={theme} label="应用到草稿" error={eventError} disabled={settings.saving || editingEvents.hookRules.some(rule => hookDraftIssues(rule, editingEvents.actionLists).all.length > 0)}
            onCancel={() => setEditingEvents(null)} onConfirm={() => {
              const parsed = validateRuleSettings({ ...settings.values, ...editingEvents, rules: rulesDraft }, templates, settings.values);
              if (!parsed.values) { setEventError(parsed.error); return; }
              updateExtras({ ...editingEvents, hookRules: parsed.values.hookRules }); setEditingEvents(null);
            }} />
        </RuleEditorScroll>}
      </Modal.Content>
    </Modal>

    <Modal title="放弃未保存的更改" open={confirmCancelOpen} onOpenChange={setConfirmCancelOpen}>
      <Modal.Content>
        <View style={{ gap: 16 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>放弃后，规则条件和执行步骤将恢复到上次保存的状态。</Text>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
            <Pressable accessibilityRole="button" onPress={() => setConfirmCancelOpen(false)} style={buttonStyle()}><Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>继续编辑</Text></Pressable>
            <Pressable accessibilityRole="button" onPress={discardEditing} style={{ minHeight: 38, justifyContent: "center", paddingHorizontal: 14, borderRadius: 8, backgroundColor: theme.colors.statusDanger }}><Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" }}>放弃更改</Text></Pressable>
          </View>
        </View>
      </Modal.Content>
    </Modal>

    <RuleOrderModal orderingRuleId={orderingRuleId} rules={rulesDraft} saving={settings.saving} theme={theme} onClose={() => setOrderingRuleId(null)} onMove={moveRule} />

    <Modal title="编辑规则" open={editingRule !== null} onOpenChange={open => { if (!open) { setEditingRule(null); setEditRuleError(""); } }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        <RuleEditorScroll theme={theme} compact={layout.compact}>
          {editingRule && <>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>修改条件和命中后的动作，确认后需点击“保存规则”生效。</Text>
            <RuleBuilder targets={hookDraft.targets} templates={templates} rule={editingRule.rule} theme={theme} disabled={settings.saving} compact={layout.compact}
              onChange={update => {
                setEditRuleError("");
                setEditingRule(current => current ? { ...current, sourceListId: update.actions ? undefined : current.sourceListId,
                  rule: { ...current.rule, ...update } } : current);
              }} />
            <RuleFooter theme={theme} label="更新草稿" error={editRuleError} disabled={settings.saving}
              onCancel={() => { setEditingRule(null); setEditRuleError(""); }} onConfirm={saveEditedRule} />
          </>}
        </RuleEditorScroll>
      </Modal.Content>
    </Modal>

    <Modal title="新增规则" open={newRuleDraft !== null} onOpenChange={open => { if (!open) { setNewRuleDraft(null); setNewHook(null); setSelectedPresetId(null); setNewRuleError(""); } }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        <RuleEditorScroll theme={theme} compact={layout.compact}>
          {newRuleDraft && <>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>可先从常见场景预设一键填充，再按需修改条件和动作；添加后需点击“保存规则”生效。</Text>
            <RulePresetPicker selectedId={selectedPresetId} theme={theme} compact={layout.compact} disabled={settings.saving} onApply={applyRulePreset} />
            {timingPicker}
            {blockedItems.map((issue, i) => <AlertBanner key={i} tone="danger" theme={theme}
              action={<ActionButton theme={theme} label={`移除失效项 ${i + 1}`} onPress={() => setBlockedItems(items => items.filter((_, n) => n !== i))} />}>
              {issue}
            </AlertBanner>)}
            {newHook
              ? <EventForm templates={templates} rule={newHook} theme={theme} compact={layout.compact} config={config} change={next => { setNewRuleError(""); setNewHook(next); }} />
              : <RuleBuilder targets={hookDraft.targets} templates={templates} rule={newRuleDraft.actionListId ? { ...newRuleDraft, actions: newFailureActions } : newRuleDraft} theme={theme} disabled={settings.saving} compact={layout.compact}
                  onChange={update => {
                    if (update.actions || update.conditions) failedDraft.current.edited = true;
                    if (update.enabled !== undefined) failedDraft.current.enabledEdited = true;
                    setNewRuleError(""); setNewRuleDraft(current => current ? { ...current, ...update, ...(update.actions && { actionListId: undefined }) } : current);
                  }} />}
            <RuleFooter theme={theme} label="添加到草稿" error={newRuleError || failureOrderIssue || ""} disabled={settings.saving || newRuleBlocked} onConfirm={newHook ? addEventRule : addNewRule}
              onCancel={() => { setNewHook(null); setNewRuleDraft(null); setSelectedPresetId(null); setNewRuleError(""); }} />
          </>}
        </RuleEditorScroll>
      </Modal.Content>
    </Modal>

    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 2 }}>
      <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: theme.colors.foregroundMuted, opacity: 0.6 }} />
      <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
        执行保护：续执行仍命中当前规则时停止自动恢复；用户新消息优先；结果不确定时不自动重发。
      </Text>
    </View>
  </View>;
}
