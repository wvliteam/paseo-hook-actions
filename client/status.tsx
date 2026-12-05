import { useI18n } from "./i18n";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { ActionButton } from "./hook-settings";
import { classifyExecutionRecord, matchesExecutionFilter, permissionHistory, submissionLabels, type ExecutionStateFilter } from "./status-classification";
import { SkeletonLines, StatusPill, useDelayedFlag } from "./ui-primitives";
import { eventNames } from "../shared/event-catalog";
import type { Execution } from "../shared/hook-actions";
import { useAgent, useRpc, type PluginAgentPanelProps, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { cancelRpc, historyPageRpc, inspectRpc, phaseLabels, releaseRpc, retryRpc, STATUS_KEY, statusSchema, type HistoryPage, type HookExecutionStatus, type Phase, type RecoveryStatus } from "../shared/contracts";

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
      <Text style={{ color: colors.foreground, fontWeight: "600" }}>{tx("自动规则")}</Text>
      <StatusPill label={tone.label} color={tone.color} theme={theme} muted={tone.color === colors.foregroundMuted} />
    </View>
    {!!data.step && <Text style={{ color: colors.foregroundMuted }}>{tx("当前步骤：")}{data.step}</Text>}
    {!!data.summary && <Text style={{ color: colors.foregroundMuted }}>{data.summary}</Text>}
  </View>;
}

export function RecoveryRow({ item, theme }: PluginTimelineItemProps<RecoveryStatus | HookExecutionStatus>) {
  const { tx } = useI18n();
  if ("executionId" in item.data) return <HookExecutionStatusView data={item.data} theme={theme} />;
  const tone = phaseTone(item.data.phase, theme.colors);
  return <View style={{ paddingVertical: 10, gap: 4 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tone.color }} />
      <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>{tx(phaseLabels[item.data.phase])}</Text>
    </View>
    {!!item.data.reason && <Text style={{ color: theme.colors.foregroundMuted }}>{item.data.reason}</Text>}
  </View>;
}

type ActionKind = "inspect" | "retry" | "cancel" | "release";

export function RecoveryPanel(props: PluginAgentPanelProps) {
  return <AgentRecoveryPanel key={props.params.agentId} {...props} />;
}

