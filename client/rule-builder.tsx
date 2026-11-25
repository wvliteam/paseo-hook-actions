import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Modal, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { conditionSchema, FIELD_OPTIONS, OP_OPTIONS, type RuleCondition } from "../shared/conditions";
import { DEFAULT_CONTINUATION_PROMPT, initialConditions, ruleExpression, type RecoveryAction, type RecoveryRule } from "../shared/rules";

type Props = { rule: RecoveryRule; onChange(update: Partial<RecoveryRule>): void; disabled: boolean; theme: PluginSurfaceProps["theme"]; compact?: boolean };
const actionOptions = [{ value: "command", label: "command · 执行命令" }, { value: "prompt", label: "prompt · 发送提示" }, { value: "continue", label: "continue · 继续任务" }];
type ConditionDraft = { id: number; groupIndex: number; kind: "and" | "or"; condition: RuleCondition };
type InlineOption = { value: string; label: string };

function InlineSelect<Value extends string>({ label, value, options, disabled, onValueChange, theme, displayValue }: {
  label: string; value: Value; options: readonly InlineOption[]; disabled: boolean; onValueChange(value: Value): void;
  theme: PluginSurfaceProps["theme"]; displayValue?: (option: InlineOption) => string;
}) {
  const [open, setOpen] = useState(false);
  const colors = theme.colors;
  const selected = options.find(option => option.value === value);
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${selected?.label ?? value}`} accessibilityState={{ disabled, expanded: open }} disabled={disabled}
      onPress={() => setOpen(true)} style={({ pressed }) => ({ width: "100%", minWidth: 0, height: 44, justifyContent: "center", gap: 2, paddingHorizontal: 6, borderRadius: 6, borderWidth: 1, borderColor: colors.surface2, backgroundColor: pressed ? colors.surface2 : colors.surface0, opacity: disabled ? 0.45 : 1 })}>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 9, lineHeight: 11 }}>{label}</Text>
        <View style={{ minWidth: 0, flexDirection: "row", alignItems: "center", gap: 3 }}>
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: 10, lineHeight: 14 }}>{selected ? displayValue?.(selected) ?? selected.label : value}</Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 9 }}>⌄</Text>
        </View>
      </View>
    </Pressable>
    <Modal title={label} open={open} onOpenChange={setOpen}>
      <Modal.Content>
        <View style={{ gap: 6 }}>
          {options.map(option => <Pressable key={option.value} accessibilityRole="button" accessibilityState={{ selected: option.value === value }} disabled={disabled}
            onPress={() => { onValueChange(option.value as Value); setOpen(false); }} style={({ pressed }) => ({ minHeight: 42, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 12, borderRadius: 6, backgroundColor: pressed || option.value === value ? colors.surface1 : colors.surface0 })}>
            <Text style={{ color: colors.foreground, fontSize: 13 }}>{option.label}</Text>
            {option.value === value && <Text style={{ color: colors.accent, fontSize: 14 }}>✓</Text>}
          </Pressable>)}
        </View>
      </Modal.Content>
    </Modal>
  </>;
}

export function RuleBuilder({ rule, onChange, disabled, theme, compact = false }: Props) {
  const colors = theme.colors;
  const groups = initialConditions(rule);
  const [conditionDrafts, setConditionDrafts] = useState<ConditionDraft[]>([]);
  const nextDraftId = useRef(0);
  const setGroups = (conditions: RuleCondition[][]) => onChange({ conditions, providers: ["*"], trigger: { errorCodes: [], messageContains: [] } });
  const setCondition = (groupIndex: number, index: number, update: Partial<RuleCondition>) => setGroups(groups.map((group, g) => g === groupIndex ? group.map((condition, i) => i === index ? { ...condition, ...update } : condition) : group));
  const addConditionDraft = (kind: ConditionDraft["kind"], groupIndex: number) => setConditionDrafts(current => [
    ...current, { id: nextDraftId.current++, kind, groupIndex, condition: { field: "error.message", op: "contains", value: "" } },
  ]);
  const commitConditionDraft = (draft: ConditionDraft) => {
    if (!conditionSchema.safeParse(draft.condition).success) return;
    if (draft.kind === "and" && groups[draft.groupIndex]) {
      setGroups(groups.map((group, index) => index === draft.groupIndex ? [...group, draft.condition] : group));
      setConditionDrafts(current => current.filter(item => item.id !== draft.id));
      return;
    }
    const pendingGroup = draft.groupIndex === groups.length && conditionDrafts.some(item => item.kind === "or" && item.groupIndex === draft.groupIndex);
    if (!pendingGroup) return;
    const candidates = conditionDrafts.map(item => item.id === draft.id ? draft : item).filter(item => item.groupIndex === draft.groupIndex);
    const primary = candidates.find(item => item.kind === "or");
    if (!primary || candidates.length === 0 || !candidates.every(item => conditionSchema.safeParse(item.condition).success)) return;
    setGroups([...groups, candidates.map(item => item.condition)]);
    setConditionDrafts(current => current.filter(item => item.groupIndex !== draft.groupIndex));
  };
  const updateConditionDraft = (id: number, update: Partial<RuleCondition>) => {
    const draft = conditionDrafts.find(item => item.id === id);
    if (!draft) return;
    const nextDraft = { ...draft, condition: { ...draft.condition, ...update } };
    setConditionDrafts(current => current.map(item => item.id === id ? nextDraft : item));
    // Keep the text input mounted while typing; commit on blur after a complete value is ready.
    if ("op" in update || "field" in update) commitConditionDraft(nextDraft);
  };
  const button = (label: string, onPress: () => void, blocked = false) => <Pressable accessibilityRole="button" disabled={disabled || blocked} onPress={onPress} style={({ pressed }) => ({ minHeight: 36, justifyContent: "center", paddingHorizontal: 12, borderRadius: 6, borderWidth: 1, borderColor: colors.surface2, backgroundColor: pressed ? colors.surface2 : colors.surface0, opacity: disabled || blocked ? 0.4 : 1 })}><Text style={{ color: colors.foreground, fontSize: 12 }}>{label}</Text></Pressable>;
  const input = (label: string, value: string, onChangeText: (value: string) => void, multiline = false, onBlur?: () => void) => <TextInput accessibilityLabel={label} value={value} onChangeText={onChangeText} onBlur={onBlur} editable={!disabled} autoCapitalize="none" autoCorrect={false} multiline={multiline} placeholder={label} placeholderTextColor={colors.foregroundMuted} textAlignVertical={multiline ? "top" : "center"} style={{ width: "100%", minWidth: 0, minHeight: multiline ? 104 : 40, padding: 10, borderRadius: 6, borderWidth: 1, borderColor: colors.surface2, backgroundColor: colors.surface0, color: colors.foreground }} />;
  const setActions = (actions: RecoveryAction[]) => onChange({ actions, ...(!rule.conditions ? { conditions: groups, providers: ["*"], trigger: { errorCodes: [], messageContains: [] } } : {}) });
  const updateAction = (index: number, action: RecoveryAction) => setActions(rule.actions.map((old, i) => i === index ? action : old));
  return <View style={{ gap: 18 }}>
    <SettingsSwitch label="启用规则" value={rule.enabled} disabled={disabled} onValueChange={enabled => onChange({ enabled })} />
    <View style={{ minWidth: 0 }}>{input("规则 ID", rule.id, id => onChange({ id }))}</View>
    <View style={{ gap: 10 }}>
      <Text style={{ color: colors.foreground, fontWeight: "600" }}>当以下条件匹配时</Text>
      {!rule.conditions && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>已将旧规则显示为等价条件；修改后保存为新规则格式。</Text>}
      {groups.map((group, groupIndex) => {
        const rows: Array<{ key: string; condition: RuleCondition; conditionIndex?: number; draftId?: number }> = [
          ...group.map((condition, conditionIndex) => ({ key: "saved-" + groupIndex + "-" + conditionIndex, condition, conditionIndex })),
          ...conditionDrafts.filter(draft => draft.groupIndex === groupIndex).map(draft => ({ key: "draft-" + draft.id, condition: draft.condition, draftId: draft.id })),
        ];
        return <View key={groupIndex} style={{ gap: 10 }}>
        {groupIndex > 0 && <Text style={{ color: colors.accent, fontWeight: "600", fontSize: 12 }}>OR · 或者</Text>}
        <View style={{ minWidth: 0, gap: 8, padding: compact ? 8 : 12, borderWidth: 1, borderColor: colors.surface2, borderRadius: 6 }}>
          {rows.map((row, index) => {
            const validation = conditionSchema.safeParse(row.condition);
            const firstIssue = validation.success ? undefined : validation.error.issues[0];
            const validationMessage = firstIssue ? firstIssue.code === "too_small" ? "请输入目标值，填写后才会加入条件表达式" : firstIssue.message : "";
            const update = (patch: Partial<RuleCondition>) => row.draftId !== undefined
              ? updateConditionDraft(row.draftId, patch)
              : setCondition(groupIndex, row.conditionIndex!, patch);
            return <View key={row.key} style={{ width: "100%", minWidth: 0, gap: 6 }}>
            {index > 0 && <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>AND · 并且</Text>}
            <View style={{ width: "100%", minWidth: 0, flexDirection: "row", flexWrap: "nowrap", alignItems: "center", gap: 6 }}>
              <View style={{ flex: 1.15, minWidth: 0 }}><InlineSelect label="字段" value={row.condition.field} options={FIELD_OPTIONS} disabled={disabled} theme={theme} onValueChange={field => update({ field: field as RuleCondition["field"] })} /></View>
              <View style={{ flex: 1.3, minWidth: 0 }}><InlineSelect label="运算符" value={row.condition.op} options={OP_OPTIONS} disabled={disabled} theme={theme} displayValue={option => option.value === "strict_wildcard" ? "strict *" : option.value} onValueChange={op => update({ op: op as RuleCondition["op"] })} /></View>
              <View style={{ flex: 1.35, minWidth: 0 }}>{input("目标值", row.condition.value, value => update({ value }), false, row.draftId !== undefined ? () => { const draft = conditionDrafts.find(item => item.id === row.draftId); if (draft) commitConditionDraft({ ...draft, condition: { ...draft.condition, value: row.condition.value } }); } : undefined)}</View>
              <Pressable accessibilityRole="button" accessibilityLabel="删除条件" accessibilityState={{ disabled: disabled || groups.length === 1 && group.length === 1 && row.draftId === undefined }} disabled={disabled || groups.length === 1 && group.length === 1 && row.draftId === undefined} onPress={() => {
                if (row.draftId !== undefined) { setConditionDrafts(current => current.filter(draft => draft.id !== row.draftId)); return; }
                const next = groups.map((old, g) => g === groupIndex ? old.filter((_, i) => i !== row.conditionIndex) : old).filter(old => old.length);
                setConditionDrafts([]);
                setGroups(next);
              }} style={({ pressed }) => ({ flexGrow: 0, flexShrink: 0, width: 30, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 6, backgroundColor: pressed ? colors.surface2 : colors.surface0, opacity: disabled || groups.length === 1 && group.length === 1 && row.draftId === undefined ? 0.4 : 1 })}>
                <Text style={{ color: colors.foregroundMuted, fontSize: 19, lineHeight: 22 }}>×</Text>
              </Pressable>
            </View>
            {!!validationMessage && <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>{validationMessage}</Text>}
          </View>;
          })}
          <View style={{ flexDirection: "row", gap: 8 }}>
            {button("＋ AND", () => addConditionDraft("and", groupIndex), rows.length >= 16)}
          </View>
        </View>
      </View>;
      })}
      {conditionDrafts.filter(draft => draft.kind === "or" && draft.groupIndex === groups.length).map(draft => {
        const rows = conditionDrafts.filter(item => item.groupIndex === draft.groupIndex);
        return <View key={"draft-group-" + draft.id} style={{ gap: 10 }}>
          <Text style={{ color: colors.accent, fontWeight: "600", fontSize: 12 }}>OR · 新条件组</Text>
          <View style={{ minWidth: 0, gap: 8, padding: compact ? 8 : 12, borderWidth: 1, borderColor: colors.surface2, borderRadius: 6 }}>
            {rows.map((row, index) => {
              const validation = conditionSchema.safeParse(row.condition);
              const firstIssue = validation.success ? undefined : validation.error.issues[0];
              const validationMessage = firstIssue ? firstIssue.code === "too_small" ? "请输入目标值，填写后才会加入条件表达式" : firstIssue.message : "";
              return <View key={row.id} style={{ width: "100%", minWidth: 0, gap: 6 }}>
                {index > 0 && <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>AND · 并且</Text>}
                <View style={{ width: "100%", minWidth: 0, flexDirection: "row", flexWrap: "nowrap", alignItems: "center", gap: 6 }}>
                  <View style={{ flex: 1.15, minWidth: 0 }}><InlineSelect label="字段" value={row.condition.field} options={FIELD_OPTIONS} disabled={disabled} theme={theme} onValueChange={field => updateConditionDraft(row.id, { field: field as RuleCondition["field"] })} /></View>
                  <View style={{ flex: 1.3, minWidth: 0 }}><InlineSelect label="运算符" value={row.condition.op} options={OP_OPTIONS} disabled={disabled} theme={theme} displayValue={option => option.value === "strict_wildcard" ? "strict *" : option.value} onValueChange={op => updateConditionDraft(row.id, { op: op as RuleCondition["op"] })} /></View>
                  <View style={{ flex: 1.35, minWidth: 0 }}>{input("目标值", row.condition.value, value => updateConditionDraft(row.id, { value }), false, () => commitConditionDraft({ ...row, condition: { ...row.condition } }))}</View>
                  <Pressable accessibilityRole="button" accessibilityLabel={index === 0 ? "删除条件组" : "删除条件"} onPress={() => setConditionDrafts(current => current.filter(item => index === 0 ? item.groupIndex !== row.groupIndex : item.id !== row.id))} style={({ pressed }) => ({ flexGrow: 0, flexShrink: 0, width: 30, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 6, backgroundColor: pressed ? colors.surface2 : colors.surface0 })}>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 19, lineHeight: 22 }}>×</Text>
                  </Pressable>
                </View>
                {!!validationMessage && <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>{validationMessage}</Text>}
              </View>;
            })}
            {button("＋ AND", () => addConditionDraft("and", draft.groupIndex), rows.length >= 16)}
          </View>
        </View>;
      })}
      {button("＋ OR 条件组", () => addConditionDraft("or", groups.length), groups.length >= 256 || conditionDrafts.some(draft => draft.kind === "or"))}
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>equal 区分大小写；contains 忽略大小写；wildcard 用 * 匹配任意文本；regex 使用 JavaScript 正则语法。</Text>
    </View>
    <View style={{ gap: 10 }}>
      <Text style={{ color: colors.foreground, fontWeight: "600" }}>然后按顺序执行</Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>每个动作确认完成后才执行下一步。command 当前支持 /compact；continue 的提示已预填，可按需修改。</Text>
      {rule.actions.map((action, index) => <View key={index} style={{ padding: 12, gap: 10, borderWidth: 1, borderColor: colors.surface2, borderRadius: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{index + 1}</Text>
          <View style={{ flex: 1, minWidth: 0 }}><InlineSelect label="操作类型" value={action.type === "compact" ? "command" : action.type} options={actionOptions} disabled={disabled} theme={theme} onValueChange={type => updateAction(index, type === "command" ? { type: "command", command: "compact" } : { type: type as "continue" | "prompt", prompt: type === "continue" ? DEFAULT_CONTINUATION_PROMPT : "" })} /></View>
          {button("上移", () => { const next = [...rule.actions]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; setActions(next); }, index === 0)}
          {button("删除", () => setActions(rule.actions.filter((_, i) => i !== index)), rule.actions.length === 1)}
        </View>
        {action.type === "compact" || action.type === "command" ? <InlineSelect label="候选命令" value="compact" options={[{ value: "compact", label: "/compact · 压缩上下文" }]} disabled={disabled} theme={theme} onValueChange={() => updateAction(index, { type: "command", command: "compact" })} /> : input(action.type === "prompt" ? "Prompt 文本" : "Continue 提示", action.prompt, prompt => updateAction(index, { ...action, prompt }), true)}
      </View>)}
      {button("＋ 添加动作", () => setActions([...rule.actions, { type: "continue", prompt: DEFAULT_CONTINUATION_PROMPT }]), rule.actions.length >= 8)}
    </View>
    <View style={{ gap: 6 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>Expression Preview · 表达式预览</Text>
      <Text selectable style={{ color: colors.foreground, backgroundColor: colors.surface0, padding: 12, borderRadius: 6, fontFamily: "monospace", fontSize: 12, lineHeight: 20 }}>{ruleExpression(rule)}</Text>
    </View>
  </View>;
}
