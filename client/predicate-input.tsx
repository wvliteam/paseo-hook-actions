import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { fields, type Predicate } from "../shared/event-catalog";
import { RuleInput } from "./rule-form";
import { RuleSelect, useCloseRuleMenu } from "./rule-select";

// Retain intermediate inputs such as "0." while the rule stores a typed number.
function NumericTarget({ test, theme, label, disabled, set }: { test: Predicate; label: string; disabled?: boolean; theme: PluginSurfaceProps["theme"]; set(v: string): void }) {
  const [text, setText] = useState(String(test.value));
  useEffect(() => {
    setText(old => (typeof test.value === "number" && old.trim() && Number(old) === test.value) || old === test.value ? old : String(test.value));
  }, [test.value]);
  return <RuleInput label={label} disabled={disabled} value={text} theme={theme} onChange={raw => { setText(raw); set(raw); }} />;
}

export function PredicateInput({ test, theme, change, label = "条件值", disabled = false }: { test: Predicate; label?: string; disabled?: boolean; theme: PluginSurfaceProps["theme"]; change(next: Predicate): void }) {
  const closeMenu = useCloseRuleMenu();
  const field = Object.hasOwn(fields, test.field) ? fields[test.field] : undefined;
  const set = (value: Predicate["value"]) => change({ ...test, value });
  if (field?.values) {
    if (test.op === "in") {
      const selected = Array.isArray(test.value) ? test.value : [];
      return <View role="group" accessibilityLabel={label} aria-label={label} style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {field.values.map(value => {
          const checked = selected.includes(value);
          return <Pressable key={value} accessibilityRole="checkbox" accessibilityState={{ checked, disabled }}
            aria-checked={checked} disabled={disabled}
            onPress={() => { closeMenu(); set(checked ? selected.filter(item => item !== value) : [...selected, value]); }}
            style={state => {
              const hovered = "hovered" in state && Boolean((state as { hovered?: boolean }).hovered);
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
              {(checked ? "✓ " : "") + value}
            </Text>
          </Pressable>;
        })}
      </View>;
    }
    return <RuleSelect label={label} disabled={disabled} value={String(test.value ?? "")} options={field.values.map(value => ({ value, label: value }))} theme={theme}
      onSelect={value => set(field.boolean ? value === "true" : value)} />;
  }
  if (field?.numeric) return <NumericTarget label={label} disabled={disabled} test={test} theme={theme} set={set} />;
  return <RuleInput label={label} disabled={disabled} value={String(test.value ?? "")} theme={theme} onChange={set} />;
}
