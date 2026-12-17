import { resolveShortcutSettings, type ActionTemplate } from "../shared/action-templates";
import { isModelAction } from "../shared/action-bindings";
import { matchConditions } from "../shared/conditions";
import { LIMIT_CODE } from "../shared/error";
import { readField, testPredicate, type Facts, type Predicate } from "../shared/event-catalog";
import { actionChainIssue, hookActions, resolveFailure, type HookConfig, type HookRule } from "../shared/hook-actions";
import type { ObservationSample } from "../shared/rule-observation";
import type { RecoveryRule } from "../shared/rules";
import { RegexBudgetExceeded, RegexWorkBudget, safeRegexIssue } from "../shared/safe-regex";

export type ObservedPreview = { state: "unknown" | "none" | "disabled" } | {
  state: "match"; id: string; steps: string[]; runtimeBlock?: "missing-turn-id";
};

type Sample = ObservationSample;
type Verdict = true | false | "redacted";
type Candidate = RecoveryRule | HookRule;
const providerEquals = (p: Predicate) => p.field === "provider" && p.op === "equal" && p.value === "codex";
const codeEquals = (p: Predicate) => p.field === "error.code" && p.op === "equal" && p.value === LIMIT_CODE;

function sameDefaultMatch(rule: RecoveryRule) {
  if (rule.workspaceIds !== undefined) return false;
  if (rule.conditions) {
    const only = rule.conditions[0];
    return rule.conditions.length === 1 && only.length === 2 && only.some(providerEquals) && only.some(codeEquals);
  }
  return rule.providers.length === 1 && rule.providers[0] === "codex" &&
    rule.trigger.errorCodes.length === 1 && rule.trigger.errorCodes[0] === LIMIT_CODE &&
    rule.trigger.messageContains.length === 0;
}

function scope(rule: Candidate, s: Sample): Verdict {
  // Failed conditions-style rules ignore the legacy top-level provider list.
  const hasProviderScope = ("event" in rule || !rule.conditions) && !rule.providers.includes("*");
  if (hasProviderScope && s.provider !== undefined && !rule.providers.includes(s.provider)) return false;
  if (rule.workspaceIds && s.workspaceId !== undefined && !rule.workspaceIds.includes(s.workspaceId)) return false;
  return (hasProviderScope && s.provider === undefined) || (rule.workspaceIds && s.workspaceId === undefined) ? "redacted" : true;
}

function groupDecision(groups: readonly (readonly Predicate[])[], test: (p: Predicate) => Verdict): Verdict {
  let possible = false;
  for (const group of groups) {
    let value: Verdict = true;
    for (const predicate of group) {
      const next = test(predicate);
      if (next === false) { value = false; break; }
      if (next === "redacted") value = "redacted";
    }
    if (value === true) return true;
    if (value === "redacted") possible = true;
  }
  return possible ? "redacted" : false;
}

function projectedPredicate(p: Predicate, s: Sample, facts: Facts, budget: RegexWorkBudget): Verdict {
  const failed = s.event === "failed";
  const legacy = failed && ["provider", "error.message", "error.code"].includes(p.field);
  if (legacy && p.field === "provider" && s.provider !== undefined) {
    // The legacy provider evaluator accepts different operators and case rules.
    return matchConditions([[p]], s.provider, "", [], facts, undefined, budget);
  }
  if (legacy && p.field === "error.code" && s.errorCode !== undefined) {
    // This is only positive evidence in the canonical candidate. A mismatch
    // does not disprove a whole token or another correlated error candidate.
    if (p.op === "equal" && p.value === s.errorCode) return true;
    if (p.op === "in" && Array.isArray(p.value) && p.value.includes(s.errorCode)) return true;
    if (p.op === "exists") return true;
  }
  const read = readField(s.event, p.field, facts);
  if (!legacy && (read.status === "unavailable" || read.status === "invalid")) return false;
  if (!legacy && read.status === "value") return testPredicate(p, facts, s.event, budget);
  if (p.op === "regex" && typeof p.value === "string") {
    // It could consume budget before a later deciding predicate or group.
    // Treat unknown regex budget as a hard barrier, not as a logical false.
    if (!legacy && safeRegexIssue(p.value)) return false;
    throw new RegexBudgetExceeded();
  }
  return "redacted";
}

