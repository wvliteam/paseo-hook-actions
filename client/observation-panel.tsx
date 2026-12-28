import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useAgents, useRpc } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { ActionTemplate } from "../shared/action-templates";
import { hasIndependentThresholds } from "../shared/event-catalog";
import type { HookConfig } from "../shared/hook-actions";
import { observeRulesRpc, type ObservationEntry, type ObservationReasonCode, type ObservationSample, type ObservationState } from "../shared/rule-observation";
import { useI18n } from "./i18n";
import { compareObservedDraft, type ObservedPreview } from "./observed-rule-preview";
import { RuleInput } from "./rule-form";
import { RuleSelect } from "./rule-select";
import { actionSizeForLayout, AlertBanner, isHovered, StatusPill, UI_FONT, UI_RADIUS, UiButton } from "./ui-primitives";

type Theme = PluginSurfaceProps["theme"];
const messages = {
  heading: ["本会话规则观察", "Observe rules in this session"],
  scope: ["只记录本会话的近期判定，不改变正常执行。观察自动过期；不会载入历史。没有记录不代表没有发生事件。", "Records recent decisions in this session without changing live execution. Observation expires automatically and does not load history. No records is not proof that no events occurred."],
  privacy: ["不记录聊天、错误原文、工具参数或凭据。", "Does not record chats, raw errors, tool arguments, or credentials."],
  start: ["开始限时观察", "Start timed observation"],
  stop: ["停止观察", "Stop observation"],
  refresh: ["刷新观察记录", "Refresh observation"],
  active: ["观察中，结束于", "Observing until"],
  off: ["未开启或已过期", "Off or expired"],
  capacity: ["同时观察的会话已达上限。", "The concurrent observation limit has been reached."],
  empty: ["本次观察尚无记录。", "Nothing has been recorded in this observation yet."],
  failure: ["无法读取或更新观察状态，请重试。", "Could not read or update observation. Try again."],
  stopUnverified: ["未能确认是否已停止，请手动刷新核对。", "Could not verify that observation stopped. Refresh to check."],
  assumeEnabled: ["当前总开关已关闭，实际不会执行。以下是假定开启后的只读试算，不会更改设置。", "Automatic rules are off and will not run. This read-only comparison assumes they are on and does not change settings."],
  missingTurn: ["样本缺少稳定轮次标识，运行时会跳过这个纯反馈规则。", "The sample has no stable turn ID. At runtime this feedback-only rule would be skipped."],
  received: ["已收到事件", "Event observed"],
  disabled: ["自动规则关闭", "Automatic rules disabled"],
  background: ["已跳过后台会话", "Background session skipped"],
  "no-match": ["无符合规则", "No matching rule"],
  "budget-exhausted": ["判定预算用尽，未确认结果", "Evaluation budget exhausted; result unknown"],
  deduplicated: ["重复事件，未再次执行", "Duplicate event; did not run again"],
  selected: ["已选中规则", "Rule selected"],
  "rule-skipped": ["规则不符合或不可用", "Rule did not qualify or is unavailable"],
  "lower-priority": ["筛选已结束，未评估低优先级规则", "Selection finished; lower-priority rule not evaluated"],
  terminal: ["已记录执行结果", "Execution outcome recorded"],
  started: ["开始执行（并非已完成）", "Started (not completed)"],
  delegated: ["交给已有流程", "Passed to an existing workflow"],
  blocked: ["本次跳过", "Skipped this time"],
  deferred: ["延后", "Deferred"],
  expandEvent: ["展开事件", "Expand event"],
  collapseEvent: ["收起事件", "Collapse event"],
  compare: ["用真实观察样本比较", "Compare with an observed sample"],
  compareNote: ["只比较当前已保存规则与草稿，不重放，不调用模型、Webhook 或权限操作；缺失信息会标为无法判定。", "Compares the currently saved rules with the draft. No replay, model calls, webhooks, or permission actions. Missing information is reported as indeterminate."],
  example: ["观察样本（仅本会话）", "Observed sample (this session only)"],
  session: ["当前宿主会话", "Session on this host"],
  searchSession: ["按会话标题或 ID 搜索", "Search by session title or ID"],
  noSearchResults: ["没有匹配的会话。", "No matching sessions."],
  choose: ["选择会话", "Choose a session"],
  noSession: ["当前宿主没有可用前台会话。", "No foreground sessions are available on this host."],
  compareUnavailable: ["保存的规则或动作库不可用，无法比较。", "Saved rules or action library unavailable; cannot compare."],
  read: ["读取观察样本", "Read observed samples"],
  noSample: ["没有可用样本。请先在该会话的规则执行状态中开启观察，等待轮次结束、收到请求或达到提醒阈值。", "No sample available. Start observation in this session's rule execution panel and wait for a turn to end, a request to arrive, or a reminder threshold to be reached."],
  compareAll: ["批量试算全部样本", "Compare all samples"],
  compareOne: ["返回单条试算", "Back to one sample"],
  changed: ["有变化", "Changed"],
  unchanged: ["无变化", "Unchanged"],
  indeterminate: ["无法判定", "Indeterminate"],
  due: ["符合条件的提醒规则", "Matching reminder rules"],
  dueChanged: ["提醒规则的匹配结果或动作已变化", "Reminder match or actions changed"],
  reminderNote: ["每条提醒规则独立匹配。试算只核对样本中的条件，不核对提醒是否已经触发。", "Each reminder rule matches independently. This checks the sample conditions only. It does not check whether reminders have already fired."],
  requestKind: ["请求种类", "Request kind"],
  waitMinutes: ["等待时长（分钟）", "Wait time (minutes)"],
  saved: ["当前已保存规则", "Currently saved rules"],
  draft: ["当前草稿", "Current draft"],
  ruleChanged: ["草稿命中的规则已变化", "The rule match has changed"],
  listChanged: ["共享动作链引用已变化", "Shared action chain reference changed"],
  reordered: ["动作顺序已变化", "Action order changed"],
  added: ["草稿新增步骤", "Added in draft"],
  removed: ["草稿移除步骤", "Removed in draft"],
  parametersChanged: ["草稿步骤参数已变化", "Draft step parameters changed"],
  typeChanged: ["草稿步骤类型已变化", "Draft step type changed"],
  unknown: ["无法判定：样本字段、动作配置或优先级证据不足。", "Indeterminate: insufficient sample fields, action configuration, or priority evidence."],
  none: ["没有匹配规则", "No matching rule"],
  match: ["首条匹配（不保证能执行）", "First match (does not guarantee execution)"],
  recorded: ["观察时的判定（并非本次试算）", "Observed decisions (not this simulation)"],
  revision: ["判定修订", "Rule revision"],
  showDetails: ["详情", "Details"],
  hideDetails: ["收起详情", "Hide details"],
  failed: ["轮次失败", "Turn failed"],
  completed: ["轮次成功", "Turn completed"],
  permission: ["请求待处理", "Pending request"],
  slowRequest: ["请求等待达阈值", "Request wait threshold reached"],
  slowTurn: ["轮次耗时达阈值", "Turn duration threshold reached"],
} as const;

