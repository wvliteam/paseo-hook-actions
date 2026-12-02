import type { PluginClientContext } from "@getpaseo/plugin/client";
import { RecoverySettingsScreen } from "./client/settings";
import { RecoveryPanel, RecoveryRow } from "./client/status";
import { cancelRpc, inspectRpc, retryRpc, timelineStatusSchema, noteSchema, userInputRpc } from "./shared/contracts";
import { Text } from "react-native";
import hookSvg from "./client/hook.svg";

const hookIcon = { svg: hookSvg };

export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({ id: "recovery", title: "规则配置", icon: hookIcon, Component: RecoverySettingsScreen });
  client.addAgentPanel({ id: "recovery", title: "规则执行状态", icon: hookIcon, locations: ["workspace", "explorer"], Component: RecoveryPanel });
  client.addTimelineRenderer({ kind: "recovery-status", version: 1, schema: timelineStatusSchema, Component: RecoveryRow });
  client.addTimelineRenderer({ kind: "hook-note", version: 1, schema: noteSchema,
    Component: ({ item, theme }) => <Text style={{ color: theme.colors.foreground }}>{item.data.text}</Text> });
  client.addSlashCommand({ name: "hook-input", description: "发送可供成功规则确认来源的用户任务", context: "agent", argumentHint: "任务内容",
    async onSubmit({ args, agent, paseo, rpc }) {
      const text = args.trim();
      if (!text || text.startsWith("/")) throw new Error("请输入普通任务文本");
      const messageId = await rpc(userInputRpc, { agentId: agent.id });
      await paseo.agents.ref(agent.id).send(text, { messageId });
    },
  });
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
