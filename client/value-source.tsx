import { useI18n } from "./i18n";
import { useContext, type ReactNode } from "react";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { fieldForKey, supportsCustomMetadata, type HookEvent } from "../shared/event-catalog";
import { parameterFieldMatches, templateSpec, templateText, type ValueSpec, type ValueType } from "../shared/value-spec";
import { RuleInput } from "./rule-form";
import { ActionMenuButton } from "./rule-select";
import { SegmentedControl } from "./ui-primitives";
import { EventFieldPicker } from "./event-field-picker";
import { PendingRuleInputContext, pendingFieldId, type PendingFieldScope } from "./modal-dirty-guard";
import { fieldChoice } from "./select-copy";

type Theme = PluginSurfaceProps["theme"];
export function ValueSourceEditor({ label, value, expectedType, fieldIds, event, theme, change, literalControl, scope }: {
  label: string; value: ValueSpec; expectedType: ValueType; fieldIds: string[]; theme: Theme;
  event?: HookEvent;
  change(value: ValueSpec): void; literalControl?: ReactNode; scope: PendingFieldScope;
}) {
  const { tx, locale } = useI18n();
  const pendingInputs = useContext(PendingRuleInputContext);
  const compatible = fieldIds.filter(key => parameterFieldMatches(key, expectedType));
  const toLiteral = () => {
    if (value.kind === "literal") return value;
    if (expectedType === "string") return { kind: "literal" as const, value: value.kind === "template" ? templateText(value) : "" };
    return { kind: "literal" as const, value: expectedType === "number" ? 1 : expectedType === "boolean" ? false : "" };
  };
  const options: { value: ValueSpec["kind"]; label: string }[] = [{ value: "literal", label: tx("固定值") }];
  if (compatible.length || value.kind === "field" || (event && supportsCustomMetadata(event))) options.push({ value: "field", label: tx("事件字段") });
  if (expectedType === "string" || expectedType === "json") options.push({ value: "template", label: tx("文本模板") });
  return <View style={{ gap: 6 }}>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
    {options.length > 1 && <View style={{ gap: 4 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("值来源")}</Text>
      <SegmentedControl label={label + tx("：值来源")} value={value.kind} options={options} theme={theme} onValueChange={kind => {
        if (kind === value.kind) return;
        if (value.kind === "field") pendingInputs?.set(pendingFieldId(scope), undefined);
        if (kind === "literal") change(toLiteral());
        if (kind === "field") change({ kind, fieldId: compatible[0] ?? "" });
        if (kind === "template") change(value.kind === "field" ? { kind, parts: [value] }
          : templateSpec(value.kind === "literal" && typeof value.value === "string" ? value.value : ""));
      }} />
    </View>}
    {value.kind === "literal" && literalControl}
    {value.kind === "field" && <EventFieldPicker scope={scope} label={tx("选择字段")} value={value.fieldId} expectedType={expectedType} event={event}
      options={compatible.map(id => ({ value: id, label: fieldForKey(id)?.label ?? id }))}
      theme={theme}
      onSelect={fieldId => change({ kind: "field", fieldId })} />}
    {value.kind === "template" && <>
      <RuleInput label={label} value={templateText(value)} multiline theme={theme} onChange={text => change(templateSpec(text))} />
      <ActionMenuButton label={tx("追加字段")} options={fieldIds.map(id => fieldChoice(id, event, locale))} theme={theme}
        onSelect={fieldId => change({ ...value, parts: [...value.parts, { kind: "field", fieldId }] })} />
    </>}
  </View>;
}
