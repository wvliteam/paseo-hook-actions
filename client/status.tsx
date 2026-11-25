import { useAgent, useRpc, type PluginAgentPanelProps, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { cancelRpc, inspectRpc, phaseLabels, retryRpc, STATUS_KEY, statusSchema, type RecoveryStatus } from "../shared/contracts";

export function RecoveryRow({ item, theme }: PluginTimelineItemProps<RecoveryStatus>) {
  return <View style={{ paddingVertical: 10, gap: 4 }}>
    <Text style={{ color: theme.colors.foreground }}>{phaseLabels[item.data.phase]}</Text>
    {!!item.data.reason && <Text style={{ color: theme.colors.foregroundMuted }}>{item.data.reason}</Text>}
  </View>;
}
export function RecoveryPanel({ params, theme, layout }: PluginAgentPanelProps) {
  const inspect = useRpc(inspectRpc);
  const retry = useRpc(retryRpc);
  const cancel = useRpc(cancelRpc);
  const metadata = useAgent(params.agentId, agent => agent.metadata?.[STATUS_KEY]);
  const [status, setStatus] = useState<RecoveryStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { const parsed = statusSchema.safeParse(metadata); if (parsed.success) setStatus(parsed.data); }, [metadata]);
  useEffect(() => { let alive = true; void inspect({ agentId: params.agentId }).then(value => { if (alive) setStatus(value); }).catch(() => { if (alive) setError("无法读取恢复状态"); }); return () => { alive = false; }; }, [params.agentId, inspect]);
  const act = async (fn: typeof inspect) => {
    setBusy(true); setError("");
    try { setStatus(await fn({ agentId: params.agentId })); }
    catch (e) { setError(e instanceof Error ? e.message : "操作失败"); }
    finally { setBusy(false); }
  };
  return <View style={{ padding: layout.compact ? 16 : 24, gap: 16, backgroundColor: theme.colors.surface0 }}>
    <Text style={{ color: theme.colors.foreground, fontSize: 18 }}>{status ? phaseLabels[status.phase] : "正在读取恢复状态…"}</Text>
    {!!status?.reason && <Text style={{ color: theme.colors.foregroundMuted }}>{status.reason}</Text>}
    {!!error && <Text style={{ color: theme.colors.foreground }}>{error}</Text>}
    <SettingsSection title="恢复操作"><SettingsCard>
      <SettingsAction label="检查原会话与恢复记录" actionLabel="检查状态" disabled={busy} onPress={() => act(inspect)} />
      <SettingsAction label="按当前规则手动重试一次" actionLabel="重试恢复" disabled={busy} onPress={() => act(retry)} />
      <SettingsAction label="停止尚未提交的自动动作" actionLabel="取消自动续执行" disabled={busy} onPress={() => act(cancel)} />
    </SettingsCard></SettingsSection>
  </View>;
}
