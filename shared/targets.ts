import { z } from "zod";
const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
export const connectionValue = z.union([z.string().max(8192), z.strictObject({ env: envName })]);
const values = z.record(z.string().min(1).max(256), connectionValue);
export const targetSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/), kind: z.enum(["webhook", "mcp"]),
  url: z.url({ protocol: /^https?$/ }).optional(),
  transport: z.enum(["http", "sse", "stdio"]).optional(),
  headers: values.optional(), method: z.enum(["POST", "PUT", "PATCH"]).optional(),
  body: z.json().optional(), timeoutMs: z.number().int().min(100).max(120000).optional(),
  command: z.string().trim().min(1).max(4096).optional(), args: z.array(z.string().max(8192)).max(128).optional(),
  env: z.record(envName, connectionValue).optional(), alwaysLoad: z.boolean().optional(),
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
  if (target.kind === "mcp" && (target.method || target.body !== undefined || target.timeoutMs !== undefined)) issue("MCP 不接受 Webhook 参数");
  const seenHeaders = new Set<string>();
  for (const [name, value] of Object.entries(target.headers ?? {})) {
    const lower = name.toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || ["host", "content-length", "connection", "idempotency-key"].includes(lower)) issue("HTTP header 名称无效或由运行时管理");
    if (seenHeaders.has(lower)) issue(`HTTP header 名称存在大小写重复（${lower}），请只保留一项`);
    seenHeaders.add(lower);
    if (typeof value === "string" && /[\r\n]/.test(value)) issue("HTTP header 值不能包含换行");
  }
});