const reasonMessages = {
  "active-recovery": ["交给已有恢复流程，未启动新的恢复", "Handed to existing recovery; no new recovery started"],
  "consumed-by-existing-flow": ["由已有自动流程接收或核对", "Received or reconciled by an existing workflow"],
  "workspace-mismatch": ["当前工作区与事件归属不一致", "Current workspace does not match the event workspace"],
  "recovery-not-idle": ["会话不能安全开始恢复", "Session is not ready to begin recovery"],
  "last-error-unverified": ["无法核对仍是同一次失败", "Could not verify that this is still the same failure"],
  "input-turn-mismatch": ["当前输入与失败轮次不一致", "Current input does not match the failed turn"],
  "previous-uncertain": ["前次接续结果待核对", "Previous continuation still needs confirmation"],
  "workflow-active": ["已有恢复任务", "A recovery is already in progress"],
  "workflow-tripped": ["恢复已熔断停止", "Recovery was stopped by its circuit breaker"],
  "permission-projection-invalid": ["无法安全读取权限请求字段", "Permission request fields could not be read safely"],
  "permission-request-invalid": ["无法核对权限请求标识", "Permission request identity could not be verified"],
  "permission-schedule-deferred": ["提醒安排暂缓；未重做权限应答", "Reminder scheduling deferred; no permission response replayed"],
  "settings-unavailable": ["暂时无法读取有效规则配置", "Effective rule configuration is temporarily unavailable"],
} as const satisfies Record<ObservationReasonCode, readonly [string, string]>;

