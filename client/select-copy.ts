import { uiText } from "../shared/i18n";
import { canonicalType } from "../shared/action-bindings";
import { comparisons, eventNames, extraActionNames, fieldDefinition, fieldForKey, isLaunchEvent, isWorkspaceEvent, timings, type HookEvent, type Predicate } from "../shared/event-catalog";
import { actionTypes } from "../shared/rules";
import type { Target } from "../shared/hook-actions";
import type { ValueType } from "../shared/value-spec";
import type { SelectOption } from "./rule-select";

type Timing = HookEvent | "failed";
type Copy = readonly [label: string, description: string];

// Display copy only: values and field paths remain the persisted contract.
const enumCopy: Record<string, Record<string, Copy>> = {
  "request.kind": {
    tool: ["工具权限", "对工具执行的权限请求；本插件的自动应答动作只支持这一类。"],
    plan: ["计划确认", "涉及计划的待处理请求，可用于条件匹配和提醒。"],
    question: ["提问", "需要回答的问题类请求，可用于条件匹配和提醒。"],
    mode: ["模式切换", "涉及运行模式变更的待处理请求，可用于条件匹配和提醒。"],
    other: ["其他请求", "未归入上述类型的请求；可结合请求名称进一步筛选。"],
  },
  "outcome.kind": {
    completed: ["成功", "轮次正常完成；成功后的模型动作另受来源与工作区约束。"],
    failed: ["失败", "轮次因错误结束，可结合错误码和错误文本匹配。"],
    canceled: ["已取消", "轮次被取消；可读取取消原因，不等同于执行失败。"],
  },
  "request.firstActionBehavior": {
    allow: ["允许", "请求提供的第一个选项所代表的允许行为，不代表该选项已被选择。"],
    deny: ["拒绝", "请求提供的第一个选项所代表的拒绝行为，不代表该选项已被选择。"],
  },
  resolution: {
    allow: ["允许", "请求最终记录为允许；不表示由本插件作出应答，也不保证后续工具已执行。"],
    deny: ["拒绝", "请求最终记录为拒绝；不表示由本插件作出应答，也不保证后续工具已执行。"],
  },
  "agent.background": {
    true: ["后台会话", "后台标志为 true 的会话。"],
    false: ["普通会话", "后台标志为 false 的会话；不表示当前轮次一定正在运行。"],
  },
  "message.source": {
    user: ["用户", "由用户发送的消息。"],
    agent: ["会话", "由会话发送的消息。"],
    queue: ["队列", "用户选择排队发送的消息。"],
  },
  "workspace.sourceKind": {
    directory: ["现有目录", "使用一个已存在的目录创建工作区。"],
    managed_directory: ["托管目录", "由宿主创建和管理的工作区目录。"],
    worktree: ["Git worktree", "为工作区创建单独的 Git worktree。"],
  },
  "request.source": {
    client: ["客户端", "由应用、CLI、SDK 或插件请求启动的终端。"],
    agent: ["会话工具", "由会话的 Paseo 工具请求启动的终端。"],
    script: ["项目脚本或服务", "运行 paseo.json 脚本或服务的终端。"],
    worktree: ["Worktree 终端", "由 paseo.json 配置的 Worktree 终端。"],
  },
  "request.purpose": {
    setup: ["初始化", "运行 Worktree 的 setup 命令。"],
    teardown: ["清理", "运行 Worktree 的 teardown 命令。"],
    port: ["服务端口", "运行服务的端口脚本。"],
  },
  "request.hasOptions": {
    true: ["有选项", "请求提供了至少一个可选操作（actions）。"],
    false: ["无选项", "请求未提供可选操作；仍可能需要用户回答。"],
  },
  "resolution.interrupt": {
    true: ["中断", "拒绝响应包含中断标志；不等于已确认运行结束。"],
    false: ["不中断", "拒绝响应明确未要求中断；仅在拒绝响应提供此字段时可匹配。"],
  },
};

