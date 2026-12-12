import { useMemo, useState } from "react";
import { Platform, Pressable, Text, TextInput, View } from "react-native";
import type { PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { eventNames, hookEvents } from "../shared/event-catalog";
import type { HistoryFilter } from "../shared/history-filter";
import type { Execution } from "../shared/hook-actions";
import { diagnosticJson, historyBoundary } from "./history-diagnostics";
import { useI18n } from "./i18n";
import { copyToClipboard, downloadJson, supportsLocalFiles } from "./rule-files";
import { accentTextColor, isHovered, UiButton, withAlpha } from "./ui-primitives";

type Theme = PluginAgentPanelProps["theme"];
const line = { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 } as const;
const states = [
  ["all", "全部状态"], ["confirmed", "已完成"], ["settled", "已解除/已结束"],
  ["failed", "失败"], ["uncertain", "待核对/进行中"], ["skipped", "已跳过/取消"],
] as const;

export function HistoryControls({ rows, theme, filter, change, partial, hasMore, loading }: {
  rows: Execution[]; theme: Theme; filter: HistoryFilter; change(next: HistoryFilter): void;
  partial: boolean; hasMore: boolean; loading: boolean;
}) {
  const { tx } = useI18n();
  const { colors } = theme;
  const [advanced, setAdvanced] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [ruleId, setRuleId] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [error, setError] = useState("");
  const events = new Set<Execution["event"]>(advanced ? ["failed", ...hookEvents] : rows.map(row => row.event));
  if (filter.event) events.add(filter.event as Execution["event"]);
  const applied = [filter.ruleId, filter.from !== undefined ? new Date(filter.from).toLocaleString() : "",
    filter.to !== undefined ? new Date(filter.to).toLocaleString() : ""];
  const update = (next: HistoryFilter) => { setExporting(false); change(next); };
  const clear = () => {
    setRuleId(""); setStart(""); setEnd(""); setError(""); update({});
  };
  const apply = () => {
    const from = historyBoundary(start, false);
    const to = historyBoundary(end, true);
    if (Number.isNaN(from) || Number.isNaN(to)) return setError("日期或时间无效，请检查格式。");
    if (from !== undefined && to !== undefined && from > to) return setError("开始时间不能晚于结束时间。");
    setError("");
    update({ ...filter, ruleId: ruleId.trim() || undefined, from, to });
  };
  const field = (label: string, value: string, onChange: (value: string) => void, placeholder: string) =>
    <View style={{ flexGrow: 1, flexBasis: 145, gap: 4, minWidth: 0 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
      <TextInput value={value} accessibilityLabel={label} placeholder={placeholder} placeholderTextColor={colors.foregroundMuted}
        autoCorrect={false} autoCapitalize="none" onChangeText={v => { setError(""); onChange(v); }}
        style={{ minHeight: 38, fontSize: 13, paddingHorizontal: 9, borderRadius: 7, borderWidth: 1,
          borderColor: colors.border, backgroundColor: colors.surface0, color: colors.foreground }} />
    </View>;
  return <View style={{ gap: 8 }}>
    <View style={line}>
      <FilterChip selected={!filter.event} label={tx("全部")} theme={theme} onPress={() => update({ ...filter, event: undefined })} />
      {[...events].map(event => <FilterChip key={event} selected={filter.event === event}
        label={tx(eventNames[event])} theme={theme} onPress={() => update({ ...filter, event })} />)}
    </View>
    <View style={line}>
      {states.map(([value, label]) => <FilterChip key={value} selected={(filter.state ?? "all") === value}
        label={tx(label)} theme={theme} onPress={() => update({ ...filter, state: value === "all" ? undefined : value })} />)}
    </View>
    <View style={line}>
      <UiButton theme={theme} label={tx(advanced ? "收起筛选" : "更多筛选")} onPress={() => setAdvanced(!advanced)} />
      {(advanced || filter.event || filter.state || applied.some(Boolean)) &&
        <UiButton theme={theme} label={tx("清空筛选")} onPress={clear} />}
      <UiButton theme={theme} label={tx(exporting ? "收起诊断" : "导出诊断")} disabled={!rows.length || loading}
        onPress={() => setExporting(!exporting)} />
    </View>
    {advanced && <View style={{ gap: 7 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
        {tx("按本地执行开始时间查询。日期可加时分，结束时间包含所填的整天或整分钟。")}
      </Text>
      <View style={line}>
        {field(tx("规则标识"), ruleId, setRuleId, tx("精确匹配，留空不限"))}
        {field(tx("开始时间"), start, setStart, "YYYY-MM-DD HH:mm")}
        {field(tx("结束时间"), end, setEnd, "YYYY-MM-DD HH:mm")}
      </View>
      {!!error && <Text accessibilityRole="alert" style={{ fontSize: 12, color: colors.statusDanger }}>{tx(error)}</Text>}
      <View style={line}><UiButton theme={theme} label={tx("应用筛选")} onPress={apply} /></View>
    </View>}
    {applied.some(Boolean) && <Text selectable style={{ color: colors.foregroundMuted, fontSize: 12 }}>
      {[filter.ruleId && tx("规则标识") + " " + filter.ruleId, applied[1] && tx("开始时间") + " " + applied[1],
        applied[2] && tx("结束时间") + " " + applied[2]].filter(Boolean).join(" · ")}
    </Text>}
    {exporting && rows.length > 0 && <DiagnosticExport rows={rows} theme={theme} partial={partial} hasMore={hasMore} />}
  </View>;
}

function DiagnosticExport({ rows, theme, partial, hasMore }: { rows: Execution[]; theme: Theme; partial: boolean; hasMore: boolean }) {
  const { tx } = useI18n();
  const toast = useToast();
  const json = useMemo(() => diagnosticJson(rows, partial, hasMore), [rows, partial, hasMore]);
  const { colors } = theme;
  return <View style={{ gap: 7 }}>
    <Text style={{ color: colors.foreground, fontSize: 12, lineHeight: 18 }}>
      {tx("仅导出当前已加载的 {{p0}} 条记录。包含规则标识，不含原始错误、提示词或连接配置。", { p0: rows.length })}
    </Text>
    {(partial || hasMore) && <Text style={{ color: colors.statusWarning, fontSize: 12 }}>
      {tx(partial ? "部分记录读取失败，导出内容不完整。" : "还有未加载的记录，可继续加载后再导出。")}
    </Text>}
    <TextInput accessibilityLabel={tx("诊断 JSON")} multiline readOnly selectTextOnFocus value={json}
      style={{ height: 144, color: colors.foreground, backgroundColor: colors.surface0, padding: 9,
        borderRadius: 7, borderWidth: 1, borderColor: colors.border, fontFamily: "monospace", fontSize: 11 }} />
    <View style={line}>
      <UiButton theme={theme} label={tx("复制 JSON")} onPress={async () => {
        const copied = await copyToClipboard(json);
        toast.show(copied ? tx("已复制诊断摘要") : tx("当前环境不支持自动复制，请手动选择复制"),
          { variant: copied ? "success" : "info" });
      }} />
      {supportsLocalFiles && <UiButton theme={theme} label={tx("下载 JSON")} onPress={() => {
        try { downloadJson(json, "paseo-hook-actions-diagnostics.json"); }
        catch { toast.show(tx("文件操作失败，请使用复制或粘贴。"), { variant: "error" }); }
      }} />}
    </View>
  </View>;
}

function FilterChip({
  label,
  selected,
  theme,
  onPress,
}: {
  label: string;
  selected: boolean;
  theme: PluginAgentPanelProps["theme"];
  onPress(): void;
}) {
  const colors = theme.colors;
  const activeText = accentTextColor(theme);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      {...(Platform.OS === "web" ? { "aria-pressed": selected } : {})}
      onPress={onPress}
      style={state => {
        const hovered = isHovered(state);
        return {
          minHeight: 30,
          justifyContent: "center",
          paddingHorizontal: 10,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: selected ? withAlpha(colors.accent, 0.45) : colors.border,
          backgroundColor: state.pressed
            ? colors.surface2
            : selected
              ? withAlpha(colors.accent, 0.12)
              : hovered
                ? colors.surface1
                : colors.surface0,
        };
      }}
    >
      <Text style={{ color: selected ? activeText : colors.foregroundMuted, fontSize: 12, fontWeight: selected ? "600" : "500" }}>
        {label}
      </Text>
    </Pressable>
  );
}
