import { z } from "zod";
const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
export const connectionValue = z.union([z.string().max(8192), z.strictObject({ env: envName })]);
const values = z.record(z.string().min(1).max(256), connectionValue);
export const webhookMethods = ["POST", "PUT", "PATCH", "GET", "HEAD", "DELETE", "OPTIONS"] as const;
export const webhookBodyFormats = ["json", "text", "form"] as const;
export function webhookAllowsBody(method = "POST") { return method !== "GET" && method !== "HEAD"; }

function privateIpv4(hostname: string) {
  const parts = hostname.split(".");
  if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part))) return false;
  const octets = parts.map(Number);
  if (octets.some(value => value > 255)) return false;
  const [a, b] = octets;
  return a === 0 || a === 10 || a === 127 || a === 169 && b === 254 ||
    a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 ||
    a === 100 && b >= 64 && b <= 127 || a === 198 && (b === 18 || b === 19) || a >= 224;
}

function privateIpv6(hostname: string) {
  const value = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return value === "::1" || value === "::" || value.startsWith("fc") || value.startsWith("fd") ||
    value.startsWith("fe8") || value.startsWith("fe9") || value.startsWith("fea") || value.startsWith("feb") ||
    value.startsWith("ff") || value.startsWith("::ffff:10.") || value.startsWith("::ffff:192.168.") ||
    value.startsWith("::ffff:127.");
}

/**
 * Static egress guard for webhook targets. DNS names are intentionally not
 * resolved here because the schema is also used in the client. Literal local,
 * link-local, multicast and reserved addresses require an explicit opt-in.
 */
export function webhookUrlIssue(target: { url?: string; allowPrivateNetwork?: boolean }): string | undefined {
  if (!target.url || target.allowPrivateNetwork) return;
  let parsed: URL;
  try { parsed = new URL(target.url); }
  catch { return "Webhook 地址无效"; }
  if (parsed.username || parsed.password) return "Webhook 地址不能包含用户名或密码";
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    return "Webhook 默认禁止访问本机或内网域名，如确有需要请显式允许私有网络";
  }
  if (privateIpv4(hostname) || privateIpv6(hostname)) {
    return "Webhook 默认禁止访问本机或内网地址，如确有需要请显式允许私有网络";
  }
}

export function stdioCommandIssue(command: string): string | undefined {
  if (!command || /[\u0000\r\n;&|`$<>]/.test(command)) return "stdio MCP 命令只能是可执行文件路径，Shell 操作符请放入参数协议中";
  if (command.split(/[\\/]/).some(part => part === "..")) return "stdio MCP 命令不能包含父目录跳转";
}

export function stdioArgumentIssue(args: readonly string[] | undefined): string | undefined {
  if (args?.some(value => /[\u0000\r\n]/.test(value))) return "stdio MCP 启动参数不能包含控制字符";
}

export function webhookBodyIssue(target: { method?: string; bodyFormat?: string; body?: unknown }): string | undefined {
  if (!webhookAllowsBody(target.method) && target.body !== undefined) return "GET 和 HEAD 请求不能配置请求体";
  if (target.bodyFormat !== undefined && !webhookBodyFormats.some(format => format === target.bodyFormat)) return "Webhook 请求体格式无效";
  if (target.body === undefined) return;
  if (target.bodyFormat === "text" && typeof target.body !== "string") return "文本请求体必须是字符串";
  if (target.bodyFormat === "form") {
    const scalar = (value: unknown) => typeof value === "string" || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value);
    if (!target.body || typeof target.body !== "object" || Array.isArray(target.body) ||
        !Object.values(target.body).every(value => scalar(value) || Array.isArray(value) && value.every(scalar))) {
      return "表单请求体必须是扁平对象，值为文本、数字、布尔值或这些值的数组";
    }
  }
}
export const targetSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/), kind: z.enum(["webhook", "mcp"]),
  url: z.url({ protocol: /^https?$/ }).optional(),
  transport: z.enum(["http", "sse", "stdio"]).optional(),
  headers: values.optional(), method: z.enum(webhookMethods).optional(),
  bodyFormat: z.enum(webhookBodyFormats).optional(), body: z.json().optional(), timeoutMs: z.number().int().min(100).max(120000).optional(),
  // Local/private destinations are useful for self-hosted integrations, but
  // they are an explicit capability rather than the default webhook scope.
  allowPrivateNetwork: z.boolean().optional(),
  command: z.string().trim().min(1).max(4096).optional(), args: z.array(z.string().max(8192)).max(128).optional(),
  env: z.record(envName, connectionValue).optional(), alwaysLoad: z.boolean().optional(),
}).superRefine((target, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: "custom", message });
  if (target.kind === "mcp" && target.transport === "stdio") {
    if (!target.command) issue("stdio MCP 需要启动命令");
    if (target.command) { const commandIssue = stdioCommandIssue(target.command); if (commandIssue) issue(commandIssue); }
    const argsIssue = stdioArgumentIssue(target.args); if (argsIssue) issue(argsIssue);
    if (target.url || target.headers) issue("stdio MCP 不接受 URL 或 HTTP headers");
  } else {
    if (!target.url) issue("请填写 HTTP 地址");
    if (target.command || target.args || target.env) issue("只有 stdio MCP 接受 command、args、env");
  }
  if (target.kind === "webhook" && target.transport) issue("Webhook 不接受 MCP transport");
  if (target.kind === "webhook" && target.alwaysLoad !== undefined) issue("alwaysLoad 仅适用于 MCP");
  if (target.kind !== "webhook" && target.allowPrivateNetwork !== undefined) issue("allowPrivateNetwork 仅适用于 Webhook");
  if (target.kind === "mcp" && (target.method || target.bodyFormat !== undefined || target.body !== undefined || target.timeoutMs !== undefined)) issue("MCP 不接受 Webhook 参数");
  if (target.kind === "webhook") {
    const urlIssue = webhookUrlIssue(target); if (urlIssue) issue(urlIssue);
    const bodyIssue = webhookBodyIssue(target); if (bodyIssue) issue(bodyIssue);
  }
  const seenHeaders = new Set<string>();
  for (const [name, value] of Object.entries(target.headers ?? {})) {
    const lower = name.toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || ["host", "content-length", "connection", "idempotency-key"].includes(lower)) issue("HTTP header 名称无效或由运行时管理");
    if (seenHeaders.has(lower)) issue(`HTTP header 名称存在大小写重复（${lower}），请只保留一项`);
    seenHeaders.add(lower);
    if (typeof value === "string" && /[\r\n]/.test(value)) issue("HTTP header 值不能包含换行");
  }
});