const worktreeKindCopy: Record<string, Copy> = {
  "branch-off": ["新建分支", "从指定引用创建新分支。"],
  "checkout-branch": ["检出现有分支", "检出已存在的分支。"],
  "checkout-change-request": ["检出变更请求", "检出代码托管平台上的变更请求。"],
  "checkout-github-pr": ["检出 GitHub PR", "按 GitHub PR 编号检出变更。"],
};

export function enumChoice(fieldId: string, value: string, locale?: string, event?: Timing): SelectOption {
  const tx = (source: string) => uiText(source, locale);
  if (value === "") return { value, label: tx("未提供"), description: tx("预览事件不提供此字段；与 false、0、空字符串和 null 分开处理。") };
  const field = (event && fieldDefinition(event, fieldId)) ?? fieldForKey(fieldId);
  const choices = event === "worktreeCreating" && fieldId === "request.kind" ? worktreeKindCopy : enumCopy[fieldId];
  const copy = choices?.[value] ?? (field?.boolean && ["true", "false"].includes(value)
    ? [value === "true" ? tx("是") : tx("否"), tx("保存为布尔值 ") + value + tx("；不同于字段未提供。")] : undefined);
  return { value, label: (copy ? tx(copy[0]) : undefined) ?? value, description: ((copy ? tx(copy[1]) : undefined) ?? tx("未识别的枚举值，保留原值；请核对当前版本支持情况。")) + tx(" 字段：") + fieldId + tx("；原始值：") + value + "。" };
}

const typeCopy: Record<ValueType, Copy> = {
  string: ["文本", "读取字符串值；数字外观的文本仍是文本。"],
  number: ["数值", "读取数值，可用于大小比较和数值参数。"],
  boolean: ["是/否", "读取布尔值 true 或 false，不按文本处理。"],
  json: ["JSON 值", "读取 JSON 值；条件仅支持字段存在性和 null 判断，参数可使用完整值。"],
};
export const valueTypes = Object.keys(typeCopy) as ValueType[];
export function typeChoice(value: ValueType, locale?: string): SelectOption<ValueType> {
  const tx = (source: string) => uiText(source, locale);
  return { value, label: tx(typeCopy[value][0]), description: tx(typeCopy[value][1]) + tx(" 类型：") + value + "。" };
}

