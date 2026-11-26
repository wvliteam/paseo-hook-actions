import { useAgent, useRpc, type PluginAgentPanelProps, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { cancelRpc, inspectRpc, phaseLabels, retryRpc, STATUS_KEY, statusSchema, type Phase, type RecoveryStatus } from "../shared/contracts";

const ACTIVE_PHASES = new Set<Phase>([
  "detected", "checking", "compact_dispatching", "compact_waiting",
  "settling", "resume_dispatching", "resume_waiting",
]);

function phaseTone(phase: Phase, colors: PluginAgentPanelProps["theme"]["colors"]): { color: string; label: string } {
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

type ActionKind = "inspect" | "retry" | "cancel";

export function RecoveryPanel(props: PluginAgentPanelProps) {
  return <AgentRecoveryPanel key={props.params.agentId} {...props} />;
}

function AgentRecoveryPanel({ params: { agentId }, theme, layout }: PluginAgentPanelProps) {
  const inspect = useRpc(inspectRpc);
  const retry = useRpc(retryRpc);
  const cancel = useRpc(cancelRpc);
  const metadata = useAgent(agentId, agent => agent.metadata?.[STATUS_KEY]);
  const [status, setStatus] = useState<RecoveryStatus | null>(null);
  const latestStatus = useRef<RecoveryStatus | null>(null);
  const latestRequest = useRef(0);
  const [error, setError] = useState("");
  const [activeAction, setActiveAction] = useState<ActionKind | null>(null);

  const acceptStatus = useCallback((value: RecoveryStatus) => {
    if (value.agentId !== agentId || (latestStatus.current && value.updatedAt < latestStatus.current.updatedAt)) return;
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
      acceptStatus(value);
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
  const canCancel = !!status && (ACTIVE_PHASES.has(status.phase) || status.phase === "awaiting_permission");
  const tone = status ? phaseTone(status.phase, theme.colors) : null;
  const updatedText = status ? formatUpdatedAt(status.updatedAt) : "";
  const heading = status
    ? phaseLabels[status.phase]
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
      {!!updatedText && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>更新于 {updatedText}</Text>}
      {!!status?.reason && <Text style={{ color: theme.colors.foregroundMuted, lineHeight: 20 }}>{status.reason}</Text>}
      {!!error && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 13, lineHeight: 19 }}>{error}</Text>}
    </View>
    <SettingsSection title="恢复操作"><SettingsCard>
      <SettingsAction label="检查原会话与恢复记录" actionLabel={activeAction === "inspect" ? "检查中…" : "检查状态"} disabled={busy} onPress={() => void act("inspect", inspect)} />
      <SettingsAction label="按当前规则手动重试一次" actionLabel={activeAction === "retry" ? "重试中…" : "重试恢复"} disabled={busy} onPress={() => void act("retry", retry)} />
      <SettingsAction label="停止尚未提交的自动动作" hint={!canCancel && status ? "当前没有进行中的自动动作" : undefined} actionLabel={activeAction === "cancel" ? "取消中…" : "取消自动续执行"} disabled={busy || !canCancel} onPress={() => void act("cancel", cancel)} />
    </SettingsCard></SettingsSection>
  </View>;
}
