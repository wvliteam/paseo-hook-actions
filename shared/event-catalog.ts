import { z } from "zod";
import { matchesSafeRegex, safeRegexIssue, storedRegexIssue, type RegexWorkBudget } from "./safe-regex";
import { errorCodes } from "./error";
import { CUSTOM_STATUS_KEY, CUSTOM_METADATA_PREFIX } from "./plugin-id";
import { permissionDetails, PERMISSION_FIELDS_VERSION } from "./event-projection";

const workspaceEvents = ["workspaceCreating", "workspaceCreated", "workspaceArchiving", "workspaceArchived"] as const;
const launchEvents = ["worktreeCreating", "worktreeCreated", "terminalCreating", "commandRunning"] as const;
export const hookEvents = ["completed", "creating", "created", "create", "resume", "refresh", "message", "started", "canceled", "permission",
  "resolved", "tripped", "uncertain", "slowTurn", "slowRequest", "toolFailed", "contextHigh", "closed", "archived", ...workspaceEvents, ...launchEvents] as const;
export type HookEvent = typeof hookEvents[number];
export type WorkspaceEvent = typeof workspaceEvents[number];
export type LaunchEvent = typeof launchEvents[number];
export const eventNames: Record<HookEvent | "failed", string> = {
  failed: "轮次失败后", completed: "轮次成功后", create: "新会话启动前", resume: "恢复启动前",
  creating: "会话创建前", created: "会话创建后", message: "发送消息前",
  refresh: "刷新启动前", started: "轮次开始时", canceled: "轮次取消后", permission: "展示请求前",
  resolved: "请求处理后", uncertain: "恢复结果待确认", tripped: "自动恢复停止", slowTurn: "轮次耗时达阈值", slowRequest: "请求等待达阈值",
  toolFailed: "工具调用失败", contextHigh: "上下文达阈值", closed: "运行实例关闭后", archived: "会话归档后",
  workspaceCreating: "工作区创建前", workspaceCreated: "工作区创建后", workspaceArchiving: "工作区归档前", workspaceArchived: "工作区归档后",
  worktreeCreating: "Worktree 创建前", worktreeCreated: "Worktree 创建后", terminalCreating: "终端启动前", commandRunning: "命令运行前",
};
export const timings: Record<HookEvent | "failed", { label: string; description: string }> = {
  failed: { label: "agent.turn.after · failed", description: "实时轮次因错误结束，可记录、通知或执行恢复动作。" },
  completed: { label: "agent.turn.after · completed", description: "实时轮次成功结束。普通输入可触发备注、通知或元数据更新；提示、接续提示或压缩需用 /hook-input 发起任务并指定工作区。" },
  canceled: { label: "agent.turn.after · canceled", description: "实时轮次被取消，可按取消原因匹配规则。" },
  started: { label: "agent.turn.before", description: "实时轮次开始时触发，回放历史记录时会跳过。" },
  creating: { label: "agent.create.before", description: "指定工作区后可设置会话配置和元数据。环境变量和 MCP 凭据会随会话保存，临时凭据请用启动规则。" },
  created: { label: "agent.create.after", description: "会话记录创建完成后触发，可添加备注、发送通知或更新元数据。" },
  create: { label: "agent.open.before · create", description: "新建会话首次交互式启动前触发，动作仅作用于本次启动。" },
  resume: { label: "agent.open.before · resume", description: "已有会话恢复交互式运行前触发，动作仅作用于本次启动。" },
  refresh: { label: "agent.open.before · refresh", description: "已有会话刷新并重新交互式启动前触发，动作仅作用于本次启动。" },
  message: { label: "agent.message.before", description: "提示消息发送或排队前触发，可允许或拒绝本次消息。" },
  permission: { label: "agent.permission.before", description: "向用户展示请求前触发。只有工具权限支持自动应答。" },
  resolved: { label: "agent.permission.after", description: "请求被回答或清除后触发，可按结果匹配；不代表由本插件应答。" },
  closed: { label: "agent.close.after", description: "运行中的会话实例已关闭，会话记录仍然保留。" },
  archived: { label: "agent.archive.after", description: "会话的归档状态已保存，此时运行时清理可能仍在进行。" },
  workspaceCreating: { label: "workspace.create.before", description: "创建工作区前可设置标题和插件自定义元数据。" },
  workspaceCreated: { label: "workspace.create.after", description: "创建工作区后可发送通知。" },
  workspaceArchiving: { label: "workspace.archive.before", description: "预览归档或进行普通归档时可显示警告。出现警告后需强制归档。" },
  workspaceArchived: { label: "workspace.archive.after", description: "工作区归档后可发送通知。" },
  worktreeCreating: { label: "worktree.create.before", description: "创建 Worktree 前可设置分支、名称和路径，或拒绝创建。" },
  worktreeCreated: { label: "worktree.create.after", description: "创建 Worktree 后、注册工作区前，可检查 Worktree 中的路径或拒绝创建。" },
  terminalCreating: { label: "terminal.create.before", description: "启动终端前可设置环境变量、指定启动包装程序或拒绝启动。" },
  commandRunning: { label: "command.run.before", description: "运行 Worktree 的 setup、teardown 或服务端口命令前，可设置环境变量、指定启动包装程序或拒绝运行。" },
  uncertain: { label: "uncertain · 插件派生", description: "自动恢复的结果无法确认时触发，按故障标识提醒人工核对。" },
  tripped: { label: "tripped · 插件派生", description: "自动恢复进入熔断状态，插件停止该会话的自动恢复。" },
  slowTurn: { label: "slowTurn · 插件派生", description: "达到设定分钟数且轮次仍运行时提醒，不会终止轮次。" },
  slowRequest: { label: "slowRequest · 插件派生", description: "达到设定分钟数且请求仍待处理时提醒，不会取消请求。" },
  toolFailed: { label: "toolFailed · 插件派生", description: "时间线记录工具调用失败，可匹配同一轮中该工具的连续失败次数。" },
  contextHigh: { label: "contextHigh · 插件派生", description: "会话上报的上下文用量达到规则阈值，持续命中同一规则时只触发一次。" },
};