const fieldPurpose: Record<string, string> = {
  provider: "承载会话的代理接入类型，例如 Codex、Claude Code、OpenCode；匹配值使用实际引擎标识。",
  "workspace.id": "会话所属工作区的标识。",
  "workspace.name": "当前工作区名称。",
  "workspace.cwd": "工作区在执行主机上的目录。",
  "workspace.projectId": "当前工作区所属项目的标识。",
  "workspace.archivedAt": "工作区的归档时间。",
  "workspace.untrusted": "工作区是否来自不受信任的来源。",
  "workspace.sourceKind": "创建请求指定的工作区来源。",
  "workspace.hasRunningAgents": "工作区是否有正在运行的会话。",
  "workspace.hasPendingPermissions": "工作区是否有待处理的请求。",
  "workspace.hasActiveRecovery": "工作区是否有进行中的自动恢复。",
  "workspace.hasUncertainRecovery": "工作区是否有结果待确认的自动恢复。",
  "agent.title": "当前会话标题。",
  "agent.id": "当前会话的稳定唯一标识。",
  "agent.cwd": "会话在执行主机上的工作目录。",
  "agent.parentAgentId": "父会话的标识；仅在支持该字段的时机显示。",
  "agent.background": "区分后台会话与普通会话，不表示轮次运行状态。",
  "metadata.customStatus": "当前会话保存的插件自定义状态。",
  "outcome.kind": "轮次结束时记录的成功、失败或取消结果。",
  "error.code": "用于匹配的错误码，可能从错误文本中归一化得到。",
  "outcome.error.code": "会话引擎上报的原始错误码。",
  "error.message": "轮次失败时上报的错误文本。",
  "turn.id": "当前轮次的标识。",
  "cancel.reason": "轮次被取消时上报的原因。",
  "request.kind": "区分工具权限、计划、提问和模式等请求；自动应答仅支持工具权限。",
  "request.provider": "发出当前请求的代理接入类型。",
  "request.name": "请求的名称，可进一步筛选同一种类的请求。",
  "request.title": "请求提供的标题。",
  "request.description": "请求提供的描述文本。",
  "request.firstActionId": "请求提供的第一个可选操作的精确标识。",
  "request.firstActionLabel": "请求提供的第一个可选操作的显示文本。",
  "request.firstActionBehavior": "第一个选项代表的允许或拒绝行为，不代表已被选择。",
  "request.command": "从请求内容中提取的命令文本。",
  "request.cwd": "从请求内容中提取的工作目录。",
  "request.path": "从请求内容中提取的文件或资源路径。",
  "request.url": "从请求内容中提取的地址。",
  "request.domain": "从请求内容中提取的域名。",
  "request.optionIds": "请求提供的选项标识，以 JSON 数组文本汇总；匹配时使用原始标识。",
  "request.optionLabels": "请求提供的选项显示名，以 JSON 数组文本汇总；保留原始名称。",
  "request.optionBehaviors": "选项行为以 JSON 数组文本汇总；匹配值保留 allow、deny，可用包含筛选。",
  "request.optionCount": "请求提供的可选操作数量；为 0 与字段未提供分开处理。",
  "request.hasOptions": "请求是否提供可选操作；无选项仍可能需要用户回答。",
  "request.id": "当前请求的精确标识。",
  "tool.name": "请求类事件中的工具名称；工具失败事件中来自失败的工具调用。",
  resolution: "请求最终记录的处理结果，不代表由本插件应答。",
  "resolution.selectedActionId": "请求处理结果中记录的已选选项标识。",
  "resolution.message": "拒绝响应上报的原因文本。",
  "resolution.interrupt": "拒绝响应是否要求中断，不等于已确认运行结束。",
  "recovery.reason": "插件停止自动恢复时记录的原因。",
  "rule.id": "触发本次恢复停止的规则标识。",
  "incident.id": "本次恢复故障的标识，用于关联和人工核对。",
  "wait.minutes": "以分钟计的轮次耗时或请求等待时长，用于阈值匹配。",
  "tool.failures": "同一轮中该工具的连续失败次数。",
  "tool.callId": "失败的工具调用标识。",
  "tool.error.message": "失败的工具调用记录的错误文本。",
  "tool.error.code": "失败的工具调用记录的错误码。",
  "tool.command": "失败的工具调用涉及的命令文本。",
  "tool.cwd": "失败的工具调用涉及的工作目录。",
  "tool.path": "失败的工具调用涉及的文件或资源路径。",
  "tool.url": "失败的工具调用涉及的地址。",
  "tool.inputSummary": "失败的工具调用提供的输入摘要。",
  "tool.exitCode": "失败的工具调用上报的退出码，可为负数。",
  "context.percent": "会话上报的上下文用量百分比，范围为 0–100。",
  "archive.time": "会话归档状态保存时记录的时间。",
  "config.model": "创建请求原本指定的模型 ID。",
  "config.modeId": "创建请求原本指定的会话模式 ID。",
  "config.thinkingOptionId": "创建请求原本指定的思考选项 ID。",
  "message.text": "提交给会话的消息文本。",
  "message.source": "提交消息的来源，可区分用户、会话和队列。",
  "message.activeTurnBehavior": "发送消息时为正在运行的轮次指定的行为。",
  "message.messageId": "宿主在请求中提供的消息标识。",
};
const launchFieldPurpose: Record<string, string> = {
  "workspace.id": "启动请求对应的工作区标识。",
  "request.kind": "区分新建分支、检出分支和检出变更请求。",
  "request.path": "Git 即将创建 Worktree 的路径。",
  "request.cwd": "进程开始运行时的工作目录。",
  "request.name": "终端标签页名称。",
  "request.command": "启动请求中的程序或命令。",
};
export function fieldChoice(value: string, event?: Timing, locale?: string): SelectOption {
  const tx = (source: string) => uiText(source, locale);
  const definition = event ? fieldDefinition(event, value) ?? fieldDefinition(event, value, "parameter") : undefined;
  const field = definition ?? fieldForKey(value);
  if (!field) return { value, label: value, description: tx("当前版本未识别此字段，请核对配置。字段：") + value + "。" };
  const type = field.valueType === "enum" ? tx("枚举") : tx(typeCopy[field.valueType][0]);
  const custom = value.startsWith("metadata.custom.");
  const workspaceEvent = event && isWorkspaceEvent(event);
  const limits = [
    field.optional ? tx("可能未提供。") : "",
    field.nullable ? tx("可为 null（空值），与未提供分开处理。") : "",
    field.fromRequest && event !== "toolFailed" ? event === "resolved"
      ? tx("来自已关联的原请求；未成功关联时可能不可用。") : tx("请求处理后依赖已关联的原请求。") : "",
    field.availableWhen === "tool" && event !== "toolFailed" ? tx("请求类事件中仅工具请求可用。") : "",
    field.availableWhen === "deny" ? tx("仅在拒绝结果且上报此字段时可用。") : "",
    field.json ? tx("条件仅可判断存在性与 null；参数可绑定完整 JSON 值。") : "",
  ].filter(Boolean).join("");
  const label = custom
    ? uiText("自定义 {{key}} · {{type}}", locale, { key: value.split(".").slice(3).join("."), type })
    : tx(field.label);
  let purpose = event && isLaunchEvent(event) ? launchFieldPurpose[value] : fieldPurpose[value];
  if (custom) {
    purpose = workspaceEvent
      ? "读取当前工作区的自定义元数据，键名和类型须与保存值一致。"
      : "读取当前会话的自定义元数据；键名和类型须与保存值一致。";
  } else if (workspaceEvent && value === "workspace.id") {
    purpose = "当前工作区的标识。";
  } else if (workspaceEvent && value === "metadata.customStatus") {
    purpose = "当前工作区保存的插件自定义状态。";
  }
  return { value, label, description: (purpose ? tx(purpose) : label + "。") +
    tx(" 类型：") + type + "。" + limits + tx(" 字段：") + value + (definition && definition.displayPath !== value ? tx("；来源：") + definition.displayPath : "") + "。" };
}