function useObservationCopy() {
  const { locale } = useI18n();
  return (key: keyof typeof messages) => messages[key][locale === "en" ? 1 : 0];
}

function formatTime(value: number) {
  return new Date(value).toLocaleTimeString();
}

type Operation = "read" | "start" | "stop";
type PendingObservation = { operation: Operation; silent: boolean };
const READ_RETRY_DELAYS = [500, 1_000, 2_000] as const;
const inactiveWindow = (): ObservationState => ({ state: "off", startedAt: null, expiresAt: null, entries: [] });

function windowIdentity(reply?: ObservationState) {
  return reply?.state === "active" && reply.expiresAt !== null
    ? reply.windowId ?? `${reply.startedAt}:${reply.expiresAt}`
    : undefined;
}

function useObservation(agentId: string, { monitor, pollingEnabled = true }: {
  monitor: boolean;
  pollingEnabled?: boolean;
}) {
  const rpc = useRpc(observeRulesRpc);
  const [reply, setReply] = useState<ObservationState>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Operation>();
  // A tick re-arms one-shot polls even if the underlying adapter reuses a reply object.
  const [poll, setPoll] = useState({ tick: 0, failures: 0, suspended: false });
  const scope = useState<{ request: number; pending?: PendingObservation; window?: string }>(() => ({ request: 0 }))[0];

  useEffect(() => () => { scope.request++; scope.pending = undefined; scope.window = undefined; }, [scope, agentId]);
  const run = async (operation: Operation, expectedWindow?: string) => {
    const silent = expectedWindow !== undefined;
    const pending = scope.pending;
    // Explicit start/stop can supersede a poll but must never be replayed.
    if (!agentId || (pending && (silent || pending.operation !== "read" || operation === "read" && !pending.silent))) return;
    const expectedDeadline = silent ? reply?.expiresAt : undefined;
    if (silent && (scope.window !== expectedWindow || !expectedDeadline || expectedDeadline <= Date.now())) return;
    scope.pending = { operation, silent };
    const serial = ++scope.request;
    if (!silent) setBusy(true);
    try {
      let result = await rpc({ agentId, operation });
      if (serial !== scope.request) return;
      const identity = windowIdentity(result);
      if ((identity && (result.expiresAt ?? 0) <= Date.now()) ||
          (silent && (scope.window !== expectedWindow || (expectedDeadline ?? 0) <= Date.now() ||
            (identity && identity !== expectedWindow)))) result = inactiveWindow();
      scope.window = windowIdentity(result);
      setReply(result);
      setFailed(undefined);
      setPoll(previous => ({ tick: previous.tick + 1, failures: 0, suspended: false }));
    } catch {
      if (serial !== scope.request) return;
      setFailed(operation);
      setPoll(previous => ({
        tick: previous.tick + 1,
        failures: operation === "read" ? previous.failures + 1 : 0,
        suspended: previous.suspended || operation !== "read",
      }));
    } finally {
      if (serial === scope.request) {
        scope.pending = undefined;
        setBusy(false);
      }
    }
  };
  useEffect(() => {
    if (monitor) void run("read");
  }, [monitor, agentId]);
  const expiry = reply?.expiresAt;
  const identity = windowIdentity(reply);
  useEffect(() => {
    if (!identity || expiry == null) return;
    const timer = setTimeout(() => {
      if (scope.window !== identity) return;
      scope.window = undefined;
      // Invalidate any read of this expired window without discarding a user's
      // explicit action that is currently waiting for its own confirmation.
      if (scope.pending?.operation === "read") {
        scope.request++;
        scope.pending = undefined;
        setBusy(false);
      }
      setReply(current => windowIdentity(current) === identity ? inactiveWindow() : current);
    }, Math.max(0, expiry - Date.now()));
    return () => clearTimeout(timer);
  }, [scope, identity, expiry]);
  useEffect(() => {
    if (!pollingEnabled || !identity || expiry == null || poll.suspended || busy) return;
    const delay = poll.failures === 0 ? (monitor ? 3_000 : 5_000) : READ_RETRY_DELAYS[poll.failures - 1];
    // Do not poll solely to discover a new observation, or past the known lease.
    if (delay === undefined || Date.now() + delay >= expiry) return;
    const timer = setTimeout(() => void run("read", identity), delay);
    return () => clearTimeout(timer);
  }, [pollingEnabled, identity, expiry, monitor, busy, poll]);
  return { reply, busy, failed, run };
}

