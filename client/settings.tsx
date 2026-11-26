import { RuleBuilder } from "./rule-builder";
import { RuleOrderHandle, useRuleDrag } from "./rule-order-control";
import { moveRuleToIndex } from "./rule-order";
import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, Modal, SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { preferences, type RecoverySettings } from "../shared/contracts";
import { DEFAULT_CONTINUATION_PROMPT, recoveryRuleSchema, recoveryRulesSchema, ruleExpression, type RecoveryRule } from "../shared/rules";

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
  const [open, setOpen] = useState(false);
  const selected = ruleStatusOptions.find(option => option.value === value) ?? ruleStatusOptions[0];
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel="筛选规则状态"
      accessibilityHint="选择要显示的规则状态" accessibilityState={{ disabled, expanded: open }}
      accessibilityValue={{ text: selected.label }} aria-expanded={open} disabled={disabled}
      onPress={() => setOpen(true)}
      style={({ pressed }) => ({ minWidth: 130, minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingHorizontal: 10, paddingVertical: 8, borderWidth: 1, borderColor: theme.colors.surface2, borderRadius: 5, backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface0, opacity: disabled ? 0.5 : 1 })}>
      <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 14 }}>{selected.label}</Text>
      <Icon name="ChevronDown" size={14} color={theme.colors.foregroundMuted} />
    </Pressable>
    <Modal title="规则状态" open={open} onOpenChange={setOpen}>
      <Modal.Content>
        <View style={{ gap: 6 }}>
          {ruleStatusOptions.map(option => <Pressable key={option.value} accessibilityRole="button"
            accessibilityLabel={option.label} accessibilityState={{ selected: option.value === value, disabled }} aria-selected={option.value === value}
            disabled={disabled} onPress={() => { onValueChange(option.value); setOpen(false); }}
            style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 12, borderRadius: 6, backgroundColor: pressed || option.value === value ? theme.colors.surface1 : theme.colors.surface0 })}>
            <Text style={{ color: theme.colors.foreground, fontSize: 14 }}>{option.label}</Text>
            {option.value === value && <Text style={{ color: theme.colors.accent, fontSize: 14 }}>✓</Text>}
          </Pressable>)}
        </View>
      </Modal.Content>
    </Modal>
  </>;
}

