import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { conditionSchema, FIELD_OPTIONS, OP_OPTIONS, type RuleCondition } from "../shared/conditions";
import { DEFAULT_CONTINUATION_PROMPT, initialConditions, ruleExpression, type RecoveryAction, type RecoveryRule } from "../shared/rules";

type Props = {
  rule: RecoveryRule;
  onChange(update: Partial<RecoveryRule>): void;
  disabled: boolean;
  theme: PluginSurfaceProps["theme"];
  compact?: boolean;
  description: string;
  children: ReactNode;
};
const actionOptions = [
  { value: "command", label: "command · 执行命令" },
  { value: "prompt", label: "prompt · 发送提示" },
  { value: "continue", label: "continue · 继续任务" },
] as const;
const commandOptions = [{ value: "compact", label: "/compact · 压缩上下文" }] as const;
type ConditionDraft = { id: number; groupIndex: number; kind: "and" | "or"; condition: RuleCondition };
type InlineOption<Value extends string> = { value: Value; label: string };
type OpenSelect = { id: string; anchor: View; count: number };
type MenuPlacement = { left: number; width: number; maxHeight: number; top?: number; bottom?: number };

function SelectTrigger({ label, value, displayValue = value, disabled, open, onPress, theme }: {
  label: string; value: string; displayValue?: string; disabled: boolean; open: boolean; onPress(anchor: View): void; theme: Props["theme"];
}) {
  const anchor = useRef<View>(null);
  const colors = theme.colors;
  return <Pressable ref={anchor} collapsable={false} testID="rule-select-trigger" accessibilityRole="button" accessibilityLabel={label + ": " + value} accessibilityState={{ disabled, expanded: open }} aria-expanded={open} disabled={disabled}
      onPress={() => { if (anchor.current) onPress(anchor.current); }} style={({ pressed }) => ({ width: "100%", minWidth: 0, height: 44, justifyContent: "center", gap: 2, paddingHorizontal: 6, borderRadius: 6, borderWidth: 1, borderColor: colors.surface2, backgroundColor: pressed ? colors.surface2 : colors.surface0, opacity: disabled ? 0.45 : 1 })}>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 9, lineHeight: 11 }}>{label}</Text>
        <View style={{ minWidth: 0, flexDirection: "row", alignItems: "center", gap: 3 }}>
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: 10, lineHeight: 14 }}>{displayValue}</Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 9 }}>{open ? "⌃" : "⌄"}</Text>
        </View>
      </View>
  </Pressable>;
}

const optionHeight = 44;

function SelectOptions<Value extends string>({ options, value, disabled, theme, placement, onSelect }: {
  options: readonly InlineOption<Value>[]; value: Value; disabled: boolean; theme: Props["theme"]; placement: MenuPlacement; onSelect(value: Value): void;
}) {
  const colors = theme.colors;
  return <View testID="rule-select-options" style={{
    position: "absolute", ...placement, zIndex: 1, elevation: 6,
    borderWidth: 1, borderColor: colors.surface2, borderRadius: 6, overflow: "hidden", backgroundColor: colors.surface0,
    boxShadow: "0 1px 3px rgba(0, 0, 0, 0.12), 0 4px 12px rgba(0, 0, 0, 0.14)",
  }}>
    <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled bounces={false}>
      {options.map(option => <Pressable key={option.value} accessibilityRole="button" accessibilityLabel={option.label} accessibilityState={{ selected: option.value === value }} disabled={disabled}
        onPress={() => onSelect(option.value)} style={({ pressed }) => ({ minHeight: optionHeight, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 10, backgroundColor: pressed || option.value === value ? colors.surface1 : colors.surface0 })}>
        <Text numberOfLines={2} style={{ flex: 1, color: colors.foreground, fontSize: 12, lineHeight: 17 }}>{option.label}</Text>
        {option.value === value && <Text style={{ color: colors.accent, fontSize: 14 }}>✓</Text>}
      </Pressable>)}
    </ScrollView>
  </View>;
}

