import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useI18n } from "./i18n";
import { actionLabels } from "./select-copy";
import { actionSizeForLayout, checkboxWebProps, UI_RADIUS, UiButton, withAlpha } from "./ui-primitives";
import type { BatchOperation, Facets, ruleFacets } from "./rule-management";

type Theme = PluginSurfaceProps["theme"];
export type ManagementProps = {
  facets: Facets;
  facetIndex: Map<string, ReturnType<typeof ruleFacets>>;
  onFacets(next: Facets): void;
  onBatch(ids: Set<string>, op: BatchOperation | "export"): void;
};

export function RuleTools({ theme, timingFilter, facets, facetIndex, onFacets, onBatch, editing, disabled, visible, selected, select, compact = false }: ManagementProps & {
  timingFilter: ReactNode;
  theme: Theme; editing: boolean; disabled: boolean; visible: string[]; selected: Set<string>; select(ids: Set<string>): void;
  compact?: boolean;
}) {
  const { tx } = useI18n();
  const actionSize = actionSizeForLayout(compact);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<Set<string> | null>(null);
  const colors = theme.colors;
  const count = Object.values(facets).filter(Boolean).length;
  const row = { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 } as const;
  const perform = (op: BatchOperation | "export") => {
    if (!selected.size || disabled) return;
    onBatch(selected, op);
    if (op !== "export") select(new Set());
    setConfirm(null);
  };
  return <View style={{ gap: 8 }}>
    <View style={row}>
      {timingFilter}
      <UiButton theme={theme} minHeight={actionSize} label={tx(open ? "收起筛选" : "更多筛选") + (count ? " · " + count : "")}
        selected={open} onPress={() => setOpen(!open)} />
      {editing && visible.length > 0 && <>
        <UiButton theme={theme} minHeight={actionSize} label={tx(selected.size === visible.length ? "取消全选" : "全选当前结果")} disabled={disabled}
          onPress={() => select(new Set(selected.size === visible.length ? [] : visible))} />
        {selected.size > 0 && <>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{tx("已选 {{p0}} 条", { p0: selected.size })}</Text>
          <UiButton theme={theme} minHeight={actionSize} label={tx("批量启用")} disabled={disabled} onPress={() => perform("enable")} />
          <UiButton theme={theme} minHeight={actionSize} label={tx("批量停用")} disabled={disabled} onPress={() => perform("disable")} />
          <UiButton theme={theme} minHeight={actionSize} label={tx("导出所选")} disabled={disabled} onPress={() => perform("export")} />
          <UiButton theme={theme} minHeight={actionSize} label={tx("批量删除")} disabled={disabled} onPress={() => setConfirm(selected)} />
        </>}
      </>}
    </View>
    {editing && selected.size > 0 && confirm === selected && <View style={row}>
      <Text style={{ color: colors.statusDanger, fontSize: 13 }}>{tx("从草稿删除所选的 {{p0}} 条规则？", { p0: selected.size })}</Text>
      <UiButton theme={theme} minHeight={actionSize} label={tx("取消")} onPress={() => setConfirm(null)} />
      <UiButton theme={theme} minHeight={actionSize} label={tx("确认批量删除")} disabled={disabled} onPress={() => perform("delete")} />
    </View>}
    {open && <View style={{ gap: 8, padding: 10, borderRadius: 8, backgroundColor: colors.surface1 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{tx("按规则明确指定的引擎、工作区和动作筛选。再次选择可取消。")}</Text>
      {(["provider", "workspace", "action"] as const).map(key => {
        const values = new Set([...facetIndex.values()].flatMap(item => item[key]));
        if (facets[key]) values.add(facets[key]);
        return <View key={key} style={row}>
          <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
            {tx({ provider: "会话引擎", workspace: "工作区", action: "执行动作" }[key])}
          </Text>
          {!values.size && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{tx("未指定")}</Text>}
          {[...values].sort().map(value => {
            const active = facets[key] === value;
            const label = key === "action" ? tx(actionLabels[value]) ?? value : value;
            return <Pressable key={value} {...checkboxWebProps(disabled, () => onFacets({ ...facets, [key]: active ? "" : value }))}
              accessibilityRole="checkbox" accessibilityLabel={label}
              accessibilityState={{ checked: active }} aria-checked={active} disabled={disabled}
              onPress={() => onFacets({ ...facets, [key]: active ? "" : value })}
              style={{
                minWidth: actionSize,
                minHeight: actionSize,
                maxWidth: "100%",
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 4,
                paddingHorizontal: 10,
                borderRadius: UI_RADIUS.sm,
                borderWidth: 1,
                borderColor: active ? colors.accent : colors.border,
                backgroundColor: active ? withAlpha(colors.accent, 0.10) : colors.surface0,
              }}>
              {active && <Icon name="Check" size={13} color={colors.foreground} />}
              <Text numberOfLines={1} style={{ flexShrink: 1, color: colors.foreground, fontSize: 12 }}>{label}</Text>
            </Pressable>;
          })}
        </View>;
      })}
    </View>}
  </View>;
}

export function RuleSelector({ theme, id, checked, toggle, disabled, compact = false }: {
  theme: Theme; id: string; checked: boolean; toggle(): void; disabled: boolean; compact?: boolean;
}) {
  const { tx } = useI18n();
  const size = actionSizeForLayout(compact);
  return <Pressable {...checkboxWebProps(disabled, toggle)} accessibilityRole="checkbox" accessibilityLabel={tx("选择规则 {{p0}}", { p0: id })}
    accessibilityState={{ checked, disabled }} aria-checked={checked} hitSlop={4} onPress={toggle} disabled={disabled}
    style={{ width: size, height: size, justifyContent: "center", alignItems: "center" }}>
    <View style={{ width: 18, height: 18, borderRadius: UI_RADIUS.xs, borderWidth: 1, justifyContent: "center", alignItems: "center",
      borderColor: checked ? theme.colors.accent : theme.colors.foregroundMuted,
      backgroundColor: checked ? theme.colors.accent : theme.colors.surface0 }}>
      {checked && <Icon name="Check" size={13} color={theme.colors.accentForeground} />}
    </View>
  </Pressable>;
}