export function timingChoice<Value extends Timing>(value: Value, locale?: string): SelectOption<Value> {
  const tx = (source: string) => uiText(source, locale);
  return { value, label: tx(eventNames[value]), description: tx(timings[value].description) + tx(" 触发点：") + tx(timings[value].label) + tx("；配置 ID：") + value + "。" };
}

export const actionLabels: Record<string, string> = { ...Object.fromEntries(actionTypes.map(t => [t.value, t.label])), ...extraActionNames };
const actionDescription: Record<string, string> = {
  command: "发送 /compact 并等待压缩完成；当前不能填写其他命令。",
  prompt: "向当前会话发送提示，按完成条件决定是否等待该轮次成功结束。",
  continue: "发送预填的接续任务提示，可修改内容；发送机制与发送提示相同。",
  note: "向当前会话时间线追加备注，不发起模型轮次。",
  notify: "向已登记的 Webhook 目标发送通知，可按规则和会话或工作区限制每小时次数。",
  permission: "仅应答当前工具权限请求，支持允许、拒绝或指定选项，必须位于末步。",
  "metadata.set": "更新插件自定义元数据，可写入、替换或删除键。",
  instruction: "追加本次会话启动的系统说明，规则须指定工作区。",
  tool: "为本次前台交互式启动添加插件内置工具（支持 session_context、hook_metadata_get、hook_metadata_set、hook_notify、hook_status），规则须指定工作区。",
  mcp: "把已登记的 MCP 服务加入本次会话创建或启动，规则须指定工作区。",
  config: "在创建会话前设置模型、模式或思考选项，规则须指定工作区。",
  message: "在消息派发或入队前允许或拒绝消息。每条规则只能配置一个消息应答。",
  workspaceTitle: "在创建工作区前设置标题。",
  workspaceWarning: "在归档预览和普通归档时显示警告。",
  worktreeSet: "在创建 Worktree 前设置分支、名称或路径。",
  deny: "用固定理由拒绝当前操作。",
  requirePath: "检查新 Worktree 中的相对路径，路径缺失时拒绝创建。",
  wrap: "在执行主机上启动指定包装程序，由它接收原程序及参数。",
};
export function environmentActionDescription(event?: Timing) {
  if (event === "terminalCreating") return "为本次终端启动设置环境变量。";
  if (event === "commandRunning") return "为本次命令运行设置环境变量。";
  if (event) return "为本次会话创建或启动设置环境变量，规则须指定工作区。";
  return "为本次会话、终端或命令设置环境变量。";
}

