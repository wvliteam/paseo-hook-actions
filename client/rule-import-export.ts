import { z } from "zod";
import type { ActionTemplate } from "../shared/action-templates";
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
  let added = 0, changed = 0, removed = 0;
  for (const key of ["rules", "hookRules", "actionLists"] as const) {
    const previous = new Map(before[key].map((entry, index) => [entry.id, { index, entry }] as const));
    after[key].forEach((entry, index) => {
      const old = previous.get(entry.id);
      if (!old) added++;
      else if (old.index !== index || JSON.stringify(old.entry) !== JSON.stringify(entry)) changed++;
      previous.delete(entry.id);
    });
    removed += previous.size;
  }
  return { added, changed, removed };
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
      importedCounts: { rules: number; hookRules: number; actionLists: number };
    }
  | { ok: false; error: string };

export function parseImportedRulesConfig(
  rawText: string,
  options: {
    currentRules: readonly RecoveryRule[];
    currentHookRules: readonly HookRule[];
    currentActionLists: readonly ActionList[];
    reservedRuleIds?: readonly string[];
    reservedActionListIds?: readonly string[];
    mode: ImportMode;
    validation?: {
      baseSettings: RecoverySettings;
      savedSettings: RecoverySettings;
      templates: ActionTemplate[];
      targets: Target[];
      protectedActionListIds?: readonly string[];
    };
  },
): ParseImportResult {
  const trimmed = rawText.trim();
  if (!trimmed) return { ok: false, error: "请先粘贴要导入的 JSON 内容。" };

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
  const parsed = importBundleSchema.safeParse(rawJson);
  if (!parsed.success) {
    const details = parsed.error.issues.map(issue => `${issue.path.join(".") || "json"}: ${issue.message}`).join("\n");
    return { ok: false, error: details };
  }

  const incoming = parsed.data;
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
      ok: true,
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
    ok: true,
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
