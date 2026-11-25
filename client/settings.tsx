import { RuleBuilder } from "./rule-builder";
import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, Modal, SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { preferences, type RecoverySettings } from "../shared/contracts";
import { DEFAULT_CONTINUATION_PROMPT, DEFAULT_RECOVERY_RULES, recoveryRuleSchema, recoveryRulesSchema, ruleExpression, type RecoveryRule } from "../shared/rules";

export function RecoverySettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(preferences);
  const [rulesDraft, setRulesDraft] = useState<RecoveryRule[]>([]);
  const [rulesError, setRulesError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [editingRule, setEditingRule] = useState<{ index: number; rule: RecoveryRule } | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [draftBase, setDraftBase] = useState<{ values: RecoverySettings; revision: string } | null>(null);
  const [newRuleDraft, setNewRuleDraft] = useState<RecoveryRule | null>(null);
  const [newRuleError, setNewRuleError] = useState("");
  const [editRuleError, setEditRuleError] = useState("");
  useEffect(() => {
    if (settings.status === "ready" && !dirty) {
      setDraftBase({ values: settings.values, revision: settings.revision });
      setRulesDraft(settings.values.rules);
      setRulesError("");
    }
  }, [settings.status === "ready" ? settings.revision : "loading", dirty]);
  if (settings.status !== "ready") return <Text style={{ color: theme.colors.foreground }}>{settings.status === "loading" ? "正在读取设置…" : "无法读取恢复设置，请检查插件连接和日志。"}</Text>;
  const save = (patch: Partial<typeof settings.values>) => { void settings.save({ ...settings.values, ...patch }, settings.revision); };
  const saveRules = async () => {
    const parsed = recoveryRulesSchema.safeParse(rulesDraft);
    if (!parsed.success) {
      setRulesError(parsed.error.issues.map(issue => `${issue.path.join(".") || "rules"}: ${issue.message}`).join("\n"));
      return;
    }
    if (!draftBase) return;
    const ok = await settings.save({ ...draftBase.values, rules: parsed.data }, draftBase.revision);
    if (ok) setDirty(false);
    setRulesError(ok ? "" : String(settings.saveError ?? "保存失败，请重试"));
  };
  const startNewRule = () => {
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
  const select = (label: string, key: "compactTimeoutMs" | "maxRecoveriesPerHourPerAgent" | "resumeObservationTimeoutMs", choices: number[], unit: string, scale = 1) => (
    <SettingsSelect label={label} value={String(settings.values[key])} disabled={settings.saving}
      options={choices.map(value => ({ value: String(value), label: `${value / scale} ${unit}` }))}
      onValueChange={value => save({ [key]: Number(value) })} />
  );
  const updateRule = (index: number, update: Partial<RecoveryRule>) => setRulesDraft(current => current.map((rule, i) => i === index ? { ...rule, ...update } : rule));
  const visibleRules = rulesDraft.map((rule, index) => ({ rule, index })).filter(({ rule }) => {
    const matchesStatus = statusFilter === "all" || (statusFilter === "enabled" ? rule.enabled : !rule.enabled);
    const text = (rule.id + " " + ruleExpression(rule)).toLocaleLowerCase();
    return matchesStatus && text.includes(searchQuery.trim().toLocaleLowerCase());
  });

  const buttonStyle = (primary = false) => ({ minHeight: 34, justifyContent: "center" as const, paddingHorizontal: 12, borderRadius: 5, backgroundColor: primary ? theme.colors.accent : theme.colors.surface2, opacity: settings.saving ? 0.5 : 1 });
  return <View style={{ gap: 20 }}>
    <SettingsSection title="原会话自动恢复"><SettingsCard>
      <SettingsSwitch label="启用错误恢复规则" value={settings.values.enabled}
        disabled={settings.saving} onValueChange={enabled => save({ enabled })}
        hint="按启用规则处理匹配的错误；不自动新建会话或批准权限。" />
      {select("等待压缩结束", "compactTimeoutMs", [30000, 60000, 120000, 300000, 600000], "秒", 1000)}
      {select("每个会话每小时最多恢复", "maxRecoveriesPerHourPerAgent", [1, 2, 3, 5, 10], "次")}
      {select("等待续执行结果", "resumeObservationTimeoutMs", [60000, 300000, 600000, 1800000, 3600000], "分钟", 60000)}
    </SettingsCard></SettingsSection>
    <SettingsSection title="自定义规则管理"><SettingsCard>
      <Text style={{ color: theme.colors.foregroundMuted, lineHeight: 20 }}>按顺序匹配，首条命中后停止。每类条件内部任一项匹配即可；错误码与文本条件同时填写时需同时满足。</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, paddingVertical: 4 }}>
        <View style={{ flex: 1, minWidth: 190, flexDirection: "row", alignItems: "center", gap: 8, minHeight: 38, paddingHorizontal: 10, borderWidth: 1, borderColor: theme.colors.surface2, borderRadius: 6, backgroundColor: theme.colors.surface0 }}>
          <Icon name="Search" size={15} color={theme.colors.foregroundMuted} />
          <TextInput accessibilityLabel="搜索规则" value={searchQuery} onChangeText={setSearchQuery} placeholder="搜索规则 ID、provider、条件…" placeholderTextColor={theme.colors.foregroundMuted} style={{ flex: 1, minWidth: 0, paddingVertical: 6, color: theme.colors.foreground }} />
        </View>
        <View style={{ minWidth: 130 }}><SettingsSelect label="筛选规则状态" value={statusFilter} disabled={settings.saving} options={[{ value: "all", label: "全部状态" }, { value: "enabled", label: "仅启用" }, { value: "disabled", label: "仅停用" }]} onValueChange={setStatusFilter} /></View>
        {rulesDraft.length < 20 && <Pressable accessibilityRole="button" disabled={settings.saving} onPress={startNewRule} style={buttonStyle(true)}><Text style={{ color: theme.colors.accentForeground }}>＋ 新增规则</Text></Pressable>}
      </View>
      {layout.compact ? <View style={{ gap: 10 }}>
        {visibleRules.map(({ rule, index }) => {
          const condition = rule.conditions ? ruleExpression(rule).split("] ->")[0] + "]" : rule.trigger.errorCodes.length ? rule.trigger.errorCodes.join(", ") : "任意错误码";
          const actions = rule.actions.map(action => action.type === "compact" || action.type === "command" ? "/compact" : action.type).join(" → ");
          return <View key={index} style={{ borderWidth: 1, borderColor: theme.colors.surface2, borderRadius: 8, overflow: "hidden", backgroundColor: theme.colors.surface0 }}>
            <View style={{ padding: 12, gap: 10 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1, minWidth: 150, gap: 3 }}>
                  <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontWeight: "600" }}>{rule.id || "规则 " + (index + 1)}</Text>
                  <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{rule.conditions ? "条件内配置" : rule.providers.join(", ") || "未配置"}</Text>
                </View>
                <Pressable accessibilityRole="switch" accessibilityLabel={"启用规则 " + rule.id} accessibilityState={{ checked: rule.enabled, disabled: settings.saving }} aria-checked={rule.enabled} disabled={settings.saving} onPress={() => { setDirty(true); updateRule(index, { enabled: !rule.enabled }); }} style={{ minWidth: 76, flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: rule.enabled ? "#16a765" : theme.colors.foregroundMuted }} />
                  <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{rule.enabled ? "启用" : "停用"}</Text>
                </Pressable>
              </View>
              <Text numberOfLines={3} style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 17 }}>{condition}</Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text style={{ color: theme.colors.accent, backgroundColor: theme.colors.surface1, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 5, fontSize: 11 }}>{actions}</Text>
                <View style={{ flex: 1 }} />
                <Pressable accessibilityRole="button" accessibilityLabel={"编辑规则 " + rule.id} disabled={settings.saving} onPress={() => startEditRule(index)} style={{ padding: 6 }}><Text style={{ color: theme.colors.accent, fontSize: 12 }}>编辑</Text></Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel={"删除规则 " + rule.id} disabled={settings.saving} onPress={() => { setDirty(true); setRulesDraft(current => current.filter((_, i) => i !== index)); if (editingRule?.index === index) setEditingRule(null); }} style={{ padding: 6 }}><Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>删除</Text></Pressable>
              </View>
            </View>

          </View>;
        })}
        {!visibleRules.length && <View style={{ padding: 24, alignItems: "center" }}><Text style={{ color: theme.colors.foregroundMuted }}>{rulesDraft.length ? "没有符合筛选条件的规则" : "暂无规则，新增一条规则开始配置"}</Text></View>}
      </View> : <ScrollView horizontal showsHorizontalScrollIndicator>
      <View style={{ minWidth: 820, borderWidth: 1, borderColor: theme.colors.surface2, borderRadius: 6, overflow: "hidden" }}>
        <View style={{ minHeight: 38, flexDirection: "row", alignItems: "center", paddingHorizontal: 12, backgroundColor: theme.colors.surface1, borderBottomWidth: 1, borderColor: theme.colors.surface2 }}>
          <Text style={{ flex: 1.4, color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>规则名称</Text>
          <Text style={{ flex: 0.8, color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>Provider</Text>
          <Text style={{ flex: 1.5, color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>匹配条件</Text>
          <Text style={{ flex: 0.9, color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>执行操作</Text>
          <Text style={{ width: 80, color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>状态</Text>
          <Text style={{ width: 90, textAlign: "right", color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>操作</Text>
        </View>
        {visibleRules.map(({ rule, index }) => {
          const codes = rule.conditions ? ruleExpression(rule).split("] ->")[0] + "]" : rule.trigger.errorCodes.length ? rule.trigger.errorCodes.join(", ") : "任意错误码";
          const phrases = rule.trigger.messageContains.length ? rule.trigger.messageContains.join(", ") : "任意错误文本";
          const actions = rule.actions.map(action => action.type === "compact" || action.type === "command" ? "/compact" : action.type).join(" → ");
          return <View key={index} style={{ borderBottomWidth: 1, borderColor: theme.colors.surface2 }}>
            <View style={{ minHeight: 62, flexDirection: "row", alignItems: "center", paddingHorizontal: 12, gap: 12, backgroundColor: index % 2 ? theme.colors.surface0 : theme.colors.surface1 }}>
              <View style={{ flex: 1.4, minWidth: 0, gap: 3 }}>
                <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontWeight: "600" }}>{rule.id || "规则 " + (index + 1)}</Text>
                <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>恢复规则</Text>
              </View>
              <Text numberOfLines={2} style={{ flex: 0.8, color: theme.colors.foreground }}>{rule.conditions ? "条件内配置" : rule.providers.join(", ") || "未配置"}</Text>
              <Text numberOfLines={2} style={{ flex: 1.5, color: theme.colors.foregroundMuted, fontSize: 12 }}>{codes}{rule.trigger.messageContains.length ? " · " + phrases : ""}</Text>
              <Text numberOfLines={1} style={{ flex: 0.9, color: theme.colors.foreground }}>{actions}</Text>
              <Pressable accessibilityRole="switch" accessibilityLabel={"启用规则 " + rule.id} accessibilityState={{ checked: rule.enabled, disabled: settings.saving }} aria-checked={rule.enabled} disabled={settings.saving} onPress={() => { setDirty(true); updateRule(index, { enabled: !rule.enabled }); }} style={{ width: 80, flexDirection: "row", alignItems: "center", gap: 6 }}>
                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: rule.enabled ? "#16a765" : theme.colors.foregroundMuted }} />
                <Text style={{ color: theme.colors.foreground }}>{rule.enabled ? "启用" : "停用"}</Text>
              </Pressable>
              <View style={{ width: 90, flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
                <Pressable accessibilityRole="button" accessibilityLabel={"编辑规则 " + rule.id} disabled={settings.saving} onPress={() => startEditRule(index)} style={{ padding: 6 }}><Text style={{ color: theme.colors.accent, fontSize: 12 }}>编辑</Text></Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel={"删除规则 " + rule.id} disabled={settings.saving} onPress={() => { setDirty(true); setRulesDraft(current => current.filter((_, i) => i !== index)); if (editingRule?.index === index) setEditingRule(null); }} style={{ padding: 6 }}><Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>删除</Text></Pressable>
              </View>
            </View>

          </View>;
        })}
        {!visibleRules.length && <View style={{ padding: 24, alignItems: "center" }}><Text style={{ color: theme.colors.foregroundMuted }}>{rulesDraft.length ? "没有符合筛选条件的规则" : "暂无规则，新增一条规则开始配置"}</Text></View>}
      </View>
      </ScrollView>}
      {!!rulesError && <Text accessibilityRole="alert" style={{ color: theme.colors.foreground }}>{rulesError}</Text>}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, paddingTop: 12, borderTopWidth: 1, borderColor: theme.colors.surface2 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{dirty ? "有未保存的规则更改" : rulesDraft.length + " / 20 条规则"}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Pressable accessibilityRole="button" disabled={!dirty || settings.saving} onPress={() => setDirty(false)} style={buttonStyle()}><Text style={{ color: theme.colors.foreground }}>放弃更改</Text></Pressable>
          <Pressable accessibilityRole="button" disabled={settings.saving} onPress={() => { setDirty(true); setRulesDraft(DEFAULT_RECOVERY_RULES); setEditingRule(null); setRulesError(""); }} style={buttonStyle()}><Text style={{ color: theme.colors.foreground }}>恢复内置规则</Text></Pressable>
          <Pressable accessibilityRole="button" disabled={settings.saving || !dirty} onPress={() => void saveRules()} style={buttonStyle(true)}><Text style={{ color: theme.colors.accentForeground }}>{settings.saving ? "正在保存…" : "保存规则"}</Text></Pressable>
        </View>
      </View>
    </SettingsCard></SettingsSection>
    <Modal title="编辑规则" open={editingRule !== null} onOpenChange={open => { if (!open) { setEditingRule(null); setEditRuleError(""); } }}>
      <Modal.Content>
        {editingRule && <View style={{ gap: 16 }}>
          <Text style={{ color: theme.colors.foregroundMuted, lineHeight: 20 }}>修改规则条件和命中后的动作；确认后更新列表，仍需点击“保存规则”才会生效。</Text>
          <RuleBuilder rule={editingRule.rule} theme={theme} disabled={settings.saving} compact={layout.compact} onChange={update => { setEditRuleError(""); setEditingRule(current => current ? { ...current, rule: { ...current.rule, ...update } } : current); }} />
          {!!editRuleError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{editRuleError}</Text>}
          <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, paddingTop: 12, borderTopWidth: 1, borderColor: theme.colors.surface2 }}>
            <Pressable accessibilityRole="button" onPress={() => { setEditingRule(null); setEditRuleError(""); }} style={buttonStyle()}><Text style={{ color: theme.colors.foreground }}>取消</Text></Pressable>
            <Pressable accessibilityRole="button" disabled={settings.saving} onPress={saveEditedRule} style={buttonStyle(true)}><Text style={{ color: theme.colors.accentForeground }}>确认修改</Text></Pressable>
          </View>
        </View>}
      </Modal.Content>
    </Modal>
    <Modal title="新增规则" open={newRuleDraft !== null} onOpenChange={open => { if (!open) { setNewRuleDraft(null); setNewRuleError(""); } }}>
      <Modal.Content>
        {newRuleDraft && <View style={{ gap: 16 }}>
          <Text style={{ color: theme.colors.foregroundMuted, lineHeight: 20 }}>填写规则条件和命中后的动作；添加后规则会出现在列表中，仍需点击“保存规则”才会生效。</Text>
          <RuleBuilder rule={newRuleDraft} theme={theme} disabled={settings.saving} compact={layout.compact} onChange={update => { setNewRuleError(""); setNewRuleDraft(current => current ? { ...current, ...update } : current); }} />
          {!!newRuleError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{newRuleError}</Text>}
          <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, paddingTop: 12, borderTopWidth: 1, borderColor: theme.colors.surface2 }}>
            <Pressable accessibilityRole="button" onPress={() => { setNewRuleDraft(null); setNewRuleError(""); }} style={buttonStyle()}><Text style={{ color: theme.colors.foreground }}>取消</Text></Pressable>
            <Pressable accessibilityRole="button" disabled={settings.saving} onPress={addNewRule} style={buttonStyle(true)}><Text style={{ color: theme.colors.accentForeground }}>添加规则</Text></Pressable>
          </View>
        </View>}
      </Modal.Content>
    </Modal>
    <Text style={{ color: theme.colors.foregroundMuted }}>续执行仍命中当前规则时停止自动恢复。用户的新消息优先；取消只能停止尚未提交的动作。结果不确定时不会自动重发。</Text>
    {settings.saveError && <Text style={{ color: theme.colors.foreground }}>{String(settings.saveError)}</Text>}
  </View>;
}