export const extraActionNames = { note: "添加时间线备注", notify: "发送通知", permission: "应答工具权限", "metadata.set": "更新元数据",
  instruction: "追加启动说明", env: "设置环境变量", tool: "添加会话信息工具", mcp: "添加 MCP 服务",
  config: "设置会话配置", message: "决定是否放行消息", workspaceTitle: "设置工作区标题", workspaceWarning: "显示归档警告",
  worktreeSet: "设置 Worktree 选项", deny: "拒绝操作", requirePath: "检查必需路径", wrap: "指定启动包装程序" } as const;
export const extraActionParameters: Record<keyof typeof extraActionNames, string> = {
  note: "备注文本、替换事件字段", notify: "通知目标、正文、可选的每小时上限",
  "metadata.set": "自定义键、JSON 值或显式删除", permission: "回应方式、选项 ID 或拒绝理由", instruction: "说明文本、替换事件字段",
  env: "变量名、变量值", tool: "工具", mcp: "已登记的 MCP 服务",
  config: "配置项、配置值", message: "允许或拒绝、可选的拒绝理由",
  workspaceTitle: "标题文本、替换事件字段", workspaceWarning: "警告文本、替换事件字段",
  worktreeSet: "选项、固定值或事件字段", deny: "固定拒绝理由", requirePath: "Worktree 内的固定相对路径", wrap: "包装程序的绝对路径、参数列表",
};
const feedback = ["note", "notify"] as const;
const sessionUpdates = [...feedback, "metadata.set"] as const;
const startup = ["instruction", "env", "tool", "mcp", "wrap"] as const;
const launch = ["env", "deny", "wrap"] as const;
export const eventActions = {
  failed: ["command", "prompt", "continue", ...sessionUpdates], completed: [...sessionUpdates, "prompt", "continue", "command"],
  creating: ["config", "env", "mcp", "metadata.set"], created: sessionUpdates, message: ["message"],
  create: startup, resume: startup, refresh: startup, started: sessionUpdates, canceled: sessionUpdates,
  permission: [...sessionUpdates, "permission"], resolved: sessionUpdates, tripped: feedback, uncertain: feedback, slowTurn: feedback,
  slowRequest: feedback, toolFailed: feedback, contextHigh: [...feedback, "command"], closed: feedback, archived: feedback,
  workspaceCreating: ["workspaceTitle", "metadata.set"], workspaceCreated: ["notify"],
  workspaceArchiving: ["workspaceWarning"], workspaceArchived: ["notify"],
  worktreeCreating: ["worktreeSet", "deny"], worktreeCreated: ["requirePath", "deny"],
  terminalCreating: launch, commandRunning: launch,
} as const;
export type ActionKind = typeof eventActions[keyof typeof eventActions][number];
export type Facts = Record<string, z.infer<ReturnType<typeof z.json>> | undefined | { readonly invalid: true }>;
type EventTiming = HookEvent | "failed";
export const permissionBinding = {
  condition: { field: "request.kind", op: "equal", value: "tool" } as const,
  description: "仅回应工具请求（request.kind = tool），使用当前请求 ID；提交前核对请求和所选选项。",
};
export type FieldUsage = "condition" | "parameter";
type FieldOptions = {
  values?: readonly string[]; numeric?: true; boolean?: true; nullable?: boolean; optional?: boolean;
  fromRequest?: true; availableWhen?: "tool" | "deny"; allowParameterBinding?: boolean; json?: true;
};
type Field = FieldOptions & {
  label: string; valueType: "number" | "string" | "boolean" | "enum" | "json"; allowCondition: boolean;
} & ({ source: "hook"; pathSegments: readonly (string | number)[]; resolverId?: never } |
  { source: "derived"; resolverId: string; pathSegments?: never });

