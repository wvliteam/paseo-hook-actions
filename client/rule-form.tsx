import { useI18n } from "./i18n";
import { useWorkspace, useWorkspaces, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { copyText, Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useCloseRuleMenu } from "./rule-select";
import { isHovered, primaryButtonFill, UiButton, withAlpha } from "./ui-primitives";

type Theme = PluginSurfaceProps["theme"];

type ScopeProps = { ids?: string[]; theme: Theme; change(ids?: string[]): void };
function WorkspaceName({ id }: { id: string }) {
  const { tx, locale, builtin } = useI18n();
  const name = useWorkspace(id, workspace => workspace.title || workspace.name);
  return <>{name || id}{name === null ? tx("（绑定已失效）") : ""}</>;
}
function WorkspaceScope({ ids, theme, change }: ScopeProps) {
  const { tx, locale, builtin } = useI18n();
  const [open, setOpen] = useState(false);
  const closeMenu = useCloseRuleMenu();
  const workspaces = useWorkspaces();
  const options = [...new Set([...workspaces.map(w => w.id), ...ids ?? []])];
  const colors = theme.colors;
  const summary = ids === undefined ? tx("所有工作区") : !ids.length ? tx("请选择工作区") :
    ids.length === 1 ? <WorkspaceName id={ids[0]} /> : tx("已选 {{p0}} 个工作区", { p0: ids.length });
  const row = (checked: boolean, name: ReactNode, onPress: () => void, key?: string) =>
    <Pressable key={key} accessibilityRole="checkbox" accessibilityState={{ checked }} aria-checked={checked} onPress={onPress}
      style={state => {
        const hovered = isHovered(state);
        return {
          minHeight: 42,
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          paddingHorizontal: 12,
          backgroundColor: state.pressed ? colors.surface2 : hovered ? colors.surface1 : colors.surface0,
        };
      }}>
      <View style={{ width: 18, height: 18, borderRadius: 5, borderWidth: 1.5, borderColor: checked ? colors.accent : colors.border,
        backgroundColor: checked ? colors.accent : colors.surface0, alignItems: "center", justifyContent: "center" }}>
        {checked && <Icon name="Check" size={13} color={colors.accentForeground} />}
      </View>
      <Text style={{ flex: 1, color: colors.foreground, fontSize: 13 }}>{name}</Text>
    </Pressable>;
  return <View style={{ gap: 6 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={tx("工作区范围")} accessibilityState={{ expanded: open }} aria-expanded={open}
      onPress={() => { closeMenu(); setOpen(!open); }}
      style={state => {
        const hovered = isHovered(state);
        return {
          minHeight: 44,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 6,
          borderWidth: 1,
          borderRadius: 8,
          borderColor: open ? colors.accent : hovered ? withAlpha(colors.foregroundMuted, 0.45) : colors.border,
          backgroundColor: state.pressed ? colors.surface2 : colors.surface0,
        };
      }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontWeight: "500" }}>{tx("工作区范围")}</Text>
        <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 13 }}>{summary}</Text>
      </View>
      <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={colors.foregroundMuted} />
    </Pressable>
    {open && <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: 220, borderWidth: 1, borderColor: colors.border, borderRadius: 8, backgroundColor: colors.surface0 }}>
      {row(ids === undefined, tx("所有工作区"), () => change(undefined))}
      {options.map(id => row(ids?.includes(id) ?? false, <WorkspaceName id={id} />,
        () => change(ids?.includes(id) ? ids.filter(other => other !== id) : [...ids ?? [], id]), id))}
    </ScrollView>}
  </View>;
}

