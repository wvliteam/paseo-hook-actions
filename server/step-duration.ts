import type { Execution } from "../shared/hook-actions";

type Step = Execution["steps"][number];

export function startStepTimer(step: Step | undefined) {
  const startedAt = performance.now();
  return (finishedAt = performance.now()) => {
    if (step && step.durationMs === undefined && finishedAt >= startedAt) {
      step.durationMs = Math.round(finishedAt - startedAt);
    }
  };
}

// A pending prompt can be reconciled across processes, so both timestamps use the wall clock.
export function recordPromptDuration(row: Execution, step: Step, finishedAt = Date.now()) {
  const submittedAt = row.prompt?.submittedAt;
  if (submittedAt !== undefined && finishedAt >= submittedAt) step.durationMs = finishedAt - submittedAt;
}
