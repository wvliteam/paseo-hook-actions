import { ruleRegexIssue } from "../shared/conditions";
import { RULE_IMPORT_TOO_DEEP, RULE_IMPORT_TOO_LARGE, ruleImportDepthFits, ruleImportFits } from "./rule-import-budget";
import { draftChanges } from "./rule-management";
import { uniqueRuleId } from "../shared/rule-presets";
import { z } from "zod";
import { shortcutIdFor, type ActionTemplate } from "../shared/action-templates";
import type { RecoverySettings } from "../shared/contracts";
import { actionListSchema, hookRuleSchema, type ActionList, type HookRule, type Target } from "../shared/hook-actions";
import { MAX_RECOVERY_RULES, recoveryRuleSchema, type RecoveryRule } from "../shared/rules";
import { MAX_HOOK_RULES } from "./hook-editor-state";
import { validateRuleSettings } from "./shortcut-settings";

const MAX_ACTION_LISTS = 40;

const importBundleSchema = z.strictObject({
  format: z.literal("paseo-hook-actions-rules").optional(),
  version: z.literal(1).optional(),
  rules: z.array(recoveryRuleSchema).default([]),
  hookRules: z.array(hookRuleSchema).default([]),
  actionLists: z.array(actionListSchema).default([]),
});

export type ImportMode = "merge" | "replace";

export type ExportableRulesBundle = {
  rules: RecoveryRule[];
  hookRules: HookRule[];
  actionLists: ActionList[];
};

export function importChanges(before: ExportableRulesBundle, after: ExportableRulesBundle) {
  const changes = draftChanges(before, after);
  const added = changes.filter(c => c.kind === "added").length;
  const removed = changes.filter(c => c.kind === "removed").length;
  return { added, changed: changes.length - added - removed, removed };
}

export function missingDependencies(bundle: ExportableRulesBundle, templates: ActionTemplate[], targets: Target[], existing: readonly ActionList[] = []) {
  const incomingListIds = new Set(bundle.actionLists.map(list => list.id));
  const existingLists = new Map(existing.map(list => [list.id, list]));
  const shortcuts = new Map(templates.map(item => [shortcutIdFor(item), item.action]));
  const missing = new Set<string>();
  for (const row of [...bundle.rules, ...bundle.hookRules, ...bundle.actionLists]) {
    let actions = row.actions;
    if ("actionListId" in row && row.actionListId) {
      if (incomingListIds.has(row.actionListId)) continue;
      const list = existingLists.get(row.actionListId);
      if (!list) {
        missing.add("actionList/" + row.actionListId);
        continue;
      }
      actions = list.actions;
    }
    for (const step of actions) {
      const action = step.shortcutId ? shortcuts.get(step.shortcutId) : step;
      if (!action) { missing.add("shortcut/" + step.shortcutId); continue; }
      if (action.type === "notify" || action.type === "mcp") {
        const kind = action.type === "notify" ? "webhook" : "mcp";
        if (!targets.some(target => target.id === action.target && target.kind === kind)) missing.add(kind + "/" + action.target);
      }
    }
  }
  return [...missing];
}

// Reserve every original ID first. A generated suffix cannot take the place of another incoming item.
function renameConflicts(bundle: ExportableRulesBundle, taken: string[], listIds: string[]) {
  const rules = [...bundle.rules, ...bundle.hookRules];
  const used = new Set([...taken, ...rules.map(rule => rule.id)]);
  const lists = new Set([...listIds, ...bundle.actionLists.map(list => list.id), ...rules.map(rule => rule.actionListId ?? "")]);
  const aliases = new Map<string, string>();
  const renamed: string[] = [];
  for (const list of bundle.actionLists) {
    if (!listIds.includes(list.id)) continue;
    const id = uniqueRuleId(list.id, lists);
    lists.add(id);
    aliases.set(list.id, id);
    renamed.push(list.id + " → " + id);
    list.id = id;
  }
  for (const rule of rules) {
    if (rule.actionListId) rule.actionListId = aliases.get(rule.actionListId) ?? rule.actionListId;
    if (!taken.includes(rule.id)) continue;
    const id = uniqueRuleId(rule.id, used);
    used.add(id);
    renamed.push(rule.id + " → " + id);
    rule.id = id;
    rule.enabled = false;
  }
  return renamed;
}