export function RuleInput({ label, value, onChange, theme, disabled = false, multiline = false, placeholder = label, invalid = false, monospace = false, maxLength }: {
  label: string; value: string; onChange(value: string): void; theme: Theme; disabled?: boolean; multiline?: boolean; placeholder?: string; invalid?: boolean; monospace?: boolean; maxLength?: number;
}) {
  const closeMenu = useCloseRuleMenu();
  const colors = theme.colors;
  return <TextInput accessibilityLabel={label} value={value} onFocus={() => closeMenu()} onChangeText={onChange} editable={!disabled}
    autoCapitalize="none" autoCorrect={false} maxLength={maxLength} multiline={multiline} placeholder={placeholder} placeholderTextColor={colors.foregroundMuted}
    {...(Platform.OS === "web" && invalid ? { "aria-invalid": true } : {})}
    textAlignVertical={multiline ? "top" : "center"} style={{ width: "100%", minWidth: 0, minHeight: multiline ? (monospace ? 88 : 104) : 42,
      paddingHorizontal: 12, paddingVertical: monospace ? 10 : 9, borderRadius: 8, borderWidth: 1, borderColor: invalid ? colors.statusDanger : colors.border,
      backgroundColor: colors.surface0, color: colors.foreground, fontFamily: monospace ? "monospace" : undefined, fontSize: monospace ? 12 : 13, lineHeight: monospace ? 18 : 19 }} />;
}

export function RuleButton(props: { label: string; onPress(): void; theme: Theme; disabled?: boolean }) {
  return <UiButton {...props} minHeight={38} />;
}

export function RuleStringListInput({ label, values, onChange, theme, disabled = false }: {
  label: string; values: string[]; onChange(values: string[]): void; theme: Theme; disabled?: boolean;
}) {
  const { tx, locale, builtin } = useI18n();
  const rows = values.length ? values : [""];
  return <View style={{ gap: 6 }}>
    {rows.map((value, index) => <View key={index} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <RuleInput label={`${label} ${index + 1}`} value={value} theme={theme} disabled={disabled} invalid={!value.trim()}
          onChange={next => onChange(rows.map((old, row) => row === index ? next : old))} />
      </View>
      <RuleButton label={tx("移除值 {{p0}}", { p0: index + 1 })} disabled={disabled || rows.length === 1} theme={theme}
        onPress={() => onChange(rows.filter((_, row) => row !== index))} />
    </View>)}
    <View style={{ flexDirection: "row" }}>
      <RuleButton label={tx("添加候选值")} disabled={disabled || rows.length >= 64} theme={theme} onPress={() => onChange([...rows, ""])} />
    </View>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("每项填写一个完整文本值；任意一项相等即可匹配，区分大小写。")}</Text>
  </View>;
}

export function RuleCard({ theme, children }: { theme: Theme; children: ReactNode }) {
  return <View style={{ padding: 14, gap: 12, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 10, backgroundColor: theme.colors.surface1 }}>{children}</View>;
}

type ConditionControls = { field: ReactNode; operator: ReactNode; target?: ReactNode; validationMessage?: string };

