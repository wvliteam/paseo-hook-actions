import { eventActions, isStartup, type ActionKind, type HookEvent } from "./event-catalog";

type Timing = HookEvent | "failed";
type Action = { type: string; decision?: string; completion?: "accepted" | "turn_finished"; key?: string };

export function canonicalType(action: Action) {
  return action.type === "compact" ? "command" : action.type;
}
export function isModelAction(action: Action) {
  return canonicalType(action) === "command" || action.type === "prompt" || action.type === "continue";
}
export function needsWorkspace(event: Timing, action: Action) {
  return event === "creating" || isStartup(event) || (event === "completed" && isModelAction(action));
}
export function completionFor(action: Action) {
  if (action.type === "prompt" || action.type === "continue") return action.completion ?? "turn_finished";
  if (canonicalType(action) === "command") return "compaction_settled";
  if (action.type === "permission" && action.decision === "option") return "request_submitted";
  if (action.type === "permission" || action.type === "message") return "decision_generated";
  if (["instruction", "env", "tool", "mcp", "config", "worktreeSet", "wrap"].includes(action.type)) return "startup_returned";
  return "acknowledged";
}

export function mustEndChain(action: Action) {
  return action.type === "permission" || completionFor(action) === "accepted";
}

export function chainIssue(event: Timing, actions: readonly Action[]): string | undefined {
  if (event === "workspaceCreating" && actions.filter(action => action.type === "workspaceTitle").length > 1) {
    return "每条规则只能设置一次工作区标题";
  }
  if (event === "message" && (actions.length !== 1 || actions[0]?.type !== "message")) {
    return "每条消息规则必须有且只有一个消息决定";
  }
  if (actions.length > 1 && actions.some(action => action.type === "deny")) {
    return "拒绝操作必须单独执行";
  }
  if (actions.filter(action => action.type === "wrap").length > 1) {
    return "每条规则只能指定一个启动包装程序";
  }
  if (!actions.length || actions.length > 8) return "每条规则需要 1 到 8 个动作";
  const allowed: readonly string[] = eventActions[event];
  const worktreeKeys = new Set<string>();
  for (const [index, action] of actions.entries()) {
    if (!allowed.includes(canonicalType(action))) return `步骤 ${index + 1}：此事件不支持所选动作`;
    if (index < actions.length - 1 && mustEndChain(action)) {
      return `步骤 ${index + 1}：仅等待 SDK 接收的提示和权限应答只能放在最后一步`;
    }
    if (action.type === "worktreeSet" && action.key !== undefined) {
      if (worktreeKeys.has(action.key)) return "Worktree 选项重复：" + action.key;
      worktreeKeys.add(action.key);
    }
  }
  if (event === "contextHigh" && actions.length > 1 && actions.some(isModelAction)) {
    return "上下文阈值压缩需要单独执行";
  }
}
export function canPlaceActions(event: Timing, actions: readonly Action[]) {
  return !chainIssue(event, actions);
}
export function canAppendAction(event: Timing, actions: readonly Action[], candidate: Action) {
  return canPlaceActions(event, [...actions, candidate]);
}
export function choicesForStep(event: Timing, actions: readonly Action[], index: number): ActionKind[] {
  return eventActions[event].filter(type => {
    const candidate = canonicalType(actions[index] ?? { type: "" }) === type ? actions[index] : { type };
    if (index === actions.length) return canAppendAction(event, actions, candidate);
    return canPlaceActions(event, actions.map((action, i) => i === index ? candidate : action));
  });
}
