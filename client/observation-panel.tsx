import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useAgents, useRpc } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import type { ActionTemplate } from "../shared/action-templates";
import type { HookConfig } from "../shared/hook-actions";
import { observeRulesRpc, type ObservationEntry, type ObservationReasonCode, type ObservationState } from "../shared/rule-observation";
import { useI18n } from "./i18n";
import { compareObservedRules, type ObservedPreview } from "./observed-rule-preview";
import { RuleSelect } from "./rule-select";
import { AlertBanner, UI_FONT, UI_RADIUS, UiButton } from "./ui-primitives";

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
  choose: ["选择会话", "Choose a session"],
  noSession: ["当前宿主没有可用前台会话。", "No foreground sessions are available on this host."],
  compareUnavailable: ["保存的规则或动作库不可用，无法比较。", "Saved rules or action library unavailable; cannot compare."],
  read: ["读取观察样本", "Read observed samples"],
  noSample: ["没有可用样本。请先在该会话的规则执行状态中开启观察，再等一次轮次成功或失败。", "No sample available. Start observation in this session's rule execution panel and wait for a turn to complete or fail."],
  saved: ["当前已保存规则", "Currently saved rules"],
  draft: ["当前草稿", "Current draft"],
  unknown: ["无法判定：样本字段、动作配置或优先级证据不足。", "Indeterminate: insufficient sample fields, action configuration, or priority evidence."],
  none: ["没有匹配规则", "No matching rule"],
  match: ["首条匹配（不保证能执行）", "First match (does not guarantee execution)"],
  recorded: ["观察时的判定（并非本次试算）", "Observed decisions (not this simulation)"],
  revision: ["判定修订", "Rule revision"],
  failed: ["轮次失败", "Turn failed"],
  completed: ["轮次成功", "Turn completed"],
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

function EntryLine({ entry, theme }: { entry: ObservationEntry; theme: Theme }) {
  const t = useObservationCopy();
  const { builtin, locale } = useI18n();
  return <Text selectable style={{ color: theme.colors.foreground, fontSize: 12 }}>
    {formatTime(entry.at)} · {entry.event}{entry.correlation === undefined ? "" : ` #${entry.correlation}`} · {t(entry.decision)}{entry.ruleId ? ` · ${entry.ruleId}` : ""}{entry.result ? ` · ${entry.result}` : ""}
    {entry.revision ? ` · ${t("revision")} ${entry.revision.slice(0, 12)}` : ""}
    {entry.reasonCode ? ` · ${reasonMessages[entry.reasonCode][locale === "en" ? 1 : 0]}` : entry.reason ? ` · ${builtin(entry.reason)}` : ""}
  </Text>;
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

function ObservationGroup({ rows, theme }: { rows: ObservationEntry[]; theme: Theme }) {
  const t = useObservationCopy();
  const [expanded, setExpanded] = useState(false);
  const newest = rows[0];
  return <View style={{ gap: 3 }} testID="observation-event">
    <EntryLine entry={newest} theme={theme} />
    {rows.length > 1 && <UiButton theme={theme} onPress={() => setExpanded(!expanded)}
      label={`${t(expanded ? "collapseEvent" : "expandEvent")} #${newest.correlation} (${rows.length})`} />}
    {expanded && rows.slice(1).map(row => <EntryLine key={row.id} entry={row} theme={theme} />)}
  </View>;
}

export function ObservationPanel({ agentId, theme }: { agentId: string; theme: Theme }) {
  const t = useObservationCopy();
  const { reply, busy, failed, run } = useObservation(agentId, { monitor: true });
  const active = reply?.state === "active";
  return <View style={{ gap: 7, padding: 14, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 10 }}>
    <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>{t("heading")}</Text>
    <Text style={{ color: theme.colors.foregroundMuted }}>{t("scope")} {t("privacy")}</Text>
    {reply && <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foregroundMuted }}>
      {active && reply.expiresAt !== null ? `${t("active")} ${formatTime(reply.expiresAt)}` :
        reply.state === "capacity" ? t("capacity") : t("off")}
    </Text>}
    {failed && <AlertBanner tone="warning" theme={theme}>{t(failed === "stop" ? "stopUnverified" : "failure")}</AlertBanner>}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      <UiButton theme={theme} disabled={busy} label={t(active ? "stop" : "start")} onPress={() => void run(active ? "stop" : "start")} />
      <UiButton theme={theme} disabled={busy} label={t("refresh")} onPress={() => void run("read")} />
    </View>
    {active && !failed && (reply.entries.length ? groupDecisions(reply.entries).map(group =>
      <ObservationGroup key={windowIdentity(reply) + ":" + group.key} rows={group.rows} theme={theme} />) :
      <Text style={{ color: theme.colors.foregroundMuted }}>{t("empty")}</Text>)}
  </View>;
}