export function ConditionGroups<T>({ groups, theme, compact, disabled = false, allowEmpty = false, maxGroups,
  onAddGroup, onAddCondition, onDelete, controls }: {
  groups: T[][]; theme: Theme; compact: boolean; disabled?: boolean; allowEmpty?: boolean; maxGroups: number;
  onAddGroup(): void; onAddCondition(group: number): void; onDelete(group: number, index: number): void;
  controls(condition: T, group: number, index: number): ConditionControls;
}) {
  const { tx, locale, builtin } = useI18n();
  const colors = theme.colors;
  const closeMenu = useCloseRuleMenu();
  return <>
    {groups.map((group, groupIndex) => <View key={groupIndex} style={{ gap: 8 }}>
      {groupIndex > 0 && <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
        <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, borderWidth: 1, borderColor: withAlpha(colors.accent, 0.3), backgroundColor: withAlpha(colors.accent, 0.08) }}>
          <Text style={{ color: colors.accent, fontWeight: "600", fontSize: 11 }}>{tx("或者")}</Text>
        </View>
        <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
      </View>}
      <RuleCard theme={theme}>
        {group.map((condition, conditionIndex) => {
          const { field, operator, target, validationMessage } = controls(condition, groupIndex, conditionIndex);
          const deleteDisabled = disabled || (!allowEmpty && groups.length === 1 && group.length === 1);
          const deleteButton = <Pressable accessibilityRole="button" accessibilityLabel={tx("删除条件")} accessibilityState={{ disabled: deleteDisabled }} disabled={deleteDisabled}
            onPress={() => {
              closeMenu();
              onDelete(groupIndex, conditionIndex);
            }}
            style={state => {
              const hovered = isHovered(state);
              return {
                flexGrow: 0,
                flexShrink: 0,
                width: 42,
                height: 42,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 8,
                borderWidth: 1,
                borderColor: hovered && !deleteDisabled ? withAlpha(colors.statusDanger, 0.45) : colors.border,
                backgroundColor: state.pressed ? colors.surface2 : hovered && !deleteDisabled ? withAlpha(colors.statusDanger, 0.08) : colors.surface0,
                opacity: deleteDisabled ? 0.4 : 1,
              };
            }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 18, lineHeight: 20 }}>×</Text>
          </Pressable>;
          return <View key={conditionIndex} style={{ width: "100%", minWidth: 0, gap: 6 }}>
            {conditionIndex > 0 && <View style={{ alignSelf: "flex-start", paddingHorizontal: 7, paddingVertical: 2, borderRadius: 5, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 10.5, fontWeight: "600" }}>{tx("并且")}</Text>
            </View>}
            {compact ? <View style={{ gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}>{field}</View>
                <View style={{ flex: 1, minWidth: 0 }}>{operator}</View>
                {deleteButton}
              </View>
              {target && <View style={{ width: "100%", minWidth: 0 }}>{target}</View>}
            </View> : <View style={{ width: "100%", minWidth: 0, flexDirection: "row", flexWrap: "nowrap", alignItems: "center", gap: 8 }}>
              <View style={{ flex: 1.1, minWidth: 0 }}>{field}</View>
              <View style={{ flex: 1.15, minWidth: 0 }}>{operator}</View>
              {target && <View style={{ flex: 1.5, minWidth: 0 }}>{target}</View>}
              {deleteButton}
            </View>}
            {!!validationMessage && <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>{validationMessage}</Text>}
          </View>;
        })}
        <View style={{ flexDirection: "row" }}>
          <RuleButton theme={theme} label={tx("添加条件")} onPress={() => onAddCondition(groupIndex)} disabled={disabled || group.length >= 16} />
        </View>
      </RuleCard>
    </View>)}
    <View style={{ flexDirection: "row" }}>
      <RuleButton theme={theme} label={groups.length ? tx("添加另一组") : tx("添加匹配条件")} onPress={onAddGroup} disabled={disabled || groups.length >= maxGroups} />
    </View>
  </>;
}