export function actionChoice<Value extends string>(value: Value, locale?: string, event?: Timing): SelectOption<Value> {
  const tx = (source: string) => uiText(source, locale);
  const kind = canonicalType({ type: value });
  const description = kind === "env" ? environmentActionDescription(event) : actionDescription[kind];
  return { value, label: (actionLabels[kind] ? tx(actionLabels[kind]) : undefined) ?? value, description: tx(description ?? "当前版本未识别此动作，请核对配置。") + tx(" 动作 ID：") + value + "。" };
}

const operatorDescription: Record<Predicate["op"], string> = {
  equal: "值与比较值一致；文本区分大小写。",
  not_equal: "字段有非 null 的有效值且与比较值不同；字段缺失不会自动匹配。",
  contains: "包含指定文本，忽略大小写。",
  wildcard: "使用 * 匹配任意片段，区分大小写；没有 * 时为完整文本匹配。",
  regex: "区分大小写；支持常用正则语法，不支持环视和反向引用。",
  in: "字段值等于所选值之一；多选值之间为或者关系。",
  gt: "数值严格大于比较值。", gte: "数值达到比较值即可匹配。",
  lt: "数值严格小于比较值。", lte: "数值低于或等于比较值。",
  exists: "当前时机提供有效字段值时匹配；null 与空字符串仍可以是已提供的值。",
  not_exists: "字段适用于当前时机，但事件未提供该值时匹配；不把不适用或格式错误视为缺失。",
  is_null: "字段已提供且值为 null；不包含未提供字段或空字符串。",
  not_null: "字段已提供且值不为 null；空字符串、0、false 仍可匹配。",
};
export function operatorChoice(fieldId: string, value: Predicate["op"], event?: Timing, locale?: string): SelectOption<Predicate["op"]> {
  const tx = (source: string) => uiText(source, locale);
  const legacyCode = event === "failed" && fieldId === "error.code" && ["equal", "not_equal", "in"].includes(value)
    ? tx(" 失败规则会同时检查归一化错误码及错误文本中的完整代码词；不等于要求全部候选均不匹配。") : "";
  return { value, label: tx(comparisons[value]), description: tx(operatorDescription[value]) + legacyCode + tx(" 比较方式：") + value + "。" };
}

