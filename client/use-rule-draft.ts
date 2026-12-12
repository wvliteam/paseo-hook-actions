import { useState } from "react";
import type { RecoverySettings } from "../shared/contracts";
import type { DeletedHookRuleEntry, DeletedRecoveryRuleEntry } from "./hook-editor-state";

export type EventSettings = Pick<RecoverySettings, "hookRules" | "actionLists" | "targets">;
type Snapshot = {
  rules: RecoverySettings["rules"];
  extras: EventSettings;
  deletedRules: DeletedRecoveryRuleEntry[];
  deletedHookRules: DeletedHookRuleEntry[];
};
type Step = { snapshot: Snapshot; imported: boolean };
type Timeline = { past: Step[]; current: Snapshot; future: Step[] };
const limit = 30;

function snapshot({ rules, hookRules, actionLists, targets }: Pick<RecoverySettings, "rules" | keyof EventSettings>): Snapshot {
  return { rules, extras: { hookRules, actionLists, targets }, deletedRules: [], deletedHookRules: [] };
}

// Only the local collections travel through history. Revision checks always use the live edit session.
export function useRuleDraft() {
  const [state, setState] = useState<Timeline>(() => ({
    current: snapshot({ rules: [], hookRules: [], actionLists: [], targets: [] }), past: [], future: [],
  }));
  const resetDraft = (values: RecoverySettings) => setState({ current: snapshot(values), past: [], future: [] });
  const clearHistory = () => setState(previous => ({
    current: { ...previous.current, deletedRules: [], deletedHookRules: [] }, past: [], future: [],
  }));
  const applyDraft = (patch: Partial<Snapshot>, imported = false, newBase?: RecoverySettings) => {
    setState(previous => {
      const current = newBase ? snapshot(newBase) : previous.current;
      // A no-op save or replacement must not discard redo or pending single-item restores.
      const unchanged = <T,>(next: T | undefined, before: T) =>
        next === undefined || next === before || JSON.stringify(next) === JSON.stringify(before);
      if (!newBase && unchanged(patch.rules, current.rules) && unchanged(patch.extras, current.extras)) return previous;
      const past = newBase ? [] : previous.past.slice(1 - limit);
      return { current: { ...current, ...patch }, past: [...past, { snapshot: current, imported }], future: [] };
    });
  };
  const travel = (from: "past" | "future") => setState(previous => {
    const step = previous[from].at(-1);
    if (!step) return previous;
    const to = from === "past" ? "future" : "past";
    return { ...previous, current: step.snapshot, [from]: previous[from].slice(0, -1),
      [to]: [...previous[to], { snapshot: previous.current, imported: step.imported }] };
  });
  const dismiss = (key: "deletedRules" | "deletedHookRules") => setState(previous => ({
    ...previous, current: { ...previous.current, [key]: previous.current[key].slice(0, -1) },
  }));
  return { ...state.current, resetDraft, clearHistory, applyDraft, undo: () => travel("past"), redo: () => travel("future"), dismiss,
    canUndo: !!state.past.length, canRedo: !!state.future.length, lastImport: state.past.at(-1)?.imported };
}