function fieldProperties(label: string, options: FieldOptions) {
  const valueType: Field["valueType"] = options.json ? "json" : options.boolean ? "boolean" : options.numeric ? "number" : options.values ? "enum" : "string";
  return { label, valueType, optional: false, nullable: false, allowCondition: true, allowParameterBinding: true, ...options };
}
function raw(label: string, pathSegments: readonly (string | number)[], options: FieldOptions = {}): Field {
  return { ...fieldProperties(label, options), source: "hook", pathSegments };
}
function derived(label: string, resolverId: string, options: FieldOptions = {}): Field {
  return { ...fieldProperties(label, options), source: "derived", resolverId };
}
const bool = { boolean: true, values: ["true", "false"] } as const;
const joined = { fromRequest: true } as const;
export const requestKinds = ["tool", "plan", "question", "mode", "other"] as const;
export const workspaceSourceKinds = ["directory", "managed_directory", "worktree"] as const;
const worktreeRequestKinds = ["branch-off", "checkout-branch", "checkout-change-request", "checkout-github-pr"] as const;
export const fields: Record<string, Field> = {
  provider: raw("会话引擎", ["agent", "provider"]), "workspace.id": raw("工作区 ID", ["agent", "workspaceId"], { nullable: true }),
  "workspace.name": raw("工作区名称", ["workspace", "name"], { nullable: true }),
  "workspace.cwd": raw("工作区目录", ["workspace", "cwd"]),
  "workspace.projectId": raw("工作区项目 ID", ["workspace", "projectId"], { nullable: true }),
  "workspace.archivedAt": raw("工作区归档时间", ["workspace", "archivedAt"], { nullable: true }),
  "workspace.untrusted": raw("工作区来源不受信任", ["workspace", "untrusted"], bool),
  "workspace.sourceKind": raw("工作区创建来源", ["workspace", "sourceKind"], { values: workspaceSourceKinds }),
  "workspace.hasRunningAgents": raw("有运行中的会话", ["workspace", "hasRunningAgents"], bool),
  "workspace.hasPendingPermissions": raw("有待处理的请求", ["workspace", "hasPendingPermissions"], bool),
  "workspace.hasActiveRecovery": raw("有进行中的自动恢复", ["workspace", "hasActiveRecovery"], bool),
  "workspace.hasUncertainRecovery": raw("有结果待确认的自动恢复", ["workspace", "hasUncertainRecovery"], bool),
  "worktree.path": raw("Worktree 路径", ["worktree", "path"]),
  "worktree.branch": raw("Worktree 分支", ["worktree", "branch"]),
  "worktree.sourceCheckout": raw("源检出目录", ["worktree", "sourceCheckout"]),
  "worktree.untrusted": raw("Worktree 来源不受信任", ["worktree", "untrusted"], bool),
  "request.branch": raw("请求分支", ["request", "branch"]),
  "request.slug": raw("请求 Worktree 名称", ["request", "slug"]),
  "request.repoRoot": raw("仓库根目录", ["request", "repoRoot"]),
  "request.sourceCheckout": raw("源检出目录", ["request", "sourceCheckout"]),
  "request.baseRef": raw("起始引用", ["request", "baseRef"], { optional: true }),
  "request.startPoint": raw("分支起点", ["request", "startPoint"], { optional: true }),
  "request.forge": raw("代码托管平台", ["request", "forge"], { optional: true }),
  "request.changeRequestNumber": raw("变更请求编号", ["request", "changeRequestNumber"], { optional: true, numeric: true }),
  "request.githubPrNumber": raw("GitHub PR 编号", ["request", "githubPrNumber"], { optional: true, numeric: true }),
  "request.headRef": raw("源分支引用", ["request", "headRef"], { optional: true }),
  "request.headRepositoryOwner": raw("源仓库所有者", ["request", "headRepositoryOwner"], { optional: true }),
  "request.headRepository": raw("源仓库", ["request", "headRepository"], { optional: true }),
  "request.checkoutRefs": raw("检出引用", ["request", "checkoutRefs"], { optional: true, json: true }),
  "request.pushRemoteUrl": raw("推送远端地址", ["request", "pushRemoteUrl"], { optional: true }),
  "request.trackOriginHead": raw("跟踪源分支", ["request", "trackOriginHead"], { optional: true, ...bool }),
  "request.source": raw("终端创建来源", ["request", "source"], { values: ["client", "agent", "script", "worktree"] }),
  "request.input": raw("终端输入", ["request", "input"], { nullable: true }),
  "request.args": raw("命令参数", ["request", "args"], { json: true }),
  "request.purpose": raw("命令用途", ["request", "purpose"], { values: ["setup", "teardown", "port"] }),
  "agent.title": raw("会话标题", ["agent", "title"], { nullable: true }), "agent.id": raw("会话标识", ["agent", "id"]),
  "agent.cwd": raw("工作目录", ["agent", "cwd"]), "agent.parentAgentId": raw("父会话标识", ["agent", "parentAgentId"], { nullable: true }),
  "agent.background": raw("后台会话", ["agent", "background"], { ...bool, allowParameterBinding: false }),
  "metadata.customStatus": raw("插件自定义状态", ["agent", "metadata", CUSTOM_STATUS_KEY], { optional: true }),
  "config.model": raw("会话模型", ["config", "model"], { optional: true }),
  "config.modeId": raw("会话模式 ID", ["config", "modeId"], { optional: true }),
  "config.thinkingOptionId": raw("思考选项 ID", ["config", "thinkingOptionId"], { optional: true }),
  "message.text": raw("消息文本", ["request", "text"]),
  "message.source": raw("消息来源", ["request", "source"], { values: ["user", "agent", "queue"] }),
  "message.activeTurnBehavior": raw("活跃轮次处理方式", ["request", "activeTurnBehavior"], { optional: true }),
  "message.messageId": raw("消息 ID", ["request", "messageId"], { optional: true }),
  "outcome.kind": raw("轮次结果", ["outcome", "kind"], { values: ["completed", "failed", "canceled"] }),
  "error.code": derived("错误码", "normalizedErrorCode", { optional: true }),
  "outcome.error.code": raw("原始错误码", ["outcome", "error", "code"], { optional: true }),
  "error.message": raw("错误文本", ["outcome", "error", "message"]), "turn.id": raw("轮次 ID", ["turnId"], { nullable: true }),
  "cancel.reason": raw("取消原因", ["outcome", "reason"]),
  "request.kind": raw("请求种类", ["request", "kind"], { ...joined, values: requestKinds }),
  "request.provider": raw("请求引擎", ["request", "provider"], joined),
  "request.name": raw("请求名称", ["request", "name"], joined),
  "request.title": raw("请求标题", ["request", "title"], { ...joined, optional: true }),
  "request.description": raw("请求描述", ["request", "description"], { ...joined, optional: true }),
  "request.firstActionId": raw("首个请求选项 ID", ["request", "actions", 0, "id"], { ...joined, optional: true }),
  "request.firstActionLabel": raw("首个选项文本", ["request", "actions", 0, "label"], { ...joined, optional: true }),
  "request.firstActionBehavior": raw("首个选项行为", ["request", "actions", 0, "behavior"], { ...joined, optional: true, values: ["allow", "deny"] }),
  ...Object.fromEntries(Object.entries({ command: "请求命令", cwd: "请求工作目录", path: "请求路径", url: "请求地址", domain: "请求域名",
    optionIds: "请求选项 ID 列表", optionLabels: "请求选项文本列表", optionBehaviors: "请求选项行为列表", optionCount: "请求选项数" }).map(([key, label]) =>
    ["request." + key, derived(label, "permissionDetail", { ...joined, optional: true, ...(key === "optionCount" ? { numeric: true as const } : {}) })])),
  "request.hasOptions": derived("请求提供选项", "hasRequestActions", { ...joined, ...bool }),
  "request.id": raw("请求 ID", ["request", "id"]), "tool.name": raw("工具名", ["request", "name"], { ...joined, availableWhen: "tool" }),
  resolution: raw("处理结果", ["resolution", "behavior"], { values: ["allow", "deny"] }),
  "resolution.selectedActionId": raw("已选选项 ID", ["resolution", "selectedActionId"], { optional: true }),
  "resolution.message": raw("拒绝原因", ["resolution", "message"], { optional: true, availableWhen: "deny" }),
  "resolution.interrupt": raw("拒绝时中断", ["resolution", "interrupt"], { ...bool, optional: true, availableWhen: "deny" }),
  "recovery.reason": derived("恢复停止原因", "recoveryReason"), "rule.id": derived("恢复规则 ID", "recoveryRule"),
  "incident.id": derived("故障标识", "recoveryIncident"), "wait.minutes": derived("等待时长（分钟）", "elapsedMinutes", { numeric: true }),
  "tool.failures": derived("连续失败次数", "consecutiveFailures", { numeric: true }),
  ...Object.fromEntries(Object.entries({ callId: "工具调用 ID", "error.message": "工具错误文本", "error.code": "工具错误码", command: "工具命令",
    cwd: "工具工作目录", path: "工具路径", url: "工具地址", inputSummary: "工具输入摘要", exitCode: "工具退出码" }).map(([key, label]) =>
    ["tool." + key, derived(label, "failedToolDetail", { optional: true, ...(key === "exitCode" ? { numeric: true as const } : {}) })])),
  "context.percent": derived("上下文用量（%）", "contextUsagePercent", { numeric: true }),
  "archive.time": raw("归档时间", ["archivedAt"]),
};
export const agentFieldKeys = ["provider", "workspace.id", "agent.title", "agent.id", "agent.cwd", "agent.parentAgentId", "agent.background", "metadata.customStatus"];
const creatingAgentFieldKeys = ["provider", "workspace.id", "agent.title", "agent.cwd", "metadata.customStatus"];
const messageAgentFieldKeys = ["provider", "workspace.id", "agent.title", "agent.id", "agent.cwd"];
export const requestFieldKeys = ["request.kind", "request.id", "tool.name", "request.hasOptions", "request.provider", "request.name", "request.title", "request.description", "request.firstActionId",
  "request.firstActionLabel", "request.firstActionBehavior", "request.command", "request.cwd", "request.path", "request.url", "request.domain", "request.optionIds", "request.optionLabels", "request.optionBehaviors", "request.optionCount"];
