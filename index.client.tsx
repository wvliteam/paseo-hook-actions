import type { PluginClientContext } from "@getpaseo/plugin/client";
import { RecoverySettingsScreen } from "./client/settings";
import { RecoveryPanel, RecoveryRow } from "./client/status";
import { cancelRpc, inspectRpc, retryRpc, statusSchema } from "./shared/contracts";

export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({ id: "recovery", title: "自动恢复", icon: "RefreshCw", Component: RecoverySettingsScreen });
  client.addAgentPanel({ id: "recovery", title: "轮次上限恢复", icon: "RefreshCw", locations: ["workspace", "explorer"], Component: RecoveryPanel });
  client.addTimelineRenderer({ kind: "recovery-status", version: 1, schema: statusSchema, Component: RecoveryRow });
  for (const command of [
    { name: "turn-limit-status", description: "查看自动恢复状态", contract: inspectRpc },
    { name: "turn-limit-retry", description: "手动重试轮次上限恢复", contract: retryRpc },
    { name: "turn-limit-cancel", description: "取消尚未提交的自动续执行", contract: cancelRpc },
  ]) {
    client.addSlashCommand({ name: command.name, description: command.description, argumentHint: "", context: "agent",
      async onSubmit({ agent, rpc, openPanel }) { await rpc(command.contract, { agentId: agent.id }); openPanel("recovery"); },
    });
  }
  client.addCommandCenterItem({ id: "recovery-status", title: "查看轮次上限恢复", icon: "RefreshCw", context: "agent",
    onSelect({ openPanel }) { openPanel("recovery"); },
  });
  return () => {};
}
