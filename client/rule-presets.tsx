import { useI18n } from "./i18n";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { rulePresets, type RulePreset } from "../shared/rule-presets";
import { useCloseRuleMenu } from "./rule-select";
import { isHovered, withAlpha } from "./ui-primitives";

export function RulePresetPicker({ selectedId, theme, compact, disabled = false, onApply }: {
  selectedId: string | null;
  theme: PluginSurfaceProps["theme"];
  compact: boolean;
  disabled?: boolean;
  onApply(preset: RulePreset): void;
}) {
  const { tx, locale } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const closeMenu = useCloseRuleMenu();
  const colors = theme.colors;
  const activePreset = rulePresets.find(preset => preset.id === selectedId);

  return (
    <View style={{ gap: 10, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tx("从场景预设填充")}
        accessibilityState={{ expanded }}
        aria-expanded={expanded}
        onPress={() => { closeMenu(); setExpanded(open => !open); }}
        style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>{tx("从场景预设快速填充")}</Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {activePreset ? tx("已套用：{{p0}}（可继续修改下方任意字段）", { p0: tx(activePreset.title) }) : tx("点击常见场景一键填充触发时机、条件与动作，再按需微调。")}
          </Text>
        </View>
        <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={15} color={colors.foregroundMuted} />
      </Pressable>

      {expanded && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {rulePresets.map(preset => {
            const selected = preset.id === selectedId;
            return (
              <Pressable
                key={preset.id}
                accessibilityRole="button"
                accessibilityLabel={tx("套用预设 ") + tx(preset.title)}
                accessibilityState={{ selected, disabled }}
                aria-selected={selected}
                disabled={disabled}
                onPress={() => { closeMenu(); onApply(preset); setExpanded(false); }}
                style={state => {
                  const hovered = isHovered(state);
                  return {
                    flexGrow: 1,
                    flexBasis: compact ? "100%" : "47%",
                    minWidth: compact ? 0 : 220,
                    paddingHorizontal: 11,
                    paddingVertical: 10,
                    gap: 5,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: selected ? colors.accent : hovered && !disabled ? withAlpha(colors.foregroundMuted, 0.45) : colors.border,
                    backgroundColor: state.pressed ? colors.surface2 : selected ? withAlpha(colors.accent, 0.08) : hovered ? colors.surface0 : colors.surface0,
                    opacity: disabled ? 0.5 : 1,
                  };
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                  <Text numberOfLines={1} style={{ flex: 1, color: selected ? colors.accent : colors.foreground, fontSize: 12.5, fontWeight: "600" }}>
                    {tx(preset.title)}
                  </Text>
                  <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, borderWidth: 1, borderColor: selected ? withAlpha(colors.accent, 0.35) : colors.border, backgroundColor: colors.surface1 }}>
                    <Text style={{ color: selected ? colors.accent : colors.foregroundMuted, fontSize: 10.5, fontWeight: "500" }}>
                      {tx(preset.eventLabel)}
                    </Text>
                  </View>
                </View>
                <Text style={{ color: colors.foregroundMuted, fontSize: 11.5, lineHeight: 16 }}>
                  {tx(preset.summary)}
                </Text>
                {!!preset.hint && (
                  <Text style={{ color: selected ? colors.accent : colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>
                    {tx(preset.hint)}
                  </Text>
                )}
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}
