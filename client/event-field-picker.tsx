import { useI18n } from "./i18n";
import { useContext, useState } from "react";
import { View, Text } from "react-native";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { fieldForKey, isWorkspaceEvent, supportsCustomMetadata, type HookEvent } from "../shared/event-catalog";
import type { ValueType } from "../shared/value-spec";
import { PendingRuleInputContext, pendingFieldId, type PendingFieldScope } from "./modal-dirty-guard";
import { RuleSelect } from "./rule-select";
import { RuleButton, RuleInput } from "./rule-form";
import { fieldChoice, typeChoice, valueTypes } from "./select-copy";

export function EventFieldPicker({ label: suppliedLabel, value, options, theme, disabled, onSelect, expectedType, event, scope, wrapSelectedValue }: {
  label?: string; value: string; options: { value: string; label: string }[]; theme: PluginSurfaceProps["theme"];
  disabled?: boolean; onSelect(value: string): void; expectedType?: ValueType; event?: HookEvent | "failed"; scope: PendingFieldScope;
  wrapSelectedValue?: boolean;
}) {
  const { tx, locale } = useI18n();
  const label = suppliedLabel ?? tx("字段");
  const match = /^metadata\.custom\.(string|number|boolean|json)\.(.+)$/.exec(value);
  const defaultType: ValueType = (match?.[1] as ValueType | undefined) ?? (expectedType && expectedType !== "json" ? expectedType : "string");
  const pendingInputs = useContext(PendingRuleInputContext);
  const pendingId = pendingFieldId(scope);
  const editorKey = JSON.stringify([pendingId, value]);
  const [openEditorKey, setOpenEditorKey] = useState<string>();
  const [local, setLocal] = useState<{ key: string; raw: string }>();
  const raw = pendingInputs ? pendingInputs.values.get(pendingId) : local?.key === editorKey ? local.raw : undefined;
  const draft = raw === undefined ? undefined : JSON.parse(raw) as { type: ValueType; name: string };
  const type = draft?.type ?? defaultType;
  const name = draft?.name ?? match?.[2] ?? "";
  const custom = supportsCustomMetadata(event) && (!!match || !!draft || openEditorKey === editorKey);
  const write = (next?: string) => {
    if (pendingInputs) pendingInputs.set(pendingId, next);
    else setLocal(next === undefined ? undefined : { key: editorKey, raw: next });
  };
  const update = (type: ValueType, name: string) => {
    const unchanged = type === defaultType && (match ? name === match[2] : !name.trim());
    write(unchanged ? undefined : JSON.stringify({ type, name }));
  };
  const apply = (next: string) => {
    write(undefined);
    setOpenEditorKey(undefined);
    if (next !== value) onSelect(next);
  };
  const key = "metadata.custom." + type + "." + name.trim();
  const valid = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(name.trim()) &&
    !name.trim().split(".").some(p => ["__proto__", "constructor", "prototype"].includes(p)) &&
    (!expectedType || expectedType === "json" || type === expectedType);
  const all = options.some(option => option.value === value) || !fieldForKey(value) ? options : [...options, { value, label: value }];
  const choices = all.map(option => fieldChoice(option.value, event, locale));
  if (supportsCustomMetadata(event)) {
    choices.push({
      value: "$custom",
      label: tx("自定义元数据字段…"),
      description: tx(event && isWorkspaceEvent(event)
        ? "按类型和键名读取工作区自定义元数据，类型须与保存值一致。"
        : "按类型和键名读取会话自定义元数据，类型须与保存值一致；字段路径保持原值。"),
    });
  }
  return <View style={{ gap: 6 }}>
    <RuleSelect label={label} value={value} options={choices} disabled={disabled} theme={theme}
      wrapSelectedValue={wrapSelectedValue}
      onSelect={next => { if (next === "$custom") setOpenEditorKey(editorKey); else apply(next); }} />
    {custom && <>
      <RuleSelect<ValueType> label={tx("自定义字段类型")} value={type} theme={theme} disabled={disabled}
        options={valueTypes.filter(t => !expectedType || expectedType === "json" || t === expectedType).map(type => typeChoice(type, locale))} onSelect={type => update(type, name)} />
      <RuleInput label={tx("自定义元数据键")} value={name} onChange={name => update(type, name)} disabled={disabled} theme={theme} placeholder={tx("例如 retryCount")} />
      <RuleButton label={tx("使用此字段")} theme={theme} disabled={disabled || !valid} onPress={() => { if (fieldForKey(key)) apply(key); }} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("类型须与保存值一致；JSON 字段可绑定值，条件仅支持是否存在或是否为 null。")}</Text>
    </>}
  </View>;
}