function decisionStyle(entry: ObservationEntry, theme: Theme): { color: string; muted: boolean } {
  const { decision, result } = entry;
  if (decision === "terminal") {
    switch (result) {
      case "recovered":
      case "confirmed":
        return { color: theme.colors.statusSuccess, muted: false };
      case "tripped":
      case "failed":
        return { color: theme.colors.statusDanger, muted: false };
      case "paused":
      case "uncertain":
        return { color: theme.colors.statusWarning, muted: false };
      case "accepted":
      case "settled":
      case "running":
      case "waiting":
        return { color: theme.colors.accent, muted: false };
      default:
        return { color: theme.colors.foregroundMuted, muted: true };
    }
  }
  if (decision === "selected" || decision === "started") {
    return { color: theme.colors.statusSuccess, muted: false };
  }
  if (decision === "blocked" || decision === "deferred" || decision === "budget-exhausted" || decision === "disabled") {
    return { color: theme.colors.statusWarning, muted: false };
  }
  return { color: theme.colors.foregroundMuted, muted: true };
}

function EntryLine({ entry, theme, detailActionSize }: {
  entry: ObservationEntry;
  theme: Theme;
  detailActionSize: number;
}) {
  const t = useObservationCopy();
  const { builtin, locale } = useI18n();
  const [showRevision, setShowRevision] = useState(false);
  const badge = decisionStyle(entry, theme);
  let reasonText = "";
  if (entry.reasonCode) {
    reasonText = reasonMessages[entry.reasonCode][locale === "en" ? 1 : 0];
  } else if (entry.reason) {
    reasonText = builtin(entry.reason);
  }
  const colors = theme.colors;
  return (
    <View
      testID="observation-entry"
      style={{
        gap: 4,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: UI_RADIUS.md,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
      }}
    >
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <Text selectable style={{ color: colors.foregroundMuted, fontFamily: "monospace", fontSize: UI_FONT.caption, fontVariant: ["tabular-nums"] }}>
          {formatTime(entry.at)}
        </Text>
        <StatusPill label={t(entry.decision)} color={badge.color} muted={badge.muted} theme={theme} />
        <Text selectable style={{ color: colors.foreground, fontSize: UI_FONT.helper, fontWeight: "500" }}>
          {entry.event}{entry.correlation === undefined ? "" : ` #${entry.correlation}`}
        </Text>
        {!!entry.ruleId && (
          <Text selectable style={{ color: colors.foreground, fontFamily: "monospace", fontSize: UI_FONT.helper, fontWeight: "600" }}>
            {entry.ruleId}
          </Text>
        )}
        {!!entry.result && (
          <Text selectable style={{ color: colors.foregroundMuted, fontFamily: "monospace", fontSize: UI_FONT.helper }}>
            {entry.result}
          </Text>
        )}
        {!!entry.revision && (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showRevision }}
            aria-expanded={showRevision}
            onPress={() => setShowRevision(v => !v)}
            style={state => {
              let backgroundColor = "transparent";
              if (state.pressed) {
                backgroundColor = colors.surface2;
              } else if (isHovered(state)) {
                backgroundColor = colors.surface0;
              }
              return {
                minWidth: detailActionSize,
                minHeight: detailActionSize,
                alignItems: "center",
                justifyContent: "center",
                paddingHorizontal: 6,
                paddingVertical: 2,
                borderRadius: UI_RADIUS.xs,
                backgroundColor,
              };
            }}
          >
            <Text style={{ color: colors.foregroundMuted, fontSize: UI_FONT.caption, fontWeight: "500" }}>
              {t(showRevision ? "hideDetails" : "showDetails")}
            </Text>
          </Pressable>
        )}
      </View>
      {!!reasonText && (
        <Text selectable style={{ color: colors.foregroundMuted, fontSize: UI_FONT.helper, lineHeight: 18 }}>
          {reasonText}
        </Text>
      )}
      {showRevision && !!entry.revision && (
        <Text selectable style={{ color: colors.foregroundMuted, fontFamily: "monospace", fontSize: UI_FONT.caption, lineHeight: 16 }}>
          {t("revision")} {entry.revision.slice(0, 12)}
        </Text>
      )}
    </View>
  );
}

