import { useEffect, useRef, useState } from "react";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Text, TextInput, View } from "react-native";
import { CUSTOM_METADATA_PREFIX } from "../shared/plugin-id";
import type { MetadataPatch } from "../shared/metadata";
import type { ValueSpec } from "../shared/value-spec";
import { RuleButton, RuleCard, RuleInput } from "./rule-form";
import { useCloseRuleMenu } from "./rule-select";
import { SegmentedControl } from "./ui-primitives";
import { ValueSourceEditor } from "./value-source";

type Theme = PluginSurfaceProps["theme"];
type Literal = Extract<ValueSpec, { kind: "literal" }>["value"];

function JsonInput({ value, theme, change }: { value: Literal; theme: Theme; change(value: Literal): void }) {
  const closeMenu = useCloseRuleMenu();
  const [draft, setDraft] = useState(() => JSON.stringify(value));
  const last = useRef(value);
  useEffect(() => {
    if (!Object.is(last.current, value)) setDraft(JSON.stringify(value));
    last.current = value;
  }, [value]);
  const invalid = typeof value === "number" && !Number.isFinite(value);
  const colors = theme.colors;
  return <View style={{ gap: 4 }}>
    <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>JSON 值（文本请加双引号）</Text>
    <TextInput accessibilityLabel="JSON 值" value={draft} onFocus={() => closeMenu()} autoCapitalize="none" autoCorrect={false}
      multiline placeholder="JSON 值" placeholderTextColor={colors.foregroundMuted} textAlignVertical="top"
      style={{ width: "100%", minWidth: 0, minHeight: 88, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 8, borderWidth: 1,
        borderColor: invalid ? colors.statusDanger : colors.border, backgroundColor: colors.surface0,
        color: colors.foreground, fontFamily: "monospace", fontSize: 12, lineHeight: 18 }}
      onChangeText={text => {
        setDraft(text);
        // Keep incomplete JSON in the editor and make the enclosing rule invalid until corrected.
        let parsed: Literal = NaN;
        try { parsed = JSON.parse(text) ?? NaN; } catch { /* Input can be incomplete while typing. */ }
        last.current = parsed;
        change(parsed);
      }} />
    {invalid && <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>
      {draft.trim() === "null" ? "请在键操作中选择删除此键。" : "请输入有效的 JSON 值。"}
    </Text>}
  </View>;
}

export function MetadataEditor({ patch, fieldIds, theme, change }: {
  patch: MetadataPatch; fieldIds: string[]; theme: Theme; change(patch: MetadataPatch): void;
}) {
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
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>键操作</Text>
          <SegmentedControl label="键操作" value={deleting ? "delete" : "write"} theme={theme}
            options={[{ value: "write", label: "写入或替换" }, { value: "delete", label: "删除此键" }]}
            onValueChange={kind => { if ((kind === "delete") !== deleting) update({ kind: "literal", value: kind === "delete" ? null : "" }); }} />
        </View>
        {deleting ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>动作执行时将从会话元数据中删除此键。</Text> :
          <ValueSourceEditor label="元数据值" value={spec} expectedType="json" fieldIds={fieldIds} theme={theme} change={update}
            literalControl={spec.kind === "literal" && <JsonInput theme={theme} value={spec.value} change={value => update({ kind: "literal", value })} />} />}
        <View style={{ flexDirection: "row" }}>
          <RuleButton label="移除此项配置" theme={theme} onPress={() => {
            const next = { ...patch }; delete next[key]; change(next);
          }} />
        </View>
      </RuleCard>;
    })}
    <View style={{ gap: 6 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>键名（自动添加插件前缀）</Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>后续读取请使用 1–128 个字母、数字、点、下划线或连字符，不能以点开头。存储前缀：{CUSTOM_METADATA_PREFIX}</Text>
      <RuleInput label="新元数据键名" theme={theme} value={name} onChange={setName} />
      <View style={{ flexDirection: "row" }}>
        <RuleButton label="添加元数据键" theme={theme} disabled={!name.trim() || duplicate} onPress={() => {
          change({ ...patch, [fullName]: { kind: "literal", value: "" } });
          setName("");
        }} />
      </View>
      {duplicate && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>该键已在此动作中。</Text>}
    </View>
  </View>;
}
