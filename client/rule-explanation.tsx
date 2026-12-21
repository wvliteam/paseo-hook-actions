import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { isPresence } from "../shared/event-catalog";
import type { explainRuleSample, PreviewTiming, RulePreviewRow } from "../shared/rule-explanation";
import { useI18n } from "./i18n";
import { RuleCard } from "./rule-form";
import { fieldChoice, operatorChoice } from "./select-copy";
import { AlertBanner, CountPill, StatusPill } from "./ui-primitives";

type Theme = PluginSurfaceProps["theme"];
type Preview = ReturnType<typeof explainRuleSample>;
const statuses = {
  invalid: "失效引用",
  skipped: "跳过",
  first: "首条命中",
  shadowed: "匹配，优先级较低",
  due: "到期触发",
};
const failureReasons = {
  comparison: "样例值不满足比较条件",
  missing: "样例未提供字段值",
  unavailable: "当前时机或样例不提供此字段",
  invalid: "样例字段值无效或超限",
  "invalid-condition": "条件的比较值或运算符无效",
  "error-code-evidence": "错误文本含有要排除的错误码",
};

function IssueText({ issue }: { issue: Extract<RulePreviewRow, { status: "invalid" }>["issue"] }) {
  const { tx, builtin } = useI18n();
  if (issue.kind === "action-config") return builtin(issue.reason);
  if (issue.kind === "shared-list") return tx("找不到共享动作链 {{p0}}", { p0: issue.id });
  if (issue.kind === "target") return issue.reason ? builtin(issue.reason) : tx("动作目标 {{id}} 不存在或类型不匹配", { id: issue.id });
  const values = { id: issue.shortcutId, reason: builtin(issue.reason) };
  return issue.actionListId
    ? tx("共享动作链 {{list}} 中的命名动作 {{id}} 不可用（{{reason}}）", { ...values, list: issue.actionListId })
    : tx("命名动作 {{id}} 不可用（{{reason}}）", values);
}

function PreviewRow({ row, event, theme }: { row: RulePreviewRow; event: PreviewTiming; theme: Theme }) {
  const { tx, locale, builtin } = useI18n();
  const { colors } = theme;
  const selected = row.status === "first" || row.status === "due";
  const color = selected ? colors.statusSuccess : row.status === "shadowed" ? colors.statusWarning :
    row.status === "invalid" ? colors.statusDanger : colors.foregroundMuted;
  const detailStyle = { color: colors.foregroundMuted, fontSize: 12, lineHeight: 18, minWidth: 0 };
  const label = row.status === "invalid" && row.issue.kind === "action-config" ? "动作配置无效" : statuses[row.status];
  const conditions = row.status === "skipped" ? row.conditionFailures : undefined;
  return <View style={{ gap: 4, paddingTop: 8, borderTopWidth: 1, borderTopColor: colors.border, minWidth: 0 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", minWidth: 0, gap: 6 }}>
      <StatusPill label={tx(label)} color={color} muted={row.status === "skipped"} theme={theme} />
      <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: selected ? "600" : "500", flexShrink: 1, minWidth: 0 }}>
        {row.displayName && row.displayName !== row.id ? `${row.displayName} · ${row.id}` : row.id}
      </Text>
    </View>
    {row.status === "invalid"
      ? <Text style={detailStyle}><IssueText issue={row.issue} /></Text>
      : row.reason && <Text style={detailStyle}>{builtin(row.reason)}</Text>}
    {row.status === "shadowed" && <Text style={detailStyle}>{tx("被 {{rule}} 遮挡", { rule: row.winnerId })}</Text>}
    {row.status === "skipped" && row.legacyMismatch && <Text style={detailStyle}>
      {tx(row.legacyMismatch === "code" ? "旧版错误码条件未匹配" : "旧版错误文本条件未匹配")}
    </Text>}
    {conditions?.map(({ group, position, predicate, reason }) => {
      const field = fieldChoice(predicate.field, event, locale).label;
      const operator = operatorChoice(predicate.field, predicate.op, event, locale).label;
      const operand = isPresence(predicate.op) ? "" : " " + (JSON.stringify(predicate.value) ?? "∅");
      return <Text key={group} style={detailStyle}>
        {tx("第 {{group}} 组 · 第 {{position}} 项", { group, position })} · {field} {operator}{operand} · {tx(failureReasons[reason])}
      </Text>;
    })}
  </View>;
}

export function RulePreviewResults({
  result,
  event,
  theme,
  enabled = true,
  basisLabel,
}: {
  result: Preview;
  event: PreviewTiming;
  theme: Theme;
  enabled?: boolean | null;
  basisLabel?: string;
}) {
  const { tx } = useI18n();
  return <RuleCard theme={theme}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>{tx("规则评估结果")}</Text>
      {(!!basisLabel || enabled === false) && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", maxWidth: "100%", flexShrink: 1, minWidth: 0, gap: 6 }}>
          {!!basisLabel && <CountPill theme={theme}>{basisLabel}</CountPill>}
          {enabled === false && <StatusPill label={tx("总开关已关闭 · 不会执行")} color={theme.colors.statusWarning} theme={theme} />}
        </View>
      )}
    </View>
    {result.independent && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
      {tx("使用样例的等待时长判断哪几条规则已到期。每条规则可对同一请求或轮次独立触发一次。")}
    </Text>}
    {!result.independent && result.matchCount > 1 && result.firing[0] && <AlertBanner tone="warning" theme={theme}>
      {tx("样例优先级冲突。当前有 {{count}} 条规则匹配，按顺序选择 {{rule}}。", { count: result.matchCount, rule: result.firing[0].id })}
    </AlertBanner>}
    {result.rows.length ? result.rows.map(row => <PreviewRow key={row.id} row={row} event={event} theme={theme} />) :
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx(event === "failed" ? "暂无失败规则" : "暂无事件规则")}</Text>}
  </RuleCard>;
}
