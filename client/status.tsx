import { ActionButton } from "./hook-settings";
import { SkeletonLines, useDelayedFlag } from "./ui-primitives";
import { eventNames } from "../shared/event-catalog";
import type { Execution } from "../shared/hook-actions";
import { useAgent, useRpc, type PluginAgentPanelProps, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { cancelRpc, historyRpc, inspectRpc, phaseLabels, releaseRpc, retryRpc, STATUS_KEY, statusSchema, type Phase, type RecoveryStatus } from "../shared/contracts";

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

export function RecoveryRow({ item, theme }: PluginTimelineItemProps<RecoveryStatus>) {
  const tone = phaseTone(item.data.phase, theme.colors);
  return <View style={{ paddingVertical: 10, gap: 4 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tone.color }} />
      <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>{phaseLabels[item.data.phase]}</Text>
    </View>
    {!!item.data.reason && <Text style={{ color: theme.colors.foregroundMuted }}>{item.data.reason}</Text>}
  </View>;
}

type ActionKind = "inspect" | "retry" | "cancel" | "release";

export function RecoveryPanel(props: PluginAgentPanelProps) {
  return <AgentRecoveryPanel key={props.params.agentId} {...props} />;
}

function AgentRecoveryPanel({ params: { agentId }, theme, layout }: PluginAgentPanelProps) {
  const inspect = useRpc(inspectRpc);
  const retry = useRpc(retryRpc);
  const release = useRpc(releaseRpc);
  const cancel = useRpc(cancelRpc);
  const metadata = useAgent(agentId, agent => agent.metadata?.[STATUS_KEY]);
  const [status, setStatus] = useState<RecoveryStatus | null>(null);
  const latestStatus = useRef<RecoveryStatus | null>(null);
  const latestRequest = useRef(0);
  const [error, setError] = useState("");
  const [activeAction, setActiveAction] = useState<ActionKind | null>(null);

  const acceptStatus = useCallback((value: RecoveryStatus, authoritative = false) => {
    if (value.agentId !== agentId || (!authoritative && latestStatus.current && value.updatedAt < latestStatus.current.updatedAt)) return;
    latestStatus.current = value;
    setStatus(value);
  }, [agentId]);

  useEffect(() => {
    const parsed = statusSchema.safeParse(metadata);
    if (parsed.success) acceptStatus(parsed.data);
  }, [metadata, acceptStatus]);

  const act = useCallback(async (kind: ActionKind | null, fn: typeof inspect) => {
    const request = ++latestRequest.current;
    const statusAtStart = latestStatus.current;
    setActiveAction(kind);
    setError("");
    try {
      const value = await fn({ agentId });
      if (request !== latestRequest.current) return;
      const live = latestStatus.current;
      // An empty inspect or a retry acknowledgement gets a fresh timestamp without reading a newer journal record.
      const provisional = value.phase === "idle" || (kind === "retry" && value.phase === "checking");
      if (live && live !== statusAtStart && (provisional || value.updatedAt === live.updatedAt)) return;
      // An earlier idle check may have a newer display timestamp than a restored workflow.
      acceptStatus(value, !!value.workflowId && live === statusAtStart);
    } catch (e) {
      if (request !== latestRequest.current) return;
      const isInspect = kind === null || kind === "inspect";
      if (isInspect && latestStatus.current !== statusAtStart) return;
      setError(e instanceof Error && e.message ? e.message : isInspect ? "无法读取恢复状态" : "操作失败");
    } finally {
      if (request === latestRequest.current) setActiveAction(null);
    }
  }, [agentId, acceptStatus]);

  useEffect(() => {
    void act(null, inspect);
    return () => { latestRequest.current++; };
  }, [act, inspect]);

  const busy = activeAction !== null;
  const canCancel = !!status && (ACTIVE_PHASES.has(status.phase) || status.phase === "awaiting_permission" || status.hookActive);
  const hookOnly = status?.phase === "idle" && status.hookActive;
  const tone = status ? phaseTone(hookOnly ? "checking" : status.phase, theme.colors) : null;
  const updatedText = status ? formatUpdatedAt(status.updatedAt) : "";
  const heading = status
    ? hookOnly ? "自动动作执行中" : phaseLabels[status.phase]
    : error
      ? "无法读取恢复状态"
      : "正在读取恢复状态…";

  return <View style={{ padding: layout.compact ? 16 : 24, gap: 16, backgroundColor: theme.colors.surface0 }}>
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 18, fontWeight: "600" }}>{heading}</Text>
        {tone && <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: theme.colors.surface1, borderWidth: 1, borderColor: theme.colors.border }}>
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: tone.color }} />
          <Text style={{ color: tone.color, fontSize: 12, fontWeight: "600" }}>{tone.label}</Text>
        </View>}
      </View>
      {!!updatedText && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>更新于 {updatedText}</Text>}
      {!!status?.reason && <Text style={{ color: theme.colors.foregroundMuted, lineHeight: 20 }}>{status.reason}</Text>}
      {!!error && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 13, lineHeight: 19 }}>{error}</Text>}
    </View>
    <SettingsSection title="恢复操作"><SettingsCard>
      <SettingsAction label="检查原会话与恢复记录" actionLabel={activeAction === "inspect" ? "检查中…" : "检查状态"} disabled={busy} onPress={() => void act("inspect", inspect)} />
      {status?.workflowId && <SettingsAction label="核对原会话后解除此次占用" hint="会检查会话是否空闲及对应轮次的证据。" actionLabel={activeAction === "release" ? "核对中…" : "核对并解除占用"} disabled={busy}
        onPress={() => void act("release", input => release({ ...input, executionId: status.workflowId! }))} />}
      <SettingsAction label="按当前规则手动重试一次" actionLabel={activeAction === "retry" ? "重试中…" : "重试恢复"} disabled={busy} onPress={() => void act("retry", retry)} />
      <SettingsAction label="停止尚未提交的自动动作" hint={!canCancel && status ? "当前没有进行中的自动动作" : undefined} actionLabel={activeAction === "cancel" ? "取消中…" : "取消自动续执行"} disabled={busy || !canCancel} onPress={() => void act("cancel", cancel)} />
    </SettingsCard></SettingsSection>
    <ExecutionHistory agentId={agentId} theme={theme} />
  </View>;
}

