import { comparisons, fieldForKey, isPresence, type Predicate } from "../shared/event-catalog";
import { uiLocale, uiText, type UiLocale } from "../shared/i18n";
import { initialConditions, ruleExpression, ruleProviderSummary, type RecoveryRule } from "../shared/rules";
import { fieldChoice } from "./select-copy";

export type FailureConditionSummary = {
  caption: string;
  value: string;
  searchText: string;
};

function formatPredicateValue(predicate: Predicate): string {
  if (isPresence(predicate.op)) return "";
  if (Array.isArray(predicate.value)) return predicate.value.join(", ");
  if (predicate.value === null || predicate.value === undefined) return "";
  return String(predicate.value);
}

function predicateCaption(predicate: Predicate, locale: UiLocale): string {
  const { field, op } = predicate;
  if (field === "error.code") {
    if (op === "equal") return uiText("错误码等于", locale);
    if (op === "not_equal") return uiText("错误码不等于", locale);
    if (op === "contains") return uiText("错误码包含", locale);
    if (op === "wildcard") return uiText("错误码通配", locale);
    if (op === "regex") return uiText("错误码匹配", locale);
    if (op === "in") return uiText("错误码属于", locale);
  }
  if (field === "error.message") {
    if (op === "contains") return uiText("错误信息包含", locale);
    if (op === "wildcard") return uiText("错误信息通配", locale);
    if (op === "regex") return uiText("错误信息匹配", locale);
    if (op === "equal") return uiText("错误信息等于", locale);
    if (op === "not_equal") return uiText("错误信息不等于", locale);
  }
  const fieldLabel = fieldForKey(field) ? fieldChoice(field, "failed", locale).label : field;
  const opLabel = uiText(comparisons[op] ?? op, locale);
  return `${fieldLabel} · ${opLabel}`;
}

function formatPredicateInline(predicate: Predicate, locale: UiLocale): string {
  const caption = predicateCaption(predicate, locale);
  const value = formatPredicateValue(predicate);
  return value ? `${caption} ${value}` : caption;
}

function hasUniformSingleProvider(groups: Predicate[][]): boolean {
  let providerValue: string | null = null;
  for (const group of groups) {
    const providerPreds = group.filter(p => p.field === "provider");
    if (!providerPreds.length) return false;
    if (providerPreds.some(p => p.op !== "equal" || typeof p.value !== "string")) return false;
    const unique = new Set(providerPreds.map(p => p.value as string));
    if (unique.size !== 1) return false;
    const [current] = unique;
    if (providerValue === null) providerValue = current;
    else if (providerValue !== current) return false;
  }
  return providerValue !== null;
}

/**
 * Produces a 2-tier human-readable condition summary (caption + value) for a failure rule
 * while keeping full condition details and search coverage intact.
 */
export function summarizeFailureCondition(rule: RecoveryRule, localeInput?: string): FailureConditionSummary {
  const locale = uiLocale(localeInput);
  const rawExpression = ruleExpression(rule);

  if (!rule.conditions) {
    const codes = rule.trigger.errorCodes;
    const phrases = rule.trigger.messageContains;
    let caption: string;
    let value: string;
    if (codes.length && !phrases.length) {
      caption = codes.length === 1 ? uiText("错误码等于", locale) : uiText("错误码属于", locale);
      value = codes.join(", ");
    } else if (!codes.length && phrases.length) {
      caption = uiText("错误信息包含", locale);
      value = phrases.join(", ");
    } else if (codes.length && phrases.length) {
      caption = uiText("错误码与错误信息", locale);
      value = `${codes.join(", ")} · ${phrases.join(", ")}`;
    } else {
      caption = uiText("错误码", locale);
      value = uiText("任意错误码", locale);
    }
    const searchText = [caption, value, rawExpression, ...codes, ...phrases].join(" ");
    return { caption, value, searchText };
  }

  const allGroups = initialConditions(rule);
  const stripProvider = hasUniformSingleProvider(allGroups);
  const displayGroups = allGroups.map(group => {
    if (!stripProvider) return group;
    const rest = group.filter(p => p.field !== "provider");
    return rest.length ? rest : group;
  });

  if (displayGroups.length === 1 && displayGroups[0].length === 1) {
    const predicate = displayGroups[0][0];
    const caption = predicateCaption(predicate, locale);
    const value = formatPredicateValue(predicate);
    const searchText = [caption, value, rawExpression].join(" ");
    return { caption, value, searchText };
  }

  const andJoin = locale === "en" ? " AND " : " 且 ";
  const orJoin = locale === "en" ? " OR " : " 或 ";

  if (displayGroups.length === 1) {
    const items = displayGroups[0];
    const caption = uiText("满足全部 {{p0}} 项条件", locale, { p0: items.length });
    const value = items.map(item => formatPredicateInline(item, locale)).join(andJoin);
    return { caption, value, searchText: [caption, value, rawExpression].join(" ") };
  }

  const caption = uiText("满足任一条件组（{{p0}} 组）", locale, { p0: displayGroups.length });
  const value = displayGroups
    .map(group => group.map(item => formatPredicateInline(item, locale)).join(andJoin))
    .join(orJoin);
  return { caption, value, searchText: [caption, value, rawExpression].join(" ") };
}

/**
 * Computes the number of unsaved draft changes across failure rules and auxiliary event/chain/target settings.
 */
export function countRuleDraftChanges(
  draftRules: readonly RecoveryRule[],
  savedRules: readonly RecoveryRule[],
  draftExtras?: { hookRules: unknown; actionLists: unknown; targets: unknown },
  savedExtras?: { hookRules: unknown; actionLists: unknown; targets: unknown },
): number {
  let count = 0;
  const maxLen = Math.max(draftRules.length, savedRules.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (JSON.stringify(draftRules[i]) !== JSON.stringify(savedRules[i])) count += 1;
  }
  if (draftExtras && savedExtras) {
    if (JSON.stringify(draftExtras.hookRules) !== JSON.stringify(savedExtras.hookRules)) count += 1;
    if (JSON.stringify(draftExtras.actionLists) !== JSON.stringify(savedExtras.actionLists)) count += 1;
    if (JSON.stringify(draftExtras.targets) !== JSON.stringify(savedExtras.targets)) count += 1;
  }
  return count;
}

export function ruleSearchHaystack(
  rule: RecoveryRule,
  providerLabels: { all: string; unconfigured: string; conditional: string },
  stepLabels: readonly string[],
  locale?: string,
): string {
  const summary = summarizeFailureCondition(rule, locale);
  return [
    rule.id,
    ruleProviderSummary(rule, providerLabels),
    summary.searchText,
    ...stepLabels,
  ].join(" ").toLocaleLowerCase();
}
