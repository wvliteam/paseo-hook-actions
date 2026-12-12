import type { Execution } from "../shared/hook-actions";
import { uiText, type UiLocale } from "../shared/i18n";

export {
  classifyExecutionRecord, matchesExecutionFilter,
  type ExecutionStateFilter, type ExecutionStatusClassification,
} from "../shared/execution-classification";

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
