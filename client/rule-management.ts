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

export function draftChanges(before: ExportableRulesBundle, after: ExportableRulesBundle) {
  const changes: { id: string; group: keyof ExportableRulesBundle; kind: "added" | "removed" | "changed" | "moved" | "changedAndMoved" }[] = [];
  for (const group of ["rules", "hookRules", "actionLists"] as const) {
    const previous = new Map(before[group].map((entry, index) => [entry.id, { entry, index }] as const));
    after[group].forEach((entry, index) => {
      const old = previous.get(entry.id);
      if (!old) changes.push({ group, id: entry.id, kind: "added" });
      else if (JSON.stringify(old.entry) !== JSON.stringify(entry)) changes.push({ group, id: entry.id, kind: old.index !== index ? "changedAndMoved" : "changed" });
      else if (old.index !== index) changes.push({ group, id: entry.id, kind: "moved" });
      previous.delete(entry.id);
    });
    for (const id of previous.keys()) changes.push({ group, id, kind: "removed" });
  }
  return changes;
}