export const eventMeta: Record<EventTiming, { lane: "request" | "agent" | "workspace" | "launch"; observer?: true }> = {
  failed: { lane: "agent" }, completed: { lane: "agent" }, create: { lane: "agent" }, resume: { lane: "agent" },
  creating: { lane: "agent" }, created: { lane: "agent" }, message: { lane: "agent" },
  refresh: { lane: "agent" }, started: { lane: "agent" }, canceled: { lane: "agent" },
  permission: { lane: "request" }, resolved: { lane: "request" }, slowRequest: { lane: "request" },
  uncertain: { lane: "agent" }, tripped: { lane: "agent" }, slowTurn: { lane: "agent" },
  toolFailed: { lane: "agent", observer: true }, contextHigh: { lane: "agent", observer: true },
  closed: { lane: "agent" }, archived: { lane: "agent" },
  workspaceCreating: { lane: "workspace" }, workspaceCreated: { lane: "workspace" },
  workspaceArchiving: { lane: "workspace" }, workspaceArchived: { lane: "workspace" },
  worktreeCreating: { lane: "launch" }, worktreeCreated: { lane: "launch" },
  terminalCreating: { lane: "launch" }, commandRunning: { lane: "launch" },
};
export function isRequestLaneEvent(event: EventTiming): boolean { return eventMeta[event].lane === "request"; }
export function isObserverEvent(event: EventTiming): boolean { return eventMeta[event].observer === true; }
export function isWorkspaceEvent(event: EventTiming): event is WorkspaceEvent { return eventMeta[event].lane === "workspace"; }
export function isLaunchEvent(event: EventTiming): event is LaunchEvent { return eventMeta[event].lane === "launch"; }
export function hasProviderScope(event: EventTiming) { return !isWorkspaceEvent(event) && !isLaunchEvent(event); }
export function hasWorkspaceScope(event: EventTiming) {
  return event !== "workspaceCreating" && event !== "worktreeCreating" && event !== "worktreeCreated";
}
const workspaceIdentityFields = ["workspace.name", "workspace.cwd", "workspace.projectId"];
const existingWorkspaceFields = ["workspace.id", ...workspaceIdentityFields, "workspace.archivedAt", "workspace.untrusted", "metadata.customStatus"];
const specific: Record<EventTiming, readonly string[]> = {
  failed: ["turn.id", "outcome.kind", "error.code", "error.message", "outcome.error.code"],
  completed: ["turn.id", "outcome.kind"], create: [], resume: [], refresh: [], started: ["turn.id"],
  creating: ["config.model", "config.modeId", "config.thinkingOptionId"], created: [],
  message: ["message.text", "message.source", "message.activeTurnBehavior", "message.messageId"],
  canceled: ["turn.id", "cancel.reason", "outcome.kind"], permission: requestFieldKeys,
  resolved: [...requestFieldKeys, "resolution", "resolution.selectedActionId", "resolution.message", "resolution.interrupt"],
  uncertain: ["incident.id", "rule.id", "recovery.reason"], tripped: ["incident.id", "rule.id", "recovery.reason"],
  slowTurn: ["turn.id", "wait.minutes"], slowRequest: [...requestFieldKeys, "wait.minutes"],
  toolFailed: ["turn.id", "tool.name", "tool.failures", "tool.callId", "tool.error.message", "tool.error.code", "tool.command", "tool.cwd", "tool.path", "tool.url", "tool.inputSummary", "tool.exitCode"], contextHigh: ["context.percent"], closed: [], archived: ["archive.time"],
  workspaceCreating: [...workspaceIdentityFields, "workspace.sourceKind", "metadata.customStatus"],
  workspaceCreated: existingWorkspaceFields, workspaceArchived: existingWorkspaceFields,
  workspaceArchiving: [...existingWorkspaceFields, "workspace.hasRunningAgents", "workspace.hasPendingPermissions", "workspace.hasActiveRecovery", "workspace.hasUncertainRecovery"],
  worktreeCreating: ["request.kind", "request.branch", "request.slug", "request.path", "request.repoRoot", "request.sourceCheckout", "request.baseRef", "request.startPoint",
    "request.forge", "request.changeRequestNumber", "request.githubPrNumber", "request.headRef", "request.headRepositoryOwner", "request.headRepository",
    "request.checkoutRefs", "request.pushRemoteUrl", "request.trackOriginHead"],
  worktreeCreated: ["worktree.path", "worktree.branch", "worktree.sourceCheckout", "worktree.untrusted"],
  terminalCreating: ["workspace.id", "request.cwd", "request.source", "request.name", "request.command", "request.args", "request.input"],
  commandRunning: ["workspace.id", "request.cwd", "request.purpose", "request.command"],
};
export function eventSpecificKeys(event: EventTiming): readonly string[] { return specific[event]; }
export type FieldDefinition = Field & { id: string; displayPath: string };
function displayPath(segments: readonly (string | number)[]) {
  return segments.reduce<string>((path, part) => {
    if (typeof part === "number") return path + "[" + part + "]";
    if (!/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(part)) return path + "[" + JSON.stringify(part) + "]";
    return path ? path + "." + part : part;
  }, "");
}
const launchCwd = raw("请求工作目录", ["request", "cwd"]);
const launchFields: Partial<Record<LaunchEvent, Record<string, Field>>> = {
  worktreeCreating: {
    "request.kind": raw("Worktree 创建种类", ["request", "kind"], { values: worktreeRequestKinds }),
    "request.path": raw("请求路径", ["request", "path"]),
  },
  terminalCreating: {
    "workspace.id": raw("工作区 ID", ["request", "workspaceId"]),
    "request.cwd": launchCwd,
    "request.name": raw("终端名称", ["request", "name"], { nullable: true }),
    "request.command": raw("请求命令", ["request", "command"], { nullable: true }),
  },
  commandRunning: {
    "workspace.id": raw("工作区 ID", ["request", "workspaceId"], { nullable: true }),
    "request.cwd": launchCwd,
    "request.command": raw("请求命令", ["request", "command"]),
  },
};