function AgentRecoveryPanel({ params: { agentId }, theme, layout }: PluginAgentPanelProps) {
  const { tx } = useI18n();
  const queryClient = useQueryClient();
  const inspect = useRpc(inspectRpc);
  const retry = useRpc(retryRpc);
  const release = useRpc(releaseRpc);
  const cancel = useRpc(cancelRpc);
  const metadata = useAgent(agentId, agent => agent.metadata?.[STATUS_KEY]);
  const statusQueryKey = ["paseo-hook-actions", "recovery-status", agentId] as const;
  const historyQueryKey = ["paseo-hook-actions", "hooks-history", agentId] as const;
  const provisionalAck = useRef(false);
  const [actionError, setActionError] = useState<{ message: string; local: boolean } | null>(null);
  const [activeAction, setActiveAction] = useState<ActionKind | null>(null);

  const commitStatus = useCallback((value: RecoveryStatus, authoritative = false, isProvisional = false) => {
    if (value.agentId !== agentId) return;
    queryClient.setQueryData<RecoveryStatus | undefined>(statusQueryKey, current => {
      if (!authoritative && current && value.updatedAt < current.updatedAt) return current;
      provisionalAck.current = isProvisional;
      return value;
    });
  }, [agentId, queryClient]);

  const statusQuery = useQuery<RecoveryStatus>({
    queryKey: statusQueryKey,
    queryFn: async () => {
      const statusAtStart = queryClient.getQueryData<RecoveryStatus>(statusQueryKey);
      const value = await inspect({ agentId });
      const live = queryClient.getQueryData<RecoveryStatus>(statusQueryKey);
      // An empty inspect gets a fresh timestamp without reading a newer journal record.
      const provisional = value.phase === "idle";
      if (live && live !== statusAtStart && (provisional || value.updatedAt === live.updatedAt)) return live;
      const authoritative = (!!value.workflowId || provisionalAck.current) && live === statusAtStart;
      if (!authoritative && live && value.updatedAt < live.updatedAt) return live;
      provisionalAck.current = false;
      return value;
    },
    retry: false,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    const parsed = statusSchema.safeParse(metadata);
    if (parsed.success) commitStatus(parsed.data);
  }, [metadata, commitStatus]);

  const actionMutation = useMutation<RecoveryStatus, Error, { kind: ActionKind; run: () => Promise<RecoveryStatus> }, { statusAtStart?: RecoveryStatus }>({
    onMutate: ({ kind }) => {
      setActiveAction(kind);
      setActionError(null);
      return { statusAtStart: queryClient.getQueryData<RecoveryStatus>(statusQueryKey) };
    },
    mutationFn: ({ run }) => run(),
    onSuccess: (value, { kind }, context) => {
      const live = queryClient.getQueryData<RecoveryStatus>(statusQueryKey);
      const statusAtStart = context?.statusAtStart;
      const retryAck = kind === "retry" && value.phase === "checking";
      const provisional = value.phase === "idle" || retryAck;
      if (live && live !== statusAtStart && (provisional || value.updatedAt === live.updatedAt)) return;
      const authoritative = (!!value.workflowId || (kind === "inspect" && provisionalAck.current)) && live === statusAtStart;
      commitStatus(value, authoritative, retryAck);
      if (kind !== "inspect") void queryClient.invalidateQueries({ queryKey: historyQueryKey });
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
  const canCancel = !!status && (ACTIVE_PHASES.has(status.phase) || status.phase === "awaiting_permission" || status.hookActive);
  const hookOnly = status?.phase === "idle" && status.hookActive;
  const tone = status ? phaseTone(hookOnly ? "checking" : status.phase, theme.colors) : null;
  const updatedText = status ? formatUpdatedAt(status.updatedAt) : "";
  const showStatusLoading = useDelayedFlag(!status && !error && statusQuery.isPending, 300, 500, !!error);
  const heading = status
    ? hookOnly ? tx("自动动作执行中") : tx(phaseLabels[status.phase])
    : error
      ? tx("无法读取恢复状态")
      : showStatusLoading ? tx("正在读取恢复状态…") : tx("恢复状态");

  return <View style={{ padding: layout.compact ? 16 : 24, gap: 16, backgroundColor: theme.colors.surface0 }}>
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 18, fontWeight: "600" }}>{heading}</Text>
        {tone && <StatusPill label={tx(tone.label)} color={tone.color} muted={tone.color === theme.colors.foregroundMuted} theme={theme} />}
      </View>
      {!!updatedText && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>{tx("更新于")}{updatedText}</Text>}
      {!!status?.reason && <Text style={{ color: theme.colors.foregroundMuted, lineHeight: 20 }}>{status.reason}</Text>}
      {!!error && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 13, lineHeight: 19 }}>{error}</Text>}
    </View>
    <SettingsSection title={tx("恢复操作")}><SettingsCard>
      <SettingsAction label={tx("检查原会话与恢复记录")} actionLabel={activeAction === "inspect" ? tx("检查中…") : tx("检查状态")} disabled={busy}
        onPress={() => actionMutation.mutate({ kind: "inspect", run: () => inspect({ agentId }) })} />
      {status?.workflowId && <SettingsAction label={tx("核对原会话后解除此次占用")} hint={status.workflowKind === "recovery" ? tx("会检查会话是否空闲；请先在原会话确认上次操作结果，解除后不会重发。") : tx("会检查会话是否空闲及对应轮次的证据。")} actionLabel={activeAction === "release" ? tx("核对中…") : tx("核对并解除占用")} disabled={busy}
        onPress={() => actionMutation.mutate({ kind: "release", run: () => release({ agentId, executionId: status.workflowId! }) })} />}
      <SettingsAction label={tx("按当前规则手动重试一次")} actionLabel={activeAction === "retry" ? tx("重试中…") : tx("重试恢复")} disabled={busy}
        onPress={() => actionMutation.mutate({ kind: "retry", run: () => retry({ agentId }) })} />
      <SettingsAction label={tx("停止尚未提交的自动动作")} hint={!canCancel && status ? tx("当前没有进行中的自动动作") : undefined} actionLabel={activeAction === "cancel" ? tx("取消中…") : tx("取消自动续执行")} disabled={busy || !canCancel}
        onPress={() => actionMutation.mutate({ kind: "cancel", run: () => cancel({ agentId }) })} />
    </SettingsCard></SettingsSection>
    <ExecutionHistory agentId={agentId} theme={theme} />
  </View>;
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

