import { ruleRegexIssue } from "../shared/conditions";
import { resolveShortcutSettings, shortcutIdFor, type ActionTemplate, type ShortcutIssue } from "../shared/action-templates";
import { settingsSchema, type RecoverySettings } from "../shared/contracts";
import { findActionTarget, targetSchema, type HookConfig } from "../shared/hook-actions";
import { actionListCopy } from "./action-list-state";
import { storedTargetSignature } from "./webhook-test-guard";

type Resolution = ReturnType<typeof resolveShortcutSettings<RecoverySettings>>;

function editableValues(config: RecoverySettings, { values, issues }: Resolution) {
  if (!issues.length) return values;
  const retainMissing = <T extends { id: string }>(original: T[], resolved: T[]) =>
    original.map(item => resolved.find(row => row.id === item.id) ?? item);
  // A shared list may resolve but be incompatible with one of its rules. Keep the
  // stored list editable in that case, including step IDs needed to replace the reference.
  const affectedLists = new Set(issues.map(issue => issue.actionListId));
  return { ...config, rules: retainMissing(config.rules, values.rules), hookRules: retainMissing(config.hookRules, values.hookRules),
    actionLists: retainMissing(config.actionLists, values.actionLists.filter(list => !affectedLists.has(list.id))) };
}

export function editableShortcutSettings(config: RecoverySettings, entries: ActionTemplate[]) {
  return editableValues(config, resolveShortcutSettings(config, entries));
}

export function validateShortcutChange(previous: ActionTemplate, next: ActionTemplate | undefined, entries: ActionTemplate[], configs: HookConfig[]) {
  const id = shortcutIdFor(previous);
  const proposed = entries.flatMap(entry => shortcutIdFor(entry) !== id ? [entry] : next ? [next] : []);
  for (const config of configs) {
    const lists = config.actionLists.filter(list => list.actions.some(action => action.shortcutId === id));
    const rules = [...config.rules, ...config.hookRules].filter(rule =>
      rule.actions.some(action => action.shortcutId === id) || lists.some(list => list.id === rule.actionListId));
    if (!rules.length && !lists.length) continue;
    if (!next) {
      const users = [...rules.map(rule => '规则「' + rule.id + '」'), ...lists.map(list => '动作链「' + list.name + '」')];
      return '此动作正在被' + users.join('、') + '使用。请先替换引用并保存，再删除动作。';
    }
    const problem = resolveShortcutSettings(config, proposed).issues.find(issue => {
      if (issue.targetId !== undefined && issue.shortcutId !== id) return false;
      return rules.some(rule => rule.id === issue.ruleId) || lists.some(list => list.id === issue.actionListId);
    });
    if (problem) return '修改后与「' + (problem.ruleId || problem.actionListId) + '」不兼容：' + problem.reason;
  }
}

function affectedItems(config: RecoverySettings, issue: ShortcutIssue) {
  const rule = [...config.rules, ...config.hookRules].find(rule => rule.id === issue.ruleId);
  const list = config.actionLists.find(list => list.id === issue.actionListId);
  return { rule, list };
}

type RuleValidationDetail = { context?: string; message: string };
type RuleSettingsValidation =
  | { values: RecoverySettings; error?: never; details?: never }
  | { values?: never; error: string; details?: RuleValidationDetail[] };

const detailedSettingsError = (details: RuleValidationDetail[]): RuleSettingsValidation => ({
  error: details.map(({ context, message }) => context ? context + " · " + message : message).join("\n"),
  details,
});