// SDK events expose some common fields at different paths.
function definitionFor(event: EventTiming, id: string, base: Field = fields[id]): FieldDefinition {
  const field = isLaunchEvent(event) ? launchFields[event]?.[id] ?? base : base;
  const { source, pathSegments, resolverId, ...properties } = field;
  if (event === "resolved" && properties.fromRequest) return { ...properties, id, displayPath: id, source: "derived", resolverId: "joinedRequest" };
  if (event === "toolFailed" && id === "tool.name") return { ...properties, id, displayPath: id, source: "derived", resolverId: "failedToolName" };
  if (source === "derived") return { ...properties, id, displayPath: id, source, resolverId };
  let path = pathSegments;
  if (event === "resolved" && id === "request.id") path = ["requestId"];
  if (pathSegments[0] === "agent") {
    if (isWorkspaceEvent(event)) {
      if (id === "workspace.id") {
        path = ["workspace", "id"];
        properties.nullable = false;
      } else if (pathSegments[1] === "metadata") {
        path = ["workspace", ...pathSegments.slice(1)];
      }
    }
    if (isStartup(event)) path = ["request", ...(id === "agent.id" ? ["agentId"] : pathSegments.slice(1))];
    if (event === "message") path = ["request", ...pathSegments];
    if (event === "creating") {
      if (id === "workspace.id" || pathSegments[1] === "metadata") path = pathSegments.slice(1);
      else path = ["config", ...pathSegments.slice(1)];
      if (id === "agent.title") properties.optional = true;
    }
  }
  if (event === "workspaceCreating" && workspaceIdentityFields.includes(id)) properties.optional = true;
  return { ...properties, id, source, pathSegments: path, displayPath: displayPath(path) };
}
const registeredFields = new Map<EventTiming, ReadonlyMap<string, FieldDefinition>>();
for (const event of ["failed", ...hookEvents] as const) {
  let agents = agentFieldKeys;
  if (!hasProviderScope(event)) agents = [];
  if (event === "creating") agents = creatingAgentFieldKeys;
  if (event === "message") agents = messageAgentFieldKeys;
  const keys = [...agents, ...specific[event]].filter(key => !(key === "agent.parentAgentId" &&
    (isStartup(event) || ["tripped", "uncertain", "toolFailed", "contextHigh", "slowRequest", "slowTurn"].includes(event))));
  registeredFields.set(event, new Map(keys.map(id => [id, definitionFor(event, id)])));
}
function allows(field: FieldDefinition, usage: FieldUsage) {
  return usage === "condition" ? field.allowCondition : field.allowParameterBinding;
}
export function fieldKeys(event: EventTiming, usage: FieldUsage = "condition") {
  return [...registeredFields.get(event)!.values()].filter(field => allows(field, usage)).map(field => field.id);
}
// Typed selectors address literal top-level custom keys, including keys containing dots.
export function fieldForKey(key: string): Field | undefined {
  if (Object.hasOwn(fields, key)) return fields[key];
  const match = /^metadata\.custom\.(string|number|boolean|json)\.([a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127})$/.exec(key);
  if (!match || match[2].split(".").some(p => ["__proto__", "constructor", "prototype"].includes(p))) return;
  const [, type, name] = match;
  const typeLabel = { string: "文本", number: "数值", boolean: "是/否", json: "JSON 值" }[type];
  return raw("自定义 " + name + " · " + typeLabel, ["agent", "metadata", CUSTOM_METADATA_PREFIX + name], { optional: true, nullable: type === "json", ...(type === "json" ? { json: true as const } : type === "number" ? { numeric: true as const } : type === "boolean" ? bool : {}) });
}
export function supportsCustomMetadata(event?: EventTiming) {
  return event === undefined || (event !== "message" && !isLaunchEvent(event));
}

