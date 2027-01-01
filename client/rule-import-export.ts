import { ruleRegexIssue } from "../shared/conditions";
import { RULE_IMPORT_TOO_DEEP, RULE_IMPORT_TOO_LARGE, ruleImportDepthFits, ruleImportFits } from "./rule-import-budget";
import { draftChanges } from "./rule-management";
import { uniqueRuleId } from "../shared/rule-presets";
import { z } from "zod";
import { canonicalType } from "../shared/action-bindings";
import { shortcutIdFor, type ActionTemplate } from "../shared/action-templates";
import type { RecoverySettings } from "../shared/contracts";
import { uiText } from "../shared/i18n";
import { actionListSchema, actionTargetKind, denyReasonIssue, hookRuleSchema, type ActionList, type HookAction, type HookRule, type Target } from "../shared/hook-actions";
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

export type ImportDependency = {
  source: string;
  originalId: string;
  selectedId: string;
  candidates: string[];
};

type DependencyCatalog = {
  templates: ActionTemplate[];
  targets: Target[];
  existingLists?: readonly ActionList[];
};

// Only a freshly parsed import receives mappings. References inside local
// chains and saved actions are checked against their own local definitions.
function resolveBundleDependencies(
  bundle: ExportableRulesBundle,
  { templates, targets, existingLists = [] }: DependencyCatalog,
  mappings?: ReadonlyMap<string, string>,
) {
  const included = new Set(bundle.actionLists.map(list => list.id));
  const shortcuts = new Map(templates.map(entry => [shortcutIdFor(entry), entry.action]));
  const dependencies = new Map<string, ImportDependency>();
  const localReferences = new Set<string>();
  const missing = new Set<string>();
  const targetIds = {
    webhook: targets.filter(target => target.kind === "webhook").map(target => target.id),
    mcp: targets.filter(target => target.kind === "mcp").map(target => target.id),
  };

  function resolveReference(kind: Target["kind"] | "shortcut" | "actionList", id: string, candidates: string[]) {
    const source = kind + "/" + id;
    const selectedId = mappings?.get(source) ?? id;
    dependencies.set(source, { source, originalId: id, selectedId, candidates });
    if (!candidates.includes(selectedId)) missing.add(kind + "/" + selectedId);
    return selectedId;
  }

  function checkLocalTarget(action: HookAction) {
    if (!("target" in action)) return;
    const kind = actionTargetKind(action);
    const reference = kind + "/" + action.target;
    localReferences.add(reference);
    if (!targetIds[kind].includes(action.target)) missing.add(reference);
  }

  function checkLocalStep(step: HookAction) {
    if (!step.shortcutId) return checkLocalTarget(step);
    const reference = "shortcut/" + step.shortcutId;
    localReferences.add(reference);
    const definition = shortcuts.get(step.shortcutId);
    if (definition) checkLocalTarget(definition);
    else missing.add(reference);
  }

  for (const row of [...bundle.rules, ...bundle.hookRules, ...bundle.actionLists]) {
    if ("actionListId" in row && row.actionListId) {
      if (included.has(row.actionListId)) continue;
      const id = resolveReference("actionList", row.actionListId, existingLists.map(list => list.id));
      if (mappings) row.actionListId = id;
      existingLists.find(list => list.id === id)?.actions.forEach(checkLocalStep);
      continue;
    }
    for (const step of row.actions) {
      if (step.shortcutId) {
        const candidates = templates.filter(entry => canonicalType(entry.action) === canonicalType(step)).map(shortcutIdFor);
        const id = resolveReference("shortcut", step.shortcutId, candidates);
        if (mappings) step.shortcutId = id;
        const definition = shortcuts.get(id);
        if (definition) checkLocalTarget(definition);
      } else if ("target" in step) {
        const kind = actionTargetKind(step);
        const id = resolveReference(kind, step.target, targetIds[kind]);
        if (mappings) step.target = id;
      }
    }
  }
  return {
    dependencies: [...dependencies.values()],
    localReferences: [...localReferences],
    missing: [...missing],
  };
}

