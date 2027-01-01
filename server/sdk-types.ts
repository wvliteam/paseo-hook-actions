import type { PluginHandlerContext, PluginHookEvents, PluginHookPayload, PluginSessionOpenRequest } from "@getpaseo/plugin/server";

// Use the host-provided plugin entry. Release checkouts do not install our
// development-only client/protocol packages, even for type-only imports.
export type PaseoApi = PluginHandlerContext["paseo"];
export type PaseoAgentHandle = ReturnType<PaseoApi["agents"]["ref"]>;
export type PaseoAgent = NonNullable<ReturnType<PaseoAgentHandle["current"]>>;
export type PaseoAgentTimelineEvent = Parameters<Parameters<PaseoAgentHandle["timeline"]["subscribe"]>[0]>[0];
export type AgentPermissionRequest = PluginHookPayload<"agent.permission.before">["request"];
export type AgentPermissionResponse = PluginHookEvents["agent.permission.after"]["resolution"];
export type McpServerConfig = PluginSessionOpenRequest["mcpServers"][string];
export type JsonValue = Parameters<PaseoAgentHandle["setMetadata"]>[0][string];