export function exportRulesConfigJson(bundle: ExportableRulesBundle): string {
  return JSON.stringify(
    {
      format: "paseo-hook-actions-rules",
      version: 1,
      rules: bundle.rules,
      hookRules: bundle.hookRules,
      actionLists: bundle.actionLists,
    },
    null,
    2,
  );
}

export type ParseImportResult =
  | {
      ok: true;
      rules: RecoveryRule[];
      hookRules: HookRule[];
      actionLists: ActionList[];
      renamed: string[];
      importedCounts: { rules: number; hookRules: number; actionLists: number };
    }
  | { ok: false; error: string; missing?: string[] };

export function parseImportedRulesConfig(
  rawText: string,
  options: {
    currentRules: readonly RecoveryRule[];
    currentHookRules: readonly HookRule[];
    currentActionLists: readonly ActionList[];
    reservedRuleIds?: readonly string[];
    reservedActionListIds?: readonly string[];
    mode: ImportMode;
    autoRename?: boolean;
    validation?: {
      baseSettings: RecoverySettings;
      savedSettings: RecoverySettings;
      templates: ActionTemplate[];
      targets: Target[];
      protectedActionListIds?: readonly string[];
    };
  },
): ParseImportResult {
  if (!ruleImportFits(rawText)) return { ok: false, error: RULE_IMPORT_TOO_LARGE };
  const trimmed = rawText.trim();
  if (!trimmed) return { ok: false, error: "请先粘贴要导入的 JSON 内容。" };

  if (!ruleImportDepthFits(trimmed)) return { ok: false, error: RULE_IMPORT_TOO_DEEP };
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "JSON 格式有误，请检查括号与引号。" };
  }

  if (!rawJson || typeof rawJson !== "object" || Array.isArray(rawJson)) {
    return { ok: false, error: "导入内容必须是 JSON 对象。" };
  }

  // Unversioned fragments can only be merged. Never infer deletions from omitted arrays.
  const versioned = "version" in rawJson || "format" in rawJson;
  if ((versioned || options.mode === "replace") &&
      (!("version" in rawJson) || rawJson.version !== 1 || !("format" in rawJson) || rawJson.format !== "paseo-hook-actions-rules")) {
    return { ok: false, error: "请使用版本为 1 的 Paseo 规则导出文件。" };
  }
  if (options.mode === "replace" && !["rules", "hookRules", "actionLists"].every(key => Object.hasOwn(rawJson, key))) {
    return { ok: false, error: "替换需要完整的 rules、hookRules 和 actionLists 数组。仅导入部分内容请使用合并模式。" };
  }
  // Refuse oversized collections before recursively validating every member.
  const raw = rawJson as Record<string, unknown>;
  const previous = options.mode === "merge"
    ? [options.currentRules.length, options.currentHookRules.length, options.currentActionLists.length]
    : [0, 0, 0];
  const checks = [
    ["rules", MAX_RECOVERY_RULES, "恢复规则数量已达上限"],
    ["hookRules", MAX_HOOK_RULES, `事件规则数量超过上限（${MAX_HOOK_RULES} 条）。`],
    ["actionLists", MAX_ACTION_LISTS, `共享动作链数量已达上限（${MAX_ACTION_LISTS} 条）。`],
  ] as const;
  for (const [index, [key, limit, error]] of checks.entries()) {
    const collection = raw[key];
    if (Array.isArray(collection) && collection.length + previous[index] > limit) return { ok: false, error };
  }
  const parsed = importBundleSchema.safeParse(rawJson);
  if (!parsed.success) {
    const details = parsed.error.issues.map(issue => `${issue.path.join(".") || "json"}: ${issue.message}`).join("\n");
    return { ok: false, error: details };
  }

  const incoming = parsed.data;
  // Persisted catalogs may retain old unsupported patterns. An import is
  // authoring a new configuration, so it must use only the safe subset.
  for (const [id, groups] of [
    ...incoming.rules.map(rule => [rule.id, rule.conditions] as const),
    ...incoming.hookRules.map(rule => [rule.id, rule.tests] as const),
  ]) {
    const issue = ruleRegexIssue(groups);
    if (issue) return { ok: false, error: id + " · " + issue };
  }
  if (options.mode === "merge" && !incoming.rules.length && !incoming.hookRules.length && !incoming.actionLists.length) {
    return { ok: false, error: "导入内容中未包含任何规则或共享动作链。" };
  }

  const nextRules = options.mode === "replace" ? [...incoming.rules] : [...options.currentRules, ...incoming.rules];
  const nextHookRules = options.mode === "replace" ? [...incoming.hookRules] : [...options.currentHookRules, ...incoming.hookRules];
  const nextActionLists = options.mode === "replace" ? [...incoming.actionLists] : [...options.currentActionLists, ...incoming.actionLists];

  if (nextRules.length > MAX_RECOVERY_RULES) {
    return { ok: false, error: "恢复规则数量已达上限" };
  }
  if (nextHookRules.length > MAX_HOOK_RULES) {
    return { ok: false, error: `事件规则数量超过上限（${MAX_HOOK_RULES} 条）。` };
  }
  if (nextActionLists.length > MAX_ACTION_LISTS) {
    return { ok: false, error: `共享动作链数量已达上限（${MAX_ACTION_LISTS} 条）。` };
  }

  let renamed: string[] = [];
  if (options.mode === "merge" && options.autoRename) {
    const ids = [...incoming.rules, ...incoming.hookRules].map(rule => rule.id);
    if (ids.length !== new Set(ids).size || incoming.actionLists.length !== new Set(incoming.actionLists.map(list => list.id)).size) {
      return { ok: false, error: "导入包内标识重复，请先修正后重试。" };
    }
    renamed = renameConflicts(incoming,
      [...options.currentRules, ...options.currentHookRules].map(rule => rule.id).concat(options.reservedRuleIds ?? []),
      options.currentActionLists.map(list => list.id).concat(options.reservedActionListIds ?? [], options.validation?.protectedActionListIds ?? []));
  }

  const reservedRules = new Set(options.reservedRuleIds ?? []);
  const seenRuleIds = new Set<string>();
  for (const rule of [...nextRules, ...nextHookRules]) {
    if (reservedRules.has(rule.id)) {
      return { ok: false, error: `规则标识「${rule.id}」已被高版本保留规则占用。` };
    }
    if (seenRuleIds.has(rule.id)) {
      return { ok: false, error: `存在重复的规则标识「${rule.id}」。` };
    }
    seenRuleIds.add(rule.id);
  }

  const reservedLists = new Set(options.reservedActionListIds ?? []);
  const seenListIds = new Set<string>();
  for (const list of nextActionLists) {
    if (reservedLists.has(list.id)) {
      return { ok: false, error: `动作链标识「${list.id}」已被高版本保留配置占用。` };
    }
    if (seenListIds.has(list.id)) {
      return { ok: false, error: `存在重复的动作链标识「${list.id}」。` };
    }
    seenListIds.add(list.id);
  }

  if (options.validation) {
    const { baseSettings, savedSettings, templates, targets } = options.validation;
    const missing = missingDependencies(incoming, templates, targets, options.mode === "merge" ? options.currentActionLists : []);
    if (missing.length) return { ok: false, error: "请先补齐以下依赖。", missing };
    const checked = validateRuleSettings(
      { ...baseSettings, targets, rules: nextRules, hookRules: nextHookRules, actionLists: nextActionLists },
      templates,
      savedSettings,
      options.reservedRuleIds ?? [],
      options.validation.protectedActionListIds,
    );
    if (!checked.values) {
      return { ok: false, error: checked.error };
    }
    return {
      ok: true, renamed,
      rules: checked.values.rules,
      hookRules: checked.values.hookRules,
      actionLists: checked.values.actionLists,
      importedCounts: {
        rules: incoming.rules.length,
        hookRules: incoming.hookRules.length,
        actionLists: incoming.actionLists.length,
      },
    };
  }

  return {
    ok: true, renamed,
    rules: nextRules,
    hookRules: nextHookRules,
    actionLists: nextActionLists,
    importedCounts: {
      rules: incoming.rules.length,
      hookRules: incoming.hookRules.length,
      actionLists: incoming.actionLists.length,
    },
  };
}