export function RuleForm({ id, idError, displayName, description, onDetails, enabled, workspaceIds, theme, disabled = false, onId, onEnabled, onScope,
  providerScope, conditions, actionTitle, actions, expression, scopeRequired = false }: {
  id: string; idError?: string; enabled: boolean; workspaceIds?: string[]; theme: Theme; disabled?: boolean;
  displayName?: string; description?: string;
  onDetails(value: { displayName?: string; description?: string }): void;
  onId(id: string): void; onEnabled(enabled: boolean): void; onScope(ids?: string[]): void;
  providerScope?: ReactNode; conditions: ReactNode; actionTitle: string; actions: ReactNode; expression: string;
  scopeRequired?: boolean;
}) {
  const { tx, builtin } = useI18n();
  const toast = useToast();
  const colors = theme.colors;
  const [showExpression, setShowExpression] = useState(false);
  const closeMenu = useCloseRuleMenu();
  const heading = (label: string) => <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>{label}</Text>;
  const copyExpression = async () => {
    try {
      await copyText(expression);
      toast.show(tx("表达式已复制"), { variant: "success" });
    } catch {
      toast.show(tx("可选择表达式文字进行复制"));
    }
  };
  return <View style={{ gap: 16 }}>
    <Pressable accessibilityRole="checkbox" accessibilityLabel={tx("启用规则")} accessibilityState={{ checked: enabled, disabled }} aria-checked={enabled} disabled={disabled}
      onPress={() => { closeMenu(); onEnabled(!enabled); }}
      style={state => {
        const hovered = isHovered(state);
        return {
          minHeight: 46,
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderRadius: 9,
          borderWidth: 1,
          borderColor: enabled ? withAlpha(colors.accent, 0.35) : colors.border,
          backgroundColor: state.pressed ? colors.surface2 : hovered ? colors.surface1 : enabled ? withAlpha(colors.accent, 0.05) : colors.surface0,
          opacity: disabled ? 0.5 : 1,
        };
      }}>
      <View style={{ width: 20, height: 20, borderRadius: 5, borderWidth: 1.5, borderColor: enabled ? colors.accent : colors.foregroundMuted, backgroundColor: enabled ? colors.accent : "transparent", alignItems: "center", justifyContent: "center" }}>
        {enabled && <Icon name="Check" size={13} color={colors.accentForeground} />}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>{tx("启用规则")}</Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{tx("确认并点击“保存规则”后生效")}</Text>
      </View>
    </Pressable>

    <View style={{ minWidth: 0, gap: 6 }}>
      <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>{tx("规则标识")}</Text>
      <RuleInput label={tx("规则标识")} value={id} onChange={onId} placeholder={tx("例如 codex-turn-limit")} invalid={Boolean(idError)} disabled={disabled} theme={theme} />
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{tx("以字母或数字开头，支持字母、数字及 . _ -")}</Text>
      {!!idError && <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>{builtin(idError || "")}</Text>}
    </View>
    <View style={{ gap: 6 }}>
      <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>{tx("规则名称与备注")}</Text>
      <RuleInput theme={theme} label={tx("规则名称")} placeholder={tx("可选名称，最多 80 字")} value={displayName ?? ""} maxLength={80}
        disabled={disabled} onChange={value => onDetails({ displayName: value || undefined })} />
      <RuleInput theme={theme} label={tx("规则备注")} placeholder={tx("说明规则用途，最多 500 字")} value={description ?? ""} maxLength={500}
        multiline disabled={disabled} onChange={value => onDetails({ description: value || undefined })} />
    </View>
    {providerScope}
    <View style={{ gap: 10 }}>
      {heading(tx("匹配条件"))}
      {conditions}
    </View>
    <WorkspaceScope theme={theme} ids={workspaceIds} change={onScope} />
    {scopeRequired && <Text accessibilityRole={!workspaceIds?.length ? "alert" : undefined} style={{ color: !workspaceIds?.length ? colors.statusDanger : colors.foregroundMuted, fontSize: 12 }}>{tx("此规则必须指定至少一个工作区。")}</Text>}
    <View style={{ gap: 10 }}>
      {heading(actionTitle)}
      {actions}
    </View>
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <RuleButton label={showExpression ? tx("收起规则表达式") : tx("高级：规则表达式")} theme={theme} onPress={() => setShowExpression(value => !value)} />
        {showExpression && <RuleButton label={tx("复制表达式")} theme={theme} onPress={() => void copyExpression()} />}
      </View>
      {showExpression && <Text selectable style={{ color: colors.foreground, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border, padding: 12, borderRadius: 9, fontFamily: "monospace", fontSize: 12, lineHeight: 20 }}>{expression}</Text>}
    </View>
  </View>;
}

export function RuleFooter({ label, error, disabled, cancelDisabled = false, onCancel, onConfirm, theme, tone = "accent" }: {
  label: string; error: string; disabled: boolean; cancelDisabled?: boolean; onCancel(): void; onConfirm(): void; theme: PluginSurfaceProps["theme"]; tone?: "accent" | "danger";
}) {
  const { tx } = useI18n();
  const colors = theme.colors;
  const fill = tone === "danger" ? colors.statusDanger : primaryButtonFill(theme);
  return <>
    {!!error && <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 18 }}>{error}</Text>}
    <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, paddingTop: 14, borderTopWidth: 1, borderColor: colors.border }}>
      <Pressable accessibilityRole="button" disabled={cancelDisabled} onPress={onCancel}
        style={state => {
          const hovered = isHovered(state);
          return {
            minHeight: 38,
            justifyContent: "center",
            paddingHorizontal: 14,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: colors.border,
            opacity: cancelDisabled ? 0.5 : 1,
            backgroundColor: state.pressed ? colors.surface2 : hovered ? colors.surface1 : colors.surface0,
          };
        }}>
        <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500" }}>{tx("取消")}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" disabled={disabled} onPress={onConfirm}
        style={state => {
          const hovered = isHovered(state);
          return {
            minHeight: 38,
            justifyContent: "center",
            paddingHorizontal: 16,
            borderRadius: 8,
            backgroundColor: fill,
            opacity: disabled ? 0.45 : state.pressed ? 0.85 : hovered ? 0.92 : 1,
          };
        }}>
        <Text style={{ color: colors.accentForeground, fontSize: 13, fontWeight: "600" }}>{label}</Text>
      </Pressable>
    </View>
  </>;
}
