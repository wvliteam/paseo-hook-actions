import type { RecoverySettings } from "../shared/contracts";

export type AdvancedGuardDraft = {
  maxRecoveriesPerHourPerAgent: string;
  maxConcurrentCompactions: string;
  resumeObservationTimeoutSec: string;
  settleWindowMs: string;
  maxHookTurnsPerHour: string;
};

export function advancedDraftFromSettings(values: RecoverySettings): AdvancedGuardDraft {
  return {
    maxRecoveriesPerHourPerAgent: String(values.maxRecoveriesPerHourPerAgent),
    maxConcurrentCompactions: String(values.maxConcurrentCompactions),
    resumeObservationTimeoutSec: String(Math.round(values.resumeObservationTimeoutMs / 1000)),
    settleWindowMs: String(values.settleWindowMs),
    maxHookTurnsPerHour: String(values.maxHookTurnsPerHour),
  };
}

export function advancedDraftEqual(a: AdvancedGuardDraft, b: AdvancedGuardDraft): boolean {
  return a.maxRecoveriesPerHourPerAgent.trim() === b.maxRecoveriesPerHourPerAgent.trim()
    && a.maxConcurrentCompactions.trim() === b.maxConcurrentCompactions.trim()
    && a.resumeObservationTimeoutSec.trim() === b.resumeObservationTimeoutSec.trim()
    && a.settleWindowMs.trim() === b.settleWindowMs.trim()
    && a.maxHookTurnsPerHour.trim() === b.maxHookTurnsPerHour.trim();
}

export function reconcileAdvancedDraft(
  state: { draft: AdvancedGuardDraft; base: AdvancedGuardDraft | null; remote: AdvancedGuardDraft },
): { draft: AdvancedGuardDraft; base: AdvancedGuardDraft; conflicts: (keyof AdvancedGuardDraft)[] } {
  if (state.base === null) {
    return { draft: { ...state.remote }, base: { ...state.remote }, conflicts: [] };
  }
  const draft = { ...state.draft };
  const base = { ...state.base };
  const conflicts: (keyof AdvancedGuardDraft)[] = [];
  for (const field of Object.keys(state.remote) as (keyof AdvancedGuardDraft)[]) {
    const local = state.draft[field].trim();
    const previous = state.base[field].trim();
    const remote = state.remote[field].trim();
    if (local === previous || local === remote) {
      draft[field] = state.remote[field];
      base[field] = state.remote[field];
    } else if (remote !== previous) {
      // Keep the original baseline so conflicts survive unrelated remote revisions.
      conflicts.push(field);
    }
  }
  return { draft, base, conflicts };
}

export function reconcileStandaloneDraft<T>(
  state: { draft: T; base: T | null; remote: T; equals: (a: T, b: T) => boolean },
): { draft: T; base: T; conflict: boolean } {
  if (state.base === null) {
    return { draft: state.remote, base: state.remote, conflict: false };
  }
  const dirty = !state.equals(state.draft, state.base);
  if (!dirty) {
    return { draft: state.remote, base: state.remote, conflict: false };
  }
  if (state.equals(state.remote, state.base)) {
    return { draft: state.draft, base: state.base, conflict: false };
  }
  return { draft: state.draft, base: state.base, conflict: true };
}