function ComparisonResult({ heading, result, theme }: { heading: "saved" | "draft"; result: ObservedPreview; theme: Theme }) {
  const t = useObservationCopy();
  return <View style={{ flex: 1, minWidth: 140, gap: 4 }}>
    <Text style={{ color: theme.colors.foreground, fontSize: UI_FONT.body, fontWeight: "600" }}>{t(heading)}</Text>
    <Text selectable style={{ color: theme.colors.foreground, fontSize: UI_FONT.body, lineHeight: 19 }}>
      {result.state === "match" ? `${t("match")}: ${result.id}\n${result.steps.join(" → ")}` : t(result.state)}
    </Text>
    {result.state === "match" && result.runtimeBlock === "missing-turn-id" &&
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper, lineHeight: 18 }}>{t("missingTurn")}</Text>}
  </View>;
}

function SessionComparison({ agentId, savedConfig, config, templates, enabled, active, showDisabledBanner = true, theme }: {
  agentId: string; savedConfig: HookConfig; config: HookConfig; templates: ActionTemplate[]; enabled: boolean; active: boolean; showDisabledBanner?: boolean; theme: Theme;
}) {
  const t = useObservationCopy();
  const { reply, busy, failed, run } = useObservation(agentId, { monitor: false, pollingEnabled: active });
  const [selected, setSelected] = useState("");
  const samples = !failed && reply?.state === "active" && (reply.expiresAt ?? 0) > Date.now() ?
    (reply.samples ?? reply.entries).filter(entry => entry.sample).reverse() : [];
  const entry = samples.find(item => String(item.id) === selected);
  const observed = entry && entry.correlation !== undefined ?
    reply?.entries.filter(item => item.correlation === entry.correlation && item.id !== entry.id) ?? [] : [];
  return <View style={{ gap: 8 }}>
    {!enabled && showDisabledBanner && <AlertBanner tone="warning" theme={theme}>{t("assumeEnabled")}</AlertBanner>}
    <UiButton theme={theme} label={t("read")} disabled={busy} onPress={() => { setSelected(""); void run("read"); }} />
    {failed && <AlertBanner tone="warning" theme={theme}>{t("failure")}</AlertBanner>}
    {!!reply && !failed && !samples.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper, lineHeight: 18 }}>{t("noSample")}</Text>}
    {!!samples.length && <RuleSelect theme={theme} label={t("example")} value={entry ? selected : ""}
      options={[{ value: "", label: t("example") }, ...samples.map(item => ({ value: String(item.id), label: `${formatTime(item.at)} · ${t(item.sample!.event)}${item.correlation === undefined ? "" : ` #${item.correlation}`}` }))]}
      onSelect={setSelected} />}
    {entry?.sample && <>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper }}>{t("recorded")}</Text>
      <EntryLine entry={entry} theme={theme} />
      {observed.map(row => <EntryLine key={row.id} entry={row} theme={theme} />)}
      <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper }}>
        {[entry.sample.provider, entry.sample.workspaceId, entry.sample.errorCode].filter(Boolean).join(" · ")}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        <ComparisonResult heading="saved" result={compareObservedRules(savedConfig, templates, entry.sample)} theme={theme} />
        <ComparisonResult heading="draft" result={compareObservedRules(config, templates, entry.sample)} theme={theme} />
      </View>
    </>}
  </View>;
}

export function ObservationComparison({ hostId, savedConfig, config, templates, enabled, active, showDisabledBanner = true, theme }: {
  hostId: string; savedConfig?: HookConfig; config: HookConfig; templates: ActionTemplate[]; enabled: boolean; active: boolean; showDisabledBanner?: boolean; theme: Theme;
}) {
  const t = useObservationCopy();
  const agents = useAgents({
    hosts: [hostId], where: item => !item.background,
    orderBy: ["lastActivityAt", "desc"],
    groupBy: agent => ({ key: agent.id, title: agent.title ?? undefined }),
  }).slice(0, 50);
  const [agentId, setAgentId] = useState("");
  const selection = agents.find(agent => agent.key === agentId);
  return <View style={active ? { gap: 8, padding: 12, borderWidth: 1, borderColor: theme.colors.border, borderRadius: UI_RADIUS.md } : { display: "none" }}>
    <Text style={{ color: theme.colors.foreground, fontSize: UI_FONT.title, fontWeight: "600" }}>{t("compare")}</Text>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper, lineHeight: 18 }}>{t("compareNote")}</Text>
    {!savedConfig ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper }}>{t("compareUnavailable")}</Text> : !agents.length ?
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: UI_FONT.helper }}>{t("noSession")}</Text> : <>
        <RuleSelect theme={theme} label={t("session")} value={selection?.key ?? ""} options={[
          { value: "", label: t("choose") }, ...agents.map(agent => ({ value: agent.key, label: agent.title ? `${agent.title} · ${agent.key.slice(0, 8)}` : agent.key })),
        ]} onSelect={setAgentId} />
        {selection && <SessionComparison key={selection.key} agentId={selection.key} savedConfig={savedConfig} config={config}
          templates={templates} enabled={enabled} active={active} showDisabledBanner={showDisabledBanner} theme={theme} />}
      </>}
  </View>;
}