const connectionCopy: Record<string, Record<string, Copy>> = {
  transport: {
    http: ["网络连接（HTTP）", "使用 MCP 服务的 HTTP 端点；可连接执行主机本地或远端服务。"],
    sse: ["事件流（SSE）", "仅在 MCP 服务要求 SSE 传输时选择。"],
    stdio: ["进程通信", "在执行主机启动指定程序，通过标准输入输出通信；不是在客户端设备启动。"],
  },
  method: {
    POST: ["POST", "按目标接口文档选择 POST；请求体含义由目标接口决定。此处默认为 POST。"],
    PUT: ["PUT", "按目标接口文档选择 PUT；请求体含义由目标接口决定。"],
    PATCH: ["PATCH", "按目标接口文档选择 PATCH；请求体含义由目标接口决定。"],
    GET: ["GET", "按目标接口文档选择 GET；不发送请求体。"],
    HEAD: ["HEAD", "按目标接口文档选择 HEAD；不发送请求体，仅检查响应状态与请求头。"],
    DELETE: ["DELETE", "按目标接口文档选择 DELETE；可按接口要求发送请求体。"],
    OPTIONS: ["OPTIONS", "按目标接口文档选择 OPTIONS；可按接口要求发送请求体。"],
  },
  bodyFormat: {
    json: ["JSON", "将请求体编码为 JSON，默认发送通知正文、事件、投递标识和会话或工作区标识。"],
    text: ["纯文本", "按 UTF-8 原样发送文本；未填写时发送通知正文。"],
    form: ["URL 编码表单", "将扁平对象编码为 application/x-www-form-urlencoded，数组值使用重复字段名。"],
  },
  alwaysLoad: {
    default: ["使用宿主默认", "省略 alwaysLoad 字段，由宿主决定处理方式。"],
    true: ["开启", "向宿主显式传递 alwaysLoad: true。"],
    false: ["关闭", "向宿主显式传递 alwaysLoad: false；与未配置保持区分。"],
  },
  decision: {
    allow: ["允许", "应答当前工具权限请求为允许，必须位于动作链末步。"],
    deny: ["拒绝", "应答当前工具权限请求为拒绝，可附拒绝理由，必须位于末步。"],
    option: ["按选项 ID", "使用当前请求提供的选项 ID，按该选项的允许或拒绝行为应答。"],
  },
  messageDecision: {
    allow: ["允许", "允许宿主派发消息或将消息加入队列。"],
    deny: ["拒绝", "拒绝当前消息，可附拒绝理由。"],
  },
  creationConfig: {
    model: ["模型", "填写当前会话引擎支持的模型 ID。"],
    modeId: ["会话模式", "填写当前会话引擎支持的模式 ID。"],
    thinkingOptionId: ["思考选项", "填写当前会话引擎支持的思考选项 ID。"],
  },
  worktreeConfig: {
    branch: ["分支", "设置要创建或检出的分支名称。"],
    slug: ["Worktree 名称", "设置 Worktree 的规范化名称。"],
    path: ["路径", "设置执行主机上的 Worktree 绝对路径。"],
  },
};
export function connectionChoice<Value extends string>(kind: "transport" | "method" | "bodyFormat" | "alwaysLoad" | "decision" | "messageDecision" | "creationConfig" | "worktreeConfig", value: Value, locale?: string): SelectOption<Value> {
  const tx = (source: string) => uiText(source, locale);
  const copy = connectionCopy[kind][value];
  return { value, label: (copy ? tx(copy[0]) : undefined) ?? value, description: ((copy ? tx(copy[1]) : undefined) ?? tx("未识别的选项，请核对当前版本支持情况。")) + tx(" 配置：") + kind + " = " + value + "。" };
}
export function targetChoice(target: Target, locale?: string): SelectOption {
  const tx = (source: string) => uiText(source, locale);
  return { value: target.id, label: target.id, description: target.kind === "webhook"
    ? tx("已登记的 Webhook 通知目标。目标标识：") + target.id + "。"
    : tx("已登记的 MCP 服务。") + connectionChoice("transport", target.transport ?? "http", locale).description + tx(" 目标标识：") + target.id + "。" };
}
