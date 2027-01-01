import { z } from "zod";

const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
export const connectionValue = z.union([z.string().max(8192), z.strictObject({ env: envName })]);
const values = z.record(z.string().min(1).max(256), connectionValue);
export const webhookMethods = ["POST", "PUT", "PATCH", "GET", "HEAD", "DELETE", "OPTIONS"] as const;
export const webhookBodyFormats = ["json", "text", "form"] as const;
export const webhookBodyPlaceholders = ["text", "event", "agentId", "workspaceId", "deliveryId"] as const;

export type WebhookEnvelope = {
  text: string;
  event: string;
  agentId?: string;
  workspaceId?: string;
  deliveryId: string;
};

export function webhookAllowsBody(method = "POST") {
  return method !== "GET" && method !== "HEAD";
}

function isPrivateIpv4(hostname: string) {
  const octets = hostname.split(".").map(Number);
  if (octets.length !== 4 || octets.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return false;
  }

  const [first, second] = octets;
  if (first === 0 || first === 10 || first === 127) return true;
  if (first === 169 && second === 254) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  if (first === 192 && second === 168) return true;
  if (first === 198 && (second === 18 || second === 19)) return true;
  if (first === 100 && second >= 64 && second <= 127) return true;
  return first >= 224;
}

function embeddedIpv4FromIpv6(hostname: string) {
  const address = hostname.slice(1, -1);
  const groups = address.match(/^::(?:ffff:)?(?<high>[\da-f]{1,4}):(?<low>[\da-f]{1,4})$/i)?.groups;
  if (!groups) return undefined;

  const high = Number.parseInt(groups.high, 16);
  const low = Number.parseInt(groups.low, 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

function isPrivateIpv6(hostname: string) {
  const address = hostname.slice(1, -1).toLowerCase();
  if (address === "::" || address === "::1") return true;

  const firstGroup = Number.parseInt(address.split(":")[0] || "0", 16);
  if (firstGroup >= 0xfc00 && firstGroup <= 0xfdff) return true;
  if (firstGroup >= 0xfe80 && firstGroup <= 0xfebf) return true;
  if (firstGroup >= 0xff00) return true;

  const embeddedIpv4 = embeddedIpv4FromIpv6(hostname);
  return embeddedIpv4 !== undefined && isPrivateIpv4(embeddedIpv4);
}

/** Static egress guard; DNS names are checked literally and never resolved here. */
export function webhookUrlIssue(target: { url?: string; allowPrivateNetwork?: boolean }) {
  if (!target.url) return "Webhook 地址无效";

  let parsed: URL;
  try {
    parsed = new URL(target.url);
  } catch {
    return "Webhook 地址无效";
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "Webhook 地址无效";
  if (parsed.username || parsed.password) return "Webhook 地址不能包含用户名或密码";
  if (target.allowPrivateNetwork === true) return;

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const privateAddress = hostname.startsWith("[") ? isPrivateIpv6(hostname) : isPrivateIpv4(hostname);
  if (privateAddress) return "Webhook 默认禁止访问本机或内网地址，如确有需要请显式允许私有网络";
  const localDomain = hostname === "localhost" || hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") || hostname.endsWith(".internal");
  if (localDomain) return "Webhook 默认禁止访问本机或内网域名，如确有需要请显式允许私有网络";
}

export function webhookBodyIssue(target: { method?: string; bodyFormat?: string; body?: unknown }) {
  if (!webhookAllowsBody(target.method) && target.body !== undefined) {
    return "GET 和 HEAD 请求不能配置请求体";
  }
  if (target.bodyFormat !== undefined && !webhookBodyFormats.some(format => format === target.bodyFormat)) {
    return "Webhook 请求体格式无效";
  }
  if (target.body === undefined) return;
  if (target.bodyFormat === "text" && typeof target.body !== "string") {
    return "文本请求体必须是字符串";
  }

  if (target.bodyFormat === "form") {
    const isScalar = (value: unknown) => typeof value === "string" || typeof value === "boolean" ||
      typeof value === "number" && Number.isFinite(value);
    if (target.body === null || typeof target.body !== "object" || Array.isArray(target.body)) {
      return "表单请求体必须是扁平对象，值为文本、数字、布尔值或这些值的数组";
    }
    const values = Object.values(target.body);
    if (!values.every(value => isScalar(value) || Array.isArray(value) && value.every(isScalar))) {
      return "表单请求体必须是扁平对象，值为文本、数字、布尔值或这些值的数组";
    }
  }
}

/** Keep legacy connections readable even when their use is blocked. */
export const storedTargetSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
  kind: z.enum(["webhook", "mcp"]),
  url: z.url({ protocol: /^https?$/ }).optional(),
  transport: z.enum(["http", "sse", "stdio"]).optional(),
  headers: values.optional(),
  method: z.enum(webhookMethods).optional(),
  bodyFormat: z.enum(webhookBodyFormats).optional(),
  body: z.json().optional(),
  timeoutMs: z.number().int().min(100).max(120000).optional(),
  allowPrivateNetwork: z.boolean().optional(),
  command: z.string().trim().min(1).max(4096).optional(),
  args: z.array(z.string().max(8192)).max(128).optional(),
  env: z.record(envName, connectionValue).optional(),
  alwaysLoad: z.boolean().optional(),
}).superRefine((target, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: "custom", message });

  if (target.kind === "mcp" && target.transport === "stdio") {
    if (!target.command) issue("stdio MCP 需要启动命令");
    if (target.url || target.headers) issue("stdio MCP 不接受 URL 或 HTTP headers");
  } else {
    if (!target.url) issue("请填写 HTTP 地址");
    if (target.command || target.args || target.env) issue("只有 stdio MCP 接受 command、args、env");
  }

  if (target.kind === "webhook" && target.transport) issue("Webhook 不接受 MCP transport");
  if (target.kind === "webhook" && target.alwaysLoad !== undefined) issue("alwaysLoad 仅适用于 MCP");
  if (target.kind !== "webhook" && target.allowPrivateNetwork !== undefined) issue("allowPrivateNetwork 仅适用于 Webhook");
  if (target.kind === "mcp" && (target.method || target.bodyFormat !== undefined || target.body !== undefined || target.timeoutMs !== undefined)) {
    issue("MCP 不接受 Webhook 参数");
  }

  if (target.kind === "webhook") {
    const bodyIssue = webhookBodyIssue(target);
    if (bodyIssue) issue(bodyIssue);
  }

  const seenHeaders = new Set<string>();
  for (const [name, value] of Object.entries(target.headers ?? {})) {
    const lowerName = name.toLowerCase();
    const validName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name);
    const managedName = ["host", "content-length", "connection", "idempotency-key"].includes(lowerName);
    if (!validName || managedName) issue("HTTP header 名称无效或由运行时管理");
    if (seenHeaders.has(lowerName)) issue(`HTTP header 名称存在大小写重复（${lowerName}），请只保留一项`);
    seenHeaders.add(lowerName);
    if (typeof value === "string" && /[\r\n]/.test(value)) issue("HTTP header 值不能包含换行");
  }
});

type StoredTarget = z.infer<typeof storedTargetSchema>;

export function stdioLaunchIssue(target: StoredTarget) {
  if (target.command?.includes("\0")) return "stdio MCP 命令不能包含 NUL 字符";
  if (target.args?.some(value => value.includes("\0"))) return "stdio MCP 启动参数不能包含 NUL 字符";
}

export function targetConnectionIssue(target: StoredTarget) {
  if (target.kind === "webhook") {
    const issue = webhookUrlIssue(target);
    if (issue) return issue;
    for (const value of Object.values(target.headers ?? {})) {
      if (typeof value === "string" && /[\0\u0100-\uFFFF]/.test(value)) {
        return "HTTP header 值包含不支持的字符";
      }
    }
  }
  if (target.transport === "stdio") return stdioLaunchIssue(target);
}

/** New or edited targets must be usable before saving. */
export const targetSchema = storedTargetSchema.superRefine((target, ctx) => {
  const issue = targetConnectionIssue(target);
  if (issue) ctx.addIssue({ code: "custom", message: issue });
});