export function RecoverySettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(preferences);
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
    const text = (rule.id + " " + ruleExpression(rule)).toLocaleLowerCase();
    return matchesStatus && text.includes(searchQuery.trim().toLocaleLowerCase());
  });
  const ruleDrag = useRuleDrag(visibleRules.map(({ rule }) => rule.id), !isEditing || settings.status !== "ready" || settings.saving || editingRule !== null || newRuleDraft !== null || orderingRuleId !== null,
    `${layout.compact}:${searchQuery}:${statusFilter}:${settings.status === "ready" ? settings.revision : "loading"}`,
    (id, targetId) => moveRule(id, rulesDraft.findIndex(rule => rule.id === targetId)));
  if (settings.status !== "ready") return <Text style={{ color: theme.colors.foreground }}>{settings.status === "loading" ? "正在读取设置…" : "无法读取规则设置，请检查插件连接和日志。"}</Text>;
  const save = (patch: Partial<typeof settings.values>) => { void settings.save({ ...settings.values, ...patch }, settings.revision); };
  const saveRules = async () => {
    const parsed = recoveryRulesSchema.safeParse(rulesDraft);
    if (!parsed.success) {
      setRulesError(parsed.error.issues.map(issue => `${issue.path.join(".") || "rules"}: ${issue.message}`).join("\n"));
      return;
    }
    if (!draftBase) return;
    const ok = await settings.save({ ...draftBase.values, rules: parsed.data }, draftBase.revision);
    if (ok) { setDirty(false); setIsEditing(false); }
    setRulesError(ok ? "" : String(settings.saveError ?? "保存失败，请重试"));
  };
  const startEditing = () => {
    setDraftBase({ values: settings.values, revision: settings.revision });
    setRulesDraft(settings.values.rules);
    setRulesError("");
    setDirty(false);
    setIsEditing(true);
  };
  const cancelEditing = () => {
    setRulesDraft(settings.values.rules);
    setDraftBase({ values: settings.values, revision: settings.revision });
    setDirty(false);
    setRulesError("");
    setEditingRule(null);
    setNewRuleDraft(null);
    setOrderingRuleId(null);
    setIsEditing(false);
  };
  const startNewRule = () => {
    if (settings.saving || rulesDraft.length >= 20) return;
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
  const toggleRule = (index: number) => {
    setRulesDraft(current => current.map((rule, i) => i === index ? { ...rule, enabled: !rule.enabled } : rule));
    setDirty(true);
  };
  const removeRule = (index: number) => {
    setRulesDraft(current => current.filter((_, i) => i !== index));
    if (editingRule?.index === index) setEditingRule(null);
    setDirty(true);
  };
  const dropMarker = (id: string) => ruleDrag.drag?.targetId === id && ruleDrag.drag.id !== id ? <View pointerEvents="none"
    style={{ position: "absolute", left: 0, right: 0, height: 3, backgroundColor: theme.colors.accent, ...(ruleDrag.drag.after ? { bottom: 0 } : { top: 0 }) }} /> : null;

  const buttonStyle = (primary = false) => ({ minHeight: 34, justifyContent: "center" as const, paddingHorizontal: 12, borderRadius: 5, backgroundColor: primary ? theme.colors.accent : theme.colors.surface2, opacity: settings.saving ? 0.5 : 1 });
  const iconActionStyle = (pressed: boolean) => ({ width: 44, height: 44, alignItems: "center" as const, justifyContent: "center" as const, borderRadius: 5, backgroundColor: pressed ? theme.colors.surface2 : "transparent", opacity: settings.saving ? 0.5 : 1 });
  const rowActions = (rule: RecoveryRule, index: number) => isEditing && (
    <View style={{ width: layout.compact ? undefined : 164, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 2 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={"编辑规则 " + rule.id} accessibilityHint="打开规则编辑器"
        disabled={settings.saving} onPress={() => startEditRule(index)} style={({ pressed }) => iconActionStyle(pressed)}>
        <Icon name="Pencil" size={16} color={theme.colors.accent} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={"删除规则 " + rule.id} accessibilityHint="从待保存的规则列表中删除"
        disabled={settings.saving} onPress={() => removeRule(index)} style={({ pressed }) => iconActionStyle(pressed)}>
        <Icon name="Trash2" size={16} color={theme.colors.statusDanger} />
      </Pressable>
      <RuleOrderHandle id={rule.id} index={index} total={rulesDraft.length} theme={theme}
        disabled={settings.saving || rulesDraft.length < 2} active={ruleDrag.drag?.id === rule.id}
        onChoosePosition={() => setOrderingRuleId(rule.id)} onStart={() => ruleDrag.start(rule.id)} onMove={ruleDrag.move} onEnd={ruleDrag.end} />
    </View>
  );
  return <View style={{ gap: 20 }}>
    <SettingsSection title="插件设置"><SettingsCard>
      <SettingsSwitch label="启用自动规则" value={settings.values.enabled}
        disabled={settings.saving || isEditing} onValueChange={enabled => save({ enabled })}
        hint="会话出错时，按顺序匹配已启用的规则并执行动作链。" />
    </SettingsCard></SettingsSection>
    <SettingsSection title="自定义规则管理" trailing={isEditing ? <Text style={{ color: theme.colors.foregroundMuted }}>编辑中</Text> : null}><SettingsCard>
      <View testID="rules-content" style={{ padding: layout.compact ? 16 : 20, gap: 16, minWidth: 0 }}>
      <Text style={{ color: theme.colors.foregroundMuted, lineHeight: 20 }}>按顺序匹配，首条命中后停止。条件组内为 AND，组间为 OR。{isEditing ? "长按手柄拖动排序；轻点手柄可选择完整列表中的优先级（含筛选隐藏的规则），保存后生效。" : "可直接新增规则；点击编辑可修改、调整顺序或删除规则。"}</Text>
      <View style={{ flexDirection: layout.compact ? "column" : "row", alignItems: layout.compact ? "stretch" : "center", gap: 10, paddingVertical: 4 }}>
        <View style={{ flex: layout.compact ? undefined : 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, paddingHorizontal: 10, borderWidth: 1, borderColor: theme.colors.surface2, borderRadius: 6, backgroundColor: theme.colors.surface0 }}>
          <Icon name="Search" size={15} color={theme.colors.foregroundMuted} />
          <TextInput accessibilityLabel="搜索规则" value={searchQuery} onChangeText={setSearchQuery} placeholder="搜索规则 ID、provider、条件…" placeholderTextColor={theme.colors.foregroundMuted} style={{ flex: 1, minWidth: 0, paddingVertical: 6, color: theme.colors.foreground }} />
        </View>
        <View style={{ flexDirection: "row", alignItems: "stretch", flexShrink: 0, flexWrap: layout.compact ? "wrap" : "nowrap", gap: 8 }}>
          <RuleStatusFilter value={statusFilter} disabled={settings.saving} theme={theme} onValueChange={setStatusFilter} />
          {!isEditing && <Pressable accessibilityRole="button" accessibilityLabel="编辑规则列表" disabled={settings.saving} onPress={startEditing} style={({ pressed }) => [buttonStyle(), { minHeight: 44, paddingVertical: 8, opacity: settings.saving ? 0.5 : pressed ? 0.8 : 1 }]}><Text style={{ color: theme.colors.foreground }}>编辑</Text></Pressable>}
          <Pressable accessibilityRole="button" accessibilityLabel="新增规则" accessibilityHint={rulesDraft.length >= 20 ? "规则数量已达到上限" : undefined} accessibilityState={{ disabled: settings.saving || rulesDraft.length >= 20 }} disabled={settings.saving || rulesDraft.length >= 20} onPress={startNewRule} style={({ pressed }) => [buttonStyle(true), { minHeight: 44, paddingVertical: 8, opacity: settings.saving || rulesDraft.length >= 20 ? 0.5 : pressed ? 0.8 : 1 }]}><Text style={{ color: theme.colors.accentForeground, fontSize: 14 }}>＋ 新增规则</Text></Pressable>
        </View>
      </View>
      {layout.compact ? <View style={{ gap: 12 }}>
        {visibleRules.map(({ rule, index }) => {
          const condition = rule.conditions ? ruleExpression(rule).split("] ->")[0] + "]" : rule.trigger.errorCodes.length ? rule.trigger.errorCodes.join(", ") : "任意错误码";
          const actions = rule.actions.map(action => action.type === "compact" || action.type === "command" ? "/compact" : action.type).join(" → ");
          return <View key={rule.id} ref={node => ruleDrag.register(rule.id, node)} collapsable={false}
            style={[{ borderWidth: 1, borderColor: ruleDrag.drag?.id === rule.id ? theme.colors.accent : theme.colors.surface2, borderRadius: 8, overflow: "hidden", backgroundColor: theme.colors.surface0 }, ruleDrag.rowStyle(rule.id)]}>
            <View style={{ padding: 16, gap: 12 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1, minWidth: 150, gap: 3 }}>
                  <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontWeight: "600" }}>{rule.id || "规则 " + (index + 1)}</Text>
                  <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{rule.conditions ? "条件内配置" : rule.providers.join(", ") || "未配置"}</Text>
                </View>
                <Pressable accessibilityRole="switch" accessibilityLabel={"启用规则 " + rule.id} accessibilityState={{ checked: rule.enabled, disabled: settings.saving || !isEditing }} aria-checked={rule.enabled} disabled={settings.saving || !isEditing} onPress={() => toggleRule(index)} style={{ minWidth: 76, flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: rule.enabled ? "#16a765" : theme.colors.foregroundMuted }} />
                  <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{rule.enabled ? "启用" : "停用"}</Text>
                </Pressable>
              </View>
              <Text numberOfLines={3} style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 17 }}>{condition}</Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>匹配优先级 {index + 1}</Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.accent, backgroundColor: theme.colors.surface1, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 5, fontSize: 11 }}>{actions}</Text>
                <View style={{ flex: 1 }} />
                {rowActions(rule, index)}
              </View>
            </View>

            {dropMarker(rule.id)}
          </View>;
        })}
        {!visibleRules.length && <View style={{ padding: 24, alignItems: "center" }}><Text style={{ color: theme.colors.foregroundMuted }}>{rulesDraft.length ? "没有符合筛选条件的规则" : "暂无规则，新增一条规则开始配置"}</Text></View>}
      </View> : <ScrollView horizontal showsHorizontalScrollIndicator onLayout={event => setRuleTableWidth(event.nativeEvent.layout.width)}>
      <View style={{ width: Math.max(900, ruleTableWidth), borderWidth: 1, borderColor: theme.colors.surface2, borderRadius: 6, overflow: "hidden" }}>
        <View style={{ minHeight: 38, flexDirection: "row", alignItems: "center", paddingHorizontal: 12, backgroundColor: theme.colors.surface1, borderBottomWidth: 1, borderColor: theme.colors.surface2 }}>
          <Text style={{ flex: 1.4, color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>规则名称</Text>
          <Text style={{ flex: 0.8, color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>Provider</Text>
          <Text style={{ flex: 1.5, color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>匹配条件</Text>
          <Text style={{ flex: 0.9, color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>执行操作</Text>
          <Text style={{ width: 80, color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>状态</Text>
          {isEditing && <Text style={{ width: 164, textAlign: "right", color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>操作</Text>}
        </View>
        {visibleRules.map(({ rule, index }) => {
          const codes = rule.conditions ? ruleExpression(rule).split("] ->")[0] + "]" : rule.trigger.errorCodes.length ? rule.trigger.errorCodes.join(", ") : "任意错误码";
          const phrases = rule.trigger.messageContains.length ? rule.trigger.messageContains.join(", ") : "任意错误文本";
          const actions = rule.actions.map(action => action.type === "compact" || action.type === "command" ? "/compact" : action.type).join(" → ");
          return <View key={rule.id} ref={node => ruleDrag.register(rule.id, node)} collapsable={false}
            style={[{ borderBottomWidth: 1, borderColor: ruleDrag.drag?.id === rule.id ? theme.colors.accent : theme.colors.surface2 }, ruleDrag.rowStyle(rule.id)]}>
            <View style={{ minHeight: 62, flexDirection: "row", alignItems: "center", paddingHorizontal: 12, gap: 12, backgroundColor: index % 2 ? theme.colors.surface0 : theme.colors.surface1 }}>
              <View style={{ flex: 1.4, minWidth: 0, gap: 3 }}>
                <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontWeight: "600" }}>{rule.id || "规则 " + (index + 1)}</Text>
                <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>匹配优先级 {index + 1}</Text>
              </View>
              <Text numberOfLines={2} style={{ flex: 0.8, color: theme.colors.foreground }}>{rule.conditions ? "条件内配置" : rule.providers.join(", ") || "未配置"}</Text>
              <Text numberOfLines={2} style={{ flex: 1.5, color: theme.colors.foregroundMuted, fontSize: 12 }}>{codes}{rule.trigger.messageContains.length ? " · " + phrases : ""}</Text>
              <Text numberOfLines={1} style={{ flex: 0.9, color: theme.colors.foreground }}>{actions}</Text>
              <Pressable accessibilityRole="switch" accessibilityLabel={"启用规则 " + rule.id} accessibilityState={{ checked: rule.enabled, disabled: settings.saving || !isEditing }} aria-checked={rule.enabled} disabled={settings.saving || !isEditing} onPress={() => toggleRule(index)} style={{ width: 80, flexDirection: "row", alignItems: "center", gap: 6 }}>
                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: rule.enabled ? "#16a765" : theme.colors.foregroundMuted }} />
                <Text style={{ color: theme.colors.foreground }}>{rule.enabled ? "启用" : "停用"}</Text>
              </Pressable>
              {rowActions(rule, index)}
            </View>

            {dropMarker(rule.id)}
          </View>;
        })}
        {!visibleRules.length && <View style={{ padding: 24, alignItems: "center" }}><Text style={{ color: theme.colors.foregroundMuted }}>{rulesDraft.length ? "没有符合筛选条件的规则" : "暂无规则，新增一条规则开始配置"}</Text></View>}
      </View>
      </ScrollView>}
      {!!rulesError && <Text accessibilityRole="alert" style={{ color: theme.colors.foreground }}>{rulesError}</Text>}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, paddingTop: 12, borderTopWidth: 1, borderColor: theme.colors.surface2 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{dirty ? "有未保存的规则更改" : rulesDraft.length + " / 20 条规则"}</Text>
        {isEditing && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Pressable accessibilityRole="button" disabled={settings.saving} onPress={cancelEditing} style={buttonStyle()}><Text style={{ color: theme.colors.foreground }}>取消</Text></Pressable>
          <Pressable accessibilityRole="button" disabled={settings.saving || !dirty} onPress={() => void saveRules()} style={buttonStyle(true)}><Text style={{ color: theme.colors.accentForeground }}>{settings.saving ? "正在保存…" : "保存规则"}</Text></Pressable>
        </View>}
      </View>
      </View>
    </SettingsCard></SettingsSection>
    <Modal title="调整规则顺序" open={orderingRuleId !== null} onOpenChange={open => { if (!open) setOrderingRuleId(null); }}>
      <Modal.Content>
        <Text style={{ color: theme.colors.foregroundMuted, lineHeight: 20 }}>选择“{orderingRuleId}”在完整列表中的位置，保存规则后生效。</Text>
        <View style={{ gap: 8 }}>
          {rulesDraft.map((rule, index) => {
            const current = rule.id === orderingRuleId;
            return <Pressable key={rule.id} accessibilityRole="button" accessibilityLabel={`移至优先级 ${index + 1}`}
              accessibilityState={{ selected: current, disabled: settings.saving }} aria-selected={current} disabled={settings.saving}
              onPress={() => { if (orderingRuleId) moveRule(orderingRuleId, index); setOrderingRuleId(null); }}
              style={({ pressed }) => ({ minHeight: 48, padding: 12, gap: 4, borderRadius: 6, backgroundColor: pressed ? theme.colors.surface2 : current ? theme.colors.surface1 : theme.colors.surface0 })}>
              <Text style={{ color: current ? theme.colors.accent : theme.colors.foreground }}>第 {index + 1} 位{current ? " · 当前位置" : ""}</Text>
              <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{rule.id}</Text>
            </Pressable>;
          })}
        </View>
      </Modal.Content>
    </Modal>
    <Modal title="编辑规则" open={editingRule !== null} onOpenChange={open => { if (!open) { setEditingRule(null); setEditRuleError(""); } }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        {editingRule && <RuleBuilder rule={editingRule.rule} theme={theme} disabled={settings.saving} compact={layout.compact}
          description="修改规则条件和命中后的动作；确认后更新列表，仍需点击“保存规则”才会生效。"
          onChange={update => { setEditRuleError(""); setEditingRule(current => current ? { ...current, rule: { ...current.rule, ...update } } : current); }}>
          {!!editRuleError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{editRuleError}</Text>}
          <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, paddingTop: 12, borderTopWidth: 1, borderColor: theme.colors.surface2 }}>
            <Pressable accessibilityRole="button" onPress={() => { setEditingRule(null); setEditRuleError(""); }} style={buttonStyle()}><Text style={{ color: theme.colors.foreground }}>取消</Text></Pressable>
            <Pressable accessibilityRole="button" disabled={settings.saving} onPress={saveEditedRule} style={buttonStyle(true)}><Text style={{ color: theme.colors.accentForeground }}>确认修改</Text></Pressable>
          </View>
        </RuleBuilder>}
      </Modal.Content>
    </Modal>
    <Modal title="新增规则" open={newRuleDraft !== null} onOpenChange={open => { if (!open) { setNewRuleDraft(null); setNewRuleError(""); } }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        {newRuleDraft && <RuleBuilder rule={newRuleDraft} theme={theme} disabled={settings.saving} compact={layout.compact}
          description="填写规则条件和命中后的动作；添加后规则会出现在列表中，仍需点击“保存规则”才会生效。"
          onChange={update => { setNewRuleError(""); setNewRuleDraft(current => current ? { ...current, ...update } : current); }}>
          {!!newRuleError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{newRuleError}</Text>}
          <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, paddingTop: 12, borderTopWidth: 1, borderColor: theme.colors.surface2 }}>
            <Pressable accessibilityRole="button" onPress={() => { setNewRuleDraft(null); setNewRuleError(""); }} style={buttonStyle()}><Text style={{ color: theme.colors.foreground }}>取消</Text></Pressable>
            <Pressable accessibilityRole="button" disabled={settings.saving} onPress={addNewRule} style={buttonStyle(true)}><Text style={{ color: theme.colors.accentForeground }}>添加规则</Text></Pressable>
          </View>
        </RuleBuilder>}
      </Modal.Content>
    </Modal>
    <Text style={{ color: theme.colors.foregroundMuted }}>续执行仍命中当前规则时停止自动恢复。用户的新消息优先；取消只能停止尚未提交的动作。结果不确定时不会自动重发。</Text>
    {settings.saveError && <Text style={{ color: theme.colors.foreground }}>{String(settings.saveError)}</Text>}
  </View>;
}
