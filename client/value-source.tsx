import type { ReactNode } from "react";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { fields } from "../shared/event-catalog";
import { parameterFieldMatches, templateSpec, templateText, type ValueSpec, type ValueType } from "../shared/value-spec";
import { RuleInput } from "./rule-form";
import { RuleSelect } from "./rule-select";
import { SegmentedControl } from "./ui-primitives";

type Theme = PluginSurfaceProps["theme"];
export function ValueSourceEditor({ label, value, expectedType, fieldIds, theme, change, literalControl }: {
  label: string; value: ValueSpec; expectedType: ValueType; fieldIds: string[]; theme: Theme;
  change(value: ValueSpec): void; literalControl?: ReactNode;
}) {
  const compatible = fieldIds.filter(key => parameterFieldMatches(key, expectedType));
  const toLiteral = () => {
    if (value.kind === "literal") return value;
    if (expectedType === "string") return { kind: "literal" as const, value: value.kind === "template" ? templateText(value) : "" };
    return { kind: "literal" as const, value: expectedType === "number" ? 1 : expectedType === "boolean" ? false : "" };
  };
  const options: { value: ValueSpec["kind"]; label: string }[] = [{ value: "literal", label: "固定值" }];
  if (compatible.length || value.kind === "field") options.push({ value: "field", label: "事件字段" });
  if (expectedType === "string" || expectedType === "json") options.push({ value: "template", label: "文本模板" });
  return <View style={{ gap: 6 }}>
    {options.length > 1 && <View style={{ gap: 4 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{label}来源</Text>
      <SegmentedControl label={label + "来源"} value={value.kind} options={options} theme={theme} onValueChange={kind => {
        if (kind === value.kind) return;
        if (kind === "literal") change(toLiteral());
        if (kind === "field") change({ kind, fieldId: compatible[0] ?? "" });
        if (kind === "template") change(value.kind === "field" ? { kind, parts: [value] }
          : templateSpec(value.kind === "literal" && typeof value.value === "string" ? value.value : ""));
      }} />
    </View>}
    {value.kind === "literal" && literalControl}
    {value.kind === "field" && <RuleSelect label={label + "字段"} value={value.fieldId}
      options={compatible.map(id => ({ value: id, label: fields[id].label + " · " + id }))}
      displayValue={!compatible.includes(value.fieldId) ? value.fieldId + "（字段不适用）" : undefined} theme={theme}
      onSelect={fieldId => change({ kind: "field", fieldId })} />}
    {value.kind === "template" && <>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
      <RuleInput label={label} value={templateText(value)} multiline theme={theme} onChange={text => change(templateSpec(text))} />
      <RuleSelect label={"插入" + label + "字段"} value="" options={fieldIds.map(id => ({ value: id, label: fields[id].label + " · " + id }))} theme={theme}
        onSelect={fieldId => change({ ...value, parts: [...value.parts, { kind: "field", fieldId }] })} />
    </>}
  </View>;
}
