import type { Execution } from "./hook-actions";

export const executionBuckets = ["confirmed", "settled", "failed", "uncertain", "skipped"] as const;
export type ExecutionStateFilter = "all" | typeof executionBuckets[number];
export type ExecutionStatusClassification = {
  tone: "success" | "accent" | "warning" | "danger" | "muted";
  label: string;
  bucket: typeof executionBuckets[number];
};

type Step = Execution["steps"][number];

export function hasPromptTerminal(step: Step): boolean {
  return (step.type === "prompt" || step.type === "continue") &&
    !!step.observation?.turnId && step.observation.outcome !== undefined;
}

export function isSdkAcceptedOnlyStep(step: Step): boolean {
  return step.completion === "accepted" && step.submission === "accepted" && !hasPromptTerminal(step);
}

export function isUnknownSubmission(step: Step): boolean {
  return step.submission === "unknown" && !hasPromptTerminal(step);
}

export function classifyExecutionRecord(
  row: Pick<Execution, "state" | "steps" | "permission" | "reason">,
): ExecutionStatusClassification {
  if (row.state === "confirmed") {
    const acceptedOnly = row.steps.some(isSdkAcceptedOnlyStep);
    if (acceptedOnly) return { tone: "accent", label: "SDK 已接收", bucket: "settled" };
    return { tone: "success", label: "已完成", bucket: "confirmed" };
  }
  if (row.state === "settled") {
    const unknownSubmission = row.steps.some(isUnknownSubmission)
      || row.permission?.submission === "unknown"
      || row.reason.includes("结果未知");
    if (unknownSubmission) return { tone: "warning", label: "已解除（结果未知）", bucket: "settled" };
    if (row.reason.includes("解除")) return { tone: "muted", label: "已解除", bucket: "settled" };
    if (row.permission?.final) return { tone: "muted", label: "请求已结束", bucket: "settled" };
    return { tone: "muted", label: "已部分结束", bucket: "settled" };
  }
  if (row.state === "failed") return { tone: "danger", label: "失败", bucket: "failed" };
  if (row.state === "uncertain" || row.state === "pending") {
    return { tone: "warning", label: row.state === "uncertain" ? "待核对" : "进行中", bucket: "uncertain" };
  }
  return { tone: "muted", label: row.state === "canceled" ? "已取消" : "已跳过", bucket: "skipped" };
}

export function matchesExecutionFilter(
  row: Pick<Execution, "state" | "steps" | "permission" | "reason">,
  filter: ExecutionStateFilter,
): boolean {
  return filter === "all" || classifyExecutionRecord(row).bucket === filter;
}