function matchRule(rule: Candidate, s: Sample, facts: Facts, budget: RegexWorkBudget): Verdict {
  const scoped = scope(rule, s);
  if (scoped === false) return false;
  if (!("event" in rule) && sameDefaultMatch(rule)) {
    const observed = s.limitCodeEvidence?.semantics === "codex-limit-legacy-token-v1" ? s.limitCodeEvidence.status : undefined;
    if (s.provider !== undefined && s.provider !== "codex") return false;
    if (observed === "not-matched") return s.errorCode === LIMIT_CODE ? "redacted" : false;
    if (observed === "matched" || s.errorCode === LIMIT_CODE) return s.provider === "codex" ? true : "redacted";
  }

  let condition: Verdict;
  if ("event" in rule || rule.conditions) {
    const groups = "event" in rule ? rule.tests : rule.conditions;
    if (!groups?.length) condition = true;
    else {
      let visitedRegex = false;
      condition = groupDecision(groups, p => {
        if (p.op === "regex") visitedRegex = true;
        return projectedPredicate(p, s, facts, budget);
      });
      // Live failed conditions can evaluate one correlated second candidate
      // with the same event facts and provider. Do not undercharge the shared
      // budget when both projections can reject a candidate. Unknown candidate
      // facts can only widen this estimate or block evaluation, never win.
      if (!("event" in rule) && condition === false && visitedRegex) {
        const second = { ...s, errorCode: undefined };
        condition = groupDecision(groups, p => projectedPredicate(p, second, facts, budget));
      }
    }
  } else {
    const { errorCodes, messageContains } = rule.trigger;
    condition = messageContains.length || (errorCodes.length && (s.errorCode === undefined || !errorCodes.includes(s.errorCode)))
      ? "redacted" : true;
  }
  return condition === false ? false : scoped === "redacted" ? "redacted" : condition;
}

export function compareObservedRules(
  config: HookConfig, templates: readonly ActionTemplate[], sample: Sample, enabled = true,
  budget = new RegexWorkBudget(),
): ObservedPreview {
  if (!enabled) return { state: "disabled" };
  const unique = (items: readonly { id: string }[]) => new Set(items.map(x => x.id)).size === items.length;
  if (!unique([...config.rules, ...config.hookRules]) || !unique(config.actionLists) || !unique(config.targets ?? []))
    return { state: "unknown" };
  const facts: Facts = {
    "outcome.kind": sample.event,
    "agent.background": false,
    ...(sample.provider !== undefined ? { provider: sample.provider } : {}),
    ...(sample.workspaceId !== undefined ? { "workspace.id": sample.workspaceId } : {}),
    ...(sample.event === "failed" && sample.errorCode !== undefined ? { "outcome.error.code": sample.errorCode } : {}),
  };

  try {
    // With a known catalog this is exactly the production prefilter: unavailable
    // named actions and explicitly blocked targets can isolate a single rule.
    // Unknown catalog state is handled by the calling surface and never simulated.
    const { values } = resolveShortcutSettings({ ...config, enabled }, templates);
    const rules = sample.event === "failed" ? values.rules : values.hookRules;
    for (const rule of rules) {
      if (!rule.enabled || ("event" in rule && rule.event !== sample.event)) continue;
      const decision = matchRule(rule, sample, facts, budget);
      if (decision === false) continue;
      if (decision === "redacted") return { state: "unknown" };
      // Inline/shared action validation after selection must not select a fallback.
      const actions = "event" in rule ? hookActions(rule, values.actionLists) : resolveFailure(rule, values.actionLists).actions;
      if (actionChainIssue(sample.event, actions, rule.workspaceIds, values.targets ?? [], { resolved: true })) return { state: "unknown" };
      const matched: ObservedPreview = { state: "match", id: rule.id, steps: actions.map(action => action.type) };
      if (sample.event === "completed" && !sample.hasTurn && !actions.some(isModelAction))
        matched.runtimeBlock = "missing-turn-id";
      return matched;
    }
  } catch {
    // Includes hard budget exhaustion, redacted regex budget, and selected
    // dependencies whose resolution could not be verified.
    return { state: "unknown" };
  }
  return { state: "none" };
}
