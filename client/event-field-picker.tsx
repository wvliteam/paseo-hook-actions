import { useEffect, useState } from "react";
import { View, Text } from "react-native";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { fieldForKey } from "../shared/event-catalog";
import type { ValueType } from "../shared/value-spec";
import { RuleSelect } from "./rule-select";
import { RuleButton, RuleInput } from "./rule-form";

export function EventFieldPicker({ label = "字段", value, options, theme, disabled, onSelect, expectedType }: {
  label?: string; value: string; options: { value: string; label: string }[]; theme: PluginSurfaceProps["theme"];
  disabled?: boolean; onSelect(value: string): void; expectedType?: ValueType;
}) {
  const match = /^metadata\.custom\.(string|number|boolean|json)\.(.+)$/.exec(value);
  const [custom, setCustom] = useState(!!match);
  const [type, setType] = useState(match?.[1] ?? (expectedType && expectedType !== "json" ? expectedType : "string"));
  const [name, setName] = useState(match?.[2] ?? "");
  useEffect(() => {
    const current = /^metadata\.custom\.(string|number|boolean|json)\.(.+)$/.exec(value);
    if (current) { setCustom(true); setType(current[1]); setName(current[2]); }
  }, [value]);
  const key = "metadata.custom." + type + "." + name.trim();
  const valid = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(name.trim()) &&
    !name.trim().split(".").some(p => ["__proto__", "constructor", "prototype"].includes(p)) &&
    (!expectedType || expectedType === "json" || type === expectedType);
  const all = options.some(option => option.value === value) || !fieldForKey(value) ? options : [...options, { value, label: value }];
  return <View style={{ gap: 6 }}>
    <RuleSelect label={label} value={value} options={[...all, { value: "$custom", label: "自定义元数据字段…" }]} disabled={disabled} theme={theme}
      onSelect={next => { if (next === "$custom") setCustom(true); else { setCustom(false); onSelect(next); } }} />
    {custom && <>
      <RuleSelect label="自定义字段类型" value={type} theme={theme} disabled={disabled}
        options={["string", "number", "boolean", "json"].filter(t => !expectedType || expectedType === "json" || t === expectedType).map(value => ({ value, label: value }))} onSelect={setType} />
      <RuleInput label="自定义元数据键" value={name} onChange={setName} disabled={disabled} theme={theme} placeholder="例如 retryCount" />
      <RuleButton label="使用此字段" theme={theme} disabled={disabled || !valid} onPress={() => { if (fieldForKey(key)) onSelect(key); }} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>类型须与保存值一致；JSON 字段可绑定值，条件仅支持存在性判断。</Text>
    </>}
  </View>;
}
