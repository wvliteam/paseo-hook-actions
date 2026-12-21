import { cloneJsonConfig } from "../shared/clone-json-config";
import { eventNames } from "../shared/event-catalog";
import type { HookAction, HookRule } from "../shared/hook-actions";
import { uniqueRuleId, type RulePreset } from "../shared/rule-presets";
import { MAX_RECOVERY_RULES, type RecoveryRule } from "../shared/rules";

export const MAX_HOOK_RULES = 20;

export type DeletedHookRuleEntry = { rule: HookRule; index: number };
export type DeletedRecoveryRuleEntry = { rule: RecoveryRule; index: number };

export function parseProviderScope(value: string): string[] {
  return value.split(",").map(provider => provider.trim()).filter(Boolean);
}

export function collectRuleIds(
  recoveryRules: readonly { id: string }[],
  hookRules: readonly { id: string }[],
  reservedRuleIds: readonly string[] = [],
) {
  return [...recoveryRules.map(r => r.id), ...hookRules.map(r => r.id), ...reservedRuleIds];
}

export function recoveryRuleUndoHint(
  lastDeleted: DeletedRecoveryRuleEntry | undefined,
  recoveryRules: readonly RecoveryRule[],
  hookRules: readonly { id: string }[],
  reservedRuleIds: readonly string[] = [],
): string {
  if (!lastDeleted) return "";
  if (recoveryRules.length >= MAX_RECOVERY_RULES) {
    return `列表已满（${MAX_RECOVERY_RULES} 条），腾出位置后可撤销。`;
  }
  if (collectRuleIds(recoveryRules, hookRules, reservedRuleIds).includes(lastDeleted.rule.id)) {
    return "规则标识已被使用，修改同名规则的标识后可撤销。";
  }
  return "";
}

export function undoDeletedRecoveryRule(
  deletedRules: readonly DeletedRecoveryRuleEntry[],
  recoveryRules: readonly RecoveryRule[],
  hookRules: readonly { id: string }[],
  reservedRuleIds: readonly string[] = [],
): { rules: RecoveryRule[]; deletedRules: DeletedRecoveryRuleEntry[] } | null {
  const lastDeleted = deletedRules.at(-1);
  if (!lastDeleted || recoveryRuleUndoHint(lastDeleted, recoveryRules, hookRules, reservedRuleIds)) return null;
  const next = [...recoveryRules];
  const insertAt = Math.max(0, Math.min(lastDeleted.index, next.length));
  next.splice(insertAt, 0, lastDeleted.rule);
  return { rules: next, deletedRules: deletedRules.slice(0, -1) };
}

export type RuleIdCollisionOptions = {
  rules?: readonly { id: string }[];
  hookRules?: readonly { id: string }[];
  reservedRuleIds?: readonly string[];
  excludeRuleIndex?: number;
  excludeHookIndex?: number;
};

/** Returns a localized collision error when a non-empty rule ID conflicts with reserved, failure, or event rules. */
export function ruleIdCollisionError(id: string, options: RuleIdCollisionOptions): string | undefined {
  if (!id) return undefined;
  if (options.reservedRuleIds?.includes(id)) {
    return "该规则标识已被高版本保留规则占用，请换用其他标识。";
  }
  const collidesWithRule = options.rules?.some((rule, index) => index !== options.excludeRuleIndex && rule.id === id);
  const collidesWithHook = options.hookRules?.some((rule, index) => index !== options.excludeHookIndex && rule.id === id);
  if (collidesWithRule || collidesWithHook) {
    return "规则标识必须唯一";
  }
  return undefined;
}

export function buildRulePresetDraft(
  preset: RulePreset,
  recoveryRules: readonly { id: string }[],
  hookRules: readonly { id: string }[],
  reservedRuleIds: readonly string[] = [],
) {
  return preset.build(collectRuleIds(recoveryRules, hookRules, reservedRuleIds));
}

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
  if (hookRules.length >= MAX_HOOK_RULES) return null;
  const source = hookRules[index];
  if (!source) return null;
  const existingIds = collectRuleIds(recoveryRules, hookRules, reservedRuleIds);
  const copy: HookRule = {
    ...cloneJsonConfig(source),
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

export function deleteHookRuleEntry(
  hookRules: readonly HookRule[],
  index: number,
  editing: number | null,
): {
  hookRules: HookRule[];
  deleted: DeletedHookRuleEntry;
  nextEditing: number | null;
} | null {
  const target = hookRules[index];
  if (!target) return null;
  const nextHookRules = hookRules.filter((_, n) => n !== index);
  const nextEditing = editing === null
    ? null
    : editing === index
      ? null
      : editing > index
        ? editing - 1
        : editing;
  return {
    hookRules: nextHookRules,
    deleted: { rule: target, index },
    nextEditing,
  };
}

export function hookRuleUndoHint(
  lastDeleted: DeletedHookRuleEntry | undefined,
  hookRules: readonly HookRule[],
  recoveryRules: readonly { id: string }[],
  reservedRuleIds: readonly string[] = [],
): string {
  if (!lastDeleted) return "";
  if (hookRules.length >= MAX_HOOK_RULES) {
    return `列表已满（${MAX_HOOK_RULES} 条），腾出位置后可撤销。`;
  }
  if (collectRuleIds(recoveryRules, hookRules, reservedRuleIds).includes(lastDeleted.rule.id)) {
    return "规则标识已被使用，修改同名规则的标识后可撤销。";
  }
  return "";
}

export function undoDeletedHookRule(
  deletedRules: readonly DeletedHookRuleEntry[],
  hookRules: readonly HookRule[],
  recoveryRules: readonly { id: string }[],
  editing: number | null,
  reservedRuleIds: readonly string[] = [],
): {
  hookRules: HookRule[];
  deletedRules: DeletedHookRuleEntry[];
  nextEditing: number | null;
} | null {
  const lastDeleted = deletedRules.at(-1);
  if (!lastDeleted) return null;
  if (hookRuleUndoHint(lastDeleted, hookRules, recoveryRules, reservedRuleIds)) return null;
  const insertAt = Math.max(0, Math.min(lastDeleted.index, hookRules.length));
  const nextHookRules = [...hookRules];
  nextHookRules.splice(insertAt, 0, lastDeleted.rule);
  const nextEditing = editing !== null && editing >= insertAt ? editing + 1 : editing;
  return {
    hookRules: nextHookRules,
    deletedRules: deletedRules.slice(0, -1),
    nextEditing,
  };
}

export function detachShortcutStep(action: HookAction, stepId: string): HookAction {
  const { shortcutId: _detached, ...inline } = cloneJsonConfig(action);
  return { ...inline, stepId };
}
