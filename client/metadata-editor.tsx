import { useI18n } from "./i18n";
import { useContext, useEffect, useRef, useState } from "react";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { CUSTOM_METADATA_PREFIX } from "../shared/plugin-id";
import type { HookEvent } from "../shared/event-catalog";
import type { MetadataPatch } from "../shared/metadata";
import type { ValueSpec } from "../shared/value-spec";
import { RuleButton, RuleCard, RuleInput } from "./rule-form";
import { SegmentedControl } from "./ui-primitives";
import { ValueSourceEditor } from "./value-source";
import { PendingRuleInputContext, pendingFieldId, type PendingFieldScope } from "./modal-dirty-guard";
import {
  coerceMetadataLiteralForMode,
  inferMetadataLiteralMode,
  parseMetadataNumber,
  type MetadataLiteral as Literal,
  type MetadataLiteralMode as LiteralMode,
} from "./metadata-literal-model";

type Theme = PluginSurfaceProps["theme"];

function MetadataLiteralInput({ value, theme, change }: { value: Literal; theme: Theme; change(value: Literal): void }) {
  const { tx } = useI18n();
  const [mode, setMode] = useState<LiteralMode>(() => inferMetadataLiteralMode(value));
  const [numberDraft, setNumberDraft] = useState(() => (typeof value === "number" && Number.isFinite(value) ? String(value) : ""));
  const [jsonDraft, setJsonDraft] = useState(() => Number.isNaN(value) ? "" : JSON.stringify(value));
  const drafts = useRef<Partial<Record<LiteralMode, Literal>>>({});
  const last = useRef(value);
  const edited = useRef(new Set<LiteralMode>());

  useEffect(() => {
    if (!Object.is(last.current, value)) {
      const nextMode = inferMetadataLiteralMode(value);
      drafts.current = {};
      edited.current.clear();
      setMode(nextMode);
      setNumberDraft(typeof value === "number" && Number.isFinite(value) ? String(value) : "");
      setJsonDraft(Number.isNaN(value) ? "" : JSON.stringify(value));
    }
    last.current = value;
  }, [value]);

  const invalidNumber = mode === "number" && (typeof value !== "number" || !Number.isFinite(value));
  const invalidJson = mode === "json" && typeof value === "number" && !Number.isFinite(value);
  const colors = theme.colors;

  const switchMode = (nextMode: LiteralMode) => {
    if (nextMode === mode) return;
    setMode(nextMode);
    if (!Number.isNaN(value) || edited.current.has(mode)) drafts.current[mode] = value;
    const seen = Object.hasOwn(drafts.current, nextMode);
    const next = seen ? drafts.current[nextMode]! : coerceMetadataLiteralForMode(value, nextMode);
    if (!seen && nextMode === "number") setNumberDraft(Number.isNaN(next) ? "" : String(next));
    if (!seen && nextMode === "json") setJsonDraft(Number.isNaN(next) ? "" : JSON.stringify(next));
    last.current = next;
    change(next);
  };

  return <View style={{ gap: 6 }}>
    <View style={{ gap: 4 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{tx("值类型")}</Text>
      <SegmentedControl<LiteralMode>
        label={tx("值类型")}
        value={mode}
        theme={theme}
        options={[
          { value: "string", label: tx("文本") },
          { value: "number", label: tx("数字") },
          { value: "boolean", label: tx("布尔") },
          { value: "json", label: tx("JSON") },
        ]}
        onValueChange={switchMode}
      />
    </View>
    {mode === "string" && (
      <View style={{ gap: 4 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{tx("文本值（自动保存为字符串，无需加引号）")}</Text>
        <RuleInput
          label={tx("文本值")}
          value={typeof value === "string" ? value : ""}
          invalid={Number.isNaN(value)}
          theme={theme}
          multiline
          onChange={text => {
            edited.current.add("string");
            last.current = text;
            change(text);
          }}
        />
        {Number.isNaN(value) && <>
          <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>
            {tx("请输入文本，或选择使用空文本。")}
          </Text>
          <View style={{ alignSelf: "flex-start" }}>
            <RuleButton label={tx("使用空文本")} theme={theme} onPress={() => {
              last.current = "";
              change("");
            }} />
          </View>
        </>}
      </View>
    )}
    {mode === "number" && (
      <View style={{ gap: 4 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{tx("数字值")}</Text>
        <RuleInput
          label={tx("数字值")}
          value={numberDraft}
          theme={theme}
          monospace
          invalid={invalidNumber}
          onChange={text => {
            edited.current.add("number");
            setNumberDraft(text);
            const parsed: Literal = parseMetadataNumber(text);
            last.current = parsed;
            change(parsed);
          }}
        />
        {invalidNumber && (
          <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>
            {tx("请输入有效数字。")}
          </Text>
        )}
      </View>
    )}
    {mode === "boolean" && (
      <View style={{ gap: 4 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{tx("布尔值")}</Text>
        <SegmentedControl<"true" | "false" | "">
          label={tx("布尔值")}
          value={typeof value === "boolean" ? (value ? "true" : "false") : ""}
          theme={theme}
          options={[
            { value: "true", label: tx("真 (true)") },
            { value: "false", label: tx("假 (false)") },
          ]}
          onValueChange={next => {
            const parsed = next === "true";
            last.current = parsed;
            change(parsed);
          }}
        />
        {Number.isNaN(value) && <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>
          {tx("请选择真或假。")}
        </Text>}
      </View>
    )}
    {mode === "json" && (
      <View style={{ gap: 4 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{tx("JSON 值（对象、数组或其他有效 JSON）")}</Text>
        <RuleInput label={tx("JSON 值")} value={jsonDraft} theme={theme} multiline monospace invalid={invalidJson}
          onChange={text => {
            edited.current.add("json");
            setJsonDraft(text);
            // Keep incomplete JSON in the editor and make the enclosing rule invalid until corrected.
            let parsed: Literal = NaN;
            try { parsed = JSON.parse(text) ?? NaN; } catch { /* Input can be incomplete while typing. */ }
            last.current = parsed;
            change(parsed);
          }} />
        {invalidJson && <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>
          {jsonDraft.trim() === "null" ? tx("请在键操作中选择删除此键。") : tx("请输入有效的 JSON 值。")}
        </Text>}
      </View>
    )}
  </View>;
}

export function initialMetadataKey(patch: MetadataPatch): string {
  return Object.keys(patch).length ? "" : "status";
}

export function MetadataEditor({ patch, fieldIds, event, theme, change, keyDraft, scope }: {
  patch: MetadataPatch; fieldIds: string[]; theme: Theme; change(patch: MetadataPatch): void; scope: PendingFieldScope;
  event?: HookEvent;
  keyDraft?: { value: string; onChange(value: string): void; onAdded?(): void };
}) {
  const { tx, locale } = useI18n();
  const pendingInputs = useContext(PendingRuleInputContext);
  const [localName, setLocalName] = useState(() => initialMetadataKey(patch));
  const name = keyDraft?.value ?? localName;
  const setName = keyDraft?.onChange ?? setLocalName;
  const fullName = CUSTOM_METADATA_PREFIX + name.trim();
  const duplicate = Object.hasOwn(patch, fullName);
  return <View style={{ gap: 10 }}>
    {Object.entries(patch).map(([key, spec]) => {
      const fieldScope = [...scope, key];
      const clearField = () => pendingInputs?.set(pendingFieldId(fieldScope), undefined);
      const deleting = spec.kind === "literal" && spec.value === null;
      const update = (next: ValueSpec) => change({ ...patch, [key]: next });
      return <RuleCard key={key} theme={theme}>
        <Text selectable style={{ color: theme.colors.foreground, fontFamily: "monospace", fontSize: 12, fontWeight: "600" }}>{key}</Text>
        <View style={{ gap: 4 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("键操作")}</Text>
          <SegmentedControl label={tx("键操作")} value={deleting ? "delete" : "write"} theme={theme}
            options={[{ value: "write", label: tx("写入或替换") }, { value: "delete", label: tx("删除此键") }]}
            onValueChange={kind => { if ((kind === "delete") !== deleting) { clearField(); update({ kind: "literal", value: kind === "delete" ? null : "" }); } }} />
        </View>
        {deleting ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{tx(event === "workspaceCreating"
          ? "动作执行时将从工作区元数据中删除此键。"
          : "动作执行时将从会话元数据中删除此键。")}</Text> :
          <ValueSourceEditor scope={fieldScope} label={tx("元数据值")} value={spec} expectedType="json" fieldIds={fieldIds} event={event} theme={theme} change={update}
            literalControl={spec.kind === "literal" && <MetadataLiteralInput theme={theme} value={spec.value} change={value => update({ kind: "literal", value })} />} />}
        <View style={{ flexDirection: "row" }}>
          <RuleButton label={tx("移除此项配置")} theme={theme} onPress={() => {
            clearField();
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
          if (keyDraft?.onAdded) keyDraft.onAdded();
          else setName("");
        }} />
      </View>
      {duplicate && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("该键已在此动作中。")}</Text>}
    </View>
  </View>;
}
