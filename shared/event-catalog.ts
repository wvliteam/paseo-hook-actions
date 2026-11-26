import { z } from "zod";

export const hookEvents = ["completed", "create", "resume", "refresh", "started", "canceled", "permission",
  "resolved", "tripped", "uncertain", "slowTurn", "slowRequest", "toolFailed", "contextHigh", "closed", "archived"] as const;
export type HookEvent = typeof hookEvents[number];
export const eventNames: Record<HookEvent | "failed", string> = {
  failed: "轮次失败", completed: "用户轮次成功", create: "交互式会话创建", resume: "交互式会话恢复",
  refresh: "交互式会话刷新", started: "轮次开始", canceled: "轮次取消", permission: "权限请求待处理",
  resolved: "权限请求已处理", uncertain: "恢复结果待人工确认", tripped: "自动恢复停止", slowTurn: "轮次执行超时", slowRequest: "权限请求等待超时",
  toolFailed: "工具调用失败", contextHigh: "上下文用量越线", closed: "运行实例关闭", archived: "会话归档",
};
export const timings: Record<HookEvent | "failed", { label: string; description: string }> = {
  failed: { label: "agent.turn.after · failed", description: "实时轮次因错误结束，按失败原因匹配恢复规则。" },
  completed: { label: "agent.turn.after · completed", description: "实时轮次成功结束。插件仅匹配经 /hook-input 确认由用户发起的轮次。" },
  canceled: { label: "agent.turn.after · canceled", description: "实时轮次被取消，可按取消原因匹配规则。" },
  started: { label: "agent.turn.before", description: "实时轮次开始时触发，回放历史记录时会跳过。" },
  create: { label: "agent.open.before · create", description: "新建会话首次交互式启动前触发，动作仅作用于本次启动。" },
  resume: { label: "agent.open.before · resume", description: "已有会话恢复交互式运行前触发，动作仅作用于本次启动。" },
  refresh: { label: "agent.open.before · refresh", description: "已有会话刷新并重新交互式启动前触发，动作仅作用于本次启动。" },
  permission: { label: "agent.permission.before", description: "权限请求或提问进入待处理状态时触发，可按请求类型匹配。" },
  resolved: { label: "agent.permission.after", description: "权限请求或提问已处理，可按处理结果匹配。" },
  closed: { label: "agent.close.after", description: "运行中的会话实例已关闭，会话记录仍然保留。" },
  archived: { label: "agent.archive.after", description: "会话的归档状态已保存，此时运行时清理可能仍在进行。" },
  uncertain: { label: "uncertain · 插件派生", description: "自动恢复的结果无法确认时触发，按故障标识提醒人工核对。" },
  tripped: { label: "tripped · 插件派生", description: "自动恢复进入熔断状态，插件停止该会话的自动恢复。" },
  slowTurn: { label: "slowTurn · 插件派生", description: "轮次到达配置的等待时长，插件复查该轮是否仍在运行。" },
  slowRequest: { label: "slowRequest · 插件派生", description: "权限请求到达配置的等待时长，插件复查该请求是否仍待处理。" },
  toolFailed: { label: "toolFailed · 插件派生", description: "时间线记录工具调用失败，可匹配同一轮中该工具的连续失败次数。" },
  contextHigh: { label: "contextHigh · 插件派生", description: "会话上报的上下文用量达到规则阈值，持续高于阈值时只触发一次。" },
};

export const extraActionNames = { note: "写入时间线备注", notify: "发送 webhook 通知", permission: "回应权限",
  instruction: "注入启动说明", env: "设置启动环境变量", tool: "附加预定义工具", mcp: "附加 MCP 服务" } as const;
export const extraActionParameters: Record<keyof typeof extraActionNames, string> = {
  note: "备注文本、替换事件字段", notify: "通知目标、正文、可选的每小时上限",
  permission: "回应方式、选项 ID 或拒绝理由", instruction: "说明文本、替换事件字段",
  env: "变量名、变量值", tool: "工具", mcp: "已登记的 MCP 服务",
};
const feedback = ["note", "notify"] as const;
const startup = ["instruction", "env", "tool", "mcp"] as const;
export const eventActions = {
  failed: ["command", "prompt", "continue", ...feedback], completed: [...feedback, "prompt", "continue"],
  create: startup, resume: startup, refresh: startup, started: feedback, canceled: feedback,
  permission: [...feedback, "permission"], resolved: feedback, tripped: feedback, uncertain: feedback, slowTurn: feedback,
  slowRequest: feedback, toolFailed: feedback, contextHigh: [...feedback, "command"], closed: feedback, archived: feedback,
} as const;
export type ActionKind = typeof eventActions[keyof typeof eventActions][number];
export type Facts = Record<string, string | number | boolean | null | undefined>;
type EventTiming = HookEvent | "failed";
export const permissionBinding = {
  condition: { field: "request.kind", op: "equal", value: "tool" } as const,
  description: "仅回应工具请求（request.kind = tool），使用当前请求 ID；提交前核对请求和所选选项。",
};
type Field = {
  label: string; values?: readonly string[]; numeric?: boolean; boolean?: true; nullable?: boolean;
  derived?: true; fromRequest?: true; toolOnly?: true;
};
export const fields: Record<string, Field> = {
  provider: { label: "Provider" }, "workspace.id": { label: "工作区 ID", nullable: true }, "agent.title": { label: "会话标题", nullable: true },
  "error.code": { label: "错误码", derived: true }, "error.message": { label: "错误文本" },
  "agent.id": { label: "Agent ID" }, "turn.id": { label: "轮次 ID", nullable: true }, "cancel.reason": { label: "取消原因" },
  "request.kind": { label: "请求种类", fromRequest: true, values: ["tool", "plan", "question", "mode", "other"] },
  "request.hasOptions": { label: "请求提供选项", values: ["true", "false"], boolean: true, derived: true, fromRequest: true },
  "request.id": { label: "请求 ID" }, "tool.name": { label: "工具名", fromRequest: true, toolOnly: true },
  resolution: { label: "处理结果", values: ["allow", "deny"] }, "recovery.reason": { label: "恢复停止原因" },
  "rule.id": { label: "恢复规则 ID" }, "incident.id": { label: "故障标识" },
  "wait.minutes": { label: "等待时长（分钟）", numeric: true, derived: true }, "tool.failures": { label: "连续失败次数", numeric: true, derived: true },
  "context.percent": { label: "上下文用量（%）", numeric: true, derived: true }, "archive.time": { label: "归档时间" },
};
const requestFields = ["request.kind", "request.id", "tool.name", "request.hasOptions"];
const specific: Record<HookEvent, string[]> = { completed: ["turn.id"], create: [], resume: [], refresh: [],
  started: ["turn.id"], canceled: ["turn.id", "cancel.reason"], permission: requestFields, resolved: [...requestFields, "resolution"],
  uncertain: ["incident.id", "rule.id", "recovery.reason"], tripped: ["incident.id", "rule.id", "recovery.reason"], slowTurn: ["turn.id", "wait.minutes"], slowRequest: [...requestFields, "wait.minutes"],
  toolFailed: ["turn.id", "tool.name", "tool.failures"], contextHigh: ["context.percent"], closed: [], archived: ["archive.time"] };
