import type { Execution } from "../shared/hook-actions";
import { uiText, type UiLocale } from "../shared/i18n";

export const submissionLabels = { not_sent: "未提交", unknown: "接收情况未知", accepted: "SDK 已接收" };

/** Compose translated labels around untouched request/option identifiers. */
export function permissionHistory(evidence: NonNullable<Execution["permission"]>, locale?: UiLocale) {
  const tx = (source: string, values?: Record<string, string>) => uiText(source, locale, values);
  const attempt = evidence.attempted;
  const intent = [attempt?.behavior ?? evidence.decision, attempt?.selectedActionId ?? evidence.option].filter(Boolean).join(" · ");
  const final = evidence.final;
  return [tx("请求 {{p0}}", { p0: evidence.requestId }),
    tx("插件应答 {{p0}} · {{p1}}", { p0: intent || tx("未知"), p1: tx(submissionLabels[evidence.submission]) }),
    final && tx("请求最终结果 {{p0}}{{p1}}（应答方未知）", { p0: final.behavior, p1: final.selectedActionId ? " · " + final.selectedActionId : "" })]
    .filter(Boolean).join("\n");
}

export type ExecutionStateFilter = "all" | "confirmed" | "settled" | "failed" | "uncertain" | "skipped";
export type ExecutionStatusClassification = {
  tone: "success" | "accent" | "warning" | "danger" | "muted";
  label: string;
  bucket: Exclude<ExecutionStateFilter, "all">;
};

export function classifyExecutionRecord(
  row: Pick<Execution, "state" | "steps" | "permission" | "reason">,
): ExecutionStatusClassification {
  const unknownSubmission = row.steps.some(step => step.submission === "unknown")
    || row.permission?.submission === "unknown"
    || row.reason.includes("结果未知");
  if (row.state === "confirmed") {
    const acceptedOnly = row.steps.some(step => step.completion === "accepted" && step.submission === "accepted");
    if (acceptedOnly) return { tone: "accent", label: "SDK 已接收", bucket: "settled" };
    return { tone: "success", label: "已完成", bucket: "confirmed" };
  }
  if (row.state === "settled") {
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