function ExecutionHistory({ agentId, theme }: { agentId: string; theme: PluginAgentPanelProps["theme"] }) {
  const { tx, locale } = useI18n();
  const load = useRpc(historyPageRpc);
  const queryClient = useQueryClient();
  const queryKey = ["paseo-hook-actions", "hooks-history", agentId] as const;
  const [expanded, setExpanded] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>("all");
  const [stateFilter, setStateFilter] = useState<ExecutionStateFilter>("all");
  const historyQuery = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => load({ agentId, limit: 20, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: HistoryPage) => last.nextCursor ?? undefined,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const rebuild = useMutation({
    onMutate: () => queryClient.cancelQueries({ queryKey }),
    mutationFn: () => load({ agentId, limit: 20, rebuild: true }),
    onSuccess: page => queryClient.setQueryData<InfiniteData<HistoryPage, string | undefined>>(queryKey, { pages: [page], pageParams: [undefined] }),
  });
  const rows = historyQuery.data?.pages.flatMap(page => page.records) ?? [];
  const error = rebuild.isError ? tx("无法重新读取原始记录") : historyQuery.isError ? tx("无法读取执行历史") : "";
  const loading = historyQuery.isPending;
  const refreshing = (historyQuery.isFetching && !historyQuery.isPending) || rebuild.isPending;
  const activeFilter = filter === "all" || rows.some(row => row.event === filter) ? filter : "all";
  useEffect(() => {
    if (filter !== "all" && rows.length && !rows.some(row => row.event === filter)) setFilter("all");
  }, [filter, rows]);
  const showSkeleton = useDelayedFlag(loading && !rows.length && !error, 300, 500, !!error);
  const holdingSkeleton = showSkeleton && !error;
  const visible = rows.filter(r => (activeFilter === "all" || r.event === activeFilter) && matchesExecutionFilter(r, stateFilter));
  const stateFilters: Array<{ value: ExecutionStateFilter; label: string }> = [
    { value: "all", label: tx("全部状态") },
    { value: "confirmed", label: tx("已完成") },
    { value: "settled", label: tx("已解除/已结束") },
    { value: "failed", label: tx("失败") },
    { value: "uncertain", label: tx("待核对/进行中") },
    { value: "skipped", label: tx("已跳过/取消") },
  ];
  return <SettingsSection title={tx("最近执行")}><SettingsCard><View style={{ padding: 12, gap: 8 }} aria-busy={loading || refreshing || holdingSkeleton || undefined}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {["all", ...new Set(rows.map(r => r.event))].map(f => <ActionButton key={f} selected={activeFilter === f} label={(activeFilter === f ? "✓ " : "") + ((f === "all" ? tx("全部") : tx(eventNames[f as Execution["event"]])) ?? f)} theme={theme} onPress={() => setFilter(f)} />)}
      <ActionButton label={refreshing ? tx("刷新中…") : tx("刷新记录")} disabled={loading || refreshing} theme={theme} onPress={() => void historyQuery.refetch()} />
      <ActionButton label={rebuild.isPending ? tx("重新读取中…") : tx("重新读取原始记录")} disabled={loading || refreshing} theme={theme} onPress={() => rebuild.mutate()} />
    </View>
    {rows.length > 0 && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {stateFilters.map(item => <ActionButton key={item.value} selected={stateFilter === item.value} label={(stateFilter === item.value ? "✓ " : "") + item.label} theme={theme} onPress={() => setStateFilter(item.value)} />)}
    </View>}
    {!!error && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{error}</Text>}
    {holdingSkeleton && <SkeletonLines theme={theme} rows={2} />}
    {!holdingSkeleton && loading && !rows.length && !error && <View style={{ minHeight: 38 }} />}
    {visible.map(row => {
      const tone = executionBadgeTone(row, theme.colors);
      return <View key={row.id} style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <StatusPill label={tx(tone.label)} color={tone.color} muted={tone.color === theme.colors.foregroundMuted} theme={theme} />
          <View style={{ flex: 1, minWidth: 160 }}>
            <ActionButton label={formatUpdatedAt(row.startedAt) + " · " + row.ruleId + " · " + row.reason} theme={theme} onPress={() => setExpanded(id => id === row.id ? null : row.id)} />
          </View>
        </View>
        {expanded === row.id && <Text selectable style={{ color: theme.colors.foreground, backgroundColor: theme.colors.surface1, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 6, padding: 10, fontFamily: "monospace", fontSize: 12, lineHeight: 18 }}>{[row.event + " · " + row.source,
          row.contract && tx("目录 v{{p0}} · {{p1}}", { p0: row.contract.definitionVersion, p1: row.contract.hook }),
          row.contract && [row.contract.provider, row.contract.workspaceId, "Agent " + row.contract.agentId,
            row.contract.eventId && tx("事件 ") + row.contract.eventId].filter(Boolean).join(" · "),
          row.contract?.conditions.length ? row.contract.conditions.map(group => group.map(x => x.field + " " + x.op + (x.threshold === undefined ? "" : " " + x.threshold)).join(" AND ")).join(" OR ") : null,
          row.cursor && tx("时间线 {{p0}} · 基线 {{p1}}", { p0: row.cursor.epoch, p1: row.cursor.baselineSeq }),
          (row.prompt?.observedTurnId || row.cursor?.observedTurnId) && tx("已观察轮次 ") + (row.prompt?.observedTurnId ?? row.cursor?.observedTurnId),
          row.actionListId && row.actionListId + tx(" · 修订 ") + row.revision, row.permission && permissionHistory(row.permission, locale),
          ...row.steps.map((step, i) => [(i + 1) + ". " + step.type, step.stepId, step.completion, step.submission && tx(submissionLabels[step.submission]), step.state,
            step.observation?.turnId && tx("轮次 ") + step.observation.turnId, step.observation?.outcome, step.deliveryId].filter(Boolean).join(" · ")),
          !row.steps.some(step => step.deliveryId === row.deliveryId) && row.deliveryId].filter(Boolean).join("\n")}</Text>}
      </View>;
    })}
    {!loading && !error && !visible.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{rows.length ? tx("没有符合当前筛选条件的执行记录") : tx("暂无执行记录")}</Text>}
    {historyQuery.hasNextPage && <View style={{ flexDirection: "row" }}>
      <ActionButton label={historyQuery.isFetchingNextPage ? tx("加载中…") : tx("加载更多记录")} disabled={loading || refreshing} theme={theme} onPress={() => void historyQuery.fetchNextPage()} />
    </View>}
  </View></SettingsCard></SettingsSection>;
}
