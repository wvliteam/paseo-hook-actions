import { useI18n } from "./i18n";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { fieldDefinition, fieldForKey, type HookEvent, type Predicate } from "../shared/event-catalog";
import { RuleInput } from "./rule-form";
import { RuleSelect, useCloseRuleMenu } from "./rule-select";
import { isHovered } from "./ui-primitives";
import { enumChoice } from "./select-copy";

// Retain intermediate inputs such as "0." while the rule stores a typed number.
function NumericTarget({ test, theme, label, disabled, set }: { test: Predicate; label: string; disabled?: boolean; theme: PluginSurfaceProps["theme"]; set(v: string): void }) {
  const [text, setText] = useState(String(test.value));
  useEffect(() => {
    setText(old => (typeof test.value === "number" && old.trim() && Number(old) === test.value) || old === test.value ? old : String(test.value));
  }, [test.value]);
  return <RuleInput label={label} disabled={disabled} value={text} theme={theme} onChange={raw => { setText(raw); set(raw); }} />;
}

export function PredicateInput({ test, event, theme, change, label: suppliedLabel, disabled = false }: {
  test: Predicate; event?: HookEvent; label?: string; disabled?: boolean;
  theme: PluginSurfaceProps["theme"]; change(next: Predicate): void;
}) {
  const { tx, locale } = useI18n();
  const label = suppliedLabel ?? tx("条件值");
  const closeMenu = useCloseRuleMenu();
  const [hovered, setHovered] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const [inspected, setInspected] = useState<string>();
  const field = (event && fieldDefinition(event, test.field)) ?? fieldForKey(test.field);
  const set = (value: Predicate["value"]) => change({ ...test, value });
  if (field?.values) {
    if (test.op === "in") {
      const selected = Array.isArray(test.value) ? test.value : [];
      const shown = [hovered, focused, inspected, ...selected, field.values[0]].find(value => value !== undefined && field.values!.includes(value));
      return <View style={{ gap: 6 }}>
      <View role="group" accessibilityLabel={label} aria-label={label} style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {field.values.map(value => {
          const checked = selected.includes(value);
          const option = enumChoice(test.field, value, locale, event);
          return <Pressable key={value} accessibilityRole="checkbox" accessibilityLabel={option.label} accessibilityHint={option.description} accessibilityState={{ checked, disabled }}
            aria-checked={checked} disabled={disabled}
            onHoverIn={() => { setHovered(value); setFocused(undefined); }} onHoverOut={() => setHovered(undefined)}
            onFocus={() => { setFocused(value); setHovered(undefined); }} onBlur={() => setFocused(undefined)}
            onPress={() => { closeMenu(); setInspected(value); set(checked ? selected.filter(item => item !== value) : [...selected, value]); }}
            style={state => {
              const hovered = isHovered(state);
              return {
                minHeight: 36,
                justifyContent: "center",
                paddingHorizontal: 12,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: checked ? theme.colors.accent : hovered && !disabled ? theme.colors.foregroundMuted : theme.colors.border,
                backgroundColor: checked ? theme.colors.accent : state.pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : theme.colors.surface0,
                opacity: disabled ? 0.45 : state.pressed && checked ? 0.85 : hovered && checked ? 0.92 : 1,
              };
            }}>
            <Text style={{ color: checked ? theme.colors.accentForeground : theme.colors.foreground, fontSize: 12, fontWeight: checked ? "600" : "400" }}>
              {(checked ? "✓ " : "") + option.label}
            </Text>
          </Pressable>;
        })}
      </View>
      {shown !== undefined && <Text testID="rule-enum-hint" selectable accessibilityLiveRegion="polite"
        style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{enumChoice(test.field, shown, locale, event).description}</Text>}
      </View>;
    }
    return <RuleSelect label={label} disabled={disabled} value={String(test.value ?? "")} description={enumChoice(test.field, String(test.value ?? ""), locale, event).description}
      options={field.values.map(value => enumChoice(test.field, value, locale, event))} theme={theme}
      onSelect={value => set(field.boolean ? value === "true" : value)} />;
  }
  if (field?.numeric) return <NumericTarget label={label} disabled={disabled} test={test} theme={theme} set={set} />;
  return <RuleInput label={label} disabled={disabled} value={String(test.value ?? "")} theme={theme} onChange={set} />;
}