type ObservationGroupRows = { key: string; rows: ObservationEntry[] };

function groupDecisions(entries: readonly ObservationEntry[]): ObservationGroupRows[] {
  const groups = new Map<string, ObservationGroupRows>();
  for (const row of [...entries].reverse()) {
    // Uncorrelated outcomes retain their own row; never infer association from time.
    const key = row.correlation === undefined ? `row:${row.id}` : `event:${row.correlation}`;
    const group = groups.get(key) ?? { key, rows: [] };
    if (!groups.has(key)) groups.set(key, group);
    group.rows.push(row);
  }
  return [...groups.values()];
}

function ObservationGroup({ rows, theme, detailActionSize }: {
  rows: ObservationEntry[];
  theme: Theme;
  detailActionSize: number;
}) {
  const t = useObservationCopy();
  const [expanded, setExpanded] = useState(false);
  const newest = rows[0];
  return <View style={{ gap: 3 }} testID="observation-event">
    <EntryLine entry={newest} theme={theme} detailActionSize={detailActionSize} />
    {rows.length > 1 && <UiButton theme={theme} onPress={() => setExpanded(!expanded)}
      label={`${t(expanded ? "collapseEvent" : "expandEvent")} #${newest.correlation} (${rows.length})`} />}
    {expanded && rows.slice(1).map(row => (
      <EntryLine key={row.id} entry={row} theme={theme} detailActionSize={detailActionSize} />
    ))}
  </View>;
}

export function ObservationPanel({ agentId, theme, compact = false }: {
  agentId: string;
  theme: Theme;
  compact?: boolean;
}) {
  const t = useObservationCopy();
  const { reply, busy, failed, run } = useObservation(agentId, { monitor: true });
  const active = reply?.state === "active";
  const detailActionSize = actionSizeForLayout(compact);
  return <View style={{ gap: 8, padding: 14, borderWidth: 1, borderColor: theme.colors.border, borderRadius: UI_RADIUS.lg }}>
    <Text style={{ color: theme.colors.foreground, fontSize: UI_FONT.title, fontWeight: "600" }}>{t("heading")}</Text>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper, lineHeight: 18 }}>{t("scope")} {t("privacy")}</Text>
    {reply && <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper }}>
      {active && reply.expiresAt !== null ? `${t("active")} ${formatTime(reply.expiresAt)}` :
        reply.state === "capacity" ? t("capacity") : t("off")}
    </Text>}
    {failed && <AlertBanner tone="warning" theme={theme}>{t(failed === "stop" ? "stopUnverified" : "failure")}</AlertBanner>}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      <UiButton theme={theme} disabled={busy} label={t(active ? "stop" : "start")} onPress={() => void run(active ? "stop" : "start")} />
      <UiButton theme={theme} disabled={busy} label={t("refresh")} onPress={() => void run("read")} />
    </View>
    {active && !failed && (reply.entries.length ? groupDecisions(reply.entries).map(group =>
      <ObservationGroup key={windowIdentity(reply) + ":" + group.key}
        rows={group.rows} theme={theme} detailActionSize={detailActionSize} />) :
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.body }}>{t("empty")}</Text>)}
  </View>;
}

type Comparison = ReturnType<typeof compareObservedDraft>;

type Impact = "changed" | "unchanged" | "indeterminate";

function impact(comparison: Comparison): Impact {
  if (comparison.changes.length) return "changed";
  const unresolved = [comparison.saved, comparison.draft].some(side =>
    side.state === "unknown" || (side.state === "due" && side.unknownIds?.length));
  return unresolved ? "indeterminate" : "unchanged";
}

function ComparisonResult({ heading, result, theme }: { heading: "saved" | "draft"; result: ObservedPreview; theme: Theme }) {
  const t = useObservationCopy();
  let description: string;
  if (result.state === "match") {
    description = `${t("match")}: ${result.id}\n${result.steps.join(" → ")}`;
  } else if (result.state === "due") {
    const rules = result.rules.map(rule => `${rule.id} · ${rule.steps.join(" → ")}`);
    if (rules.length) rules.unshift(t("due"));
    if (result.unknownIds?.length) rules.push(`${t("indeterminate")}: ${result.unknownIds.join(", ")}`);
    description = rules.join("\n");
  } else {
    description = t(result.state);
  }
  return <View style={{ flex: 1, minWidth: 140, gap: 4 }}>
    <Text style={{ color: theme.colors.foreground, fontSize: UI_FONT.body, fontWeight: "600" }}>{t(heading)}</Text>
    <Text selectable style={{ color: theme.colors.foreground, fontSize: UI_FONT.body, lineHeight: 19 }}>
      {description}
    </Text>
    {result.state === "match" && result.runtimeBlock === "missing-turn-id" &&
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper, lineHeight: 18 }}>{t("missingTurn")}</Text>}
  </View>;
}

