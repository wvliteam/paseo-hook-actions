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
    resumeObservationTimeoutSec: String(values.resumeObservationTimeoutMs / 1000),
    settleWindowMs: String(values.settleWindowMs),
    maxHookTurnsPerHour: String(values.maxHookTurnsPerHour),
  };
}

export function parseResumeObservationMilliseconds(raw: string): number | undefined {
  const value = raw.trim();
  if (!/^\d+(?:\.\d{1,3})?$/.test(value)) return;
  const ms = Math.round(Number(value) * 1000);
  if (Number.isSafeInteger(ms) && ms >= 30_000 && ms <= 3_600_000) return ms;
}

export function advancedDraftEqual(a: AdvancedGuardDraft, b: AdvancedGuardDraft): boolean {
  return a.maxRecoveriesPerHourPerAgent.trim() === b.maxRecoveriesPerHourPerAgent.trim()
    && a.maxConcurrentCompactions.trim() === b.maxConcurrentCompactions.trim()
    && a.resumeObservationTimeoutSec.trim() === b.resumeObservationTimeoutSec.trim()
    && a.settleWindowMs.trim() === b.settleWindowMs.trim()
    && a.maxHookTurnsPerHour.trim() === b.maxHookTurnsPerHour.trim();
}

export type AdvancedGuardDraftState = {
  draft: AdvancedGuardDraft;
  base: AdvancedGuardDraft | null;
  conflicts: (keyof AdvancedGuardDraft)[];
};

export function createAdvancedGuardDraftState(initial: AdvancedGuardDraft): AdvancedGuardDraftState {
  return {
    draft: { ...initial },
    base: null,
    conflicts: [],
  };
}

function exactAdvancedDraftEqual(a: AdvancedGuardDraft, b: AdvancedGuardDraft): boolean {
  return a.maxRecoveriesPerHourPerAgent === b.maxRecoveriesPerHourPerAgent
    && a.maxConcurrentCompactions === b.maxConcurrentCompactions
    && a.resumeObservationTimeoutSec === b.resumeObservationTimeoutSec
    && a.settleWindowMs === b.settleWindowMs
    && a.maxHookTurnsPerHour === b.maxHookTurnsPerHour;
}

export function advancedDraftStateEqual(a: AdvancedGuardDraftState, b: AdvancedGuardDraftState): boolean {
  const baseEqual = a.base === null || b.base === null
    ? a.base === b.base
    : exactAdvancedDraftEqual(a.base, b.base);
  return baseEqual
    && exactAdvancedDraftEqual(a.draft, b.draft)
    && a.conflicts.length === b.conflicts.length
    && a.conflicts.every((field, index) => field === b.conflicts[index]);
}

/**
 * Reconciles an active advanced guard draft state with a newly observed remote revision,
 * preserving active conflict drafts even if the user types through the pre-conflict baseline.
 */
export function syncAdvancedDraftWithRemote(
  state: AdvancedGuardDraftState,
  remote: AdvancedGuardDraft,
): { draft: AdvancedGuardDraft; base: AdvancedGuardDraft; conflicts: (keyof AdvancedGuardDraft)[] } {
  if (state.base === null) {
    return { draft: { ...remote }, base: { ...remote }, conflicts: [] };
  }
  const draft = { ...state.draft };
  const base = { ...state.base };
  const conflicts: (keyof AdvancedGuardDraft)[] = [];
  const activeConflicts = new Set(state.conflicts);
  for (const field of Object.keys(remote) as (keyof AdvancedGuardDraft)[]) {
    const local = state.draft[field].trim();
    const previous = state.base[field].trim();
    const remoteValue = remote[field].trim();
    const wasConflicted = activeConflicts.has(field);
    if (local === remoteValue || (!wasConflicted && local === previous)) {
      draft[field] = remote[field];
      base[field] = remote[field];
    } else if (remoteValue !== previous) {
      // Keep the original baseline so conflicts survive unrelated remote revisions.
      conflicts.push(field);
    }
  }
  return { draft, base, conflicts };
}

/**
 * Updates a single advanced guard field from user input without letting the pre-conflict
 * baseline clobber the user's typing; clears an active conflict when the input matches remote.
 */
export function editAdvancedDraftField(
  state: AdvancedGuardDraftState,
  field: keyof AdvancedGuardDraft,
  value: string,
  remote?: AdvancedGuardDraft,
): AdvancedGuardDraftState {
  const draft = { ...state.draft, [field]: value };
  if (state.base === null) {
    return { draft, base: null, conflicts: state.conflicts };
  }
  if (remote && state.conflicts.includes(field) && value.trim() === remote[field].trim()) {
    return {
      draft,
      base: { ...state.base, [field]: remote[field] },
      conflicts: state.conflicts.filter(item => item !== field),
    };
  }
  return {
    draft,
    base: state.base,
    conflicts: state.conflicts,
  };
}

/**
 * Replaces only conflicting fields with the latest remote values while keeping other local edits.
 */
export function adoptAdvancedConflicts(
  state: AdvancedGuardDraftState,
  remote: AdvancedGuardDraft,
): AdvancedGuardDraftState {
  if (state.base === null) {
    return { draft: { ...remote }, base: { ...remote }, conflicts: [] };
  }
  const draft = { ...state.draft };
  const base = { ...state.base };
  for (const field of state.conflicts) {
    draft[field] = remote[field];
    base[field] = remote[field];
  }
  return { draft, base, conflicts: [] };
}

/**
 * Reports whether the current advanced guard draft differs from the latest remote settings.
 */
export function isAdvancedDraftDirty(
  state: AdvancedGuardDraftState,
  remote: AdvancedGuardDraft,
): boolean {
  return state.base !== null && !advancedDraftEqual(state.draft, remote);
}

export function reconcileAdvancedDraft(
  state: { draft: AdvancedGuardDraft; base: AdvancedGuardDraft | null; remote: AdvancedGuardDraft },
): { draft: AdvancedGuardDraft; base: AdvancedGuardDraft; conflicts: (keyof AdvancedGuardDraft)[] } {
  return syncAdvancedDraftWithRemote(
    { draft: state.draft, base: state.base, conflicts: [] },
    state.remote,
  );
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
