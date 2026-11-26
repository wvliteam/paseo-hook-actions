import type { PluginClientContext } from "@getpaseo/plugin/client";
import { RecoverySettingsScreen } from "./client/settings";
import { RecoveryPanel, RecoveryRow } from "./client/status";
import { cancelRpc, inspectRpc, retryRpc, statusSchema } from "./shared/contracts";
import hookSvg from "./client/hook.svg";

const hookIcon = { svg: hookSvg };

export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({ id: "recovery", title: "规则配置", icon: hookIcon, Component: RecoverySettingsScreen });
  client.addAgentPanel({ id: "recovery", title: "规则执行状态", icon: hookIcon, locations: ["workspace", "explorer"], Component: RecoveryPanel });
  client.addTimelineRenderer({ kind: "recovery-status", version: 1, schema: statusSchema, Component: RecoveryRow });
  for (const command of [
    { name: "turn-limit-status", description: "查看规则执行状态", contract: inspectRpc },
    { name: "turn-limit-retry", description: "按规则手动重试一次", contract: retryRpc },
    { name: "turn-limit-cancel", description: "取消尚未提交的自动续执行", contract: cancelRpc },
  ]) {
    client.addSlashCommand({ name: command.name, description: command.description, argumentHint: "", context: "agent",
      async onSubmit({ agent, rpc, openPanel }) { await rpc(command.contract, { agentId: agent.id }); openPanel("recovery"); },
    });
  }
  client.addCommandCenterItem({ id: "recovery-status", title: "查看规则执行状态", icon: hookIcon, context: "agent",
    onSelect({ openPanel }) { openPanel("recovery"); },
  });
  return () => {};
}
