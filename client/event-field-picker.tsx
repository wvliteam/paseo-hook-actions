import { useI18n } from "./i18n";
import { useEffect, useState } from "react";
import { View, Text } from "react-native";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { fieldForKey, type HookEvent } from "../shared/event-catalog";
import type { ValueType } from "../shared/value-spec";
import { RuleSelect } from "./rule-select";
import { RuleButton, RuleInput } from "./rule-form";
import { fieldChoice, typeChoice, valueTypes } from "./select-copy";

export function EventFieldPicker({ label: suppliedLabel, value, options, theme, disabled, onSelect, expectedType, event }: {
  label?: string; value: string; options: { value: string; label: string }[]; theme: PluginSurfaceProps["theme"];
  disabled?: boolean; onSelect(value: string): void; expectedType?: ValueType; event?: HookEvent | "failed";
}) {
  const { tx, locale } = useI18n();
  const label = suppliedLabel ?? tx("字段");
  const match = /^metadata\.custom\.(string|number|boolean|json)\.(.+)$/.exec(value);
  const [custom, setCustom] = useState(!!match);
  const [type, setType] = useState<ValueType>((match?.[1] as ValueType | undefined) ?? (expectedType && expectedType !== "json" ? expectedType : "string"));
  const [name, setName] = useState(match?.[2] ?? "");
  useEffect(() => {
    const current = /^metadata\.custom\.(string|number|boolean|json)\.(.+)$/.exec(value);
    if (current) { setCustom(true); setType(current[1] as ValueType); setName(current[2]); }
  }, [value]);
  const key = "metadata.custom." + type + "." + name.trim();
  const valid = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(name.trim()) &&
    !name.trim().split(".").some(p => ["__proto__", "constructor", "prototype"].includes(p)) &&
    (!expectedType || expectedType === "json" || type === expectedType);
  const all = options.some(option => option.value === value) || !fieldForKey(value) ? options : [...options, { value, label: value }];
  return <View style={{ gap: 6 }}>
    <RuleSelect label={label} value={value} options={[...all.map(option => fieldChoice(option.value, event, locale)), { value: "$custom", label: tx("自定义元数据字段…"), description: tx("按类型和键名读取会话自定义元数据，类型须与保存值一致；字段路径保持原值。") }]} disabled={disabled} theme={theme}
      onSelect={next => { if (next === "$custom") setCustom(true); else { setCustom(false); onSelect(next); } }} />
    {custom && <>
      <RuleSelect<ValueType> label={tx("自定义字段类型")} value={type} theme={theme} disabled={disabled}
        options={valueTypes.filter(t => !expectedType || expectedType === "json" || t === expectedType).map(type => typeChoice(type, locale))} onSelect={setType} />
      <RuleInput label={tx("自定义元数据键")} value={name} onChange={setName} disabled={disabled} theme={theme} placeholder={tx("例如 retryCount")} />
      <RuleButton label={tx("使用此字段")} theme={theme} disabled={disabled || !valid} onPress={() => { if (fieldForKey(key)) onSelect(key); }} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("类型须与保存值一致；JSON 字段可绑定值，条件仅支持是否存在或是否为 null。")}</Text>
    </>}
  </View>;
}
