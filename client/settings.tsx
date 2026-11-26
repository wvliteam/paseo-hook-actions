import { RuleBuilder } from "./rule-builder";
import { RuleOrderHandle, useRuleDrag } from "./rule-order-control";
import { moveRuleToIndex } from "./rule-order";
import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, Modal, SettingsCard, SettingsSection, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { preferences, type RecoverySettings } from "../shared/contracts";
import { DEFAULT_CONTINUATION_PROMPT, MAX_RECOVERY_RULES, recoveryRuleSchema, recoveryRulesSchema, ruleExpression, ruleProviderSummary, type RecoveryRule } from "../shared/rules";

const ruleStatusOptions = [
  { value: "all", label: "全部状态" },
  { value: "enabled", label: "仅启用" },
  { value: "disabled", label: "仅停用" },
] as const;

function RuleStatusFilter({ value, disabled, theme, onValueChange }: {
  value: string;
  disabled: boolean;
  theme: PluginSurfaceProps["theme"];
  onValueChange(value: string): void;
}) {
  return <View accessibilityRole="radiogroup" accessibilityLabel="筛选规则状态"
    style={{ flexDirection: "row", alignItems: "stretch", minHeight: 44, padding: 4, gap: 4, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, backgroundColor: theme.colors.surface1, opacity: disabled ? 0.5 : 1 }}>
    {ruleStatusOptions.map(option => {
      const selected = option.value === value;
      return <Pressable key={option.value} accessibilityRole="radio" accessibilityLabel={option.label}
        accessibilityState={{ checked: selected, disabled }} aria-checked={selected} disabled={disabled}
        onPress={() => onValueChange(option.value)}
        style={({ pressed }) => ({ minHeight: 36, justifyContent: "center", alignItems: "center", paddingHorizontal: 10, borderRadius: 4, backgroundColor: selected ? theme.colors.surface0 : pressed ? theme.colors.surface2 : "transparent", borderWidth: selected ? 1 : 0, borderColor: selected ? theme.colors.border : "transparent" })}>
        <Text numberOfLines={1} style={{ color: selected ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: 13, fontWeight: selected ? "600" : "400" }}>{option.label}</Text>
      </Pressable>;
    })}
  </View>;
}

function RuleEnabledControl({ rule, isEditing, disabled, theme, onToggle }: {
  rule: RecoveryRule;
  isEditing: boolean;
  disabled: boolean;
  theme: PluginSurfaceProps["theme"];
  onToggle(): void;
}) {
  if (!isEditing) {
    return <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: rule.enabled ? theme.colors.statusSuccess : theme.colors.foregroundMuted }} />
      <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{rule.enabled ? "启用" : "停用"}</Text>
    </View>;
  }
  return <Pressable accessibilityRole="checkbox" accessibilityLabel={"启用规则 " + rule.id}
    accessibilityState={{ checked: rule.enabled, disabled }} aria-checked={rule.enabled} disabled={disabled}
    onPress={onToggle}
    style={({ pressed }) => ({ minHeight: 36, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 6, borderRadius: 6, backgroundColor: pressed ? theme.colors.surface2 : "transparent", opacity: disabled ? 0.5 : 1 })}>
    <View style={{ width: 18, height: 18, borderRadius: 4, borderWidth: 1.5, borderColor: rule.enabled ? theme.colors.accent : theme.colors.foregroundMuted, backgroundColor: rule.enabled ? theme.colors.accent : "transparent", alignItems: "center", justifyContent: "center" }}>
      {rule.enabled && <Icon name="Check" size={12} color={theme.colors.accentForeground} />}
    </View>
    <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{rule.enabled ? "启用" : "停用"}</Text>
  </Pressable>;
}

