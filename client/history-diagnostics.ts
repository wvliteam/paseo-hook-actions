import { extraActionNames } from "../shared/event-catalog";
import type { Execution } from "../shared/hook-actions";
import { actionTypes } from "../shared/rules";
import { classifyExecutionRecord } from "./status-classification";

// Calendar fields are interpreted in the client timezone. An inclusive end covers
// the entire last minute/day, even across a daylight-saving clock change.
export function historyBoundary(value: string, end: boolean): number | undefined {
  if (!value.trim()) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/.exec(value.trim());
  if (!match) return NaN;
  const [, y, m, d, h = "00", min = "00"] = match;
  const date = new Date(+y, +m - 1, +d, +h, +min);
  const sameDay = (time: Date) => time.getFullYear() === +y && time.getMonth() === +m - 1 && time.getDate() === +d;
  const sameMinute = (time: Date) => sameDay(time) && time.getHours() === +h && time.getMinutes() === +min;
  if (!sameDay(date)) return NaN;
  const tomorrow = new Date(+y, +m - 1, +d + 1);
  // Local midnight may be skipped. A date alone still starts at its first valid instant.
  if (match[4] === undefined) return end ? tomorrow.getTime() - 1 : date.getTime();
  if (!sameMinute(date)) return NaN;
  if (!end) return date.getTime();
  // Date chooses the first occurrence of a repeated minute. Include the later one at the upper bound.
  const rollback = tomorrow.getTimezoneOffset() - date.getTimezoneOffset();
  const later = new Date(date.getTime() + rollback * 60000);
  return (rollback > 0 && sameMinute(later) ? later : date).getTime() + 59999;
}

// Only failed executions are categorized. Atomic startup rollbacks are skipped,
// so the startup label applies only to explicitly failed startup steps.
export const failureLabels = {
  turn: "模型轮次失败",
  notification: "通知动作失败",
  permission: "权限应答失败",
  modelAction: "模型动作失败",
  startup: "会话启动动作失败",
  session: "会话更新失败",
  other: "未定位到具体步骤",
};

function failedStep(row: Execution) {
  if (row.state !== "failed") return;
  const terminal = row.steps.find(step => step.observation?.outcome === "failed");
  if (terminal) return terminal;
  // Older records have free-form text, which cannot establish a failing step.
  return row.steps.find(step => step.failed);
}

export function failureCategory(row: Execution): keyof typeof failureLabels | undefined {
  if (row.state !== "failed") return;
  const step = failedStep(row);
  if (step?.observation?.outcome === "failed") return "turn";
  switch (step?.type) {
    case "notify": return "notification";
    case "permission": return "permission";
    case "prompt": case "continue": case "command": case "compact": return "modelAction";
    case "env": case "instruction": case "mcp": case "tool": case "config": return "startup";
    case "note": case "metadata.set": return "session";
    default: return "other";
  }
}

const knownTypes = new Set(["compact", ...Object.keys(extraActionNames), ...actionTypes.map(action => action.value)]);

type Step = Execution["steps"][number];
function stepResult(step: Step) {
  if (step.observation?.outcome) return step.observation.outcome;
  if (step.failed) return "failed";
  if (step.submission === "unknown") return "unknown";
  switch (step.state) {
    case "已加入请求": return "applied";
    case "未应用": return "not_applied";
    case "未提交": return "not_sent";
    case "已完成": case "压缩已完成": case "备注已写入": case "通知已投递": return "completed";
    case "已取消": return "canceled";
    case "失败": return "failed";
    default: return step.submission ?? "unknown";
  }
}

// Execution reasons, step states and request/connection details can contain arbitrary
// provider output. Build an allowlisted projection instead of redacting a raw record.
function diagnosticRecord(row: Execution) {
  return {
    ruleId: row.ruleId, event: row.event, startedAt: row.startedAt, updatedAt: row.updatedAt,
    state: row.state, bucket: classifyExecutionRecord(row).bucket, failure: failureCategory(row),
    permission: row.permission && { submission: row.permission.submission, resolved: !!row.permission.final },
    steps: row.steps.map(step => ({
      type: knownTypes.has(step.type) ? step.type : "unknown",
      result: stepResult(step), durationMs: step.durationMs, submission: step.submission, outcome: step.observation?.outcome,
    })),
  };
}

export function diagnosticJson(rows: readonly Execution[], partial: boolean, hasMore: boolean) {
  return JSON.stringify({
    format: "paseo-hook-actions-diagnostics", version: 1, scope: "loaded", partial, hasMore,
    records: rows.map(diagnosticRecord),
  }, null, 2);
}
