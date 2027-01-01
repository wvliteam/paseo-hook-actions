import type { McpServerConfig } from "./sdk-types";
import type { Target } from "../shared/hook-actions";
import { stdioLaunchIssue, webhookAllowsBody, webhookBodyIssue, webhookBodyPlaceholders, webhookUrlIssue, type WebhookEnvelope } from "../shared/targets";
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
    const issue = stdioLaunchIssue(target);
    if (issue) throw new Error(issue);
    return { type: "stdio", command: target.command, ...(target.args && { args: target.args }), ...(target.env && { env: connectionValues(target.env) }), ...alwaysLoad };
  }
  if (!target.url) throw new Error("MCP 缺少 URL");
  return { type: target.transport ?? "http", url: target.url, ...(target.headers && { headers: connectionValues(target.headers, true) }), ...alwaysLoad };
}
function isWebhookBodyPlaceholder(key: string): key is typeof webhookBodyPlaceholders[number] {
  return webhookBodyPlaceholders.some(placeholder => placeholder === key);
}

export function webhookBody(body: unknown, envelope: WebhookEnvelope): unknown {
  if (typeof body === "string") return body.replace(/\{\{([^{}]+)\}\}/g, (_match, key: string) => {
    if (!isWebhookBodyPlaceholder(key)) {
      throw new Error(`请求体包含不支持的占位符，仅支持 ${webhookBodyPlaceholders.join("、")}`);
    }
    const value = envelope[key];
    if (value === undefined) throw new Error(`请求体占位符 ${key} 在当前通知中不可用`);
    return value;
  });
  if (Array.isArray(body)) return body.map(value => webhookBody(value, envelope));
  if (body && typeof body === "object") return Object.fromEntries(Object.entries(body).map(([key, value]) => [key, webhookBody(value, envelope)]));
  return body;
}

/** Builds the same method, bytes and headers for test and normal notifications. */
export function webhookRequest(target: Target, envelope: WebhookEnvelope): { method: string; headers: Record<string, string>; body?: string } {
  const urlIssue = webhookUrlIssue(target);
  if (urlIssue) throw new Error(urlIssue);
  const issue = webhookBodyIssue(target);
  if (issue) throw new Error(issue);
  const method = target.method ?? "POST";
  const headers = { ...connectionValues(target.headers, true), "idempotency-key": envelope.deliveryId };
  if (!webhookAllowsBody(method)) return { method, headers };
  const format = target.bodyFormat ?? "json";
  const rendered = target.body === undefined ? format === "text" ? envelope.text : envelope : webhookBody(target.body, envelope);
  let body: string;
  let contentType: string;
  if (format === "text") {
    body = rendered as string;
    contentType = "text/plain; charset=utf-8";
  } else if (format === "form") {
    const form = new URLSearchParams();
    for (const [key, value] of Object.entries(rendered as Record<string, unknown>)) {
      for (const item of Array.isArray(value) ? value : [value]) form.append(key, String(item));
    }
    body = form.toString();
    contentType = "application/x-www-form-urlencoded; charset=utf-8";
  } else {
    body = JSON.stringify(rendered);
    contentType = "application/json";
  }
  return { method, headers: { "content-type": contentType, ...headers }, body };
}