export function RecoverySettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(preferences);
  const toast = useToast();
  const [rulesDraft, setRulesDraft] = useState<RecoveryRule[]>([]);
  const [rulesError, setRulesError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editingRule, setEditingRule] = useState<{ index: number; rule: RecoveryRule } | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [draftBase, setDraftBase] = useState<{ values: RecoverySettings; revision: string } | null>(null);
  const [newRuleDraft, setNewRuleDraft] = useState<RecoveryRule | null>(null);
  const [newRuleError, setNewRuleError] = useState("");
  const [editRuleError, setEditRuleError] = useState("");
  const [orderingRuleId, setOrderingRuleId] = useState<string | null>(null);
  const [deletedRules, setDeletedRules] = useState<{ rule: RecoveryRule; index: number }[]>([]);
  const lastDeleted = deletedRules.at(-1);
  const atRuleLimit = rulesDraft.length >= MAX_RECOVERY_RULES;
  const savingRules = useRef(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [ruleTableWidth, setRuleTableWidth] = useState(900);

  useEffect(() => {
    if (settings.status === "ready" && !isEditing) {
      setDraftBase({ values: settings.values, revision: settings.revision });
      setRulesDraft(settings.values.rules);
      setRulesError("");
    }
  }, [settings.status === "ready" ? settings.revision : "loading", isEditing]);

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
    `${layout.compact}:${searchQuery}:${statusFilter}:${settings.status === "ready" ? settings.revision : "loading"}`,
    (id, targetId) => moveRule(id, rulesDraft.findIndex(rule => rule.id === targetId)),
  );

  const buttonStyle = (primary = false) => ({
    minHeight: 36, justifyContent: "center" as const, paddingHorizontal: 12, borderRadius: 6,
    backgroundColor: primary ? theme.colors.accent : theme.colors.surface1,
    borderWidth: primary ? 0 : 1, borderColor: theme.colors.border,
    opacity: settings.saving ? 0.5 : 1,
  });

  if (settings.status !== "ready") {
    const isError = settings.status === "error" || settings.status === "invalid";
    return <View style={{ gap: 20 }}>
      <SettingsSection title="规则配置"><SettingsCard>
        <View style={{ padding: layout.compact ? 16 : 20, gap: 12 }}>
          <Text accessibilityRole={isError ? "alert" : undefined} style={{ color: isError ? theme.colors.statusDanger : theme.colors.foregroundMuted, lineHeight: 20 }}>
            {settings.status === "loading"
              ? "正在读取设置…"
              : settings.status === "invalid"
                ? `已保存的规则配置无效：${settings.error}`
                : `无法读取规则设置：${settings.error || "请检查插件连接和日志。"}`}
          </Text>
          {isError && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Pressable accessibilityRole="button" onPress={() => void settings.reload()} style={buttonStyle(true)}>
              <Text style={{ color: theme.colors.accentForeground, fontSize: 13 }}>重试读取</Text>
            </Pressable>
          </View>}
        </View>
      </SettingsCard></SettingsSection>
    </View>;
  }

  const save = (patch: Partial<typeof settings.values>) => { void settings.save({ ...settings.values, ...patch }, settings.revision); };

  const saveRules = async () => {
    if (savingRules.current || settings.saving || !draftBase) return;
    const parsed = recoveryRulesSchema.safeParse(rulesDraft);
    if (!parsed.success) {
      setRulesError(parsed.error.issues.map(issue => `${issue.path.join(".") || "rules"}: ${issue.message}`).join("\n"));
      return;
    }
    setRulesError("");
    savingRules.current = true;
    try {
      if (await settings.save({ ...draftBase.values, rules: parsed.data }, draftBase.revision)) {
        setDirty(false);
        setIsEditing(false);
        setDeletedRules([]);
        toast.show("规则已保存", { variant: "success" });
      }
    } finally {
      savingRules.current = false;
    }
  };

  const startEditing = () => {
    setDraftBase({ values: structuredClone(settings.values), revision: settings.revision });
    setRulesDraft(structuredClone(settings.values.rules));
    setRulesError("");
    setDeletedRules([]);
    setDirty(false);
    setIsEditing(true);
  };

  const discardEditing = () => {
    setRulesDraft(settings.values.rules);
    setDraftBase({ values: settings.values, revision: settings.revision });
    setDirty(false);
    setRulesError("");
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
    if (settings.saving || atRuleLimit) return;
    if (!isEditing) startEditing();
    setNewRuleError("");
    setNewRuleDraft({
      id: "rule-" + Date.now(), enabled: true, providers: ["codex"],
      trigger: { errorCodes: [], messageContains: [] },
      conditions: [[{ field: "error.code", op: "equal", value: "" }]],
      actions: [{ type: "continue", prompt: DEFAULT_CONTINUATION_PROMPT }],
    });
  };

  const startEditRule = (index: number) => {
    const rule = rulesDraft[index];
    if (!rule) return;
    setEditRuleError("");
    setEditingRule({
      index,
      rule: {
        ...rule,
        providers: [...rule.providers],
        trigger: { errorCodes: [...rule.trigger.errorCodes], messageContains: [...rule.trigger.messageContains] },
        conditions: rule.conditions?.map(group => group.map(condition => ({ ...condition }))),
        actions: rule.actions.map(action => ({ ...action })),
      },
    });
  };

  const addNewRule = () => {
    if (!newRuleDraft) return;
    const parsed = recoveryRuleSchema.safeParse(newRuleDraft);
    if (!parsed.success) {
      setNewRuleError(parsed.error.issues.map(issue => `${issue.path.join(".") || "rule"}: ${issue.message}`).join("\n"));
      return;
    }
    if (rulesDraft.some(rule => rule.id === parsed.data.id)) {
      setNewRuleError("规则 ID 必须唯一");
      return;
    }
    setRulesDraft(current => [...current, parsed.data]);
    setDirty(true);
    setRulesError("");
    setSearchQuery("");
    setStatusFilter("all");
    setNewRuleDraft(null);
    setNewRuleError("");
  };

  const saveEditedRule = () => {
    if (!editingRule) return;
    const parsed = recoveryRuleSchema.safeParse(editingRule.rule);
    if (!parsed.success) {
      setEditRuleError(parsed.error.issues.map(issue => `${issue.path.join(".") || "rule"}: ${issue.message}`).join("\n"));
      return;
    }
    if (rulesDraft.some((rule, index) => index !== editingRule.index && rule.id === parsed.data.id)) {
      setEditRuleError("规则 ID 必须唯一");
      return;
    }
    setRulesDraft(current => current.map((rule, index) => index === editingRule.index ? parsed.data : rule));
    setDirty(true);
    setRulesError("");
    setEditingRule(null);
    setEditRuleError("");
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
      ? "规则 ID 已被使用，修改同名规则的 ID 后可撤销。"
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
    style={{ position: "absolute", left: 0, right: 0, height: 3, backgroundColor: theme.colors.accent, ...(ruleDrag.drag.after ? { bottom: 0 } : { top: 0 }) }} /> : null;

  const iconActionStyle = (pressed: boolean) => ({
    width: 44, height: 44, alignItems: "center" as const, justifyContent: "center" as const,
    borderRadius: 6, backgroundColor: pressed ? theme.colors.surface2 : "transparent", opacity: settings.saving ? 0.5 : 1,
  });

  const rowActions = (rule: RecoveryRule, index: number) => isEditing && (
    <View style={{ width: layout.compact ? undefined : 164, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 4 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={"编辑规则 " + rule.id} accessibilityHint="打开规则编辑器"
        disabled={settings.saving} onPress={() => startEditRule(index)} style={({ pressed }) => iconActionStyle(pressed)}>
        <Icon name="Pencil" size={16} color={theme.colors.accent} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={"删除规则 " + rule.id} accessibilityHint="从待保存的规则列表中删除"
        disabled={settings.saving} onPress={() => deleteRuleAt(index)} style={({ pressed }) => iconActionStyle(pressed)}>
        <Icon name="Trash2" size={16} color={theme.colors.statusDanger} />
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
    <View style={{ padding: 24, alignItems: "center", gap: 12 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
        {rulesDraft.length ? "没有符合筛选条件的规则" : "暂无规则，点击上方“新增规则”开始配置"}
      </Text>
      {rulesDraft.length > 0 && hasFilters && <Pressable accessibilityRole="button" onPress={clearFilters} style={buttonStyle()}>
        <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>清空筛选</Text>
      </Pressable>}
    </View>
  );

  return <View style={{ gap: 20 }}>
    <SettingsSection title="插件设置"><SettingsCard>
      <SettingsSwitch label="启用自动规则" value={settings.values.enabled}
        disabled={settings.saving || isEditing} onValueChange={enabled => save({ enabled })}
        hint="会话出错时，按顺序匹配已启用的规则并执行动作链。" />
    </SettingsCard></SettingsSection>

    <SettingsSection title="自定义规则管理" trailing={isEditing ? <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>编辑中</Text> : null}><SettingsCard>
      <View testID="rules-content" style={{ padding: layout.compact ? 16 : 20, gap: 16, minWidth: 0 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
          按顺序匹配，首条命中后停止。{isEditing ? "拖动或点击手柄可调整优先级；修改需点击“保存规则”后生效。" : "点击编辑可启停、调整顺序或删除规则。"}
        </Text>

        <View style={{ flexDirection: layout.compact ? "column" : "row", alignItems: layout.compact ? "stretch" : "center", gap: 12 }}>
          <View style={{ flex: layout.compact ? undefined : 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, paddingHorizontal: 12, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, backgroundColor: theme.colors.surface0 }}>
            <Icon name="Search" size={15} color={theme.colors.foregroundMuted} />
            <TextInput accessibilityLabel="搜索规则" value={searchQuery} onChangeText={setSearchQuery} placeholder="搜索规则 ID、Provider、条件…" placeholderTextColor={theme.colors.foregroundMuted} style={{ flex: 1, minWidth: 0, paddingVertical: 6, color: theme.colors.foreground, fontSize: 13 }} />
            {!!searchQuery && <Pressable accessibilityRole="button" accessibilityLabel="清空搜索" onPress={() => setSearchQuery("")}
              style={({ pressed }) => ({ width: 28, height: 28, alignItems: "center", justifyContent: "center", borderRadius: 4, backgroundColor: pressed ? theme.colors.surface2 : "transparent" })}>
              <Icon name="X" size={14} color={theme.colors.foregroundMuted} />
            </Pressable>}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 0, flexWrap: "wrap", gap: 8 }}>
            <RuleStatusFilter value={statusFilter} disabled={settings.saving} theme={theme} onValueChange={setStatusFilter} />
            {!isEditing && <Pressable accessibilityRole="button" accessibilityLabel="编辑规则列表" disabled={settings.saving} onPress={startEditing} style={({ pressed }) => [buttonStyle(), { minHeight: 44, paddingVertical: 8, opacity: settings.saving ? 0.5 : pressed ? 0.8 : 1 }]}><Text style={{ color: theme.colors.foreground, fontSize: 13 }}>编辑</Text></Pressable>}
            <Pressable accessibilityRole="button" accessibilityLabel="新增规则" accessibilityHint={atRuleLimit ? "规则数量已达到上限" : undefined} accessibilityState={{ disabled: settings.saving || atRuleLimit }} disabled={settings.saving || atRuleLimit} onPress={startNewRule} style={({ pressed }) => [buttonStyle(true), { minHeight: 44, paddingVertical: 8, opacity: settings.saving || atRuleLimit ? 0.5 : pressed ? 0.8 : 1 }]}><Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "500" }}>＋ 新增规则</Text></Pressable>
          </View>
        </View>

        {lastDeleted && isEditing && <View accessibilityRole="alert" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
          <View style={{ gap: 4 }}>
            <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>已从草稿移除规则“{lastDeleted.rule.id}”</Text>
            {!!undoHint && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{undoHint}</Text>}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Pressable accessibilityRole="button" accessibilityLabel="撤销删除" disabled={undoDisabled} accessibilityState={{ disabled: undoDisabled }} onPress={undoLastDelete} style={({ pressed }) => [buttonStyle(true), { minHeight: 32, opacity: undoDisabled ? 0.5 : pressed ? 0.85 : 1 }]}>
              <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" }}>撤销</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={deletedRules.length > 1 ? "保留此次删除，查看上一条" : "关闭提示"} disabled={settings.saving} onPress={dismissLastDelete} style={({ pressed }) => ({ minWidth: 32, minHeight: 32, alignItems: "center", justifyContent: "center", borderRadius: 6, backgroundColor: pressed ? theme.colors.surface2 : "transparent" })}>
              {deletedRules.length > 1 ? <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>保留删除，查看上一条</Text> : <Icon name="X" size={14} color={theme.colors.foregroundMuted} />}
            </Pressable>
          </View>
        </View>}

        {layout.compact ? <View style={{ gap: 12 }}>
          {visibleRules.map(({ rule, index }) => {
            const condition = rule.conditions ? ruleExpression(rule).split("] ->")[0] + "]" : rule.trigger.errorCodes.length ? rule.trigger.errorCodes.join(", ") : "任意错误码";
            const actions = rule.actions.map(action => action.type === "compact" || action.type === "command" ? "/compact" : action.type).join(" → ");
            return <View key={rule.id} ref={node => ruleDrag.register(rule.id, node)} collapsable={false}
              style={[{ borderWidth: 1, borderColor: ruleDrag.drag?.id === rule.id ? theme.colors.accent : theme.colors.border, borderRadius: 8, overflow: "hidden", backgroundColor: theme.colors.surface0 }, ruleDrag.rowStyle(rule.id)]}>
              <View style={{ padding: 16, gap: 12 }}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <View style={{ flex: 1, minWidth: 150, gap: 4 }}>
                    <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 14 }}>{rule.id || "规则 " + (index + 1)}</Text>
                    <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Provider：{ruleProviderSummary(rule)} · 优先级 {index + 1}</Text>
                  </View>
                  <RuleEnabledControl rule={rule} isEditing={isEditing} disabled={settings.saving} theme={theme} onToggle={() => toggleRule(index)} />
                </View>
                <Text numberOfLines={3} style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{condition}</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.accent, backgroundColor: theme.colors.surface1, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 4, fontSize: 12 }}>{actions}</Text>
                  <View style={{ flex: 1 }} />
                  {rowActions(rule, index)}
                </View>
              </View>
              {dropMarker(rule.id)}
            </View>;
          })}
          {emptyState}
        </View> : <ScrollView horizontal showsHorizontalScrollIndicator onLayout={event => setRuleTableWidth(event.nativeEvent.layout.width)}>
          <View style={{ width: Math.max(900, ruleTableWidth), borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, overflow: "hidden" }}>
            <View style={{ minHeight: 40, flexDirection: "row", alignItems: "center", paddingHorizontal: 12, gap: 12, backgroundColor: theme.colors.surface1, borderBottomWidth: 1, borderColor: theme.colors.border }}>
              <Text style={{ flex: 1.4, color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>规则名称</Text>
              <Text style={{ flex: 0.9, color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>Provider</Text>
              <Text style={{ flex: 1.5, color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>匹配条件</Text>
              <Text style={{ flex: 0.9, color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>执行操作</Text>
              <Text style={{ width: 88, color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>状态</Text>
              {isEditing && <Text style={{ width: 164, textAlign: "right", color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>操作</Text>}
            </View>
            {visibleRules.map(({ rule, index }) => {
              const codes = rule.conditions ? ruleExpression(rule).split("] ->")[0] + "]" : rule.trigger.errorCodes.length ? rule.trigger.errorCodes.join(", ") : "任意错误码";
              const phrases = rule.trigger.messageContains.length ? rule.trigger.messageContains.join(", ") : "任意错误文本";
              const actions = rule.actions.map(action => action.type === "compact" || action.type === "command" ? "/compact" : action.type).join(" → ");
              return <View key={rule.id} ref={node => ruleDrag.register(rule.id, node)} collapsable={false}
                style={[{ borderBottomWidth: 1, borderColor: ruleDrag.drag?.id === rule.id ? theme.colors.accent : theme.colors.border }, ruleDrag.rowStyle(rule.id)]}>
                <View style={{ minHeight: 64, flexDirection: "row", alignItems: "center", paddingHorizontal: 12, gap: 12, backgroundColor: theme.colors.surface0 }}>
                  <View style={{ flex: 1.4, minWidth: 0, gap: 4 }}>
                    <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 13 }}>{rule.id || "规则 " + (index + 1)}</Text>
                    <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>匹配优先级 {index + 1}</Text>
                  </View>
                  <Text numberOfLines={2} style={{ flex: 0.9, color: theme.colors.foreground, fontSize: 13 }}>{ruleProviderSummary(rule)}</Text>
                  <Text numberOfLines={2} style={{ flex: 1.5, color: theme.colors.foregroundMuted, fontSize: 12 }}>{codes}{rule.trigger.messageContains.length ? " · " + phrases : ""}</Text>
                  <Text numberOfLines={1} style={{ flex: 0.9, color: theme.colors.foreground, fontSize: 13 }}>{actions}</Text>
                  <View style={{ width: 88 }}>
                    <RuleEnabledControl rule={rule} isEditing={isEditing} disabled={settings.saving} theme={theme} onToggle={() => toggleRule(index)} />
                  </View>
                  {rowActions(rule, index)}
                </View>
                {dropMarker(rule.id)}
              </View>;
            })}
            {emptyState}
          </View>
        </ScrollView>}

        {!!activeError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 13, lineHeight: 19 }}>{activeError}</Text>}

        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, paddingTop: 12, borderTopWidth: 1, borderColor: theme.colors.border }}>
          <Text style={{ color: dirty ? theme.colors.accent : theme.colors.foregroundMuted, fontSize: 12, fontWeight: dirty ? "600" : "400" }}>{dirty ? "有未保存的规则更改" : `${rulesDraft.length} / ${MAX_RECOVERY_RULES} 条规则`}</Text>
          {isEditing && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Pressable accessibilityRole="button" disabled={settings.saving} onPress={requestCancelEditing} style={buttonStyle()}><Text style={{ color: theme.colors.foreground, fontSize: 13 }}>取消</Text></Pressable>
            <Pressable accessibilityRole="button" disabled={settings.saving || !dirty} onPress={() => void saveRules()} style={[buttonStyle(true), { opacity: settings.saving || !dirty ? 0.5 : 1 }]}><Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "500" }}>{settings.saving ? "正在保存…" : "保存规则"}</Text></Pressable>
          </View>}
        </View>
      </View>
    </SettingsCard></SettingsSection>

    <Modal title="放弃未保存的更改" open={confirmCancelOpen} onOpenChange={setConfirmCancelOpen}>
      <Modal.Content>
        <View style={{ gap: 16 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>当前列表中有尚未保存的规则修改，放弃后将恢复到上次保存的状态。</Text>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
            <Pressable accessibilityRole="button" onPress={() => setConfirmCancelOpen(false)} style={buttonStyle()}><Text style={{ color: theme.colors.foreground, fontSize: 13 }}>继续编辑</Text></Pressable>
            <Pressable accessibilityRole="button" onPress={discardEditing} style={{ minHeight: 36, justifyContent: "center", paddingHorizontal: 12, borderRadius: 6, backgroundColor: theme.colors.statusDanger }}><Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "500" }}>放弃更改</Text></Pressable>
          </View>
        </View>
      </Modal.Content>
    </Modal>

    <Modal title="调整规则顺序" open={orderingRuleId !== null} onOpenChange={open => { if (!open) setOrderingRuleId(null); }}>
      <Modal.Content>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>选择“{orderingRuleId}”在完整列表中的位置，保存规则后生效。</Text>
        <View style={{ gap: 8 }}>
          {rulesDraft.map((rule, index) => {
            const current = rule.id === orderingRuleId;
            return <Pressable key={rule.id} accessibilityRole="button" accessibilityLabel={`移至优先级 ${index + 1}`}
              accessibilityState={{ selected: current, disabled: settings.saving }} aria-selected={current} disabled={settings.saving}
              onPress={() => { if (orderingRuleId) moveRule(orderingRuleId, index); setOrderingRuleId(null); }}
              style={({ pressed }) => ({ minHeight: 48, padding: 12, gap: 4, borderRadius: 8, backgroundColor: pressed ? theme.colors.surface2 : current ? theme.colors.surface1 : theme.colors.surface0 })}>
              <Text style={{ color: current ? theme.colors.accent : theme.colors.foreground, fontSize: 13, fontWeight: current ? "600" : "400" }}>第 {index + 1} 位{current ? " · 当前位置" : ""}</Text>
              <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{rule.id}</Text>
            </Pressable>;
          })}
        </View>
      </Modal.Content>
    </Modal>

    <Modal title="编辑规则" open={editingRule !== null} onOpenChange={open => { if (!open) { setEditingRule(null); setEditRuleError(""); } }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        {editingRule && <RuleBuilder rule={editingRule.rule} theme={theme} disabled={settings.saving} compact={layout.compact}
          description="修改条件和命中后的动作；确认后更新列表，仍需点击“保存规则”生效。"
          onChange={update => { setEditRuleError(""); setEditingRule(current => current ? { ...current, rule: { ...current.rule, ...update } } : current); }}>
          {!!editRuleError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{editRuleError}</Text>}
          <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, paddingTop: 12, borderTopWidth: 1, borderColor: theme.colors.border }}>
            <Pressable accessibilityRole="button" onPress={() => { setEditingRule(null); setEditRuleError(""); }} style={buttonStyle()}><Text style={{ color: theme.colors.foreground, fontSize: 13 }}>取消</Text></Pressable>
            <Pressable accessibilityRole="button" disabled={settings.saving} onPress={saveEditedRule} style={buttonStyle(true)}><Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "500" }}>确认修改</Text></Pressable>
          </View>
        </RuleBuilder>}
      </Modal.Content>
    </Modal>

    <Modal title="新增规则" open={newRuleDraft !== null} onOpenChange={open => { if (!open) { setNewRuleDraft(null); setNewRuleError(""); } }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        {newRuleDraft && <RuleBuilder rule={newRuleDraft} theme={theme} disabled={settings.saving} compact={layout.compact}
          description="填写条件和命中后的动作；添加后需点击“保存规则”生效。"
          onChange={update => { setNewRuleError(""); setNewRuleDraft(current => current ? { ...current, ...update } : current); }}>
          {!!newRuleError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{newRuleError}</Text>}
          <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, paddingTop: 12, borderTopWidth: 1, borderColor: theme.colors.border }}>
            <Pressable accessibilityRole="button" onPress={() => { setNewRuleDraft(null); setNewRuleError(""); }} style={buttonStyle()}><Text style={{ color: theme.colors.foreground, fontSize: 13 }}>取消</Text></Pressable>
            <Pressable accessibilityRole="button" disabled={settings.saving} onPress={addNewRule} style={buttonStyle(true)}><Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "500" }}>添加规则</Text></Pressable>
          </View>
        </RuleBuilder>}
      </Modal.Content>
    </Modal>

    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>续执行仍命中当前规则时停止自动恢复；用户新消息优先；结果不确定时不自动重发。</Text>
  </View>;
}