function ComparisonChanges({ comparison, theme }: { comparison: Comparison; theme: Theme }) {
  const t = useObservationCopy();
  return <>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
      <ComparisonResult heading="saved" result={comparison.saved} theme={theme} />
      <ComparisonResult heading="draft" result={comparison.draft} theme={theme} />
    </View>
    {comparison.changes.map(change => {
      let detail = "";
      if ("step" in change) detail = ` #${change.step}`;
      if ("ruleId" in change && change.ruleId) detail += ` · ${change.ruleId}`;
      return <Text key={change.kind + detail} style={{ color: theme.colors.foreground, fontSize: UI_FONT.body }}>
        {t(change.kind)}{detail}
      </Text>;
    })}
  </>;
}

function SessionComparison({
  agentId, savedConfig, config, templates, enabled, active, showDisabledBanner = true, theme, detailActionSize,
}: {
  agentId: string;
  savedConfig: HookConfig;
  config: HookConfig;
  templates: ActionTemplate[];
  enabled: boolean;
  active: boolean;
  showDisabledBanner?: boolean;
  theme: Theme;
  detailActionSize: number;
}) {
  const t = useObservationCopy();
  const { reply, busy, failed, run } = useObservation(agentId, { monitor: false, pollingEnabled: active });
  const [selected, setSelected] = useState("");
  const live = !failed && reply?.state === "active" && (reply.expiresAt ?? 0) > Date.now();
  const samples = live ? (reply.samples ?? reply.entries)
    .filter((entry): entry is ObservationEntry & { sample: ObservationSample } => !!entry.sample)
    .reverse() : [];
  function sampleLabel(item: typeof samples[number]) {
    const correlation = item.correlation === undefined ? "" : ` #${item.correlation}`;
    return `${formatTime(item.at)} · ${t(item.sample.event)}${correlation}`;
  }
  const batch = selected === "all";
  const rows = samples.filter(item => batch || selected === String(item.id)).map(item => {
    const comparison = compareObservedDraft({ savedConfig, draftConfig: config, templates, sample: item.sample });
    return { item, comparison, status: impact(comparison) };
  });
  const statuses: Impact[] = ["changed", "unchanged", "indeterminate"];
  const summary = statuses.map(status => {
    const count = rows.filter(row => row.status === status).length;
    return `${t(status)} ${count}`;
  });
  const showReminderNote = rows.some(({ item }) => hasIndependentThresholds(item.sample.event));
  const single = batch ? undefined : rows[0];
  const entry = single?.item;
  const observed = entry && entry.correlation !== undefined ?
    reply?.entries.filter(item => item.correlation === entry.correlation && item.id !== entry.id) ?? [] : [];
  return <View style={{ gap: 8 }}>
    {!enabled && showDisabledBanner && <AlertBanner tone="warning" theme={theme}>{t("assumeEnabled")}</AlertBanner>}
    <UiButton theme={theme} label={t("read")} disabled={busy} onPress={() => { setSelected(""); void run("read"); }} />
    {failed && <AlertBanner tone="warning" theme={theme}>{t("failure")}</AlertBanner>}
    {!!reply && !failed && !samples.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper, lineHeight: 18 }}>{t("noSample")}</Text>}
    {!!samples.length && <>
      <UiButton theme={theme} label={batch ? t("compareOne") : `${t("compareAll")} (${samples.length})`}
        onPress={() => setSelected(batch ? "" : "all")} />
      {!batch && <RuleSelect theme={theme} label={t("example")} value={entry ? selected : ""}
        options={[
          { value: "", label: t("example") },
          ...samples.map(item => ({ value: String(item.id), label: sampleLabel(item) })),
        ]}
        onSelect={setSelected} />}
    </>}
    {showReminderNote && <Text style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper, lineHeight: 18 }}>
      {t("reminderNote")}
    </Text>}
    {batch && !!rows.length && <>
      <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foreground, fontSize: UI_FONT.body, fontWeight: "600" }}>
        {summary.join(" · ")}
      </Text>
      {rows.map(({ item, comparison, status }) => (
        <View key={item.id} style={{ gap: 8, padding: 10, borderColor: theme.colors.border, borderWidth: 1, borderRadius: UI_RADIUS.md }}>
          <UiButton theme={theme} label={`${t("showDetails")} · ${sampleLabel(item)}`}
            minHeight={detailActionSize} onPress={() => setSelected(String(item.id))} />
          <Text style={{ color: theme.colors.foreground, fontSize: UI_FONT.helper, fontWeight: "600" }}>{t(status)}</Text>
          <ComparisonChanges comparison={comparison} theme={theme} />
        </View>
      ))}
    </>}
    {entry && single && <>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper }}>{t("recorded")}</Text>
      <EntryLine entry={entry} theme={theme} detailActionSize={detailActionSize} />
      {observed.map(row => (
        <EntryLine key={row.id} entry={row} theme={theme} detailActionSize={detailActionSize} />
      ))}
      <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper }}>
        {[
          entry.sample.provider,
          entry.sample.workspaceId,
          entry.sample.errorCode,
          entry.sample.requestKind && `${t("requestKind")} ${entry.sample.requestKind}`,
          entry.sample.waitMinutes !== undefined && `${t("waitMinutes")} ${entry.sample.waitMinutes}`,
        ].filter(Boolean).join(" · ")}
      </Text>
      <ComparisonChanges comparison={single.comparison} theme={theme} />
    </>}
  </View>;
}