export function exportDependencyIds(bundle: ExportableRulesBundle, templates: ActionTemplate[]) {
  const { dependencies, localReferences } = resolveBundleDependencies(bundle, { templates, targets: [] });
  const ids = new Set(dependencies.map(item => item.source));
  for (const reference of localReferences) ids.add(reference);
  return [...ids];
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

export type ParseImportResult = {
  dependencies?: ImportDependency[];
  localReferences?: string[];
} & (
  | {
      ok: true;
      rules: RecoveryRule[];
      hookRules: HookRule[];
      actionLists: ActionList[];
      renamed: string[];
      importedCounts: { rules: number; hookRules: number; actionLists: number };
    }
  | { ok: false; error: string; missing?: string[] }
);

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
    mappings?: ReadonlyMap<string, string>;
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
  const retained = options.mode === "merge"
    ? { rules: options.currentRules, hookRules: options.currentHookRules, actionLists: options.currentActionLists }
    : { rules: [], hookRules: [], actionLists: [] };
  const limits = {
    rules: { maximum: MAX_RECOVERY_RULES, error: "恢复规则数量已达上限" },
    hookRules: { maximum: MAX_HOOK_RULES, error: `事件规则数量超过上限（${MAX_HOOK_RULES} 条）。` },
    actionLists: { maximum: MAX_ACTION_LISTS, error: `共享动作链数量已达上限（${MAX_ACTION_LISTS} 条）。` },
  };
  for (const key of ["rules", "hookRules", "actionLists"] as const) {
    const collection = raw[key];
    if (!Array.isArray(collection)) continue;
    const { maximum, error } = limits[key];
    if (collection.length + retained[key].length > maximum) return { ok: false, error };
  }
  const parsed = importBundleSchema.safeParse(rawJson);
  if (!parsed.success) {
    const details = parsed.error.issues.map(issue => uiText("导入字段 {{field}}：{{message}}", undefined, {
      field: issue.path.join(".") || "json",
      message: issue.message,
    })).join("\n");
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
  for (const row of [...incoming.hookRules, ...incoming.actionLists]) {
    for (const action of row.actions) {
      if (action.shortcutId) continue;
      const issue = denyReasonIssue(action);
      if (issue) return { ok: false, error: row.id + " · " + issue };
    }
  }
  if (options.mode === "merge" && !incoming.rules.length && !incoming.hookRules.length && !incoming.actionLists.length) {
    return { ok: false, error: "导入内容中未包含任何规则或共享动作链。" };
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
  for (const rule of [...retained.rules, ...retained.hookRules, ...incoming.rules, ...incoming.hookRules]) {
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
  for (const list of [...retained.actionLists, ...incoming.actionLists]) {
    if (reservedLists.has(list.id)) {
      return { ok: false, error: `动作链标识「${list.id}」已被高版本保留配置占用。` };
    }
    if (seenListIds.has(list.id)) {
      return { ok: false, error: `存在重复的动作链标识「${list.id}」。` };
    }
    seenListIds.add(list.id);
  }

  const preview = options.validation && resolveBundleDependencies(incoming, {
    templates: options.validation.templates,
    targets: options.validation.targets,
    existingLists: retained.actionLists,
  }, options.mappings);
  if (preview?.missing.length) {
    return { ok: false, error: "请先补齐以下依赖。", ...preview };
  }

  let next: ExportableRulesBundle = {
    rules: [...retained.rules, ...incoming.rules],
    hookRules: [...retained.hookRules, ...incoming.hookRules],
    actionLists: [...retained.actionLists, ...incoming.actionLists],
  };
  if (options.validation) {
    const { baseSettings, savedSettings, templates, targets, protectedActionListIds } = options.validation;
    const checked = validateRuleSettings(
      { ...baseSettings, targets, ...next },
      templates,
      savedSettings,
      options.reservedRuleIds ?? [],
      protectedActionListIds,
    );
    if (!checked.values) return { ok: false, error: checked.error, ...preview };
    next = checked.values;
  }

  return {
    ok: true,
    renamed,
    ...preview,
    rules: next.rules,
    hookRules: next.hookRules,
    actionLists: next.actionLists,
    importedCounts: {
      rules: incoming.rules.length,
      hookRules: incoming.hookRules.length,
      actionLists: incoming.actionLists.length,
    },
  };
}