const submissionLabels = { not_sent: "未提交", unknown: "接收情况未知", accepted: "SDK 已接收" };
function permissionHistory(evidence: NonNullable<Execution["permission"]>) {
  const attempt = evidence.attempted;
  const intent = [attempt?.behavior ?? evidence.decision, attempt?.selectedActionId ?? evidence.option].filter(Boolean).join(" · ");
  const final = evidence.final;
  return [`请求 ${evidence.requestId}`, `插件应答 ${intent || "未知"} · ${submissionLabels[evidence.submission]}`,
    final && `请求最终结果 ${final.behavior}${final.selectedActionId ? " · " + final.selectedActionId : ""}（应答方未知）`]
    .filter(Boolean).join("\n");
}

function ExecutionHistory({ agentId, theme }: { agentId: string; theme: PluginAgentPanelProps["theme"] }) {
  const load = useRpc(historyRpc);
  const [history, setHistory] = useState<{ agentId: string; rows: Execution[] } | null>(null);
  const [errorState, setErrorState] = useState<{ agentId: string; message: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>("全部");
  const [revision, setRevision] = useState(0);
  const loadedAgent = useRef<string | null>(null);
  useEffect(() => {
    let current = true;
    const isInitial = loadedAgent.current !== agentId;
    if (isInitial) {
      setLoading(true);
      setRefreshing(false);
    } else {
      setRefreshing(true);
    }
    void load({ agentId }).then(items => {
      if (!current) return;
      loadedAgent.current = agentId;
      setHistory({ agentId, rows: items });
      setErrorState(null);
      setFilter(value => value === "全部" || items.some(row => row.event === value) ? value : "全部");
    }).catch(() => {
      if (current) setErrorState({ agentId, message: "无法读取执行历史" });
    }).finally(() => {
      if (current) {
        setLoading(false);
        setRefreshing(false);
      }
    });
    return () => { current = false; };
  }, [agentId, load, revision]);
  const rows = history?.agentId === agentId ? history.rows : [];
  const error = errorState?.agentId === agentId ? errorState.message : "";
  const currentAgentLoading = loading || loadedAgent.current !== agentId;
  const activeFilter = filter === "全部" || rows.some(row => row.event === filter) ? filter : "全部";
  const showSkeleton = useDelayedFlag(currentAgentLoading && !rows.length && !error, 300, 500);
  const visible = rows.filter(r => activeFilter === "全部" || r.event === activeFilter);
  return <SettingsSection title="最近执行"><SettingsCard><View style={{ padding: 12, gap: 8 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {["全部", ...new Set(rows.map(r => r.event))].map(f => <ActionButton key={f} label={(activeFilter === f ? "✓ " : "") + (eventNames[f as Execution["event"]] ?? f)} theme={theme} onPress={() => setFilter(f)} />)}
      <ActionButton label={refreshing ? "刷新中…" : "刷新记录"} disabled={loading || refreshing} theme={theme} onPress={() => setRevision(n => n + 1)} />
    </View>
    {!!error && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{error}</Text>}
    {currentAgentLoading && !rows.length && !error && (showSkeleton ? <SkeletonLines theme={theme} rows={2} /> : <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>正在读取执行记录…</Text>)}
    {visible.map(row => <View key={row.id} style={{ gap: 6 }}>
      <ActionButton label={formatUpdatedAt(row.startedAt) + " · " + row.ruleId + " · " + row.reason} theme={theme} onPress={() => setExpanded(id => id === row.id ? null : row.id)} />
      {expanded === row.id && <Text selectable style={{ color: theme.colors.foreground, backgroundColor: theme.colors.surface1, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 6, padding: 10, fontFamily: "monospace", fontSize: 12, lineHeight: 18 }}>{[row.event + " · " + row.source,
        row.contract && `目录 v${row.contract.definitionVersion} · ${row.contract.hook}`,
        row.contract && [row.contract.provider, row.contract.workspaceId, "Agent " + row.contract.agentId,
          row.contract.eventId && "事件 " + row.contract.eventId].filter(Boolean).join(" · "),
        row.contract?.conditions.length ? row.contract.conditions.map(group => group.map(x => x.field + " " + x.op + (x.threshold === undefined ? "" : " " + x.threshold)).join(" AND ")).join(" OR ") : null,
        row.cursor && `时间线 ${row.cursor.epoch} · 基线 ${row.cursor.baselineSeq}`,
        (row.prompt?.observedTurnId || row.cursor?.observedTurnId) && "已观察轮次 " + (row.prompt?.observedTurnId ?? row.cursor?.observedTurnId),
        row.actionListId && row.actionListId + " · 修订 " + row.revision, row.permission && permissionHistory(row.permission),
        ...row.steps.map((step, i) => [(i + 1) + ". " + step.type, step.stepId, step.completion, step.submission && submissionLabels[step.submission], step.state,
          step.observation?.turnId && "轮次 " + step.observation.turnId, step.observation?.outcome, step.deliveryId].filter(Boolean).join(" · ")),
        !row.steps.some(step => step.deliveryId === row.deliveryId) && row.deliveryId].filter(Boolean).join("\n")}</Text>}
    </View>)}
    {!currentAgentLoading && !error && !visible.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>暂无执行记录</Text>}
  </View></SettingsCard></SettingsSection>;
}
