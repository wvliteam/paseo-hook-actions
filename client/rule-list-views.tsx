import { useI18n } from "./i18n";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { eventNames, type HookEvent } from "../shared/event-catalog";
import { accentTextColor, calibrateReadableColor, Checkbox, isHovered, SegmentedControl, StatusPill, withAlpha } from "./ui-primitives";

const ruleStatusOptions = [
  { value: "all", label: "全部状态" },
  { value: "enabled", label: "仅启用" },
  { value: "disabled", label: "仅停用" },
] as const;

function ruleStateLabel(state: typeof ruleStatusOptions[number]["value"], { locale, tx }: ReturnType<typeof useI18n>) {
  if (state === "all") return tx("全部");
  // The English catalog distinguishes state labels from the Enable/Disable actions.
  if (state === "enabled") return tx(locale === "en" ? "已启用" : "启用");
  return tx(locale === "en" ? "已停用" : "停用");
}

export function RuleStatusFilter({ value, disabled, theme, counts, fullWidth = false, onValueChange }: {
  value: string;
  disabled: boolean;
  theme: PluginSurfaceProps["theme"];
  counts?: { all: number; enabled: number; disabled: number };
  fullWidth?: boolean;
  onValueChange(value: string): void;
}) {
  const i18n = useI18n();
  return <SegmentedControl
    label={i18n.tx("筛选规则状态")}
    value={value}
    fullWidth={fullWidth}
    options={ruleStatusOptions.map(option => ({
      value: option.value,
      label: counts ? `${ruleStateLabel(option.value, i18n)} ${counts[option.value]}` : i18n.tx(option.label),
    }))}
    disabled={disabled}
    theme={theme}
    onValueChange={onValueChange}
  />;
}

export function RuleEnabledControl({ rule, isEditing, disabled, theme, onToggle, minHeight }: {
  rule: { id: string; enabled: boolean };
  isEditing: boolean;
  disabled: boolean;
  theme: PluginSurfaceProps["theme"];
  onToggle(): void;
  minHeight: number;
}) {
  const i18n = useI18n();
  if (!isEditing) {
    return (
      <StatusPill
        label={ruleStateLabel(rule.enabled ? "enabled" : "disabled", i18n)}
        color={rule.enabled ? theme.colors.statusSuccess : theme.colors.foregroundMuted}
        muted={!rule.enabled}
        theme={theme}
      />
    );
  }
  return <Checkbox
    label={i18n.tx("启用")}
    accessibilityLabel={i18n.tx("启用规则 ") + rule.id}
    checked={rule.enabled}
    disabled={disabled}
    compact
    minHeight={minHeight}
    theme={theme}
    onChange={onToggle}
  />;
}

export function ActionStepPills({ steps, theme, muted = false }: { steps: string[]; theme: PluginSurfaceProps["theme"]; muted?: boolean }) {
  const colors = theme.colors;
  const cmdTextColor = accentTextColor(theme);
  const mutedTextColor = calibrateReadableColor(colors.foregroundMuted, colors.surface1, 4.5);
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
      {steps.map((step, i) => {
        const isCmd = step.startsWith("/");
        return (
          <View key={`${step}-${i}`} style={{ flexDirection: "row", alignItems: "center", gap: 4, maxWidth: "100%" }}>
            {i > 0 && <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>→</Text>}
            <View
              style={{
                maxWidth: "100%",
                paddingHorizontal: 7,
                paddingVertical: 3,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: muted ? colors.border : isCmd ? withAlpha(colors.accent, 0.28) : colors.border,
                backgroundColor: muted ? colors.surface1 : isCmd ? withAlpha(colors.accent, 0.08) : colors.surface1,
              }}
            >
              <Text
                numberOfLines={1}
                style={{
                  color: muted ? mutedTextColor : isCmd ? cmdTextColor : colors.foreground,
                  fontSize: 12,
                  fontWeight: "500",
                  fontFamily: isCmd ? "monospace" : undefined,
                }}
              >
                {step}
              </Text>
            </View>
          </View>
        );
      })}
    </View>
  );
}

export function RuleOrderModal({ orderingRuleId, rules, saving, theme, title, onClose, onMove }: {
  orderingRuleId: string | null;
  rules: Array<{ id: string; event?: HookEvent }>;
  saving: boolean;
  theme: PluginSurfaceProps["theme"];
  title?: string;
  onClose(): void;
  onMove(ruleId: string, index: number): void;
}) {
  const { tx } = useI18n();
  const activeText = accentTextColor(theme);
  return <Modal title={title ?? tx("调整规则顺序")} open={orderingRuleId !== null} onOpenChange={open => { if (!open) onClose(); }}>
    <Modal.Content>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20, marginBottom: 6 }}>{tx("选择“")}{orderingRuleId}{tx("”在完整列表中的位置，点击“保存规则”后生效。")}</Text>
      <View style={{ gap: 8 }}>
        {rules.map((rule, index) => {
          const current = rule.id === orderingRuleId;
          const position = rule.event
            ? tx("移至列表位置 {{p0}}", { p0: index + 1 })
            : tx("移至优先级 {{p0}}", { p0: index + 1 });
          return <Pressable key={rule.id} accessibilityRole="button" accessibilityLabel={position}
            accessibilityState={{ selected: current, disabled: saving }} aria-selected={current} disabled={saving}
            onPress={() => { if (orderingRuleId) onMove(orderingRuleId, index); onClose(); }}
            style={s => {
              const hovered = isHovered(s);
              return {
                minHeight: 48,
                paddingHorizontal: 12,
                paddingVertical: 10,
                gap: 3,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: current ? theme.colors.accent : theme.colors.border,
                backgroundColor: s.pressed ? theme.colors.surface2 : current ? withAlpha(theme.colors.accent, 0.08) : hovered ? theme.colors.surface1 : theme.colors.surface0,
              };
            }}>
            <Text style={{ color: current ? activeText : theme.colors.foreground, fontSize: 13, fontWeight: current ? "600" : "500", fontVariant: ["tabular-nums"] }}>{tx("第")}{index + 1} {tx("位")}{current ? tx(" · 当前位置") : ""}</Text>
            <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{rule.event ? `${rule.id} · ${tx(eventNames[rule.event])}` : rule.id}</Text>
          </Pressable>;
        })}
      </View>
    </Modal.Content>
  </Modal>;
}
