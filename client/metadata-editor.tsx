import { useI18n } from "./i18n";
import { useEffect, useRef, useState } from "react";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { CUSTOM_METADATA_PREFIX } from "../shared/plugin-id";
import type { MetadataPatch } from "../shared/metadata";
import type { ValueSpec } from "../shared/value-spec";
import { RuleButton, RuleCard, RuleInput } from "./rule-form";
import { SegmentedControl } from "./ui-primitives";
import { ValueSourceEditor } from "./value-source";

type Theme = PluginSurfaceProps["theme"];
type Literal = Extract<ValueSpec, { kind: "literal" }>["value"];

function JsonInput({ value, theme, change }: { value: Literal; theme: Theme; change(value: Literal): void }) {
  const { tx, locale } = useI18n();
  const [draft, setDraft] = useState(() => JSON.stringify(value));
  const last = useRef(value);
  useEffect(() => {
    if (!Object.is(last.current, value)) setDraft(JSON.stringify(value));
    last.current = value;
  }, [value]);
  const invalid = typeof value === "number" && !Number.isFinite(value);
  const colors = theme.colors;
  return <View style={{ gap: 4 }}>
    <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{tx("JSON 值（文本请加双引号）")}</Text>
    <RuleInput label={tx("JSON 值")} value={draft} theme={theme} multiline monospace invalid={invalid}
      onChange={text => {
        setDraft(text);
        // Keep incomplete JSON in the editor and make the enclosing rule invalid until corrected.
        let parsed: Literal = NaN;
        try { parsed = JSON.parse(text) ?? NaN; } catch { /* Input can be incomplete while typing. */ }
        last.current = parsed;
        change(parsed);
      }} />
    {invalid && <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>
      {draft.trim() === "null" ? tx("请在键操作中选择删除此键。") : tx("请输入有效的 JSON 值。")}
    </Text>}
  </View>;
}

export function MetadataEditor({ patch, fieldIds, theme, change }: {
  patch: MetadataPatch; fieldIds: string[]; theme: Theme; change(patch: MetadataPatch): void;
}) {
  const { tx, locale } = useI18n();
  const [name, setName] = useState(Object.keys(patch).length ? "" : "status");
  const fullName = CUSTOM_METADATA_PREFIX + name.trim();
  const duplicate = Object.hasOwn(patch, fullName);
  return <View style={{ gap: 10 }}>
    {Object.entries(patch).map(([key, spec]) => {
      const deleting = spec.kind === "literal" && spec.value === null;
      const update = (next: ValueSpec) => change({ ...patch, [key]: next });
      return <RuleCard key={key} theme={theme}>
        <Text selectable style={{ color: theme.colors.foreground, fontFamily: "monospace", fontSize: 12, fontWeight: "600" }}>{key}</Text>
        <View style={{ gap: 4 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("键操作")}</Text>
          <SegmentedControl label={tx("键操作")} value={deleting ? "delete" : "write"} theme={theme}
            options={[{ value: "write", label: tx("写入或替换") }, { value: "delete", label: tx("删除此键") }]}
            onValueChange={kind => { if ((kind === "delete") !== deleting) update({ kind: "literal", value: kind === "delete" ? null : "" }); }} />
        </View>
        {deleting ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{tx("动作执行时将从会话元数据中删除此键。")}</Text> :
          <ValueSourceEditor label={tx("元数据值")} value={spec} expectedType="json" fieldIds={fieldIds} theme={theme} change={update}
            literalControl={spec.kind === "literal" && <JsonInput theme={theme} value={spec.value} change={value => update({ kind: "literal", value })} />} />}
        <View style={{ flexDirection: "row" }}>
          <RuleButton label={tx("移除此项配置")} theme={theme} onPress={() => {
            const next = { ...patch }; delete next[key]; change(next);
          }} />
        </View>
      </RuleCard>;
    })}
    <View style={{ gap: 6 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("键名（自动添加插件前缀）")}</Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("后续读取请使用 1–128 个字母、数字、点、下划线或连字符，不能以点开头。存储前缀：")}{CUSTOM_METADATA_PREFIX}</Text>
      <RuleInput label={tx("新元数据键名")} theme={theme} value={name} onChange={setName} />
      <View style={{ flexDirection: "row" }}>
        <RuleButton label={tx("添加元数据键")} theme={theme} disabled={!name.trim() || duplicate} onPress={() => {
          change({ ...patch, [fullName]: { kind: "literal", value: "" } });
          setName("");
        }} />
      </View>
      {duplicate && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("该键已在此动作中。")}</Text>}
    </View>
  </View>;
}
