import { eventNames } from "../shared/event-catalog";
import type { HookAction, HookRule } from "../shared/hook-actions";
import { uniqueRuleId } from "../shared/rule-presets";

export function filterHookRulesForEditor(
  rules: readonly HookRule[],
  options: { searchQuery: string; statusFilter: string; eventFilter: string; editing: number | null },
) {
  const activeEventFilter = options.eventFilter === "all" || rules.some(r => r.event === options.eventFilter) ? options.eventFilter : "all";
  const q = options.searchQuery.trim().toLocaleLowerCase();
  return rules.map((rule, index) => ({ rule, index })).filter(({ rule, index }) => {
    if (index === options.editing) return true;
    if (options.statusFilter === "enabled" && !rule.enabled) return false;
    if (options.statusFilter === "disabled" && rule.enabled) return false;
    if (activeEventFilter !== "all" && rule.event !== activeEventFilter) return false;
    if (!q) return true;
    return (rule.id + " " + eventNames[rule.event] + " " + rule.event).toLocaleLowerCase().includes(q);
  });
}

export function duplicateHookRuleEntry(
  hookRules: readonly HookRule[],
  recoveryRules: readonly { id: string }[],
  index: number,
  statusFilter: string,
  reservedRuleIds: readonly string[] = [],
) {
  if (hookRules.length >= 20) return null;
  const source = hookRules[index];
  if (!source) return null;
  const existingIds = [...recoveryRules.map(r => r.id), ...hookRules.map(r => r.id), ...reservedRuleIds];
  const copy: HookRule = {
    ...structuredClone(source),
    id: uniqueRuleId(`${source.id}-copy`, existingIds),
    enabled: false,
  };
  const next = [...hookRules];
  next.splice(index + 1, 0, copy);
  return {
    hookRules: next,
    nextEditing: index + 1,
    nextStatusFilter: statusFilter === "enabled" ? "all" : statusFilter,
  };
}

export function detachShortcutStep(action: HookAction, stepId: string): HookAction {
  const { shortcutId: _detached, ...inline } = structuredClone(action);
  return { ...inline, stepId };
}