export function fieldDefinition(event: EventTiming, key: string, usage: FieldUsage = "condition") {
  const custom = supportsCustomMetadata(event) && key.startsWith("metadata.custom.") ? fieldForKey(key) : undefined;
  const field = custom ? definitionFor(event, key, custom) : registeredFields.get(event)?.get(key);
  return field && allows(field, usage) ? field : undefined;
}

type FieldRead = { status: "value"; value: z.infer<ReturnType<typeof z.json>> } |
  { status: "missing" | "unavailable" | "invalid" };
const malformed = { invalid: true } as const;
function ownPath(root: unknown, segments: readonly (string | number)[]): unknown {
  let current = root;
  for (const segment of segments) {
    if (current === undefined) return undefined;
    if (current === null || typeof current !== "object") return malformed;
    if (typeof segment === "number") {
      if (!Number.isSafeInteger(segment) || segment < 0 || !Array.isArray(current)) return malformed;
    } else if (["__proto__", "constructor", "prototype"].includes(segment) || Array.isArray(current)) return malformed;
    const descriptor = Object.getOwnPropertyDescriptor(current, segment);
    if (!descriptor) return undefined;
    if (!("value" in descriptor)) return malformed;
    current = descriptor.value;
  }
  return current;
}
const MAX_REQUEST_TEXT = 65536;
function classify(field: Field, value: unknown, key?: string): FieldRead {
  if (value === undefined) return { status: "missing" };
  if (value === null) return field.nullable ? { status: "value", value } : { status: "invalid" };
  if (field.json) { const parsed = z.json().safeParse(value); return parsed.success ? { status: "value", value: parsed.data } : { status: "invalid" }; }
  if (field.boolean && typeof value === "boolean" || field.numeric && typeof value === "number" && Number.isFinite(value)) return { status: "value", value };
  if (!field.boolean && !field.numeric && typeof value === "string" && (!field.values || field.values.includes(value))) {
    if ((field.fromRequest || key === "request.id") && value.length > MAX_REQUEST_TEXT) return { status: "invalid" };
    return { status: "value", value };
  }
  return { status: "invalid" };
}

