import { eventActions, isStartup, type ActionKind, type HookEvent } from "./event-catalog";

type Timing = HookEvent | "failed";
type Action = { type: string; completion?: "accepted" | "turn_finished" };

export function canonicalType(action: Action) {
  return action.type === "compact" ? "command" : action.type;
}
export function isModelAction(action: Action) {
  return canonicalType(action) === "command" || action.type === "prompt" || action.type === "continue";
}
export function needsWorkspace(event: Timing, action: Action) {
  return isStartup(event) || (event === "completed" && isModelAction(action));
}
export function completionFor(action: Action) {
  if (action.type === "prompt" || action.type === "continue") return action.completion ?? "turn_finished";
  if (canonicalType(action) === "command") return "compaction_settled";
  if (action.type === "permission") return "request_submitted";
  if (["instruction", "env", "tool", "mcp"].includes(action.type)) return "startup_returned";
  return "acknowledged";
}

export function chainIssue(event: Timing, actions: readonly Action[]): string | undefined {
  if (!actions.length || actions.length > 8) return "每条规则需要 1 到 8 个动作";
  const allowed: readonly string[] = eventActions[event];
  for (const [index, action] of actions.entries()) {
    if (!allowed.includes(canonicalType(action))) return `步骤 ${index + 1}：此事件不支持所选动作`;
    const completion = completionFor(action);
    if (index < actions.length - 1 && (completion === "accepted" || completion === "request_submitted")) {
      return `步骤 ${index + 1}：仅等待 SDK 接收的提示和权限应答只能放在最后一步`;
    }
  }
  if (event === "failed" && actions.some(isModelAction) && !actions.every(isModelAction)) {
    return "失败反馈和模型恢复动作请分开配置";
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
