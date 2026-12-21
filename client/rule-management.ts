import { hasIndependentThresholds } from "../shared/event-catalog";
import { serializeDirtySnapshot } from "./config-snapshot";
import type { HookRule, ActionList } from "../shared/hook-actions";
import type { RecoveryRule } from "../shared/rules";
import { canonicalType } from "../shared/action-bindings";
import type { ExportableRulesBundle } from "./rule-import-export";

export type ManagedRule = RecoveryRule | HookRule;
export type Facets = { provider: string; workspace: string; action: string };
export const emptyFacets: Facets = { provider: "", workspace: "", action: "" };
export type BatchOperation = "enable" | "disable" | "delete";

export function ruleFacets(rule: ManagedRule, lists: readonly ActionList[]) {
  const steps = rule.actionListId ? lists.find(list => list.id === rule.actionListId)?.actions ?? [] : rule.actions;
  const predicates = ("event" in rule ? rule.tests : rule.conditions)?.flat() ?? [];
  const values = (key: string) => predicates.flatMap(test => {
    if (test.field !== key || (test.op !== "equal" && test.op !== "in")) return [];
    return [test.value].flat().filter((value): value is string => typeof value === "string");
  });
  const providers = "event" in rule || !rule.conditions ? rule.providers : [];
  return {
    provider: [...providers.filter(value => value !== "*"), ...values("provider")],
    workspace: [...rule.workspaceIds ?? [], ...values("workspace.id")],
    action: steps.map(canonicalType),
  };
}

export function matchesFacets(values: ReturnType<typeof ruleFacets>, filters: Facets) {
  return (!filters.provider || values.provider.includes(filters.provider)) &&
    (!filters.workspace || values.workspace.includes(filters.workspace)) &&
    (!filters.action || values.action.includes(filters.action));
}

export function selectedBundle(bundle: ExportableRulesBundle, ids: ReadonlySet<string>): ExportableRulesBundle {
  const rules = bundle.rules.filter(rule => ids.has(rule.id));
  const hookRules = bundle.hookRules.filter(rule => ids.has(rule.id));
  const needed = new Set([...rules, ...hookRules].map(rule => rule.actionListId));
  return { rules, hookRules, actionLists: bundle.actionLists.filter(list => needed.has(list.id)) };
}

export function batchRules<T extends ManagedRule>(rules: T[], ids: ReadonlySet<string>, op: BatchOperation): T[] {
  if (op === "delete") return rules.filter(rule => !ids.has(rule.id));
  return rules.map(rule => ids.has(rule.id) && rule.enabled !== (op === "enable")
    ? { ...rule, enabled: op === "enable" } : rule);
}

// Restore in ascending index order so each insertion sees all earlier removed rows.
export function deletedEntries<T extends ManagedRule>(rules: T[], ids: ReadonlySet<string>) {
  return rules.flatMap((rule, index) => ids.has(rule.id) ? [{ rule, index }] : []).reverse();
}

type RuleGroup = keyof ExportableRulesBundle;
type Entry = { id: string; event?: unknown };
export type ChangeKind = "added" | "removed" | "changed" | "moved" | "changedAndMoved"
  | "listMoved" | "changedAndListMoved";

export function sharesPriority(group: RuleGroup, left: Entry, right: Entry) {
  if (group === "rules") return true;
  if (group === "actionLists") return false;
  // An opaque rule without a readable event may still compete with either neighbor.
  if (typeof left.event !== "string" || typeof right.event !== "string") return true;
  if (hasIndependentThresholds(left.event)) return false;
  return left.event === right.event;
}

export function collectionChanges(group: RuleGroup, before: readonly Entry[], after: readonly Entry[]) {
  const changes: { group: RuleGroup; id: string; kind: ChangeKind }[] = [];
  const originals = new Map(before.map((entry, index) => [entry.id, { entry, index }]));
  const survivingIds = new Set(after.map(entry => entry.id));

  // Compare surviving pairs. A new or deleted neighbor only shifts the index.
  for (const [position, entry] of after.entries()) {
    const { id } = entry;
    const original = originals.get(id);
    if (!original) {
      changes.push({ group, id, kind: "added" });
      continue;
    }
    const changed = serializeDirtySnapshot(original.entry) !== serializeDirtySnapshot(entry);
    let moved = false;
    let priorityChanged = false;
    for (const [neighborPosition, neighbor] of after.entries()) {
      const previous = originals.get(neighbor.id);
      if (!previous || neighbor.id === id) continue;
      const wasLater = previous.index > original.index;
      const nowLater = neighborPosition > position;
      if (wasLater === nowLater) continue;
      moved = true;
      if (sharesPriority(group, entry, neighbor) && sharesPriority(group, original.entry, previous.entry)) {
        priorityChanged = true;
        break;
      }
    }
    if (priorityChanged) {
      changes.push({ group, id, kind: changed ? "changedAndMoved" : "moved" });
    } else if (moved) {
      changes.push({ group, id, kind: changed ? "changedAndListMoved" : "listMoved" });
    } else if (changed) {
      changes.push({ group, id, kind: "changed" });
    }
  }
  for (const id of originals.keys()) {
    if (!survivingIds.has(id)) changes.push({ group, id, kind: "removed" });
  }
  return changes;
}

export function draftChanges(before: ExportableRulesBundle, after: ExportableRulesBundle) {
  const groups = ["rules", "hookRules", "actionLists"] as const;
  return groups.flatMap(group => collectionChanges(group, before[group], after[group]));
}