function suppliedValue(payload: object, key: string, field: Field): unknown {
  const stored = ownPath(payload, [key]);
  if (field.source === "hook") {
    const root = field.pathSegments[0];
    // Stored permission results use the legacy scalar "resolution" alongside
    // flat resolution.* facts. An SDK payload has an object at that root.
    if (root === "resolution" && typeof ownPath(payload, [root]) === "string") return stored;
    if (Object.hasOwn(payload, root) && (root !== key || (stored !== null && typeof stored === "object"))) {
      return ownPath(payload, field.pathSegments);
    }
  } else if (field.resolverId === "hasRequestActions" && Object.hasOwn(payload, "request")) {
    const actions = ownPath(payload, ["request", "actions"]);
    return actions === undefined ? false : Array.isArray(actions) ? actions.length > 0 : malformed;
  } else if (field.resolverId === "permissionDetail" && Object.hasOwn(payload, "request")) {
    return permissionDetails(ownPath(payload, ["request"]))[key];
  } else if (field.resolverId === "normalizedErrorCode" && Object.hasOwn(payload, "outcome")) {
    const message = ownPath(payload, ["outcome", "error", "message"]);
    const code = ownPath(payload, ["outcome", "error", "code"]);
    if (typeof message !== "string" || (code !== undefined && typeof code !== "string")) return malformed;
    return code ?? [...errorCodes({ message })][0];
  }
  return stored;
}

// Only registered values are projected. Requests expose selected scalars, never their whole input.
export function projectFields(payload: object, keys: readonly string[], event?: EventTiming): Facts {
  const facts: Facts = {};
  for (const key of keys) {
    const field = event === undefined ? fieldForKey(key) : fieldDefinition(event, key);
    if (!field) continue;
    const result = classify(field, suppliedValue(payload, key, field), key);
    if (result.status === "value") facts[key] = result.value;
    if (result.status === "invalid") facts[key] = malformed;
  }
  return facts;
}

export function readField(event: EventTiming, key: string, facts: object, usage: FieldUsage = "condition"): FieldRead {
  const field = fieldDefinition(event, key, usage);
  if (!field) return { status: "unavailable" };
  if (field.fromRequest && event !== "toolFailed") {
    const kind = suppliedValue(facts, "request.kind", fields["request.kind"]);
    if (event === "resolved" && kind === undefined || field.availableWhen === "tool" && kind !== "tool") return { status: "unavailable" };
  }
  if (field.availableWhen === "deny" && suppliedValue(facts, "resolution", fields.resolution) !== "deny") return { status: "unavailable" };
  if ((event === "failed" || event === "canceled" || event === "completed") && specific[event].includes(key)) {
    const outcome = suppliedValue(facts, "outcome.kind", fields["outcome.kind"]);
    if (outcome !== undefined && outcome !== event) return { status: "unavailable" };
  }
  const value = suppliedValue(facts, key, field);
  if (event === "resolved" && fieldForKey(key)?.resolverId === "permissionDetail" &&
      Number(ownPath(facts, ["$requestFieldsVersion"]) ?? 0) < PERMISSION_FIELDS_VERSION) return { status: "unavailable" };
  if (field.boolean && field.fromRequest && value === undefined) return { status: "unavailable" };
  if (event === "resolved" && field.fromRequest && value === undefined &&
      ["request.name", "request.provider", "request.title", "request.description", "request.firstActionId"].includes(key) &&
      !Object.hasOwn(facts, "$requestFieldsVersion")) return { status: "unavailable" };
  if (event === "resolved" && field.fromRequest && value === undefined &&
      ["request.command", "request.cwd", "request.path", "request.url", "request.domain", "request.optionIds", "request.optionLabels", "request.optionBehaviors", "request.optionCount", "request.firstActionLabel", "request.firstActionBehavior"].includes(key) &&
      Number(ownPath(facts, ["$requestFieldsVersion"]) ?? 0) < 2) return { status: "unavailable" };
  return classify(field, value, key);
}

