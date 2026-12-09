import type { PluginClientContext } from "@getpaseo/plugin/client";
import { RecoverySettingsScreen } from "./client/settings";
import { RecoveryPanel, RecoveryRow } from "./client/status";
import { cancelRpc, inspectRpc, retryRpc, timelineStatusSchema, noteSchema, userInputRpc } from "./shared/contracts";
import { Text } from "react-native";
import hookSvg from "./client/hook.svg";
import { HostI18n, message, messages } from "./client/host-i18n";
import { uiMessageKey } from "./shared/i18n";

const hookIcon = { svg: hookSvg };

export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({ id: "recovery", title: message("规则配置"), icon: hookIcon, Component: props => <HostI18n><RecoverySettingsScreen {...props} /></HostI18n> });
  client.addAgentPanel({ id: "recovery", title: message("规则执行状态"), icon: hookIcon, locations: ["workspace", "explorer"], Component: props => <HostI18n><RecoveryPanel {...props} /></HostI18n> });
  client.addTimelineRenderer({ kind: "recovery-status", version: 1, schema: timelineStatusSchema, Component: props => <HostI18n><RecoveryRow {...props} /></HostI18n> });
  client.addTimelineRenderer({ kind: "hook-note", version: 1, schema: noteSchema,
    Component: ({ item, theme }) => <Text style={{ color: theme.colors.foreground }}>{item.data.text}</Text> });
  client.addSlashCommand({ name: "hook-input", description: message("发送可供成功规则确认来源的用户任务"), context: "agent", argumentHint: message("任务内容"),
    async onSubmit({ args, agent, paseo, rpc }) {
      const text = args.trim();
      if (!text || text.startsWith("/")) throw new Error(client.i18n.t(messages, uiMessageKey("请输入普通任务文本"), { count: 0 }));
      const messageId = await rpc(userInputRpc, { agentId: agent.id });
      await paseo.agents.ref(agent.id).send(text, { messageId });
    },
  });
  for (const command of [
    { name: "hook-status", description: "查看规则执行状态", contract: inspectRpc },
    { name: "hook-retry", description: "按规则手动重试一次", contract: retryRpc },
    { name: "hook-cancel", description: "取消尚未提交的自动续执行", contract: cancelRpc },
    { name: "turn-limit-status", description: "查看规则执行状态（/hook-status 兼容别名）", contract: inspectRpc },
    { name: "turn-limit-retry", description: "按规则手动重试一次（/hook-retry 兼容别名）", contract: retryRpc },
    { name: "turn-limit-cancel", description: "取消尚未提交的自动续执行（/hook-cancel 兼容别名）", contract: cancelRpc },
  ]) {
    client.addSlashCommand({ name: command.name, description: message(command.description), argumentHint: "", context: "agent",
      async onSubmit({ agent, rpc, openPanel }) { await rpc(command.contract, { agentId: agent.id }); openPanel("recovery"); },
    });
  }
  client.addCommandCenterItem({ id: "recovery-status", title: message("查看规则执行状态"), icon: hookIcon, context: "agent",
    onSelect({ openPanel }) { openPanel("recovery"); },
  });
  return () => {};
}
