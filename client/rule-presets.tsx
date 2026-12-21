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
  const [expanded, setExpanded] = useState(true);
  const closeMenu = useCloseRuleMenu();
  const colors = theme.colors;
  const activePreset = rulePresets.find(preset => preset.id === selectedId);

  return (
    <View style={{ gap: 10, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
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
          {activePreset && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {tx("已套用：{{p0}}（可继续修改下方任意字段）", { p0: tx(activePreset.title) })}
          </Text>}
        </View>
        <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={15} color={colors.foregroundMuted} />
      </Pressable>

      {activePreset && (
        <View style={{ gap: 4 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{tx(activePreset.summary)}</Text>
          {activePreset.hint && <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{tx(activePreset.hint)}</Text>}
        </View>
      )}

      {expanded && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {rulePresets.map(preset => {
            const selected = preset.id === selectedId;
            const hint = tx(preset.eventLabel) + ". " + [tx(preset.summary), preset.hint && tx(preset.hint)].filter(Boolean).join(" ");
            return (
              <Pressable
                key={preset.id}
                accessibilityRole="button"
                accessibilityLabel={tx("套用预设 ") + tx(preset.title)}
                accessibilityHint={hint}
                accessibilityState={{ selected, disabled }}
                aria-selected={selected}
                disabled={disabled}
                onPress={() => { closeMenu(); onApply(preset); setExpanded(false); }}
                style={state => {
                  const hovered = isHovered(state);
                  return {
                    flexGrow: 1,
                    flexBasis: compact ? "46%" : "31%",
                    minWidth: 0,
                    minHeight: 44,
                    justifyContent: "center",
                    paddingHorizontal: 9,
                    paddingVertical: 8,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: selected ? colors.accent : hovered && !disabled ? withAlpha(colors.foregroundMuted, 0.45) : colors.border,
                    backgroundColor: state.pressed ? colors.surface2 : selected ? withAlpha(colors.accent, 0.08) : hovered ? colors.surface0 : colors.surface0,
                    opacity: disabled ? 0.5 : 1,
                  };
                }}
              >
                <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 17, fontWeight: "600" }}>
                  {tx(preset.title)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}