export const comparisons = {
  equal: "等于", not_equal: "不等于", contains: "包含", wildcard: "通配匹配", regex: "正则匹配", in: "是其中之一",
  gt: "大于", gte: "大于等于", lt: "小于", lte: "小于等于",
  exists: "有此字段", not_exists: "无此字段", is_null: "是空值", not_null: "不是空值",
};
export const isPresence = (op: string) => ["exists", "not_exists", "is_null", "not_null"].includes(op);
export const storedPredicate = z.object({
  field: z.string(), op: z.enum(Object.keys(comparisons) as (keyof typeof comparisons)[]),
  value: z.union([z.string().max(256), z.number(), z.boolean(), z.null(), z.array(z.string().max(256)).min(1).max(64)]).default(""),
});
export const predicate = storedPredicate.transform(canonicalPredicate);
export type Predicate = { field: string; op: keyof typeof comparisons; value: string | number | boolean | null | string[] };
export function canonicalPredicate(test: Predicate): Predicate {
  // Older settings persisted all control values as strings. Normalize only these two legacy forms.
  if (typeof test.value !== "string" || isPresence(test.op)) return test;
  const field = fieldForKey(test.field);
  if (field?.boolean && (test.value === "true" || test.value === "false")) return { ...test, value: test.value === "true" };
  if (field?.numeric && test.value.trim() && Number.isFinite(Number(test.value))) return { ...test, value: Number(test.value) };
  return test;
}
export function operators(key: string, event?: EventTiming): Predicate["op"][] {
  const field = event === undefined ? fieldForKey(key) : fieldDefinition(event, key);
  if (field?.json) return ["exists", "not_exists", "is_null", "not_null"];
  const base: Predicate["op"][] = field?.numeric ? ["gte", "lte", "gt", "lt", "equal", "not_equal"] :
    field?.boolean ? ["equal", "not_equal"] : field?.values ? ["equal", "not_equal", "in"] :
      ["equal", "not_equal", "contains", "wildcard", "regex"];
  return [...base, "exists", "not_exists", ...(field?.nullable ? ["is_null", "not_null"] as const : [])];
}
export function conditionValueIssue(test: Predicate, mode: "strict" | "stored" = "strict", event?: EventTiming) {
  const field = event === undefined ? fieldForKey(test.field) : fieldDefinition(event, test.field);
  if (!field || !operators(test.field, event).includes(test.op)) return "字段与运算符不兼容";
  if (isPresence(test.op)) return;
  const { value } = canonicalPredicate(test);
  if (field.numeric) {
    const signed = test.field.startsWith("metadata.custom.number.") || test.field === "tool.exitCode";
    if (typeof value !== "number" || !Number.isFinite(value) || (!signed && value < 0) || (test.field === "context.percent" && value > 100)) return "数值无效";
  } else if (field.boolean) {
    if (typeof value !== "boolean") return "需要布尔值";
  } else if (test.op === "in") {
    if (!Array.isArray(value) || !value.length || !value.every(v => field.values?.includes(v))) return "请选择至少一个有效枚举值";
  } else if (typeof value !== "string") return "需要字符串";
  else if (field.values && !field.values.includes(value)) return "枚举值无效";
  else if (!value && test.op !== "equal" && test.op !== "not_equal") return "需要匹配值";
  else if (test.op === "regex") {
    return (mode === "stored" ? storedRegexIssue : safeRegexIssue)(value);
  }
}
export function testPredicate(test: Predicate, facts: Facts, event: EventTiming, budget?: RegexWorkBudget) {
  if (conditionValueIssue(test, "strict", event)) return false;
  const result = readField(event, test.field, facts);
  if (test.op === "not_exists") return result.status === "missing";
  if (result.status !== "value") return false;
  if (test.op === "exists") return true;
  if (test.op === "is_null") return result.value === null;
  if (test.op === "not_null") return result.value !== null;
  const actual = result.value, operand = canonicalPredicate(test).value;
  if (actual === null) return false;
  if (test.op === "equal") return actual === operand;
  if (test.op === "not_equal") return actual !== operand;
  if (typeof actual === "number" && typeof operand === "number") {
    if (test.op === "gt") return actual > operand;
    if (test.op === "lt") return actual < operand;
    if (test.op === "gte") return actual >= operand;
    return test.op === "lte" && actual <= operand;
  }
  if (typeof actual !== "string") return false;
  if (test.op === "in") return Array.isArray(operand) && operand.includes(actual);
  if (typeof operand !== "string") return false;
  if (test.op === "contains") return actual.toLowerCase().includes(operand.toLowerCase());
  if (test.op === "regex") return matchesSafeRegex(operand, actual, budget);
  if (test.op === "wildcard") return matchWildcard(actual, operand);
  return false;
}
export function matchWildcard(actual: string, pattern: string): boolean {
  const parts = pattern.split("*");
  if (parts.length === 1) return actual === pattern;
  if (!actual.startsWith(parts[0])) return false;
  const last = parts[parts.length - 1];
  if (!actual.endsWith(last)) return false;
  let position = parts[0].length;
  const limit = actual.length - last.length;
  if (position > limit) return false;
  for (const piece of parts.slice(1, -1)) {
    const index = actual.indexOf(piece, position);
    if (index === -1 || index + piece.length > limit) return false;
    position = index + piece.length;
  }
  return position <= limit;
}
// A future threshold excludes the whole rule before any regex work, even
// when the wait predicate appears last in the group.
export function reminderTimeMatches(groups: Predicate[][] | undefined, facts: Facts, event: EventTiming) {
  return !groups?.length || groups.some(group => group.every(test =>
    test.field !== "wait.minutes" || testPredicate(test, facts, event)));
}

export function hasIndependentThresholds(event: string) {
  return event === "slowTurn" || event === "slowRequest";
}

export function thresholdField(event: HookEvent) {
  if (hasIndependentThresholds(event)) return "wait.minutes";
  if (event === "contextHigh") return "context.percent";
}
export function defaultTests(event: HookEvent): Predicate[][] {
  const key = thresholdField(event);
  return key ? [[{ field: key, op: "gte", value: key === "context.percent" ? 80 : 5 }]] : [];
}

export function isStartup(event: HookEvent | "failed") { return event === "create" || event === "resume" || event === "refresh"; }
