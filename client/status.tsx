import { ObservationPanel } from "./observation-panel";
import { copyToClipboard } from "./rule-files";
import { useI18n } from "./i18n";
import { mergeStatusMetadata, resolveStatusRpc } from "./recovery-status-state";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { ActionButton } from "./hook-settings";
import { classifyExecutionRecord, permissionHistory, submissionLabels } from "./status-classification";
import { HistoryControls, HistoryStatistics, type RuleHistorySelection } from "./history-controls";
import type { StatisticsOrder } from "./history-statistics";
import { failureCategory, failureLabels } from "./history-diagnostics";
import type { HistoryFilter } from "../shared/history-filter";
import { isHovered, SkeletonLines, StatusPill, UI_FONT, useDelayedFlag, withAlpha } from "./ui-primitives";
import { eventNames } from "../shared/event-catalog";
import type { Execution } from "../shared/hook-actions";
import type { UiLocale } from "../shared/i18n";
import { useAgent, useRpc, type PluginAgentPanelProps, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, SettingsCard, SettingsSection, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { cancelRpc, historyPageRpc, hookActivityRpc, inspectRpc, MAX_HISTORY_PAGE_SIZE, phaseLabels, releaseRpc, retryRpc, STATUS_KEY, statusSchema, type HistoryPage, type HookExecutionStatus, type Phase, type RecoveryStatus } from "../shared/contracts";

const ACTIVE_PHASES = new Set<Phase>([
  "detected", "checking", "compact_dispatching", "compact_waiting",
  "settling", "resume_dispatching", "resume_waiting",
]);

function phaseTone(phase: Phase, colors: PluginAgentPanelProps["theme"]["colors"]): { color: string; label: string } {
  if (phase === "accepted") return { color: colors.accent, label: "已接收" };
  if (phase === "recovered") return { color: colors.statusSuccess, label: "已恢复" };
  if (phase === "tripped") return { color: colors.statusDanger, label: "已熔断" };
  if (phase === "awaiting_permission" || phase === "paused" || phase === "uncertain") {
    return { color: colors.statusWarning, label: phase === "awaiting_permission" ? "待处理" : "已暂停" };
  }
  if (ACTIVE_PHASES.has(phase)) return { color: colors.accent, label: "进行中" };
  return { color: colors.foregroundMuted, label: "空闲" };
}

function formatUpdatedAt(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function HookExecutionStatusView({ data, theme }: { data: HookExecutionStatus; theme: PluginAgentPanelProps["theme"] }) {
  const { tx } = useI18n();
  const colors = theme.colors;
  const tone = data.state === "confirmed"
    ? { color: colors.statusSuccess, label: tx("已完成") }
    : data.state === "settled" ? { color: colors.accent, label: tx("已接收（未等待结束）") }
    : data.state === "failed" ? { color: colors.statusDanger, label: tx("失败") }
    : data.state === "uncertain" || data.state === "paused" ? { color: colors.statusWarning, label: data.state === "uncertain" ? tx("待核对") : tx("已暂停") }
    : data.state === "skipped" || data.state === "canceled" ? { color: colors.foregroundMuted, label: data.state === "skipped" ? tx("未执行") : tx("已取消") }
    : { color: colors.accent, label: data.state === "waiting" ? tx("等待结果") : tx("进行中") };
  return <View style={{ paddingVertical: 10, gap: 4 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>{tx("自动规则")}</Text>
      <StatusPill label={tone.label} color={tone.color} theme={theme} muted={tone.color === colors.foregroundMuted} />
    </View>
    {!!data.step && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{tx("当前步骤：")}{data.step}</Text>}
    {!!data.summary && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{data.summary}</Text>}
  </View>;
}

export function RecoveryRow({ item, theme }: PluginTimelineItemProps<RecoveryStatus | HookExecutionStatus>) {
  const { tx } = useI18n();
  if ("executionId" in item.data) return <HookExecutionStatusView data={item.data} theme={theme} />;
  const tone = phaseTone(item.data.phase, theme.colors);
  return <View style={{ paddingVertical: 10, gap: 4 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tone.color }} />
      <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>{tx(phaseLabels[item.data.phase])}</Text>
    </View>
    {!!item.data.reason && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{item.data.reason}</Text>}
  </View>;
}

type ActionKind = "inspect" | "retry" | "cancel" | "release";

export function RecoveryPanel(props: PluginAgentPanelProps) {
  return <AgentRecoveryPanel key={JSON.stringify([props.host?.id, props.params.agentId])} {...props} />;
}

function CompactActionBtn({
  label,
  disabled,
  tone = "default",
  theme,
  onPress,
}: {
  label: string;
  disabled?: boolean;
  tone?: "default" | "warning";
  theme: PluginAgentPanelProps["theme"];
  onPress(): void;
}) {
  const colors = theme.colors;
  const isWarning = tone === "warning";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={state => {
        const hovered = isHovered(state);
        return {
          minHeight: 36,
          justifyContent: "center",
          paddingHorizontal: 11,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: isWarning ? withAlpha(colors.statusWarning, 0.5) : colors.border,
          backgroundColor: state.pressed
            ? colors.surface2
            : isWarning
              ? withAlpha(colors.statusWarning, hovered ? 0.16 : 0.1)
              : hovered
                ? colors.surface1
                : colors.surface0,
          opacity: disabled ? 0.45 : 1,
        };
      }}
    >
      <Text style={{ color: isWarning ? colors.statusWarning : colors.foreground, fontSize: 13, fontWeight: isWarning ? "600" : "500" }}>
        {label}
      </Text>
    </Pressable>
  );
}

function AgentRecoveryPanel({ params: { agentId }, theme, layout }: PluginAgentPanelProps) {
  const { tx } = useI18n();
  const queryClient = useQueryClient();
  const inspect = useRpc(inspectRpc);
  const inspectActivity = useRpc(hookActivityRpc);
  const retry = useRpc(retryRpc);
  const release = useRpc(releaseRpc);
  const cancel = useRpc(cancelRpc);
  const metadata = useAgent(agentId, agent => agent.metadata?.[STATUS_KEY]);
  const statusQueryKey = ["paseo-hook-actions", "recovery-status", agentId] as const;
  const historyQueryKey = ["paseo-hook-actions", "hooks-history", agentId] as const;
  const activityQueryKey = ["paseo-hook-actions", "hook-activity", agentId] as const;
  const priorActivity = useRef<boolean | undefined>(undefined);
  const provisionalAck = useRef(false);
  const [actionError, setActionError] = useState<{ message: string; local: boolean } | null>(null);
  const [activeAction, setActiveAction] = useState<ActionKind | null>(null);

  const commitMetadata = useCallback((value: RecoveryStatus) => {
    if (value.agentId !== agentId) return;
    queryClient.setQueryData<RecoveryStatus>(statusQueryKey, current => {
      const next = mergeStatusMetadata(current, value);
      if (next !== current && (!current || current.incidentId !== next.incidentId ||
          current.updatedAt !== next.updatedAt || current.phase !== next.phase)) provisionalAck.current = false;
      return next;
    });
  }, [agentId, queryClient]);

  const statusQuery = useQuery<RecoveryStatus>({
    queryKey: statusQueryKey,
    queryFn: async () => {
      const statusAtStart = queryClient.getQueryData<RecoveryStatus>(statusQueryKey);
      const value = await inspect({ agentId });
      const live = queryClient.getQueryData<RecoveryStatus>(statusQueryKey);
      if (value.agentId !== agentId) {
        if (live) return live;
        throw new Error("Unexpected recovery status agent");
      }
      const { status, accepted } = resolveStatusRpc(live, statusAtStart, value, {
        inspect: true, previousProvisional: provisionalAck.current,
      });
      if (accepted) provisionalAck.current = false;
      return status;
    },
    retry: false,
    refetchOnWindowFocus: false,
  });

  // Unlike a full inspect, this reads in-memory work state only. The host
  // exposes no panel subscription for plugin timeline items in this SDK.
  const activityQuery = useQuery({
    queryKey: activityQueryKey,
    queryFn: () => inspectActivity({ agentId }),
    retry: false,
    refetchInterval: query => query.state.status === "error" ? false : 3_000,
    refetchIntervalInBackground: false,
  });
  useEffect(() => {
    const active = activityQuery.data;
    if (active === undefined) return;
    const previous = priorActivity.current;
    priorActivity.current = active;
    if (previous !== undefined && previous !== active) void statusQuery.refetch();
  }, [activityQuery.data, statusQuery.refetch]);

  useEffect(() => {
    const parsed = statusSchema.safeParse(metadata);
    if (parsed.success) commitMetadata(parsed.data);
  }, [metadata, commitMetadata]);

  const actionMutation = useMutation<RecoveryStatus, Error, { kind: ActionKind; run: () => Promise<RecoveryStatus> }, { statusAtStart?: RecoveryStatus }>({
    onMutate: ({ kind }) => {
      setActiveAction(kind);
      setActionError(null);
      return { statusAtStart: queryClient.getQueryData<RecoveryStatus>(statusQueryKey) };
    },
    mutationFn: ({ run }) => run(),
    onSuccess: (value, { kind }, context) => {
      if (kind !== "inspect") {
        void queryClient.invalidateQueries({ queryKey: historyQueryKey });
        void queryClient.invalidateQueries({ queryKey: activityQueryKey });
      }
      if (value.agentId !== agentId) return;
      const live = queryClient.getQueryData<RecoveryStatus>(statusQueryKey);
      const retryAck = kind === "retry" && value.phase === "checking";
      const { status, accepted } = resolveStatusRpc(live, context?.statusAtStart, value, {
        inspect: kind === "inspect", previousProvisional: provisionalAck.current, retryAck,
      });
      if (accepted) provisionalAck.current = retryAck;
      if (status !== live) queryClient.setQueryData(statusQueryKey, status);
    },
    onError: (err, { kind }, context) => {
      if (kind === "inspect" && queryClient.getQueryData<RecoveryStatus>(statusQueryKey) !== context?.statusAtStart) return;
      setActionError(err.message ? { message: err.message, local: false }
        : { message: kind === "inspect" ? "无法读取恢复状态" : "操作失败", local: true });
    },
    onSettled: () => setActiveAction(null),
  });

  const status = statusQuery.data ?? null;
  const queryError = statusQuery.isError && !status
    ? (statusQuery.error instanceof Error && statusQuery.error.message ? statusQuery.error.message : tx("无法读取恢复状态"))
    : "";
  const error = actionError ? actionError.local ? tx(actionError.message) : actionError.message : queryError;
  const busy = activeAction !== null || actionMutation.isPending;
  const hookActive = activityQuery.data ?? status?.hookActive ?? false;
  const hookOnly = hookActive && (!status || status.phase === "idle");
  const tone = status ? phaseTone(hookOnly ? "checking" : status.phase, theme.colors) : null;
  const updatedText = status ? formatUpdatedAt(status.updatedAt) : "";
  const showStatusLoading = useDelayedFlag(!status && !error && statusQuery.isPending, 300, 500, !!error);
  const heading = hookOnly ? tx("自动动作执行中") : status
    ? tx(phaseLabels[status.phase])
    : error
      ? tx("无法读取恢复状态")
      : showStatusLoading ? tx("正在读取恢复状态…") : tx("恢复状态");

  return (
    <View style={{ padding: layout.compact ? 14 : 20, gap: 14, backgroundColor: theme.colors.surface0 }}>
      <SettingsCard>
        <View style={{ padding: 14, gap: 10 }}>
          <View style={{ gap: 6 }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>{heading}</Text>
                {tone && <StatusPill label={tx(tone.label)} color={tone.color} muted={tone.color === theme.colors.foregroundMuted} theme={theme} />}
              </View>
              {!!updatedText && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>{tx("更新于")}{updatedText}</Text>}
            </View>
            {!!status?.reason && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>{status.reason}</Text>}
            {!!error && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 13, lineHeight: 18 }}>{error}</Text>}
          </View>

          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <CompactActionBtn
              label={activeAction === "inspect" ? tx("检查中…") : tx("检查状态")}
              disabled={busy}
              theme={theme}
              onPress={() => actionMutation.mutate({ kind: "inspect", run: () => inspect({ agentId }) })}
            />
            <CompactActionBtn
              label={activeAction === "retry" ? tx("重试中…") : tx("重试恢复")}
              disabled={busy}
              theme={theme}
              onPress={() => actionMutation.mutate({ kind: "retry", run: () => retry({ agentId }) })}
            />
            <CompactActionBtn
              label={activeAction === "cancel" ? tx("取消中…") : tx("取消自动续执行")}
              disabled={busy}
              theme={theme}
              onPress={() => actionMutation.mutate({ kind: "cancel", run: () => cancel({ agentId }) })}
            />
            {status?.workflowId && (
              <CompactActionBtn
                label={activeAction === "release" ? tx("核对中…") : tx("核对并解除占用")}
                disabled={busy}
                tone="warning"
                theme={theme}
                onPress={() => actionMutation.mutate({ kind: "release", run: () => release({ agentId, executionId: status.workflowId! }) })}
              />
            )}
          </View>

          {status?.workflowId && (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
              {status.workflowKind === "recovery"
                ? tx("会检查会话是否空闲；请先在原会话确认上次操作结果，解除后不会重发。")
                : tx("会检查会话是否空闲及对应轮次的证据。")}
            </Text>
          )}
        </View>
      </SettingsCard>

      <ObservationPanel agentId={agentId} theme={theme} compact={layout.compact} />
      <ExecutionHistory agentId={agentId} theme={theme} />
    </View>
  );
}

function executionBadgeTone(
  row: Pick<Execution, "state" | "steps" | "permission" | "reason">,
  colors: PluginAgentPanelProps["theme"]["colors"],
) {
  const classified = classifyExecutionRecord(row);
  const color = classified.tone === "success" ? colors.statusSuccess
    : classified.tone === "accent" ? colors.accent
    : classified.tone === "warning" ? colors.statusWarning
    : classified.tone === "danger" ? colors.statusDanger
    : colors.foregroundMuted;
  return { color, label: classified.label, muted: classified.tone === "muted" };
}

function formatExecutionRawDetails(
  row: Execution,
  tx: (source: string, params?: Record<string, string | number>) => string,
  locale: UiLocale,
  actionListLabel: string | undefined,
): string {
  return [
    row.event + " · " + row.source,
    row.contract && tx("目录 v{{p0}} · {{p1}}", { p0: row.contract.definitionVersion, p1: row.contract.hook }),
    row.contract && [
      row.contract.provider,
      row.contract.workspaceId,
      "Agent " + row.contract.agentId,
      row.contract.eventId && tx("事件 ") + row.contract.eventId,
    ].filter(Boolean).join(" · "),
    row.contract?.conditions.length
      ? row.contract.conditions.map(group => group.map(x => x.field + " " + x.op + (x.threshold === undefined ? "" : " " + x.threshold)).join(" AND ")).join(" OR ")
      : null,
    row.cursor && tx("时间线 {{p0}} · 基线 {{p1}}", { p0: row.cursor.epoch, p1: row.cursor.baselineSeq }),
    (row.prompt?.observedTurnId || row.cursor?.observedTurnId) && tx("已观察轮次 ") + (row.prompt?.observedTurnId ?? row.cursor?.observedTurnId),
    actionListLabel,
    row.permission && permissionHistory(row.permission, locale),
    ...row.steps.map((step, i) => [
      (i + 1) + ". " + step.type,
      step.stepId,
      step.completion,
      step.durationMs !== undefined && tx("耗时 {{p0}} 毫秒", { p0: step.durationMs }),
      step.submission && tx(submissionLabels[step.submission]),
      step.state,
      step.observation?.turnId && tx("轮次 ") + step.observation.turnId,
      step.observation?.outcome,
      step.deliveryId,
    ].filter(Boolean).join(" · ")),
    !row.steps.some(step => step.deliveryId === row.deliveryId) && row.deliveryId,
  ].filter(Boolean).join("\n");
}

type StatisticsView = { order: StatisticsOrder; search: string };
type StatisticsOrigin = { filter: HistoryFilter; ruleIdInput: string; statistics: StatisticsView };

function ExecutionHistory({ agentId, theme }: { agentId: string; theme: PluginAgentPanelProps["theme"] }) {
  const { tx, locale } = useI18n();
  const toast = useToast();
  const load = useRpc(historyPageRpc);
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<HistoryFilter>({});
  const [ruleIdInput, setRuleIdInput] = useState("");
  const [exporting, setExporting] = useState(false);
  const [statistics, setStatistics] = useState<StatisticsView | null>(null);
  const [origin, setOrigin] = useState<StatisticsOrigin | null>(null);
  const filtered = Object.values(filter).some(value => value !== undefined);
  const queryKey = ["paseo-hook-actions", "hooks-history", agentId, filter] as const;
  const [expanded, setExpanded] = useState<string | null>(null);
  const request = { agentId, limit: 20, filter: filtered ? filter : undefined };
  async function readHistoryPage(input: Parameters<typeof load>[0]) {
    const page = await load(input);
    return { ...page, loadedAt: Date.now() };
  }
  const historyQuery = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => readHistoryPage({ ...request, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: HistoryPage) => last.nextCursor ?? undefined,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const rebuild = useMutation({
    onMutate: ({ key }) => queryClient.cancelQueries({ queryKey: key, exact: true }),
    mutationFn: ({ input }: { key: typeof queryKey; input: typeof request }) => readHistoryPage({ ...input, rebuild: true }),
    onSuccess: (page, { key }) => queryClient.setQueryData<InfiniteData<typeof page, string | undefined>>(key, { pages: [page], pageParams: [undefined] }),
  });
  const rows = historyQuery.data?.pages.flatMap(page => page.records) ?? [];
  const partial = !!historyQuery.data?.pages.some(page => page.partial);
  const error = rebuild.isError ? tx("无法重新读取原始记录") : historyQuery.isError ? tx("无法读取执行历史")
    : partial ? tx("部分记录暂时无法读取，已暂停分页。请刷新记录后重试。") : "";
  const loading = historyQuery.isPending;
  const reloading = historyQuery.isRefetching || rebuild.isPending;
  const refreshing = reloading || historyQuery.isFetchingNextPage;
  const showSkeleton = useDelayedFlag(loading && !rows.length && !error, 300, 500, !!error);
  const holdingSkeleton = showSkeleton && !error;
  const colors = theme.colors;

  function showHistory(next: {
    filter: HistoryFilter;
    statistics?: StatisticsView;
    origin?: StatisticsOrigin;
  }) {
    setExpanded(null);
    setExporting(false);
    setStatistics(next.statistics ?? null);
    setOrigin(next.origin ?? null);
    rebuild.reset();
    setFilter(next.filter);
  }

  function filterByRule(selection: RuleHistorySelection, source?: StatisticsOrigin) {
    setRuleIdInput(selection.ruleId);
    showHistory({
      filter: { ...filter, ...selection },
      origin: source,
    });
  }

  function returnToStatistics() {
    if (!origin) return;
    setRuleIdInput(origin.ruleIdInput);
    showHistory(origin);
  }

  return (
    <SettingsSection title={tx("最近执行")}>
      <SettingsCard>
        <View style={{ padding: 12, gap: 10 }} aria-busy={loading || refreshing || holdingSkeleton || undefined}>
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
            <CompactActionBtn
              label={refreshing ? tx("刷新中…") : tx("刷新记录")}
              disabled={loading || refreshing}
              theme={theme}
              onPress={() => { rebuild.reset(); void historyQuery.refetch(); }}
            />
            <CompactActionBtn
              label={rebuild.isPending ? tx("重新读取中…") : tx("重新读取原始记录")}
              disabled={loading || refreshing}
              theme={theme}
              onPress={() => rebuild.mutate({ input: request, key: queryKey })}
            />
          </View>
          <HistoryControls
            rows={rows}
            theme={theme}
            filter={filter}
            filtered={filtered}
            change={next => showHistory({ filter: next })}
            returnToStatistics={origin ? returnToStatistics : undefined}
            ruleId={ruleIdInput}
            setRuleId={setRuleIdInput}
            exporting={exporting}
            toggleExport={() => setExporting(!exporting)}
            showStatistics={statistics !== null}
            toggleStatistics={() => setStatistics(statistics ? null : { order: "recent", search: "" })}
            statistics={statistics && !reloading && rows.length > 0 && historyQuery.data &&
              <HistoryStatistics
                theme={theme}
                order={statistics.order}
                changeOrder={order => setStatistics({ ...statistics, order })}
                search={statistics.search}
                changeSearch={search => setStatistics({ ...statistics, search })}
                filterByRule={selection => filterByRule(selection, { filter, ruleIdInput, statistics })}
                queryKey={["paseo-hook-actions", "hooks-statistics", agentId, filter, historyQuery.data.pages[0].loadedAt]}
                loadedPages={historyQuery.data.pages}
                loadNextPage={cursor => load({ agentId, filter: request.filter, cursor, limit: MAX_HISTORY_PAGE_SIZE })}
                partial={!!error}
                historyError={historyQuery.isError}
              />}
            partial={!!error}
            hasMore={historyQuery.hasNextPage}
            loading={loading || refreshing}
          />

          {!!error && <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>{error}</Text>}
          {holdingSkeleton && <SkeletonLines theme={theme} rows={2} />}
          {!holdingSkeleton && loading && !rows.length && !error && <View style={{ minHeight: 40 }} />}

          <View style={{ gap: 8 }}>
            {rows.map(row => {
              const tone = executionBadgeTone(row, colors);
              const isOpen = expanded === row.id;
              const failure = failureCategory(row);
              let actionListLabel = row.actionListId;
              if (row.actionListId && row.revision !== undefined) {
                actionListLabel = `${row.actionListId} · ${tx("修订 {{p0}}", { p0: row.revision })}`;
              }
              const rawDetails = isOpen ? formatExecutionRawDetails(row, tx, locale, actionListLabel) : "";
              const metaItems = [
                { k: tx("触发时机"), v: tx(eventNames[row.event]) ?? row.event },
                { k: tx("来源"), v: row.source },
                ...(failure ? [{ k: tx("失败分类"), v: tx(failureLabels[failure]) }] : []),
                ...(row.contract?.provider ? [{ k: tx("会话引擎"), v: row.contract.provider }] : []),
                ...(row.contract?.workspaceId ? [{ k: tx("工作区"), v: row.contract.workspaceId }] : []),
                ...((row.prompt?.observedTurnId || row.cursor?.observedTurnId) ? [{ k: tx("已观察轮次"), v: row.prompt?.observedTurnId ?? row.cursor?.observedTurnId ?? "" }] : []),
                ...(actionListLabel ? [{ k: tx("共享动作链"), v: actionListLabel }] : []),
              ];
              return (
                <View key={row.id} style={{ borderRadius: 8, borderWidth: 1, borderColor: isOpen ? withAlpha(colors.accent, 0.4) : colors.border, backgroundColor: colors.surface0, overflow: "hidden" }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${row.ruleId} · ${formatUpdatedAt(row.startedAt)} · ${row.reason}`}
                    accessibilityState={{ expanded: isOpen }}
                    aria-expanded={isOpen}
                    onPress={() => setExpanded(id => id === row.id ? null : row.id)}
                    style={state => ({
                      paddingHorizontal: 11,
                      paddingVertical: 10,
                      gap: 5,
                      backgroundColor: state.pressed ? colors.surface2 : isHovered(state) ? colors.surface1 : colors.surface0,
                    })}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 7 }}>
                        <StatusPill label={tx(tone.label)} color={tone.color} muted={tone.muted} theme={theme} />
                        <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
                          {row.ruleId}
                        </Text>
                      </View>
                      <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"] }}>
                        {formatUpdatedAt(row.startedAt)}
                      </Text>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <Text numberOfLines={2} style={{ flex: 1, color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
                        {row.reason}
                      </Text>
                      <Icon name={isOpen ? "ChevronUp" : "ChevronDown"} size={14} color={colors.foregroundMuted} />
                    </View>
                  </Pressable>

                  {isOpen && (
                    <View style={{ padding: 11, gap: 10, borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
                      <View style={{ gap: 4 }}>
                        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                          <Text style={{ color: colors.foregroundMuted, fontSize: UI_FONT.helper }}>{tx("规则标识")}</Text>
                          {!!row.ruleId && <CompactActionBtn
                            label={tx("按此规则筛选")}
                            theme={theme}
                            onPress={() => filterByRule({ ruleId: row.ruleId })}
                          />}
                        </View>
                        <Text selectable style={{ color: colors.foreground, fontFamily: "monospace", fontSize: UI_FONT.helper }}>
                          {row.ruleId}
                        </Text>
                      </View>
                      <View style={{ gap: 4 }}>
                        <Text style={{ color: colors.foregroundMuted, fontSize: UI_FONT.helper }}>{tx("执行原因")}</Text>
                        <Text selectable style={{ color: colors.foreground, fontSize: UI_FONT.body, lineHeight: 19 }}>
                          {row.reason}
                        </Text>
                      </View>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                        {metaItems.map(item => (
                          <View key={item.k} style={{ minWidth: 110, gap: 2, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0 }}>
                            <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{item.k}</Text>
                            <Text selectable numberOfLines={1} style={{ color: colors.foreground, fontSize: 12, fontWeight: "500" }}>{item.v}</Text>
                          </View>
                        ))}
                      </View>

                      {row.permission && (
                        <View style={{ padding: 9, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0 }}>
                          <Text selectable style={{ color: colors.foreground, fontFamily: "monospace", fontSize: 12, lineHeight: 17 }}>
                            {permissionHistory(row.permission, locale)}
                          </Text>
                        </View>
                      )}

                      {row.steps.length > 0 && (
                        <View style={{ gap: 5 }}>
                          <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>{tx("执行步骤")}</Text>
                          {row.steps.map((step, i) => (
                            <View key={`${step.stepId ?? step.type}-${i}`} style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, paddingHorizontal: 9, paddingVertical: 6, borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0 }}>
                              <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600", fontVariant: ["tabular-nums"] }}>#{i + 1}</Text>
                              <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "500" }}>{step.type}</Text>
                              {step.durationMs !== undefined && <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>
                                {tx("耗时 {{p0}} 毫秒", { p0: step.durationMs })}
                              </Text>}
                              {!!step.stepId && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>· {step.stepId}</Text>}
                              {!!step.state && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>· {step.state}</Text>}
                              {!!step.submission && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>· {tx(submissionLabels[step.submission])}</Text>}
                              {!!step.observation?.turnId && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>· {tx("轮次 ")}{step.observation.turnId}</Text>}
                            </View>
                          ))}
                        </View>
                      )}

                      <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
                        <CompactActionBtn
                          label={tx("复制排查详情")}
                          theme={theme}
                          onPress={() => {
                            void copyToClipboard(rawDetails).then(ok => {
                              toast.show(ok ? tx("已复制排查详情") : tx("当前环境不支持自动复制"), { variant: ok ? "success" : "info" });
                            });
                          }}
                        />
                      </View>
                    </View>
                  )}
                </View>
              );
            })}
          </View>

          {!loading && !error && !rows.length && (
            <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>
              {filtered ? tx("没有符合当前筛选条件的执行记录") : tx("暂无执行记录")}
            </Text>
          )}
          {historyQuery.hasNextPage && (
            <View style={{ flexDirection: "row" }}>
              <ActionButton label={historyQuery.isFetchingNextPage ? tx("加载中…") : tx("加载更多记录")} disabled={loading || refreshing} theme={theme} onPress={() => void historyQuery.fetchNextPage()} />
            </View>
          )}
        </View>
      </SettingsCard>
    </SettingsSection>
  );
}