export function ObservationComparison({
  hostId, savedConfig, config, templates, enabled, active, showDisabledBanner = true, theme, compact = false,
}: {
  hostId: string;
  savedConfig?: HookConfig;
  config: HookConfig;
  templates: ActionTemplate[];
  enabled: boolean;
  active: boolean;
  showDisabledBanner?: boolean;
  theme: Theme;
  compact?: boolean;
}) {
  const t = useObservationCopy();
  const agents = useAgents({
    hosts: [hostId], where: item => !item.background,
    orderBy: ["lastActivityAt", "desc"],
    groupBy: agent => ({ key: agent.id, title: agent.title ?? undefined }),
  });
  const [agentId, setAgentId] = useState("");
  const [sessionSearch, setSessionSearch] = useState("");
  const selection = agents.find(agent => agent.key === agentId);
  const query = sessionSearch.trim().toLocaleLowerCase();
  const results = agents.filter(agent => {
    if (agent.key.toLocaleLowerCase().includes(query)) return true;
    return agent.title?.toLocaleLowerCase().includes(query);
  });
  function sessionLabel(agent: (typeof agents)[number]) {
    if (!agent.title) return agent.key;
    const shortId = agent.key.slice(0, 8);
    return `${agent.title} · ${shortId}`;
  }
  const detailActionSize = actionSizeForLayout(compact);
  return <View style={active ? { gap: 8, padding: 12, borderWidth: 1, borderColor: theme.colors.border, borderRadius: UI_RADIUS.md } : { display: "none" }}>
    <Text style={{ color: theme.colors.foreground, fontSize: UI_FONT.title, fontWeight: "600" }}>{t("compare")}</Text>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper, lineHeight: 18 }}>{t("compareNote")}</Text>
    {!savedConfig ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper }}>{t("compareUnavailable")}</Text> : !agents.length ?
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper }}>{t("noSession")}</Text> : <>
        <RuleInput theme={theme} label={t("searchSession")} value={sessionSearch} onChange={setSessionSearch} />
        <RuleSelect
          theme={theme}
          label={t("session")}
          value={selection?.key ?? ""}
          displayValue={selection && sessionLabel(selection)}
          options={[
            { value: "", label: t("choose") },
            ...results.map(agent => ({ value: agent.key, label: sessionLabel(agent) })),
          ]}
          onSelect={setAgentId}
        />
        {!results.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper }}>
          {t("noSearchResults")}
        </Text>}
        {selection && <SessionComparison key={selection.key} agentId={selection.key} savedConfig={savedConfig} config={config}
          templates={templates} enabled={enabled} active={active} showDisabledBanner={showDisabledBanner}
          theme={theme} detailActionSize={detailActionSize} />}
      </>}
  </View>;
}