export function validateRuleSettings(
  config: RecoverySettings,
  entries: ActionTemplate[],
  saved: RecoverySettings,
  reservedRuleIds: readonly string[] = [],
  protectedActionListIds: readonly string[] = [],
  targetDependenciesKnown = true,
): RuleSettingsValidation {
  // An unchanged pre-upgrade regex can be preserved alongside unrelated
  // edits. Newly authored regex predicates must pass the bounded matcher.
  const savedRules = new Map(saved.rules.map(rule => [rule.id, rule.conditions]));
  const savedHooks = new Map(saved.hookRules.map(rule => [rule.id, rule.tests]));
  for (const [rules, previous] of [
    [config.rules.map(rule => [rule.id, rule.conditions] as const), savedRules],
    [config.hookRules.map(rule => [rule.id, rule.tests] as const), savedHooks],
  ] as const) {
    for (const [id, groups] of rules) {
      const issue = ruleRegexIssue(groups, previous.get(id));
      if (issue) return detailedSettingsError([{ context: id, message: issue }]);
    }
  }
  // Both ID and kind belong to a target's identity. Check removals only:
  // repairing a connection must remain possible without fixing unrelated legacy entries.
  const removed = saved.targets.filter(old => !config.targets.some(next => next.id === old.id && next.kind === old.kind));
  if (removed.length) {
    if (!targetDependenciesKnown) return { error: "无法核对全部动作依赖，暂不能删除目标或更改其标识和种类。" };
    const entry = entries.find(({ action }) => findActionTarget(action, removed));
    if (entry) return { error: "已保存动作「" + entry.name + "」正在使用此目标，请先更换该动作的目标。" };
    // Rule validation does not visit unused chains. A named step's stored
    // copy may be stale; only its current definition above owns its target.
    const list = config.actionLists.find(list => list.actions.some(action => !action.shortcutId && findActionTarget(action, removed)));
    if (list) return { error: "动作链「" + list.name + "」正在使用此目标，请先更换该动作链的目标。" };
  }
  for (const target of config.targets) {
    // Let an unchanged legacy target survive edits to other settings.
    const previous = saved.targets.find(item => item.id === target.id);
    if (previous && storedTargetSignature(previous) === storedTargetSignature(target)) continue;
    const checked = targetSchema.safeParse(target);
    if (!checked.success) return { error: checked.error.issues.map(issue => issue.message).join("\n") };
  }
  const result = resolveShortcutSettings(config, entries);
  if (result.issues.length) {
    const existing = resolveShortcutSettings(saved, entries).issues;
    const blocking = result.issues.filter(issue => {
      // A remaining blocked target was already checked above. Fixing one destination can expose the
      // next one, and deleting the last consumer leaves the same blocked list without a rule ID.
      if (issue.targetId === undefined) {
        const known = existing.some(old => old.ruleId === issue.ruleId &&
          old.actionListId === issue.actionListId && old.shortcutId === issue.shortcutId);
        if (!known) return true;
      }
      const before = affectedItems(saved, issue);
      const after = affectedItems(config, issue);
      // Allow an untouched broken rule to be kept or disabled while another reference is repaired.
      const original = before.rule && after.rule?.enabled === false ? { ...before, rule: { ...before.rule, enabled: false } } : before;
      return JSON.stringify(original) !== JSON.stringify(after);
    });
    if (blocking.length) return detailedSettingsError(blocking.map(issue => ({
      context: issue.ruleId || issue.actionListId, message: issue.reason,
    })));
  }
  const checked = settingsSchema.safeParse(editableValues(config, result));
  if (!checked.success) return detailedSettingsError(checked.error.issues.map(issue => {
    const context = issue.path.join(".");
    const params = issue.code === "custom" ? issue.params : undefined;
    if (typeof params?.ruleId === "string" && typeof params.reason === "string") {
      return { context: [context, params.ruleId].filter(Boolean).join(" · "), message: params.reason };
    }
    return { context, message: issue.message };
  }));
  if (protectedActionListIds.length) {
    // Compare the same editable projection on both sides, including resolved shortcuts.
    const previous = editableShortcutSettings(saved, entries).actionLists;
    for (const id of protectedActionListIds) {
      const before = previous.find(list => list.id === id);
      const after = checked.data.actionLists.find(list => list.id === id);
      if (JSON.stringify(before) !== JSON.stringify(after)) return { error: actionListCopy.protected };
    }
  }
  if (reservedRuleIds.length) {
    const reserved = new Set(reservedRuleIds);
    const conflicting = [...checked.data.rules, ...checked.data.hookRules].filter(rule => reserved.has(rule.id));
    if (conflicting.length) {
      return detailedSettingsError(conflicting.map(rule => ({
        context: rule.id, message: "该规则标识已被高版本保留规则占用，请换用其他标识。",
      })));
    }
  }
  return { values: checked.data };
}
