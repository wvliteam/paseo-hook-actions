import { useMemo, useState, type ReactNode } from "react";
import { useQuery, type QueryKey } from "@tanstack/react-query";
import { Platform, Pressable, Text, TextInput, View } from "react-native";
import type { PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { eventNames, hookEvents } from "../shared/event-catalog";
import type { HistoryFilter } from "../shared/history-filter";
import type { Execution } from "../shared/hook-actions";
import { diagnosticJson, failureLabels, historyBoundary } from "./history-diagnostics";
import {
  averageStepDuration,
  orderRuleStatistics,
  readRuleStatistics,
  type RuleStatistics,
  type StatisticsOrder,
} from "./history-statistics";
import type { HistoryPage } from "../shared/contracts";
import { useI18n } from "./i18n";
import { copyToClipboard, downloadJson, supportsLocalFiles } from "./rule-files";
import { accentTextColor, isHovered, UiButton, withAlpha } from "./ui-primitives";

type Theme = PluginAgentPanelProps["theme"];
const line = { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 } as const;
const states = [
  ["all", "全部状态"], ["confirmed", "已完成"], ["settled", "已解除/已结束"],
  ["failed", "失败"], ["uncertain", "待核对/进行中"], ["skipped", "已跳过/取消"],
] as const;

function historyInputStyle(colors: Theme["colors"]) {
  return {
    minHeight: 40,
    fontSize: 13,
    paddingHorizontal: 9,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface0,
    color: colors.foreground,
  };
}

export function HistoryControls({
  rows, theme, filter, filtered, change, ruleId, setRuleId, exporting, toggleExport, partial, hasMore, loading,
  showStatistics, toggleStatistics, returnToStatistics, statistics,
}: {
  rows: Execution[];
  theme: Theme;
  filter: HistoryFilter;
  filtered: boolean;
  change(next: HistoryFilter): void;
  ruleId: string;
  setRuleId(value: string): void;
  exporting: boolean;
  toggleExport(): void;
  partial: boolean;
  hasMore: boolean;
  loading: boolean;
  showStatistics: boolean;
  toggleStatistics(): void;
  returnToStatistics?(): void;
  statistics: ReactNode;
}) {
  const { tx } = useI18n();
  const { colors } = theme;
  const [advanced, setAdvanced] = useState(false);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [error, setError] = useState("");
  const events = new Set<Execution["event"]>(advanced ? ["failed", ...hookEvents] : rows.map(row => row.event));
  if (filter.event) events.add(filter.event as Execution["event"]);
  const applied: string[] = [];
  if (filter.ruleId) applied.push(`${tx("规则标识")} ${filter.ruleId}`);
  if (filter.from !== undefined) applied.push(`${tx("开始时间")} ${new Date(filter.from).toLocaleString()}`);
  if (filter.to !== undefined) applied.push(`${tx("结束时间")} ${new Date(filter.to).toLocaleString()}`);

  const enteredRuleId = ruleId.trim() || undefined;
  const from = historyBoundary(start, /* end */ false);
  const to = historyBoundary(end, /* end */ true);
  const pendingChanges = enteredRuleId !== filter.ruleId || from !== filter.from || to !== filter.to;
  const clear = () => {
    setRuleId("");
    setStart("");
    setEnd("");
    setError("");
    change({});
  };
  const apply = () => {
    if (Number.isNaN(from) || Number.isNaN(to)) return setError("日期或时间无效，请检查格式。");
    if (from !== undefined && to !== undefined && from > to) return setError("开始时间不能晚于结束时间。");
    setError("");
    change({ ...filter, ruleId: enteredRuleId, from, to });
  };
  const field = (label: string, value: string, onChange: (value: string) => void, placeholder: string) =>
    <View style={{ flexGrow: 1, flexBasis: 145, gap: 4, minWidth: 0 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
      <TextInput value={value} accessibilityLabel={label} placeholder={placeholder} placeholderTextColor={colors.foregroundMuted}
        autoCorrect={false} autoCapitalize="none" onChangeText={v => { setError(""); onChange(v); }}
        style={historyInputStyle(colors)} />
    </View>;
  return <View style={{ gap: 8 }}>
    <View style={line}>
      <FilterChip selected={!filter.event} label={tx("全部")} theme={theme} onPress={() => change({ ...filter, event: undefined })} />
      {[...events].map(event => <FilterChip key={event} selected={filter.event === event}
        label={tx(eventNames[event])} theme={theme} onPress={() => change({ ...filter, event })} />)}
    </View>
    <View style={line}>
      {states.map(([value, label]) => <FilterChip key={value} selected={(filter.state ?? "all") === value}
        label={tx(label)} theme={theme} onPress={() => change({ ...filter, state: value === "all" ? undefined : value })} />)}
    </View>
    <View style={line}>
      <UiButton theme={theme} label={tx(advanced ? "收起筛选" : "更多筛选")} onPress={() => setAdvanced(!advanced)} />
      {(advanced || pendingChanges || filtered) &&
        <UiButton theme={theme} label={tx("清空筛选")} onPress={clear} />}
      {returnToStatistics &&
        <UiButton theme={theme} label={tx("返回规则统计")} onPress={returnToStatistics} />}
      <UiButton
        theme={theme}
        label={tx(showStatistics ? "收起统计" : "规则统计")}
        disabled={!showStatistics && (!rows.length || loading)}
        onPress={toggleStatistics}
      />
      <UiButton theme={theme} label={tx(exporting ? "收起诊断" : "导出诊断")} disabled={!rows.length || loading}
        onPress={toggleExport} />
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
    {pendingChanges && <Text style={{ color: colors.statusWarning, fontSize: 12 }}>
      {tx("筛选更改尚未应用。")}
    </Text>}
    {applied.length > 0 && <Text selectable style={{ color: colors.foregroundMuted, fontSize: 12 }}>
      {applied.join(" · ")}
    </Text>}
    {statistics}
    {exporting && rows.length > 0 && <DiagnosticExport rows={rows} theme={theme} partial={partial} hasMore={hasMore} />}
  </View>;
}

export type RuleHistorySelection = { ruleId: string; state?: "failed" };

const statisticsOrders = [
  { value: "recent", label: "最近执行优先" },
  { value: "failed", label: "失败次数最多" },
  { value: "duration", label: "平均步骤耗时最长" },
] as const;

export function HistoryStatistics({
  theme, queryKey, loadedPages, loadNextPage, partial, historyError, order, changeOrder, search, changeSearch, filterByRule,
}: {
  order: StatisticsOrder;
  changeOrder(order: StatisticsOrder): void;
  search: string;
  changeSearch(value: string): void;
  filterByRule(selection: RuleHistorySelection): void;
  theme: Theme;
  queryKey: QueryKey;
  loadedPages: HistoryPage[];
  loadNextPage(cursor: string): Promise<HistoryPage>;
  partial: boolean;
  historyError: boolean;
}) {
  const { tx } = useI18n();
  const { colors } = theme;
  const statistics = useQuery({
    queryKey,
    enabled: !historyError,
    queryFn: ({ signal }) => readRuleStatistics({ loadedPages, loadNextPage, signal }),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const statisticsError = historyError || statistics.isError;
  const rules = statistics.data?.rules ?? [];
  const term = search.trim().toLowerCase();
  const matchingRules = term ? rules.filter(rule => rule.ruleId.toLowerCase().includes(term)) : rules;
  return <View style={{ gap: 6 }}>
      {statisticsError && <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>
        {tx("无法读取规则统计，请刷新记录后重试。")}
      </Text>}
      {!statistics.data && !statisticsError && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
        {tx("正在统计匹配的记录…")}
      </Text>}
      {statistics.data && !historyError && <>
        {(statistics.data.partial || partial) && <Text accessibilityRole="alert" style={{ color: colors.statusWarning, fontSize: 12 }}>
          {tx("部分记录读取失败，统计结果不完整。")}
        </Text>}
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
          {tx("统计本会话中符合筛选条件的留存记录。执行次数扣除已跳过和已取消的记录。失败率为失败次数除以已完成和失败次数之和。平均步骤耗时仅计入有实测耗时的步骤。")}
        </Text>
        {(rules.length > 1 || !!search) && <View style={line}>
          <TextInput
            value={search}
            accessibilityLabel={tx("搜索规则统计")}
            placeholder={tx("搜索规则统计")}
            placeholderTextColor={colors.foregroundMuted}
            autoCorrect={false}
            autoCapitalize="none"
            onChangeText={changeSearch}
            style={[historyInputStyle(colors), { flex: 1, minWidth: 0 }]}
          />
          {!!search && <UiButton theme={theme} label={tx("清空搜索")} onPress={() => changeSearch("")} />}
        </View>}
        {rules.length > 1 && <View style={line}>
          {statisticsOrders.map(option => <FilterChip
            key={option.value}
            theme={theme}
            label={tx(option.label)}
            selected={order === option.value}
            onPress={() => changeOrder(option.value)}
          />)}
        </View>}
        {!!term && matchingRules.length === 0 && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {tx("没有匹配的规则")}
        </Text>}
        {orderRuleStatistics(matchingRules, order).map(rule => <RuleStatisticsRow
          key={rule.ruleId}
          rule={rule}
          theme={theme}
          filterByRule={filterByRule}
        />)}
      </>}
  </View>;
}

function RuleStatisticsRow({ rule, theme, filterByRule }: {
  rule: RuleStatistics;
  theme: Theme;
  filterByRule(selection: RuleHistorySelection): void;
}) {
  const { tx, locale } = useI18n();
  const { colors } = theme;
  const outcomes = rule.confirmed + rule.failed;
  let failureRate = tx("失败率暂无数据");
  if (outcomes > 0) {
    const percent = (rule.failed / outcomes).toLocaleString(locale, { style: "percent", maximumFractionDigits: 1 });
    failureRate = tx("失败率 {{rate}}（{{failed}}/{{outcomes}}）", { rate: percent, failed: rule.failed, outcomes });
  }
  let duration = tx("暂无实测步骤耗时");
  const measuredAverage = averageStepDuration(rule);
  if (measuredAverage !== undefined) {
    const average = measuredAverage.toLocaleString(locale, { maximumFractionDigits: 1 });
    duration = tx("平均步骤耗时 {{average}} 毫秒（{{count}} 步）", { average, count: rule.measuredSteps });
  }
  return <View style={{ gap: 4, borderTopWidth: 1, borderColor: colors.border, paddingTop: 6 }}>
    <Text selectable style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>{rule.ruleId || tx("无规则标识")}</Text>
    <View style={line}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{tx("共 {{count}} 条记录", { count: rule.total })}</Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
        {tx("执行 {{executions}} 次，跳过或取消 {{skipped}} 次", { executions: rule.total - rule.skipped, skipped: rule.skipped })}
      </Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{failureRate}</Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{duration}</Text>
    </View>
    {rule.failed > 0 && <View style={line}>
      {Object.entries(rule.failureCounts).map(([category, count]) => (
        <Text key={category} style={{ color: colors.foreground, fontSize: 12 }}>
          {tx(failureLabels[category as keyof typeof failureLabels])} × {count}
        </Text>
      ))}
    </View>}
    {!!rule.ruleId && <View style={line}>
      <UiButton
        theme={theme}
        label={tx("查看记录")}
        accessibilityLabel={tx("查看规则 {{id}} 的记录", { id: rule.ruleId })}
        onPress={() => filterByRule({ ruleId: rule.ruleId })}
      />
      {rule.failed > 0 && <UiButton
        theme={theme}
        label={tx("查看失败记录")}
        accessibilityLabel={tx("查看规则 {{id}} 的失败记录", { id: rule.ruleId })}
        onPress={() => filterByRule({ ruleId: rule.ruleId, state: "failed" })}
      />}
    </View>}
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
        borderRadius: 8, borderWidth: 1, borderColor: colors.border, fontFamily: "monospace", fontSize: 11 }} />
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
