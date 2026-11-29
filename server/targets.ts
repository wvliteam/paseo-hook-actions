import type { McpServerConfig } from "@getpaseo/protocol/agent-types";
import type { Target } from "../shared/hook-actions";
export function connectionValues(values: Target["headers"], header = false): Record<string, string> {
  return Object.fromEntries(Object.entries(values ?? {}).map(([key, value]) => {
    const resolved = typeof value === "string" ? value : process.env[value.env];
    if (resolved === undefined) throw new Error("连接配置引用的环境变量不可用");
    if (header && /[\r\n]/.test(resolved)) throw new Error("HTTP header 不能包含换行");
    return [header ? key.toLowerCase() : key, resolved];
  }));
}
export function mcpConnection(target: Target): McpServerConfig {
  const alwaysLoad = target.alwaysLoad === undefined ? {} : { alwaysLoad: target.alwaysLoad };
  if (target.transport === "stdio") {
    if (!target.command) throw new Error("stdio MCP 缺少启动命令");
    return { type: "stdio", command: target.command, ...(target.args && { args: target.args }), ...(target.env && { env: connectionValues(target.env) }), ...alwaysLoad };
  }
  if (!target.url) throw new Error("MCP 缺少 URL");
  return { type: target.transport ?? "http", url: target.url, ...(target.headers && { headers: connectionValues(target.headers, true) }), ...alwaysLoad };
}
const envelopeKeys = new Set(["text", "event", "agentId", "deliveryId"]);
export function webhookBody(body: unknown, envelope: Record<string, string>): unknown {
  if (typeof body === "string") return body.replace(/\{\{([^{}]+)\}\}/g, (_match, key: string) => {
    if (!envelopeKeys.has(key)) throw new Error("请求体包含不支持的占位符，仅支持 text、event、agentId、deliveryId");
    return envelope[key];
  });
  if (Array.isArray(body)) return body.map(value => webhookBody(value, envelope));
  if (body && typeof body === "object") return Object.fromEntries(Object.entries(body).map(([key, value]) => [key, webhookBody(value, envelope)]));
  return body;
}
