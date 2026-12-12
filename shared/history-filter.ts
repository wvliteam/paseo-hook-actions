import { z } from "zod";
import { classifyExecutionRecord, executionBuckets } from "./execution-classification";
import type { Execution } from "./hook-actions";

export const historyFacetsSchema = z.object({
  ruleId: z.string(),
  event: z.string(),
  state: z.enum(executionBuckets),
});

export const historyFilterSchema = historyFacetsSchema.extend({
  state: z.enum(["all", ...executionBuckets]),
  from: z.number().finite(),
  to: z.number().finite(),
}).partial();
export type HistoryFilter = z.infer<typeof historyFilterSchema>;
export type HistoryFacets = z.infer<typeof historyFacetsSchema>;

export function historyFacets(row: Execution): HistoryFacets {
  return { ruleId: row.ruleId, event: row.event, state: classifyExecutionRecord(row).bucket };
}

export function matchesHistoryTime(startedAt: number, filter: HistoryFilter): boolean {
  return (filter.from === undefined || startedAt >= filter.from)
    && (filter.to === undefined || startedAt <= filter.to);
}

export function matchesHistoryFacets(facets: HistoryFacets, filter: HistoryFilter): boolean {
  return (filter.ruleId === undefined || facets.ruleId === filter.ruleId)
    && (filter.event === undefined || facets.event === filter.event)
    && (filter.state === undefined || filter.state === "all" || facets.state === filter.state);
}

export function matchesHistoryFilter(row: Execution, filter?: HistoryFilter): boolean {
  return !filter || matchesHistoryTime(row.startedAt, filter) && matchesHistoryFacets(historyFacets(row), filter);
}