export function RuleBuilder({ rule, onChange, disabled, theme, compact = false, description, children }: Props) {
  const colors = theme.colors;
  const groups = initialConditions(rule);
  const [conditionDrafts, setConditionDrafts] = useState<ConditionDraft[]>([]);
  const viewport = useRef<View>(null);
  const measureMenu = useRef<(() => void) | null>(null);
  const [openSelect, setOpenSelect] = useState<OpenSelect | null>(null);
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);
  const openSelectId = openSelect?.id;
  const nextDraftId = useRef(0);
  const closeMenu = () => setOpenSelect(null);
  useLayoutEffect(() => {
    const root = viewport.current;
    if (!openSelect || !root) return;
    // Scrolling, switching fields or closing the editor can invalidate an in-flight measurement.
    let revision = 0;
    const measure = () => {
      const current = ++revision;
      root.measureInWindow((viewportX, viewportY, viewportWidth, viewportHeight) => {
        if (current !== revision) return;
        openSelect.anchor.measureInWindow((anchorX, anchorY, anchorWidth, anchorHeight) => {
          if (current !== revision) return;
          const gap = 4;
          const anchorTop = anchorY - viewportY;
          const anchorBottom = anchorTop + anchorHeight;
          const above = anchorTop - gap;
          const below = viewportHeight - anchorBottom - gap;
          const upward = below < openSelect.count * optionHeight + 2 && above > below;
          const maxHeight = upward ? above : below;
          const menuWidth = Math.min(viewportWidth, Math.max(anchorWidth, 200));
          if (anchorWidth <= 0 || anchorHeight <= 0 || menuWidth <= 0 || maxHeight <= 0 || anchorBottom <= 0 || anchorTop >= viewportHeight) {
            setOpenSelect(null);
            return;
          }
          setPlacement({
            left: Math.max(0, Math.min(anchorX - viewportX, viewportWidth - menuWidth)),
            width: menuWidth,
            maxHeight,
            ...(upward ? { bottom: viewportHeight - anchorTop + gap } : { top: anchorBottom + gap }),
          });
        });
      });
    };
    measureMenu.current = measure;
    measure();
    return () => {
      ++revision;
      measureMenu.current = null;
    };
  }, [openSelect]);
  useEffect(() => { if (disabled) setOpenSelect(null); }, [disabled]);
  let menu: ReactNode = null;
  function select<Value extends string>(id: string, label: string, value: Value, options: readonly InlineOption<Value>[], onChangeValue: (value: Value) => void, displayValue?: string) {
    const open = id === openSelectId;
    const selectedLabel = options.find(option => option.value === value)?.label ?? value;
    if (open && placement) menu = <SelectOptions key={id} options={options} value={value} placement={placement} disabled={disabled} theme={theme}
      onSelect={chosen => { onChangeValue(chosen); closeMenu(); }} />;
    return <SelectTrigger label={label} value={selectedLabel} displayValue={displayValue} disabled={disabled} theme={theme} open={open}
      onPress={anchor => { setPlacement(null); setOpenSelect(open ? null : { id, anchor, count: options.length }); }} />;
  }
  const setGroups = (conditions: RuleCondition[][]) => onChange({ conditions, providers: ["*"], trigger: { errorCodes: [], messageContains: [] } });
  const setCondition = (groupIndex: number, index: number, update: Partial<RuleCondition>) => setGroups(groups.map((group, g) => g === groupIndex ? group.map((condition, i) => i === index ? { ...condition, ...update } : condition) : group));
  const addConditionDraft = (kind: ConditionDraft["kind"], groupIndex: number) => {
    const draft: ConditionDraft = { id: nextDraftId.current++, kind, groupIndex, condition: { field: "error.message", op: "contains", value: "" } };
    setConditionDrafts(current => [...current, draft]);
  };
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
  const button = (label: string, onPress: () => void, blocked = false) => <Pressable accessibilityRole="button" disabled={disabled || blocked} onPress={() => { closeMenu(); onPress(); }} style={({ pressed }) => ({ minHeight: 36, justifyContent: "center", paddingHorizontal: 12, borderRadius: 6, borderWidth: 1, borderColor: colors.surface2, backgroundColor: pressed ? colors.surface2 : colors.surface0, opacity: disabled || blocked ? 0.4 : 1 })}><Text style={{ color: colors.foreground, fontSize: 12 }}>{label}</Text></Pressable>;
  const input = (label: string, value: string, onChangeText: (value: string) => void, multiline = false, onBlur?: () => void) => <TextInput accessibilityLabel={label} value={value} onFocus={closeMenu} onChangeText={onChangeText} onBlur={onBlur} editable={!disabled} autoCapitalize="none" autoCorrect={false} multiline={multiline} placeholder={label} placeholderTextColor={colors.foregroundMuted} textAlignVertical={multiline ? "top" : "center"} style={{ width: "100%", minWidth: 0, minHeight: multiline ? 104 : 40, padding: 10, borderRadius: 6, borderWidth: 1, borderColor: colors.surface2, backgroundColor: colors.surface0, color: colors.foreground }} />;
  const setActions = (actions: RecoveryAction[]) => onChange({ actions, ...(!rule.conditions ? { conditions: groups, providers: ["*"], trigger: { errorCodes: [], messageContains: [] } } : {}) });
  const updateAction = (index: number, action: RecoveryAction) => setActions(rule.actions.map((old, i) => i === index ? action : old));
  const hasPendingGroup = conditionDrafts.some(draft => draft.kind === "or" && draft.groupIndex === groups.length);
  const visibleGroups = hasPendingGroup ? [...groups, []] : groups;
  const updateMenuPosition = () => measureMenu.current?.();
  return <View ref={viewport} collapsable={false} onLayout={updateMenuPosition} style={{ flex: 1, minHeight: 0, position: "relative" }}>
    <ScrollView testID="rule-editor-scroll" style={{ flex: 1 }} contentContainerStyle={{ padding: 24, gap: 16 }}
      keyboardShouldPersistTaps="handled" scrollEventThrottle={16} onContentSizeChange={updateMenuPosition} onScroll={openSelect ? updateMenuPosition : undefined}>
      <View style={{ gap: 16 }} onStartShouldSetResponder={() => !!openSelectId} onResponderRelease={closeMenu}>
        <Text style={{ color: colors.foregroundMuted, lineHeight: 20 }}>{description}</Text>
        <View style={{ gap: 18 }}>
          <SettingsSwitch label="启用规则" value={rule.enabled} disabled={disabled} onValueChange={enabled => { closeMenu(); onChange({ enabled }); }} />
          <View style={{ minWidth: 0 }}>{input("规则 ID", rule.id, id => onChange({ id }))}</View>
          <View style={{ gap: 10 }}>
            <Text style={{ color: colors.foreground, fontWeight: "600" }}>当以下条件匹配时</Text>
            {!rule.conditions && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>已将旧规则显示为等价条件；修改后保存为新规则格式。</Text>}
            {visibleGroups.map((group, groupIndex) => {
              const pendingGroup = groupIndex === groups.length;
              const rows: Array<{ key: string; condition: RuleCondition; conditionIndex?: number; draft?: ConditionDraft }> = [
                ...group.map((condition, conditionIndex) => ({ key: "saved-" + groupIndex + "-" + conditionIndex, condition, conditionIndex })),
                ...conditionDrafts.filter(draft => draft.groupIndex === groupIndex).map(draft => ({ key: "draft-" + draft.id, condition: draft.condition, draft })),
              ];
              return <View key={groupIndex} style={{ gap: 10 }}>
                {(pendingGroup || groupIndex > 0) && <Text style={{ color: colors.accent, fontWeight: "600", fontSize: 12 }}>{pendingGroup ? "OR · 新条件组" : "OR · 或者"}</Text>}
                <View style={{ minWidth: 0, gap: 8, padding: compact ? 8 : 12, borderWidth: 1, borderColor: colors.surface2, borderRadius: 6 }}>
                  {rows.map((row, index) => {
                    const validation = conditionSchema.safeParse(row.condition);
                    const firstIssue = validation.success ? undefined : validation.error.issues[0];
                    const validationMessage = firstIssue ? firstIssue.code === "too_small" ? "请输入目标值，填写后才会加入条件表达式" : firstIssue.message : "";
                    const draft = row.draft;
                    const update = (patch: Partial<RuleCondition>) => draft
                      ? updateConditionDraft(draft.id, patch)
                      : setCondition(groupIndex, row.conditionIndex!, patch);
                    const field = select(row.key + "-field", "字段", row.condition.field, FIELD_OPTIONS, value => update({ field: value as RuleCondition["field"] }));
                    const operator = select(row.key + "-operator", "运算符", row.condition.op, OP_OPTIONS, value => update({ op: value as RuleCondition["op"] }), row.condition.op);
                    const deleteDisabled = disabled || (!draft && groups.length === 1 && group.length === 1);
                    return <View key={row.key} style={{ width: "100%", minWidth: 0, gap: 6 }}>
                      {index > 0 && <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>AND · 并且</Text>}
                      <View style={{ width: "100%", minWidth: 0, flexDirection: "row", flexWrap: "nowrap", alignItems: "center", gap: 6 }}>
                        <View style={{ flex: 1.15, minWidth: 0 }}>{field}</View>
                        <View style={{ flex: 1.3, minWidth: 0 }}>{operator}</View>
                        <View style={{ flex: 1.35, minWidth: 0 }}>{input("目标值", row.condition.value, value => update({ value }), false, draft ? () => commitConditionDraft(draft) : undefined)}</View>
                        <Pressable accessibilityRole="button" accessibilityLabel={draft?.kind === "or" ? "删除条件组" : "删除条件"} accessibilityState={{ disabled: deleteDisabled }} disabled={deleteDisabled} onPress={() => {
                          closeMenu();
                          if (draft) {
                            setConditionDrafts(current => current.filter(item => draft.kind === "or" ? item.groupIndex !== groupIndex : item.id !== draft.id));
                            return;
                          }
                          const next = groups.map((old, g) => g === groupIndex ? old.filter((_, i) => i !== row.conditionIndex) : old).filter(old => old.length);
                          setConditionDrafts([]);
                          setGroups(next);
                        }} style={({ pressed }) => ({ flexGrow: 0, flexShrink: 0, width: 30, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 6, backgroundColor: pressed ? colors.surface2 : colors.surface0, opacity: deleteDisabled ? 0.4 : 1 })}>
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
            {button("＋ OR 条件组", () => addConditionDraft("or", groups.length), groups.length >= 256 || hasPendingGroup)}
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>equal 区分大小写；contains 忽略大小写；wildcard 用 * 匹配任意文本；regex 使用 JavaScript 正则语法。</Text>
          </View>
          <View style={{ gap: 10 }}>
            <Text style={{ color: colors.foreground, fontWeight: "600" }}>然后按顺序执行</Text>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>每个动作确认完成后才执行下一步。command 当前支持 /compact；continue 的提示已预填，可按需修改。</Text>
            {rule.actions.map((action, index) => {
              const actionType = select("action-" + index + "-type", "操作类型", action.type === "compact" ? "command" : action.type, actionOptions, type =>
                updateAction(index, type === "command" ? { type, command: "compact" } : { type, prompt: type === "continue" ? DEFAULT_CONTINUATION_PROMPT : "" }));
              const command = select("action-" + index + "-command", "候选命令", "compact", commandOptions, chosen => updateAction(index, { type: "command", command: chosen }));
              return <View key={index} style={{ padding: 12, gap: 10, borderWidth: 1, borderColor: colors.surface2, borderRadius: 6 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{index + 1}</Text>
                  <View style={{ flex: 1, minWidth: 0 }}>{actionType}</View>
                  {button("上移", () => { const next = [...rule.actions]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; setActions(next); }, index === 0)}
                  {button("删除", () => setActions(rule.actions.filter((_, i) => i !== index)), rule.actions.length === 1)}
                </View>
                {action.type === "compact" || action.type === "command" ? command : input(action.type === "prompt" ? "Prompt 文本" : "Continue 提示", action.prompt, prompt => updateAction(index, { ...action, prompt }), true)}
              </View>;
            })}
            {button("＋ 添加动作", () => setActions([...rule.actions, { type: "continue", prompt: DEFAULT_CONTINUATION_PROMPT }]), rule.actions.length >= 8)}
          </View>
          <View style={{ gap: 6 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>Expression Preview · 表达式预览</Text>
            <Text selectable style={{ color: colors.foreground, backgroundColor: colors.surface0, padding: 12, borderRadius: 6, fontFamily: "monospace", fontSize: 12, lineHeight: 20 }}>{ruleExpression(rule)}</Text>
          </View>
        </View>
        {children}
      </View>
    </ScrollView>
    {menu}
  </View>;
}
