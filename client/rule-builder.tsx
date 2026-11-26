import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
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
type InlineOption<Value extends string> = { value: Value; label: string };
type OpenSelect = { id: string; anchor: View; count: number };
type MenuPlacement = { left: number; width: number; maxHeight: number; top?: number; bottom?: number };

function SelectTrigger({ label, value, displayValue = value, disabled, open, onPress, theme }: {
  label: string; value: string; displayValue?: string; disabled: boolean; open: boolean; onPress(anchor: View): void; theme: Props["theme"];
}) {
  const anchor = useRef<View>(null);
  const colors = theme.colors;
  return <Pressable ref={anchor} collapsable={false} testID="rule-select-trigger" accessibilityRole="button" accessibilityLabel={label + ": " + value} accessibilityState={{ disabled, expanded: open }} aria-expanded={open} disabled={disabled}
    onPress={() => { if (anchor.current) onPress(anchor.current); }}
    style={({ pressed }) => ({ width: "100%", minWidth: 0, minHeight: 44, justifyContent: "center", gap: 2, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, borderWidth: 1, borderColor: open ? colors.accent : colors.border, backgroundColor: pressed ? colors.surface2 : colors.surface0, opacity: disabled ? 0.45 : 1 })}>
    <View style={{ minWidth: 0, gap: 2 }}>
      <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 14 }}>{label}</Text>
      <View style={{ minWidth: 0, flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: 13, lineHeight: 18 }}>{displayValue}</Text>
        <View style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }}>
          <Icon name="ChevronDown" size={14} color={colors.foregroundMuted} />
        </View>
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
    borderWidth: 1, borderColor: colors.border, borderRadius: 8, overflow: "hidden", backgroundColor: colors.surface0,
    boxShadow: "0 1px 3px rgba(0, 0, 0, 0.12), 0 4px 12px rgba(0, 0, 0, 0.14)",
  }}>
    <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled bounces={false}>
      {options.map(option => <Pressable key={option.value} accessibilityRole="button" accessibilityLabel={option.label} accessibilityState={{ selected: option.value === value }} disabled={disabled}
        onPress={() => onSelect(option.value)} style={({ pressed }) => ({ minHeight: optionHeight, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 12, backgroundColor: pressed || option.value === value ? colors.surface1 : colors.surface0 })}>
        <Text numberOfLines={2} style={{ flex: 1, color: colors.foreground, fontSize: 13, lineHeight: 18 }}>{option.label}</Text>
        {option.value === value && <Text style={{ color: colors.accent, fontSize: 14 }}>✓</Text>}
      </Pressable>)}
    </ScrollView>
  </View>;
}

