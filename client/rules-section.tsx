import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RuleWarnings } from "./rule-warnings";
import type { RuleWarning } from "./rule-checks";
import { RuleTools, RuleSelector, type ManagementProps } from "./rule-tools";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { Platform, Pressable, Text, TextInput, View } from "react-native";
import { eventNames, hasIndependentThresholds } from "../shared/event-catalog";
import type { HookRule } from "../shared/hook-actions";
import { ruleProviderSummary, type RecoveryRule } from "../shared/rules";
import { MAX_HOOK_RULES } from "./hook-editor-state";
import { useI18n } from "./i18n";
import type { FailureConditionSummary, RuleTimingCategory } from "./rule-condition-summary";
import { ActionStepPills, RuleEnabledControl, RuleStatusFilter } from "./rule-list-views";
import { RuleOrderHandle, type useRuleDrag } from "./rule-order-control";
import { settingsTableStyles } from "./settings-table";
import { accentTextColor, AlertBanner, blendHex, calibrateReadableColor, CountPill, isDarkSurface, isHovered, primaryButtonFill, SegmentedControl, withAlpha } from "./ui-primitives";
import { opaqueSurface, parseHexColor } from "./theme-contrast";
import { onEscape } from "./web";

type Theme = PluginSurfaceProps["theme"];

export type ExecutionIssue = { ruleId?: string; actionListId?: string; shortcutId?: string; reason?: string };

