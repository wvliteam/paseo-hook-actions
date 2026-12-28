import type { HistoryPage } from "../shared/contracts";
import { classifyExecutionRecord } from "../shared/execution-classification";
import { failureCategory, type failureLabels } from "./history-diagnostics";

export type RuleStatistics = {
  ruleId: string;
  total: number;
  skipped: number;
  confirmed: number;
  failed: number;
  failureCounts: Partial<Record<keyof typeof failureLabels, number>>;
  measuredSteps: number;
  durationMs: number;
};

export type StatisticsOrder = "recent" | "failed" | "duration";

export function averageStepDuration(rule: RuleStatistics): number | undefined {
  if (rule.measuredSteps === 0) return undefined;
  return rule.durationMs / rule.measuredSteps;
}

export function orderRuleStatistics(rules: readonly RuleStatistics[], order: StatisticsOrder) {
  if (order === "recent") return rules;
  const ordered = [...rules];
  if (order === "failed") return ordered.sort((left, right) => right.failed - left.failed);
  return ordered.sort((left, right) => {
    const leftAverage = averageStepDuration(left);
    const rightAverage = averageStepDuration(right);
    if (leftAverage === rightAverage) return 0;
    if (leftAverage === undefined) return 1;
    if (rightAverage === undefined) return -1;
    return rightAverage - leftAverage;
  });
}

export async function readRuleStatistics({
  loadedPages,
  loadNextPage,
  signal,
}: {
  loadedPages: readonly HistoryPage[];
  loadNextPage(cursor: string): Promise<HistoryPage>;
  signal: AbortSignal;
}) {
  const rules = new Map<string, Omit<RuleStatistics, "failed">>();

  function summarizeRules() {
    return [...rules.values()].map(rule => ({
      ...rule,
      failed: Object.values(rule.failureCounts).reduce((total, count) => total + count, 0),
    }));
  }

  function countPage(page: HistoryPage) {
    for (const record of page.records) {
      let rule = rules.get(record.ruleId);
      if (!rule) {
        rule = {
          ruleId: record.ruleId,
          total: 0,
          skipped: 0,
          confirmed: 0,
          failureCounts: {},
          measuredSteps: 0,
          durationMs: 0,
        };
        rules.set(record.ruleId, rule);
      }
      rule.total++;
      const { bucket } = classifyExecutionRecord(record);
      if (bucket === "skipped") rule.skipped++;
      if (bucket === "confirmed") rule.confirmed++;
      const category = failureCategory(record);
      if (category) {
        rule.failureCounts[category] = (rule.failureCounts[category] ?? 0) + 1;
      }
      for (const step of record.steps) {
        if (step.durationMs === undefined) continue;
        rule.measuredSteps++;
        rule.durationMs += step.durationMs;
      }
    }
  }

  for (const page of loadedPages) {
    countPage(page);
    if (page.partial) return { rules: summarizeRules(), partial: true };
  }
  let cursor = loadedPages.at(-1)?.nextCursor;
  while (cursor && !signal.aborted) {
    const page = await loadNextPage(cursor);
    countPage(page);
    if (page.partial) return { rules: summarizeRules(), partial: true };
    cursor = page.nextCursor;
  }
  return { rules: summarizeRules(), partial: signal.aborted };
}