export function RuleBuilder({ rule, onChange, disabled, theme, compact = false, description, children }: Props) {
  const colors = theme.colors;
  const groups = initialConditions(rule);
  const viewport = useRef<View>(null);
  const measureMenu = useRef<(() => void) | null>(null);
  const [openSelect, setOpenSelect] = useState<OpenSelect | null>(null);
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);
  const actionKeyMap = useRef(new WeakMap<RecoveryAction, number>());
  const nextActionKey = useRef(1);
  const getActionKey = (action: RecoveryAction) => {
    let key = actionKeyMap.current.get(action);
    if (key === undefined) {
      key = nextActionKey.current++;
      actionKeyMap.current.set(action, key);
    }
    return key;
  };
  const openSelectId = openSelect?.id;
  const closeMenu = () => setOpenSelect(null);

  useLayoutEffect(() => {
    const root = viewport.current;
    if (!openSelect || !root) return;
    // Scrolling, switching fields or closing the editor can invalidate an in-flight measurement.
    let revision = 0;
    const measure = () => {
      const current = ++revision;
      root.measureInWindow((x, y, width, height) => {
        if (current !== revision) return;
        openSelect.anchor.measureInWindow((ax, ay, aw, ah) => {
          if (current !== revision) return;
          const gap = 4;
          const anchorTop = ay - y;
          const anchorBottom = anchorTop + ah;
          const above = anchorTop - gap;
          const below = height - anchorBottom - gap;
          const upward = below < openSelect.count * optionHeight + 2 && above > below;
          const maxHeight = upward ? above : below;
          const menuWidth = Math.min(width, Math.max(aw, 200));
          if (aw <= 0 || ah <= 0 || menuWidth <= 0 || maxHeight <= 0 || anchorBottom <= 0 || anchorTop >= height) {
            setOpenSelect(null);
            return;
          }
          setPlacement({
            left: Math.max(0, Math.min(ax - x, width - menuWidth)), width: menuWidth, maxHeight,
            ...(upward ? { bottom: height - anchorTop + gap } : { top: anchorBottom + gap }),
          });
        });
      });
    };
    measureMenu.current = measure;
    measure();
    return () => { ++revision; measureMenu.current = null; };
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
  const setCondition = (groupIndex: number, index: number, update: Partial<RuleCondition>) =>
    setGroups(groups.map((group, g) => g === groupIndex ? group.map((condition, i) => i === index ? { ...condition, ...update } : condition) : group));
  const addAndCondition = (groupIndex: number) =>
    setGroups(groups.map((group, g) => g === groupIndex ? [...group, { field: "error.message", op: "contains", value: "" }] : group));
  const addOrGroup = () =>
    setGroups([...groups, [{ field: "error.message", op: "contains", value: "" }]]);

  const button = (label: string, onPress: () => void, blocked = false) => <Pressable accessibilityRole="button" disabled={disabled || blocked} onPress={() => { closeMenu(); onPress(); }} style={({ pressed }) => ({ minHeight: 36, justifyContent: "center", paddingHorizontal: 12, borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: pressed ? colors.surface2 : colors.surface0, opacity: disabled || blocked ? 0.4 : 1 })}><Text style={{ color: colors.foreground, fontSize: 12 }}>{label}</Text></Pressable>;
  const input = (label: string, value: string, onChangeText: (value: string) => void, multiline = false, placeholder = label) => <TextInput accessibilityLabel={label} value={value} onFocus={closeMenu} onChangeText={onChangeText} editable={!disabled} autoCapitalize="none" autoCorrect={false} multiline={multiline} placeholder={placeholder} placeholderTextColor={colors.foregroundMuted} textAlignVertical={multiline ? "top" : "center"} style={{ width: "100%", minWidth: 0, minHeight: multiline ? 104 : 44, paddingHorizontal: 10, paddingVertical: 10, borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0, color: colors.foreground, fontSize: 13 }} />;

  const setActions = (actions: RecoveryAction[]) => onChange({ actions, ...(!rule.conditions ? { conditions: groups, providers: ["*"], trigger: { errorCodes: [], messageContains: [] } } : {}) });
  const updateAction = (index: number, action: RecoveryAction) => {
    const oldAction = rule.actions[index];
    if (oldAction) {
      const stableKey = getActionKey(oldAction);
      actionKeyMap.current.set(action, stableKey);
    }
    setActions(rule.actions.map((old, i) => i === index ? action : old));
  };
  const moveAction = (from: number, to: number) => {
    if (to < 0 || to >= rule.actions.length) return;
    const next = [...rule.actions];
    [next[from], next[to]] = [next[to], next[from]];
    setActions(next);
  };
  const updateMenuPosition = () => measureMenu.current?.();

  return <View ref={viewport} collapsable={false} onLayout={updateMenuPosition} style={{ flex: 1, minHeight: 0, position: "relative" }}>
    <ScrollView testID="rule-editor-scroll" style={{ flex: 1 }} contentContainerStyle={{ padding: compact ? 16 : 24, gap: 16 }}
      keyboardShouldPersistTaps="handled" scrollEventThrottle={16} onContentSizeChange={updateMenuPosition} onScroll={openSelect ? updateMenuPosition : undefined}>
      <View style={{ gap: 16 }} onStartShouldSetResponder={() => !!openSelectId} onResponderRelease={closeMenu}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>{description}</Text>
        <View style={{ gap: 16 }}>
          <Pressable accessibilityRole="checkbox" accessibilityLabel="启用规则" accessibilityState={{ checked: rule.enabled, disabled }} aria-checked={rule.enabled} disabled={disabled}
            onPress={() => { closeMenu(); onChange({ enabled: !rule.enabled }); }}
            style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: pressed ? colors.surface1 : colors.surface0, opacity: disabled ? 0.5 : 1 })}>
            <View style={{ width: 20, height: 20, borderRadius: 4, borderWidth: 1.5, borderColor: rule.enabled ? colors.accent : colors.foregroundMuted, backgroundColor: rule.enabled ? colors.accent : "transparent", alignItems: "center", justifyContent: "center" }}>
              {rule.enabled && <Icon name="Check" size={14} color={colors.accentForeground} />}
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500" }}>启用规则</Text>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>确认并点击“保存规则”后生效</Text>
            </View>
          </Pressable>

          <View style={{ minWidth: 0, gap: 6 }}>
            <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>规则 ID</Text>
            {input("规则 ID", rule.id, id => onChange({ id }), false, "例如 codex-turn-limit")}
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>以字母或数字开头，支持字母、数字及 . _ -</Text>
          </View>

          <View style={{ gap: 12 }}>
            <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>当以下条件匹配时</Text>
            {!rule.conditions && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>已将旧规则显示为等价条件；修改后保存为新规则格式。</Text>}
            {groups.map((group, groupIndex) => <View key={groupIndex} style={{ gap: 8 }}>
              {groupIndex > 0 && <Text style={{ color: colors.accent, fontWeight: "600", fontSize: 12 }}>OR · 或者</Text>}
              <View style={{ minWidth: 0, gap: 10, padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 10, backgroundColor: colors.surface1 }}>
                {group.map((condition, conditionIndex) => {
                  const rowKey = "cond-" + groupIndex + "-" + conditionIndex;
                  const validation = conditionSchema.safeParse(condition);
                  const firstIssue = validation.success ? undefined : validation.error.issues[0];
                  const validationMessage = firstIssue ? firstIssue.code === "too_small" ? "请输入目标值" : firstIssue.message : "";
                  const field = select(rowKey + "-field", "字段", condition.field, FIELD_OPTIONS, value => setCondition(groupIndex, conditionIndex, { field: value as RuleCondition["field"] }));
                  const operator = select(rowKey + "-operator", "运算符", condition.op, OP_OPTIONS, value => setCondition(groupIndex, conditionIndex, { op: value as RuleCondition["op"] }), condition.op);
                  const targetInput = input("目标值", condition.value, value => setCondition(groupIndex, conditionIndex, { value }));
                  const deleteDisabled = disabled || (groups.length === 1 && group.length === 1);
                  const deleteButton = <Pressable accessibilityRole="button" accessibilityLabel="删除条件" accessibilityState={{ disabled: deleteDisabled }} disabled={deleteDisabled}
                    onPress={() => {
                      closeMenu();
                      const next = groups.map((old, g) => g === groupIndex ? old.filter((_, i) => i !== conditionIndex) : old).filter(old => old.length);
                      if (next.length) setGroups(next);
                    }}
                    style={({ pressed }) => ({ flexGrow: 0, flexShrink: 0, width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: pressed ? colors.surface2 : colors.surface0, opacity: deleteDisabled ? 0.4 : 1 })}>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 18, lineHeight: 20 }}>×</Text>
                  </Pressable>;

                  return <View key={rowKey} style={{ width: "100%", minWidth: 0, gap: 6 }}>
                    {conditionIndex > 0 && <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>AND · 并且</Text>}
                    {compact ? <View style={{ gap: 8 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <View style={{ flex: 1, minWidth: 0 }}>{field}</View>
                        <View style={{ flex: 1, minWidth: 0 }}>{operator}</View>
                        {deleteButton}
                      </View>
                      <View style={{ width: "100%", minWidth: 0 }}>{targetInput}</View>
                    </View> : <View style={{ width: "100%", minWidth: 0, flexDirection: "row", flexWrap: "nowrap", alignItems: "center", gap: 8 }}>
                      <View style={{ flex: 1.1, minWidth: 0 }}>{field}</View>
                      <View style={{ flex: 1.15, minWidth: 0 }}>{operator}</View>
                      <View style={{ flex: 1.5, minWidth: 0 }}>{targetInput}</View>
                      {deleteButton}
                    </View>}
                    {!!validationMessage && <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>{validationMessage}</Text>}
                  </View>;
                })}
                <View style={{ flexDirection: "row", gap: 8 }}>
                  {button("＋ AND", () => addAndCondition(groupIndex), group.length >= 16)}
                </View>
              </View>
            </View>)}
            <View style={{ flexDirection: "row" }}>
              {button("＋ OR 条件组", addOrGroup, groups.length >= 256)}
            </View>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>equal 区分大小写；contains 忽略大小写；wildcard 用 * 匹配；regex 使用 JS 正则。</Text>
          </View>

          <View style={{ gap: 12 }}>
            <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>然后按顺序执行</Text>
            {rule.actions.map((action, index) => {
              const actionKey = getActionKey(action);
              const actionType = select("action-" + actionKey + "-type", "操作类型", action.type === "compact" ? "command" : action.type, actionOptions, type =>
                updateAction(index, type === "command" ? { type, command: "compact" } : { type, prompt: type === "continue" ? DEFAULT_CONTINUATION_PROMPT : "" }));
              return <View key={actionKey} style={{ padding: 12, gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 10, backgroundColor: colors.surface1 }}>
                <View style={{ flexDirection: "row", flexWrap: compact ? "wrap" : "nowrap", alignItems: "center", gap: 8 }}>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "600", minWidth: 16 }}>{index + 1}</Text>
                  <View style={{ flex: 1, minWidth: 160 }}>{actionType}</View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    {button("上移", () => moveAction(index, index - 1), index === 0)}
                    {button("下移", () => moveAction(index, index + 1), index === rule.actions.length - 1)}
                    {button("删除", () => setActions(rule.actions.filter((_, i) => i !== index)), rule.actions.length === 1)}
                  </View>
                </View>
                {action.type === "compact" || action.type === "command"
                  ? <View accessibilityLabel="候选命令: /compact · 压缩上下文" style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0, gap: 2 }}>
                      <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>执行命令（当前仅支持此命令）</Text>
                      <Text style={{ color: colors.foreground, fontSize: 13, fontFamily: "monospace" }}>/compact · 压缩上下文</Text>
                    </View>
                  : input(action.type === "prompt" ? "Prompt 文本" : "Continue 提示", action.prompt, prompt => updateAction(index, { ...action, prompt }), true)}
              </View>;
            })}
            <View style={{ flexDirection: "row" }}>
              {button("＋ 添加动作", () => setActions([...rule.actions, { type: "continue", prompt: DEFAULT_CONTINUATION_PROMPT }]), rule.actions.length >= 8)}
            </View>
          </View>

          <View style={{ gap: 6 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>表达式预览</Text>
            <Text selectable style={{ color: colors.foreground, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border, padding: 12, borderRadius: 8, fontFamily: "monospace", fontSize: 12, lineHeight: 20 }}>{ruleExpression(rule)}</Text>
          </View>
        </View>
        {children}
      </View>
    </ScrollView>
    {menu}
  </View>;
}