export function RulesSection({
  theme: hostTheme,
  compactRules, modalOpen = false, facets, facetIndex, onFacets, onBatch,
  isEditing,
  renderNativeSaveShortcut,
  saving,
  rulesDraft,
  visibleRules,
  hookRules,
  visibleHookRules,
  setupRuleId,
  timingCategory,
  timingCounts,
  searchQuery,
  statusFilter,
  statusCounts,
  hasFilters,
  executionIssues,
  draftWarnings,
  lastDeleted,
  deletedCount,
  undoHint,
  undoDisabled,
  lastDeletedHook,
  deletedHookCount,
  undoHookHint,
  undoHookDisabled,
  atRuleLimit,
  ruleDrag,
  hookRuleDrag,
  providerLabels,
  onTimingCategoryChange,
  onSearchChange,
  onStatusFilterChange,
  onClearFilters,
  onStartEditing,
  onRequestCancelEditing,
  onStartNewRule,
  onOpenDryRun,
  onOpenImportExport,
  onStartEditRule,
  onDuplicateRule,
  onDeleteRule,
  onToggleRule,
  onChooseOrder,
  onStartEditHookRule,
  onDuplicateHookRule,
  onDeleteHookRule,
  onToggleHookRule,
  onChooseHookOrder,
  onUndoDelete,
  onDismissDelete,
  onUndoHookDelete,
  onDismissHookDelete,
}: ManagementProps & {
  theme: Theme;
  compactRules: boolean;
  modalOpen?: boolean;
  isEditing: boolean;
  renderNativeSaveShortcut?: () => ReactNode;
  saving: boolean;
  rulesDraft: RecoveryRule[];
  visibleRules: Array<{ rule: RecoveryRule; index: number; steps: string[]; summary: FailureConditionSummary; regexIssue?: string }>;
  hookRules: HookRule[];
  setupRuleId?: string;
  visibleHookRules: Array<{ rule: HookRule; index: number; steps: string[]; summary: FailureConditionSummary; issues: string[] }>;
  timingCategory: RuleTimingCategory;
  timingCounts: { all: number; failed: number; events: number; startup: number };
  searchQuery: string;
  statusFilter: string;
  statusCounts: { all: number; enabled: number; disabled: number };
  hasFilters: boolean;
  executionIssues: ExecutionIssue[];
  draftWarnings: RuleWarning[];
  lastDeleted?: { rule: RecoveryRule; index: number };
  deletedCount: number;
  undoHint?: string;
  undoDisabled: boolean;
  lastDeletedHook?: { rule: HookRule; index: number };
  deletedHookCount: number;
  undoHookHint?: string;
  undoHookDisabled: boolean;
  atRuleLimit: boolean;
  ruleDrag: ReturnType<typeof useRuleDrag>;
  hookRuleDrag: ReturnType<typeof useRuleDrag>;
  providerLabels: { all: string; unconfigured: string; conditional: string };
  onTimingCategoryChange(category: RuleTimingCategory): void;
  onSearchChange(value: string): void;
  onStatusFilterChange(value: string): void;
  onClearFilters(): void;
  onStartEditing(): void;
  onRequestCancelEditing(): void;
  onStartNewRule(): void;
  onOpenDryRun(): void;
  onOpenImportExport?(): void;
  onStartEditRule(index: number): void;
  onDuplicateRule(index: number): void;
  onDeleteRule(index: number): void;
  onToggleRule(index: number): void;
  onChooseOrder(id: string): void;
  onStartEditHookRule(index: number): void;
  onDuplicateHookRule(index: number): void;
  onDeleteHookRule(index: number): void;
  onToggleHookRule(index: number): void;
  onChooseHookOrder(id: string): void;
  onUndoDelete(): void;
  onDismissDelete(): void;
  onUndoHookDelete(): void;
  onDismissHookDelete(): void;
}) {
  const { tx, builtin } = useI18n();
  // The SDK doesn't expose the host canvas color. Give the rule cards a known
  // base when surface0 is translucent, so their nested pills use the painted
  // background rather than comparing text with uncomposited RGB channels.
  const canvas = parseHexColor(hostTheme.colors.foreground)
    ? isDarkSurface(hostTheme.colors.foreground) ? "#ffffff" : "#0f172a"
    : hostTheme.colors.surface0;
  const base = opaqueSurface(hostTheme.colors.surface0, canvas);
  const theme: Theme = { ...hostTheme, colors: {
    ...hostTheme.colors,
    surface0: base,
    surface1: opaqueSurface(hostTheme.colors.surface1, base),
    surface2: opaqueSurface(hostTheme.colors.surface2, base),
  } };
  const primaryFill = primaryButtonFill(theme);
  const linkAccent = accentTextColor(theme);
  const table = settingsTableStyles(theme, saving, compactRules);
  const touchSize = table.actionSize;
  const actionGap = 4;
  const actionDividerStyle = { width: 1, height: 18, marginHorizontal: actionGap, backgroundColor: theme.colors.border };
  // Edit, duplicate, reorder, divider, delete form four gaps in the action column.
  const editActionCount = 4;
  const editActionWidth = editActionCount * (table.actionSize + actionGap)
    + actionDividerStyle.width + 2 * actionDividerStyle.marginHorizontal;
  const tableEditActionStyle = {
    width: editActionWidth,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: actionGap,
  } as const;
  const viewActionStyle = {
    width: compactRules ? undefined : table.actionSize,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
  } as const;
  const dark = isDarkSurface(theme.colors.surface0);
  const mutedOnSurface0 = calibrateReadableColor(theme.colors.foregroundMuted, theme.colors.surface0, 4.5);
  const mutedOnSurface1 = calibrateReadableColor(theme.colors.foregroundMuted, theme.colors.surface1, 4.5);
  const mutedValueOnSurface0 = calibrateReadableColor(
    blendHex(theme.colors.foreground, theme.colors.foregroundMuted, 0.55),
    theme.colors.surface0,
    4.5,
  );
  const mutedValueOnSurface1 = calibrateReadableColor(
    blendHex(theme.colors.foreground, theme.colors.foregroundMuted, 0.55),
    theme.colors.surface1,
    4.5,
  );
  const [moreOpen, setMoreOpen] = useState(false);
  const moreButtonRef = useRef<View>(null);

  useEffect(() => {
    if (!compactRules || !onOpenImportExport || saving || modalOpen) setMoreOpen(false);
  }, [compactRules, onOpenImportExport, saving, modalOpen]);

  useEffect(() => {
    if (!moreOpen || modalOpen) return;
    return onEscape(() => {
      setMoreOpen(false);
      (moreButtonRef.current as unknown as { focus?: () => void } | null)?.focus?.();
    });
  }, [moreOpen, modalOpen]);

  const visible = [...visibleRules, ...visibleHookRules].map(({ rule }) => rule.id);
  // A changed result set or edited collection invalidates selection and pending deletion together.
  const visibleIds = JSON.stringify(visible);
  const scope = useMemo(() => ({ isEditing, visibleIds, facetIndex }), [isEditing, visibleIds, facetIndex]);
  const [selection, setSelection] = useState({ scope, ids: new Set<string>() });
  const selected = scope === selection.scope ? selection.ids : new Set<string>();
  const select = (ids: Set<string>) => setSelection({ scope, ids });
  const selector = (id: string) => isEditing && <RuleSelector id={id} checked={selected.has(id)} theme={theme} disabled={saving} compact={compactRules}
    toggle={() => {
      const next = new Set(selected);
      if (next.has(id)) next.delete(id); else next.add(id);
      select(next);
    }} />;
  const ruleTitle = (rule: RecoveryRule | HookRule, index: number) =>
    <Text numberOfLines={1} style={{
      flexGrow: 1,
      flexShrink: 1,
      color: rule.enabled ? theme.colors.foreground : mutedOnSurface0,
      fontWeight: rule.enabled ? "600" : "500",
      fontSize: 14,
      lineHeight: 20,
    }}>
      {rule.displayName || rule.id || tx("规则 ") + (index + 1)}
    </Text>;
  const secondaryId = (rule: RecoveryRule | HookRule) => !!rule.displayName &&
    <Text numberOfLines={1} style={{ fontSize: 11, color: mutedOnSurface0 }}>{rule.id}</Text>;
  const totalRules = rulesDraft.length + hookRules.length;
  const atHookLimit = hookRules.length >= MAX_HOOK_RULES;
  const showFailureGroup = timingCategory === "all" || timingCategory === "failed";
  const showHookGroup = timingCategory === "all" || timingCategory === "events" || timingCategory === "startup";
  const visibleTotal = (showFailureGroup ? visibleRules.length : 0) + (showHookGroup ? visibleHookRules.length : 0);
  // The native settings screen owns no scrolling surface. Put the same save
  // action near long-list readers without counting shortcuts as sortable rows.
  const withNativeSaveShortcut = (row: ReactNode, position: number) => {
    if (Platform.OS === "web" || !isEditing || !renderNativeSaveShortcut ||
        visibleTotal < 6 || position % 4 !== 0 || position >= visibleTotal) return row;
    return [row, (
      <View key={`native-save-${position}`} testID="native-list-draft-save" style={{
        flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8,
        paddingHorizontal: 12, paddingVertical: 8,
        backgroundColor: theme.colors.surface0, borderColor: withAlpha(theme.colors.accent, 0.4),
        borderTopWidth: 1, borderBottomWidth: 1, borderLeftWidth: 3,
      }}>
        {renderNativeSaveShortcut()}
      </View>
    )];
  };
  const hookRowOffset = showFailureGroup ? visibleRules.length : 0;

  const buttonStyle = (primary = false) => ({
    minWidth: touchSize,
    minHeight: 40,
    justifyContent: "center" as const,
    paddingHorizontal: 14,
    borderRadius: 8,
    backgroundColor: primary ? primaryFill : theme.colors.surface0,
    borderWidth: primary ? 0 : 1,
    borderColor: theme.colors.border,
    opacity: saving ? 0.5 : 1,
  });

  const dropMarker = (drag: ReturnType<typeof useRuleDrag>, id: string) => drag.drag?.targetId === id && drag.drag.id !== id ? (
    <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, height: 2, opacity: 0.9, backgroundColor: theme.colors.accent, ...(drag.drag.after ? { bottom: 0 } : { top: 0 }) }} />
  ) : null;

  const hookProviderText = (rule: HookRule) => !rule.providers?.length
    ? providerLabels.unconfigured
    : rule.providers.includes("*")
      ? providerLabels.all
      : rule.providers.join(", ");

  const dangerActionStyle = (state: Parameters<typeof table.action>[0]) => [
    table.action(state),
    {
      borderWidth: 1,
      borderColor: withAlpha(theme.colors.statusDanger, 0.25),
      backgroundColor: state.pressed ? withAlpha(theme.colors.statusDanger, 0.14) : isHovered(state) ? withAlpha(theme.colors.statusDanger, 0.08) : "transparent",
    },
  ];

  const failureOrderHandle = (rule: RecoveryRule, index: number) => (
    <RuleOrderHandle id={rule.id} index={index} total={rulesDraft.length} theme={theme} compact={compactRules}
      disabled={saving || rulesDraft.length < 2} active={ruleDrag.drag?.id === rule.id}
      onChoosePosition={() => { setMoreOpen(false); onChooseOrder(rule.id); }} onStart={() => ruleDrag.start(rule.id)}
      onMove={ruleDrag.move} onEnd={ruleDrag.end} />
  );

  const hookOrderHandle = (rule: HookRule, index: number) => (
    <RuleOrderHandle id={rule.id} index={index} total={hookRules.length} theme={theme} compact={compactRules}
      disabled={saving || hookRules.length < 2} active={hookRuleDrag.drag?.id === rule.id}
      onChoosePosition={() => { setMoreOpen(false); onChooseHookOrder(rule.id); }} onStart={() => hookRuleDrag.start(rule.id)}
      onMove={hookRuleDrag.move} onEnd={hookRuleDrag.end} />
  );

  const failureRowActions = (rule: RecoveryRule, index: number) => isEditing ? (
    compactRules ? (
      <View testID={`rule-card-actions-${rule.id}`} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 8, borderTopWidth: 1, borderTopColor: theme.colors.border }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Pressable accessibilityRole="button" accessibilityLabel={tx("编辑规则 ") + rule.id} accessibilityHint={tx("打开规则编辑器")}
            disabled={saving} onPress={() => { setMoreOpen(false); onStartEditRule(index); }} style={table.action}>
            <Icon name="Pencil" size={15} color={linkAccent} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={tx("复制规则 ") + rule.id} accessibilityHint={tx("复制一份停用的规则草稿")}
            disabled={saving || atRuleLimit} onPress={() => onDuplicateRule(index)}
            style={s => [table.action(s), { opacity: saving || atRuleLimit ? 0.4 : table.action(s).opacity }]}>
            <Icon name="Copy" size={15} color={theme.colors.foregroundMuted} />
          </Pressable>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={tx("删除规则 ") + rule.id} accessibilityHint={tx("从待保存的规则列表中删除")}
          disabled={saving} onPress={() => onDeleteRule(index)} style={dangerActionStyle}>
          <Icon name="Trash2" size={15} color={theme.colors.statusDanger} />
        </Pressable>
      </View>
    ) : (
      <View style={tableEditActionStyle}>
        <Pressable accessibilityRole="button" accessibilityLabel={tx("编辑规则 ") + rule.id} accessibilityHint={tx("打开规则编辑器")}
          disabled={saving} onPress={() => { setMoreOpen(false); onStartEditRule(index); }} style={table.action}>
          <Icon name="Pencil" size={15} color={linkAccent} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={tx("复制规则 ") + rule.id} accessibilityHint={tx("复制一份停用的规则草稿")}
          disabled={saving || atRuleLimit} onPress={() => onDuplicateRule(index)}
          style={s => [table.action(s), { opacity: saving || atRuleLimit ? 0.4 : table.action(s).opacity }]}>
          <Icon name="Copy" size={15} color={theme.colors.foregroundMuted} />
        </Pressable>
        {failureOrderHandle(rule, index)}
        <View style={actionDividerStyle} />
        <Pressable accessibilityRole="button" accessibilityLabel={tx("删除规则 ") + rule.id} accessibilityHint={tx("从待保存的规则列表中删除")}
          disabled={saving} onPress={() => onDeleteRule(index)} style={table.action}>
          <Icon name="Trash2" size={15} color={theme.colors.statusDanger} />
        </Pressable>
      </View>
    )
  ) : (
    <View style={viewActionStyle}>
      <Pressable accessibilityRole="button" accessibilityLabel={tx("查看规则 ") + rule.id} disabled={saving} onPress={() => { setMoreOpen(false); onStartEditRule(index); }} style={table.action}>
        <Icon name="ChevronRight" size={16} color={theme.colors.foregroundMuted} />
      </Pressable>
    </View>
  );

  const hookRowActions = (rule: HookRule, index: number) => isEditing ? (
    compactRules ? (
      <View testID={`rule-card-actions-${rule.id}`} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 8, borderTopWidth: 1, borderTopColor: theme.colors.border }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Pressable accessibilityRole="button" accessibilityLabel={tx("编辑规则 ") + rule.id} accessibilityHint={tx("打开规则编辑器")}
            disabled={saving} onPress={() => { setMoreOpen(false); onStartEditHookRule(index); }} style={table.action}>
            <Icon name="Pencil" size={15} color={linkAccent} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={tx("复制规则 ") + rule.id} accessibilityHint={tx("复制一份停用的规则草稿")}
            disabled={saving || atHookLimit} onPress={() => onDuplicateHookRule(index)}
            style={s => [table.action(s), { opacity: saving || atHookLimit ? 0.4 : table.action(s).opacity }]}>
            <Icon name="Copy" size={15} color={theme.colors.foregroundMuted} />
          </Pressable>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={tx("删除规则 ") + rule.id} accessibilityHint={tx("从待保存的规则列表中删除")}
          disabled={saving} onPress={() => onDeleteHookRule(index)} style={dangerActionStyle}>
          <Icon name="Trash2" size={15} color={theme.colors.statusDanger} />
        </Pressable>
      </View>
    ) : (
      <View style={tableEditActionStyle}>
        <Pressable accessibilityRole="button" accessibilityLabel={tx("编辑规则 ") + rule.id} accessibilityHint={tx("打开规则编辑器")}
          disabled={saving} onPress={() => { setMoreOpen(false); onStartEditHookRule(index); }} style={table.action}>
          <Icon name="Pencil" size={15} color={linkAccent} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={tx("复制规则 ") + rule.id} accessibilityHint={tx("复制一份停用的规则草稿")}
          disabled={saving || atHookLimit} onPress={() => onDuplicateHookRule(index)}
          style={s => [table.action(s), { opacity: saving || atHookLimit ? 0.4 : table.action(s).opacity }]}>
          <Icon name="Copy" size={15} color={theme.colors.foregroundMuted} />
        </Pressable>
        {hookOrderHandle(rule, index)}
        <View style={actionDividerStyle} />
        <Pressable accessibilityRole="button" accessibilityLabel={tx("删除规则 ") + rule.id} accessibilityHint={tx("从待保存的规则列表中删除")}
          disabled={saving} onPress={() => onDeleteHookRule(index)} style={table.action}>
          <Icon name="Trash2" size={15} color={theme.colors.statusDanger} />
        </Pressable>
      </View>
    )
  ) : (
    <View style={viewActionStyle}>
      <Pressable accessibilityRole="button" accessibilityLabel={tx("查看规则 ") + rule.id} disabled={saving} onPress={() => { setMoreOpen(false); onStartEditHookRule(index); }} style={table.action}>
        <Icon name="ChevronRight" size={16} color={theme.colors.foregroundMuted} />
      </Pressable>
    </View>
  );

  const resultSummary = hasFilters
    ? `${visibleTotal} / ${totalRules} ${tx("条")}`
      + (statusFilter === "enabled" ? ` · ${tx("仅启用")}` : statusFilter === "disabled" ? ` · ${tx("仅停用")}` : "")
      + (visibleTotal === 0 ? ` · ${tx("未找到匹配规则")}` : "")
    : `${totalRules} ${tx("条")} · ${tx("失败恢复按序命中首条，事件与启动规则按时机匹配")}`;

  const emptyState = visibleTotal === 0 && (
    <View style={{ paddingVertical: 30, paddingHorizontal: 16, alignItems: "center", gap: 10 }}>
      <Icon name="Search" size={24} color={theme.colors.foregroundMuted} />
      <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>
        {totalRules ? tx("未找到匹配规则") : tx("暂无自动规则")}
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, textAlign: "center", lineHeight: 18, maxWidth: 320 }}>
        {!totalRules
          ? tx("新增规则，设置触发时机、匹配条件与执行步骤。")
          : searchQuery.trim()
            ? tx("没有符合“{{p0}}”的规则。试试其他关键词，或重置筛选。", { p0: searchQuery.trim() })
            : tx("当前筛选条件下没有规则。可以切回全部，或直接新增规则。")}
      </Text>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
        {totalRules > 0 && hasFilters && (
          <Pressable accessibilityRole="button" onPress={onClearFilters} style={buttonStyle()}>
            <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>{tx("重置筛选")}</Text>
          </Pressable>
        )}
        <Pressable accessibilityRole="button" disabled={saving} onPress={onStartNewRule} style={buttonStyle(true)}>
          <Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" }}>{tx("新增规则")}</Text>
        </Pressable>
      </View>
    </View>
  );

  const searchInputBox = (
    <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, minHeight: compactRules ? 44 : 40, paddingLeft: 11, paddingRight: searchQuery ? 2 : 11, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, backgroundColor: theme.colors.surface0 }}>
      <Icon name="Search" size={15} color={theme.colors.foregroundMuted} />
      <TextInput
        accessibilityLabel={tx("搜索规则")}
        value={searchQuery}
        onChangeText={onSearchChange}
        placeholder={tx("搜索标识、时机、引擎或条件")}
        placeholderTextColor={theme.colors.foregroundMuted}
        style={{ flex: 1, minWidth: 0, paddingVertical: 6, color: theme.colors.foreground, fontSize: 13 }}
      />
      {!!searchQuery && <Pressable accessibilityRole="button" accessibilityLabel={tx("清空搜索")} hitSlop={6} onPress={() => onSearchChange("")}
        style={state => {
          let backgroundColor = "transparent";
          if (state.pressed) {
            backgroundColor = theme.colors.surface2;
          } else if (isHovered(state)) {
            backgroundColor = theme.colors.surface1;
          }
          return {
            width: touchSize,
            height: touchSize,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 6,
            backgroundColor,
          };
        }}>
        <Icon name="X" size={14} color={theme.colors.foregroundMuted} />
      </Pressable>}
    </View>
  );

  const timingOptions: Array<{ value: RuleTimingCategory; label: string }> = [
    { value: "all", label: `${tx("全部")} ${timingCounts.all}` },
    { value: "failed", label: `${tx("失败恢复")} ${timingCounts.failed}` },
    { value: "events", label: `${tx("事件与权限")} ${timingCounts.events}` },
    { value: "startup", label: `${tx("会话启动")} ${timingCounts.startup}` },
  ];

  const groupHeader = (title: string, subtitle: string, count: number) => (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6, paddingTop: 2 }}>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>{title}</Text>
        <CountPill theme={theme}>{count} {tx("条")}</CountPill>
      </View>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{subtitle}</Text>
    </View>
  );

  const timingBadge = (label: string, muted = false) => (
    <View style={{
      maxWidth: "100%",
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: 4,
      backgroundColor: muted ? theme.colors.surface1 : withAlpha(theme.colors.accent, dark ? 0.16 : 0.08),
      borderWidth: 1,
      borderColor: muted ? theme.colors.border : withAlpha(theme.colors.accent, 0.25),
    }}>
      <Text style={{ color: muted ? mutedOnSurface1 : linkAccent, fontSize: 11, fontWeight: "600" }}>{label}</Text>
    </View>
  );

  const renderFailureList = () => {
    if (!showFailureGroup || !visibleRules.length) return null;
    const showHeading = timingCategory === "all" && (visibleHookRules.length > 0 || hookRules.length > 0);
    return (
      <View style={{ gap: 8 }}>
        {showHeading && groupHeader(tx("失败恢复"), tx("从上到下，仅执行首条匹配规则"), visibleRules.length)}
        {compactRules ? (
          <View style={{ gap: 10 }}>
            {visibleRules.flatMap(({ rule, index, summary, steps, regexIssue }, rowIdx) => {
              return withNativeSaveShortcut(
                <View key={rule.id} testID={`rule-row-${rule.id}`} ref={node => ruleDrag.register(rule.id, node)} collapsable={false}
                  style={[{ borderWidth: 1, borderColor: ruleDrag.drag?.id === rule.id ? theme.colors.accent : theme.colors.border, borderRadius: 12, overflow: "hidden", backgroundColor: theme.colors.surface0 }, ruleDrag.rowStyle(rule.id, theme)]}>
                  <View style={{ padding: 12, gap: 10 }}>
                    <View style={{ gap: 4 }}>
                      <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 6 }}>
                        {isEditing && (
                          <View style={{ flexDirection: "row", alignItems: "center", marginLeft: -6 }}>
                            {failureOrderHandle(rule, index)}
                            {selector(rule.id)}
                          </View>
                        )}
                        <View style={{
                          flex: 1,
                          minWidth: 0,
                          flexDirection: isEditing ? "column" : "row",
                          alignItems: isEditing ? "flex-start" : "center",
                          gap: isEditing ? 2 : 6,
                        }}>
                          <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: theme.colors.surface1, borderWidth: 1, borderColor: theme.colors.border }}>
                            <Text style={{ color: mutedOnSurface1, fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"] }}>#{index + 1}</Text>
                          </View>
                          {ruleTitle(rule, index)}
                        </View>
                        <RuleEnabledControl
                          rule={rule}
                          isEditing={isEditing}
                          disabled={saving}
                          theme={theme}
                          minHeight={touchSize}
                          onToggle={() => onToggleRule(index)}
                        />
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                        {secondaryId(rule)}
                        {timingBadge(tx("轮次失败后"), !rule.enabled)}
                        <Text numberOfLines={1} style={{ color: mutedOnSurface0, fontSize: 12 }}>{tx("会话引擎：")}{ruleProviderSummary(rule, providerLabels)}</Text>
                      </View>
                    </View>
                    <View style={{ paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1, gap: 3 }}>
                      <Text style={{ color: mutedOnSurface1, fontSize: 12, lineHeight: 17 }}>{summary.caption}</Text>
                      {!!summary.value && <Text numberOfLines={3} style={{ color: rule.enabled ? theme.colors.foreground : mutedValueOnSurface1, fontFamily: "monospace", fontSize: 12, lineHeight: 18 }}>{summary.value}</Text>}
                    </View>
                    {regexIssue && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{builtin(regexIssue)}</Text>}
                    {isEditing ? (
                      <>
                        <ActionStepPills steps={steps} theme={theme} muted={!rule.enabled} />
                        {failureRowActions(rule, index)}
                      </>
                    ) : (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <ActionStepPills steps={steps} theme={theme} muted={!rule.enabled} />
                        </View>
                        {failureRowActions(rule, index)}
                      </View>
                    )}
                  </View>
                  {dropMarker(ruleDrag, rule.id)}
                </View>,
                rowIdx + 1,
              );
            })}
          </View>
        ) : (
          <View style={table.frame}>
            <View style={table.header}>
              {isEditing && <View style={{ width: table.actionSize }} />}
              <Text style={[table.heading, { flex: 1.25 }]}>{tx("规则标识 / 时机")}</Text>
              <Text style={[table.heading, { flex: 1.55 }]}>{tx("匹配条件")}</Text>
              <Text style={[table.heading, { flex: 1.05 }]}>{tx("执行步骤")}</Text>
              <Text style={[table.heading, { width: 82 }]}>{tx("状态")}</Text>
              <Text style={[table.heading, { width: isEditing ? editActionWidth : table.actionSize, textAlign: "right" }]}>{isEditing ? tx("操作") : ""}</Text>
            </View>
            {visibleRules.flatMap(({ rule, index, summary, steps, regexIssue }, rowIdx) => {
              const dragging = ruleDrag.drag?.id === rule.id;
              return withNativeSaveShortcut(
                <View key={rule.id} testID={`rule-row-${rule.id}`} ref={node => ruleDrag.register(rule.id, node)} collapsable={false}
                  style={[{ borderTopWidth: rowIdx || dragging ? 1 : 0, borderBottomWidth: dragging ? 1 : 0, borderColor: dragging ? theme.colors.accent : theme.colors.border }, ruleDrag.rowStyle(rule.id, theme)]}>
                  <View style={table.row}>
                    {selector(rule.id)}
                    <View style={{ flex: 1.25, minWidth: 0, gap: 4 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                        <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: theme.colors.surface1, borderWidth: 1, borderColor: theme.colors.border }}>
                          <Text style={{ color: mutedOnSurface1, fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"] }}>#{index + 1}</Text>
                        </View>
                        {ruleTitle(rule, index)}
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, paddingLeft: 29 }}>
                        {secondaryId(rule)}
                        {timingBadge(tx("轮次失败后"), !rule.enabled)}
                        <Text numberOfLines={1} style={{ color: mutedOnSurface0, fontSize: 12 }}>{tx("会话引擎：")}{ruleProviderSummary(rule, providerLabels)}</Text>
                      </View>
                    </View>
                    <View style={{ flex: 1.55, minWidth: 0, gap: 2 }}>
                      <Text style={{ color: mutedOnSurface0, fontSize: 12, lineHeight: 17 }}>{summary.caption}</Text>
                      {!!summary.value && <Text numberOfLines={2} style={{ color: rule.enabled ? theme.colors.foreground : mutedValueOnSurface0, fontFamily: "monospace", fontSize: 12, lineHeight: 18 }}>{summary.value}</Text>}
                      {regexIssue && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{builtin(regexIssue)}</Text>}
                    </View>
                    <View style={{ flex: 1.05, minWidth: 0 }}>
                      <ActionStepPills steps={steps} theme={theme} muted={!rule.enabled} />
                    </View>
                    <View style={{ width: 82 }}>
                      <RuleEnabledControl
                        rule={rule}
                        isEditing={isEditing}
                        disabled={saving}
                        theme={theme}
                        minHeight={touchSize}
                        onToggle={() => onToggleRule(index)}
                      />
                    </View>
                    {failureRowActions(rule, index)}
                  </View>
                  {dropMarker(ruleDrag, rule.id)}
                </View>,
                rowIdx + 1,
              );
            })}
          </View>
        )}
      </View>
    );
  };

  const setupBadge = (id: string) => id === setupRuleId ?
    <Text testID="setup-rule-highlight" style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>{tx("首条备注规则")}</Text> : null;
  const hookTiming = (rule: HookRule) => {
    const event = tx(eventNames[rule.event]);
    if (hasIndependentThresholds(rule.event)) return `${event} · ${tx("独立阈值")}`;
    const peers = hookRules.filter(other => other.event === rule.event);
    if (peers.length === 1) return event;
    const rank = peers.findIndex(other => other.id === rule.id) + 1;
    return `${event} · #${rank}`;
  };
  const renderHookList = () => {
    if (!showHookGroup || !visibleHookRules.length) return null;
    const showHeading = timingCategory === "all" && (visibleRules.length > 0 || rulesDraft.length > 0);
    return (
      <View style={{ gap: 8 }}>
        {showHeading && groupHeader(tx("事件与启动规则"), tx("按触发时机独立匹配"), visibleHookRules.length)}
        {compactRules ? (
          <View style={{ gap: 10 }}>
            {visibleHookRules.flatMap(({ rule, index, summary, steps, issues }, rowIdx) => {
              return withNativeSaveShortcut(
                <View key={rule.id} testID={`rule-row-${rule.id}`} ref={node => hookRuleDrag.register(rule.id, node)} collapsable={false}
                  style={[{ borderWidth: 1, borderColor: (hookRuleDrag.drag?.id === rule.id || rule.id === setupRuleId) ? theme.colors.accent : theme.colors.border, borderRadius: 12, overflow: "hidden", backgroundColor: theme.colors.surface0 }, hookRuleDrag.rowStyle(rule.id, theme)]}>
                  <View style={{ padding: 12, gap: 10 }}>
                    <View style={{ gap: 4 }}>
                      <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 6 }}>
                        {isEditing && (
                          <View style={{ flexDirection: "row", alignItems: "center", marginLeft: -6 }}>
                            {hookOrderHandle(rule, index)}
                            {selector(rule.id)}
                          </View>
                        )}
                        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
                          {ruleTitle(rule, index)}
                          {setupBadge(rule.id)}
                        </View>
                        <RuleEnabledControl
                          rule={rule}
                          isEditing={isEditing}
                          disabled={saving}
                          theme={theme}
                          minHeight={touchSize}
                          onToggle={() => onToggleHookRule(index)}
                        />
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                        {secondaryId(rule)}
                        {timingBadge(hookTiming(rule), !rule.enabled)}
                        <Text numberOfLines={1} style={{ color: mutedOnSurface0, fontSize: 12 }}>{tx("会话引擎：")}{hookProviderText(rule)}</Text>
                      </View>
                    </View>
                    <View style={{ paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1, gap: 3 }}>
                      <Text style={{ color: mutedOnSurface1, fontSize: 12, lineHeight: 17 }}>{summary.caption}</Text>
                      {!!summary.value && <Text numberOfLines={3} style={{ color: rule.enabled ? theme.colors.foreground : mutedValueOnSurface1, fontFamily: "monospace", fontSize: 12, lineHeight: 18 }}>{summary.value}</Text>}
                    </View>
                    {issues.map(issue => (
                      <Text key={issue} accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{builtin(issue)}</Text>
                    ))}
                    {isEditing ? (
                      <>
                        <ActionStepPills steps={steps} theme={theme} muted={!rule.enabled} />
                        {hookRowActions(rule, index)}
                      </>
                    ) : (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <ActionStepPills steps={steps} theme={theme} muted={!rule.enabled} />
                        </View>
                        {hookRowActions(rule, index)}
                      </View>
                    )}
                  </View>
                  {dropMarker(hookRuleDrag, rule.id)}
                </View>,
                hookRowOffset + rowIdx + 1,
              );
            })}
          </View>
        ) : (
          <View style={table.frame}>
            <View style={table.header}>
              {isEditing && <View style={{ width: table.actionSize }} />}
              <Text style={[table.heading, { flex: 1.25 }]}>{tx("规则标识 / 时机")}</Text>
              <Text style={[table.heading, { flex: 1.55 }]}>{tx("匹配条件")}</Text>
              <Text style={[table.heading, { flex: 1.05 }]}>{tx("执行步骤")}</Text>
              <Text style={[table.heading, { width: 82 }]}>{tx("状态")}</Text>
              <Text style={[table.heading, { width: isEditing ? editActionWidth : table.actionSize, textAlign: "right" }]}>{isEditing ? tx("操作") : ""}</Text>
            </View>
            {visibleHookRules.flatMap(({ rule, index, summary, steps, issues }, rowIdx) => {
              const dragging = hookRuleDrag.drag?.id === rule.id;
              return withNativeSaveShortcut(
                <View key={rule.id} testID={`rule-row-${rule.id}`} ref={node => hookRuleDrag.register(rule.id, node)} collapsable={false}
                  style={[{ borderTopWidth: rowIdx || dragging ? 1 : 0, borderBottomWidth: dragging ? 1 : 0, borderColor: dragging || rule.id === setupRuleId ? theme.colors.accent : theme.colors.border }, hookRuleDrag.rowStyle(rule.id, theme)]}>
                  <View style={table.row}>
                    {selector(rule.id)}
                    <View style={{ flex: 1.25, minWidth: 0, gap: 4 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                        {ruleTitle(rule, index)}
                        {setupBadge(rule.id)}
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                        {secondaryId(rule)}
                        {timingBadge(hookTiming(rule), !rule.enabled)}
                        <Text numberOfLines={1} style={{ color: mutedOnSurface0, fontSize: 12 }}>{tx("会话引擎：")}{hookProviderText(rule)}</Text>
                      </View>
                    </View>
                    <View style={{ flex: 1.55, minWidth: 0, gap: 2 }}>
                      <Text style={{ color: mutedOnSurface0, fontSize: 12, lineHeight: 17 }}>{summary.caption}</Text>
                      {!!summary.value && <Text numberOfLines={2} style={{ color: rule.enabled ? theme.colors.foreground : mutedValueOnSurface0, fontFamily: "monospace", fontSize: 12, lineHeight: 18 }}>{summary.value}</Text>}
                      {issues.map(issue => (
                        <Text key={issue} accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{builtin(issue)}</Text>
                      ))}
                    </View>
                    <View style={{ flex: 1.05, minWidth: 0 }}>
                      <ActionStepPills steps={steps} theme={theme} muted={!rule.enabled} />
                    </View>
                    <View style={{ width: 82 }}>
                      <RuleEnabledControl
                        rule={rule}
                        isEditing={isEditing}
                        disabled={saving}
                        theme={theme}
                        minHeight={touchSize}
                        onToggle={() => onToggleHookRule(index)}
                      />
                    </View>
                    {hookRowActions(rule, index)}
                  </View>
                  {dropMarker(hookRuleDrag, rule.id)}
                </View>,
                hookRowOffset + rowIdx + 1,
              );
            })}
          </View>
        )}
      </View>
    );
  };

  const rulesHeaderActions = (
    <View style={{
      flexDirection: "row",
      alignItems: "center",
      flexWrap: "wrap",
      justifyContent: compactRules ? "flex-start" : "flex-end",
      gap: compactRules ? 6 : 8,
      flexShrink: 1,
      minWidth: 0,
      maxWidth: "100%",
    }}>
      {!compactRules && onOpenImportExport && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tx("导入 / 导出")}
          disabled={saving}
          onPress={onOpenImportExport}
          style={s => {
            const hovered = isHovered(s);
            return {
              minHeight: touchSize,
              justifyContent: "center",
              paddingHorizontal: 11,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: s.pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : theme.colors.surface0,
              opacity: saving ? 0.5 : 1,
            };
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>{tx("导入 / 导出")}</Text>
        </Pressable>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tx("预览匹配")}
        disabled={saving}
        onPress={() => { setMoreOpen(false); onOpenDryRun(); }}
        style={s => {
          const hovered = isHovered(s);
          return {
            minHeight: touchSize,
            justifyContent: "center",
            paddingHorizontal: compactRules ? 10 : 11,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: s.pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : theme.colors.surface0,
            opacity: saving ? 0.5 : 1,
          };
        }}
      >
        <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>{tx("预览匹配")}</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={isEditing ? tx("退出编辑") : tx("编辑规则列表")}
        disabled={saving}
        onPress={() => {
          setMoreOpen(false);
          if (isEditing) onRequestCancelEditing();
          else onStartEditing();
        }}
        style={s => {
          const hovered = isHovered(s);
          return {
            minHeight: touchSize,
            justifyContent: "center",
            paddingHorizontal: compactRules ? 10 : 11,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: s.pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : theme.colors.surface0,
            opacity: saving ? 0.5 : 1,
          };
        }}
      >
        <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>
          {isEditing ? tx("退出编辑") : tx("编辑")}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tx("新增规则")}
        accessibilityState={{ disabled: saving }}
        disabled={saving}
        onPress={() => { setMoreOpen(false); onStartNewRule(); }}
        style={s => {
          const hovered = isHovered(s);
          return {
            minHeight: touchSize,
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: compactRules ? 10 : 12,
            borderRadius: 8,
            backgroundColor: primaryFill,
            opacity: saving ? 0.5 : s.pressed ? 0.85 : hovered ? 0.92 : 1,
          };
        }}
      >
        <Icon name="Plus" size={14} color={theme.colors.accentForeground} />
        <Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" }}>{tx("新增规则")}</Text>
      </Pressable>
      {compactRules && onOpenImportExport && (
        <Pressable
          ref={moreButtonRef}
          collapsable={false}
          accessibilityRole="button"
          accessibilityLabel={tx("更多规则操作")}
          accessibilityState={{ expanded: moreOpen, disabled: saving }}
          aria-expanded={moreOpen}
          disabled={saving}
          onPress={() => setMoreOpen(open => !open)}
          style={s => {
            const hovered = isHovered(s);
            return {
              minWidth: touchSize,
              minHeight: touchSize,
              alignItems: "center",
              justifyContent: "center",
              paddingHorizontal: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: moreOpen ? theme.colors.accent : theme.colors.border,
              backgroundColor: s.pressed ? theme.colors.surface2 : hovered || moreOpen ? theme.colors.surface1 : theme.colors.surface0,
              opacity: saving ? 0.5 : 1,
            };
          }}
        >
          <Icon name="MoreHorizontal" size={16} color={theme.colors.foreground} />
        </Pressable>
      )}
    </View>
  );

  return (
    <SettingsSection title={tx("自动规则")}>
      <SettingsCard>
        <View testID="rules-content" style={{ padding: compactRules ? 12 : 16, gap: compactRules ? 10 : 12, minWidth: 0 }}>
          <View style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
            paddingBottom: compactRules ? 8 : 10,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
          }}>
            <CountPill theme={theme}>{totalRules} {tx("条")}</CountPill>
            {rulesHeaderActions}
          </View>
          {compactRules && moreOpen && onOpenImportExport && (
            <View
              testID="rules-more-menu"
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                padding: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: withAlpha(theme.colors.accent, 0.3),
                backgroundColor: theme.colors.surface1,
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tx("导入 / 导出")}
                disabled={saving}
                onPress={() => { setMoreOpen(false); onOpenImportExport(); }}
                style={s => {
                  const hovered = isHovered(s);
                  return {
                    minHeight: touchSize,
                    justifyContent: "center",
                    paddingHorizontal: 12,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: s.pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : theme.colors.surface0,
                  };
                }}
              >
                <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>{tx("导入 / 导出")}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tx("关闭")}
                disabled={saving}
                onPress={() => setMoreOpen(false)}
                style={s => {
                  const hovered = isHovered(s);
                  return {
                    width: touchSize,
                    height: touchSize,
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: 6,
                    backgroundColor: s.pressed ? theme.colors.surface2 : hovered ? theme.colors.surface0 : "transparent",
                  };
                }}
              >
                <Icon name="X" size={14} color={theme.colors.foregroundMuted} />
              </Pressable>
            </View>
          )}
          {compactRules ? (
            <View style={{ gap: 8 }}>
              {searchInputBox}
              <RuleStatusFilter value={statusFilter} counts={statusCounts} fullWidth disabled={saving} theme={theme} onValueChange={onStatusFilterChange} />
            </View>
          ) : (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              {searchInputBox}
              <RuleStatusFilter value={statusFilter} counts={statusCounts} disabled={saving} theme={theme} onValueChange={onStatusFilterChange} />
            </View>
          )}

          <RuleTools
            theme={theme}
            compact={compactRules}
            facets={facets}
            facetIndex={facetIndex}
            onFacets={onFacets}
            onBatch={onBatch}
            editing={isEditing}
            disabled={saving}
            visible={visible}
            selected={selected}
            select={select}
            timingFilter={
              <SegmentedControl<RuleTimingCategory>
                label={tx("筛选触发时机")}
                value={timingCategory}
                options={timingOptions}
                fullWidth={compactRules}
                disabled={saving}
                theme={theme}
                onValueChange={onTimingCategoryChange}
              />
            }
          />

          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6, minHeight: 24 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "500" }}>
              {resultSummary}
            </Text>
            {hasFilters && visibleTotal > 0 && (
              <Pressable accessibilityRole="button" onPress={onClearFilters} style={{ paddingVertical: 2 }}>
                <Text style={{ color: linkAccent, fontSize: 12, fontWeight: "500" }}>{tx("重置筛选")}</Text>
              </Pressable>
            )}
          </View>

          <RuleWarnings warnings={draftWarnings} theme={theme} />
          {executionIssues.map(issue => (
            <AlertBanner key={JSON.stringify([issue.ruleId, issue.actionListId, issue.shortcutId])} tone="danger" theme={theme}>
              {tx("配置「")}{issue.ruleId || issue.actionListId}{tx("」无法执行 ·")}{builtin(issue.reason || "")}
            </AlertBanner>
          ))}

          {lastDeleted && isEditing && (
            <View accessibilityRole="alert" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 8, borderWidth: 1, borderColor: withAlpha(theme.colors.accent, 0.3), backgroundColor: withAlpha(theme.colors.accent, 0.06) }}>
              <View style={{ gap: 3 }}>
                <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>{tx("已从草稿移除规则“")}{lastDeleted.rule.id}”</Text>
                {!!undoHint && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{builtin(undoHint || "")}</Text>}
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Pressable accessibilityRole="button" accessibilityLabel={tx("撤销删除")} disabled={undoDisabled} accessibilityState={{ disabled: undoDisabled }} onPress={onUndoDelete}
                  style={({ pressed }) => [buttonStyle(true), { minHeight: touchSize, paddingHorizontal: 12, opacity: undoDisabled ? 0.5 : pressed ? 0.85 : 1 }]}>
                  <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" }}>{tx("撤销")}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel={deletedCount > 1 ? tx("保留此次删除，查看上一条") : tx("关闭提示")} disabled={saving} onPress={onDismissDelete}
                  style={({ pressed }) => ({ minWidth: touchSize, minHeight: touchSize, alignItems: "center", justifyContent: "center", borderRadius: 6, backgroundColor: pressed ? theme.colors.surface2 : "transparent" })}>
                  {deletedCount > 1 ? <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{tx("保留删除，查看上一条")}</Text> : <Icon name="X" size={14} color={theme.colors.foregroundMuted} />}
                </Pressable>
              </View>
            </View>
          )}

          {lastDeletedHook && isEditing && (
            <View accessibilityRole="alert" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 8, borderWidth: 1, borderColor: withAlpha(theme.colors.accent, 0.3), backgroundColor: withAlpha(theme.colors.accent, 0.06) }}>
              <View style={{ gap: 3 }}>
                <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>{tx("已从草稿移除规则“")}{lastDeletedHook.rule.id}”</Text>
                {!!undoHookHint && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{builtin(undoHookHint || "")}</Text>}
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Pressable accessibilityRole="button" accessibilityLabel={tx("撤销事件规则删除")} disabled={undoHookDisabled} accessibilityState={{ disabled: undoHookDisabled }} onPress={onUndoHookDelete}
                  style={({ pressed }) => [buttonStyle(true), { minHeight: touchSize, paddingHorizontal: 12, opacity: undoHookDisabled ? 0.5 : pressed ? 0.85 : 1 }]}>
                  <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" }}>{tx("撤销")}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel={deletedHookCount > 1 ? tx("保留此次删除，查看上一条") : tx("关闭提示")} disabled={saving} onPress={onDismissHookDelete}
                  style={({ pressed }) => ({ minWidth: touchSize, minHeight: touchSize, alignItems: "center", justifyContent: "center", borderRadius: 6, backgroundColor: pressed ? theme.colors.surface2 : "transparent" })}>
                  {deletedHookCount > 1 ? <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{tx("保留删除，查看上一条")}</Text> : <Icon name="X" size={14} color={theme.colors.foregroundMuted} />}
                </Pressable>
              </View>
            </View>
          )}

          {renderFailureList()}
          {renderHookList()}
          {emptyState}

          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7, paddingTop: 2 }}>
            <View style={{ marginTop: 2 }}>
              <Icon name="ShieldCheck" size={14} color={theme.colors.foregroundMuted} />
            </View>
            <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
              {tx("重复命中时停止恢复；用户新消息优先；结果不确定时不自动重发。")}
            </Text>
          </View>
        </View>
      </SettingsCard>
    </SettingsSection>
  );
}