export function fieldKeys(event: EventTiming) {
  if (event === "failed") return ["provider", "workspace.id", "agent.title", "error.code", "error.message"];
  return ["provider", "workspace.id", "agent.title", "agent.id", ...specific[event]];
}

type FieldRead = { status: "value"; value: Exclude<Facts[string], undefined> } |
  { status: "missing" | "unavailable" | "invalid" };

export function readField(event: EventTiming, key: string, facts: Facts): FieldRead {
  if (!fieldKeys(event).includes(key)) return { status: "unavailable" };
  // Resolution payloads only contain the request ID and decision. The other
  // request fields are available when the original request could be joined.
  const field = fields[key];
  if (event === "resolved" && field.fromRequest && facts["request.kind"] === undefined) return { status: "unavailable" };
  if (field.toolOnly && event !== "toolFailed" && facts["request.kind"] !== "tool") return { status: "unavailable" };
  const value = facts[key];
  // Older stored request facts predate the options flag.
  if (field.boolean && field.fromRequest && value === undefined) return { status: "unavailable" };
  if (value === undefined) return { status: "missing" };
  if (value === null) return field.nullable ? { status: "value", value } : { status: "invalid" };
  if (field.boolean) return typeof value === "boolean" ? { status: "value", value } : { status: "invalid" };
  const valid = field.numeric ? typeof value === "number" && Number.isFinite(value) :
    typeof value === "string" && (!field.values || field.values.includes(value));
  return valid ? { status: "value", value } : { status: "invalid" };
}

export const comparisons = { equal: "等于", not_equal: "不等于", contains: "包含", gte: "大于等于", lte: "小于等于",
  exists: "存在", not_exists: "不存在" };
export const isPresence = (op: string) => op === "exists" || op === "not_exists";
export const predicate = z.object({ field: z.string(), op: z.enum(["equal", "not_equal", "contains", "gte", "lte", "exists", "not_exists"]), value: z.string().trim().max(256).default("") });
export type Predicate = z.infer<typeof predicate>;
export function operators(key: string): Predicate["op"][] {
  const field = fields[key];
  const base: Predicate["op"][] = field?.numeric ? ["gte", "lte", "equal", "not_equal"] :
    field?.values ? ["equal", "not_equal"] : ["equal", "not_equal", "contains"];
  return [...base, "exists", "not_exists"];
}
export function testPredicate(test: Predicate, facts: Facts, event: EventTiming) {
  const result = readField(event, test.field, facts);
  if (isPresence(test.op)) return result.status === (test.op === "exists" ? "value" : "missing");
  if (result.status !== "value" || result.value === null) return false;
  const value = result.value;
  if (typeof value === "boolean") {
    if (test.value !== "true" && test.value !== "false") return false;
    return test.op === "not_equal" ? value !== (test.value === "true") : value === (test.value === "true");
  }
  if (typeof value === "number") {
    const n = Number(test.value);
    if (!test.value.trim() || !Number.isFinite(n)) return false;
    return test.op === "gte" ? value >= n : test.op === "lte" ? value <= n : test.op === "not_equal" ? value !== n : value === n;
  }
  return test.op === "contains" ? String(value).toLowerCase().includes(test.value.toLowerCase()) :
    test.op === "not_equal" ? value !== test.value : value === test.value;
}
export function thresholdField(event: HookEvent) {
  if (event === "slowTurn" || event === "slowRequest") return "wait.minutes";
  if (event === "contextHigh") return "context.percent";
}
export function defaultTests(event: HookEvent): Predicate[][] {
  const key = thresholdField(event);
  return key ? [[{ field: key, op: "gte", value: key === "context.percent" ? "80" : "5" }]] : [];
}

export function isStartup(event: HookEvent | "failed") { return event === "create" || event === "resume" || event === "refresh"; }
