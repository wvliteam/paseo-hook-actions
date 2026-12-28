import { resolveShortcutSettings, type ActionTemplate } from "../shared/action-templates";
import { canonicalType, completionFor, isModelAction } from "../shared/action-bindings";
import { matchConditions } from "../shared/conditions";
import { LIMIT_CODE } from "../shared/error";
import { fieldForKey, hasIndependentThresholds, permissionBinding, readField, reminderTimeMatches, testPredicate, type Facts, type Predicate } from "../shared/event-catalog";
import { actionChainIssue, hookActions, resolveFailure, type HookAction, type HookConfig, type HookRule } from "../shared/hook-actions";
import type { ObservationSample } from "../shared/rule-observation";
import { isCompactAction, newAction, type RecoveryRule } from "../shared/rules";
import { RegexBudgetExceeded, RegexWorkBudget, safeRegexIssue } from "../shared/safe-regex";
import { serializeDirtySnapshot } from "./config-snapshot";

type PreviewRule = { id: string; steps: string[] };
export type ObservedPreview =
  | { state: "unknown" | "none" | "disabled" }
  | { state: "match"; runtimeBlock?: "missing-turn-id" } & PreviewRule
  | { state: "due"; rules: PreviewRule[]; unknownIds?: string[] };

type MatchedRule = {
  id: string;
  actions: HookAction[];
  actionListId?: string;
};

type ObservedEvaluation = { preview: ObservedPreview; matches: MatchedRule[] };

type StepChange =
  | { kind: "listChanged" | "reordered" }
  | { kind: "added" | "removed" | "parametersChanged" | "typeChanged"; step: number };
type ObservedChange =
  | { kind: "dueChanged"; ruleId: string }
  | { kind: "ruleChanged" }
  | (StepChange & { ruleId?: string });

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
  // A positive presence bit proves a non-null ID, never its contents. A
  // negative bit cannot distinguish an absent field from a null value.
  if (p.field === "turn.id" && s.hasTurn && (failed || s.event === "completed" || s.event === "slowTurn")) {
    if (p.op === "exists" || p.op === "not_null") return true;
    if (p.op === "not_exists" || p.op === "is_null") return false;
  }
  const read = readField(s.event, p.field, facts);
  // A projected request intentionally omits tool details and booleans such as hasOptions.
  if (read.status === "unavailable" && fieldForKey(p.field)?.fromRequest) {
    if (s.requestKind === undefined || s.requestKind === "tool") return "redacted";
    if (fieldForKey(p.field)?.availableWhen !== "tool") return "redacted";
  }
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

function evaluateObservedRules(
  config: HookConfig, templates: readonly ActionTemplate[], sample: Sample,
  budget = new RegexWorkBudget(),
): ObservedEvaluation {
  const unknown: ObservedEvaluation = { preview: { state: "unknown" }, matches: [] };
  const unique = (items: readonly { id: string }[]) => new Set(items.map(x => x.id)).size === items.length;
  if (!unique([...config.rules, ...config.hookRules]) || !unique(config.actionLists) || !unique(config.targets ?? []))
    return unknown;
  const facts: Facts = {
    "agent.background": false,
    ...(sample.provider !== undefined ? { provider: sample.provider } : {}),
    ...(sample.workspaceId !== undefined ? { "workspace.id": sample.workspaceId } : {}),
    ...(sample.event === "failed" && sample.errorCode !== undefined ? { "outcome.error.code": sample.errorCode } : {}),
  };
  if (sample.event === "failed" || sample.event === "completed") facts["outcome.kind"] = sample.event;
  if (sample.requestKind !== undefined) facts["request.kind"] = sample.requestKind;
  if (sample.waitMinutes !== undefined) facts["wait.minutes"] = sample.waitMinutes;
  const matches: MatchedRule[] = [];
  const independent = hasIndependentThresholds(sample.event);
  const unknownIds: string[] = [];
  let remainingRegexBudget = budget;

  try {
    // With a known catalog this is exactly the production prefilter: unavailable
    // named actions and explicitly blocked targets can isolate a single rule.
    // Unknown catalog state is handled by the calling surface and never simulated.
    const { values } = resolveShortcutSettings({ ...config, enabled: true }, templates);
    const rules = sample.event === "failed" ? values.rules : values.hookRules;
    for (const rule of rules) {
      if (!rule.enabled || ("event" in rule && rule.event !== sample.event)) continue;
      if (sample.event === "permission" && "event" in rule) {
        if (scope(rule, sample) === false) continue;
        const responds = hookActions(rule, values.actionLists).some(action => action.type === "permission");
        if (responds && sample.requestKind === undefined) return unknown;
        if (responds && !testPredicate(permissionBinding.condition, facts, sample.event)) continue;
      }
      if (independent && "event" in rule && sample.waitMinutes !== undefined &&
          !reminderTimeMatches(rule.tests, facts, sample.event)) continue;
      try {
        const decision = matchRule(rule, sample, facts, remainingRegexBudget);
        if (decision === false) continue;
        if (decision === true) {
          const actions = "event" in rule ? hookActions(rule, values.actionLists) : resolveFailure(rule, values.actionLists).actions;
          if (!actionChainIssue(sample.event, actions, rule.workspaceIds, values.targets ?? [], { resolved: true })) {
            matches.push({ id: rule.id, actions, actionListId: rule.actionListId });
            if (!independent) break;
            continue;
          }
        }
      } catch (error) {
        if (!(error instanceof RegexBudgetExceeded)) throw error;
        // A redacted input may have spent the entire event budget. Later
        // reminders can still decide without reaching a regex.
        remainingRegexBudget = new RegexWorkBudget(0);
      }
      // An unresolved first-match rule blocks fallback. Independent reminders
      // can still prove other matches, including after regex exhaustion.
      if (!independent) return unknown;
      unknownIds.push(rule.id);
    }
  } catch {
    // Includes hard budget exhaustion, redacted regex budget, and selected
    // dependencies whose resolution could not be verified.
    return unknown;
  }
  const [first] = matches;
  if (independent && (first || unknownIds.length)) {
    const rules = matches.map(({ id, actions }) => ({ id, steps: actions.map(canonicalType) }));
    return { preview: { state: "due", rules, ...(unknownIds.length && { unknownIds }) }, matches };
  }
  if (!first) return { preview: { state: "none" }, matches };
  const preview: ObservedPreview = { state: "match", id: first.id, steps: first.actions.map(canonicalType) };
  if (sample.event === "completed" && !sample.hasTurn && !first.actions.some(isModelAction)) {
    preview.runtimeBlock = "missing-turn-id";
  }
  return { preview, matches };
}

export function compareObservedRules(
  config: HookConfig, templates: readonly ActionTemplate[], sample: Sample, enabled = true,
  budget = new RegexWorkBudget(),
): ObservedPreview {
  if (!enabled) return { state: "disabled" };
  return evaluateObservedRules(config, templates, sample, budget).preview;
}

function stepConfiguration(action: HookAction) {
  if (isCompactAction(action)) return serializeDirtySnapshot(newAction("command"));
  const { stepId, shortcutId, ...configuration } = action;
  if (action.type === "prompt" || action.type === "continue") {
    return serializeDirtySnapshot({ ...configuration, completion: completionFor(action) });
  }
  return serializeDirtySnapshot(configuration);
}

function compareSteps(saved: HookAction[], draft: HookAction[]): StepChange[] {
  const savedSteps = saved.map(stepConfiguration);
  const draftSteps = draft.map(stepConfiguration);
  const changes: StepChange[] = [];
  for (let index = 0; index < Math.max(saved.length, draft.length); index++) {
    const step = index + 1;
    if (!saved[index]) {
      changes.push({ kind: "added", step });
    } else if (!draft[index]) {
      changes.push({ kind: "removed", step });
    } else if (canonicalType(saved[index]) !== canonicalType(draft[index])) {
      changes.push({ kind: "typeChanged", step });
    } else if (savedSteps[index] !== draftSteps[index]) {
      changes.push({ kind: "parametersChanged", step });
    }
  }
  if (!changes.length || savedSteps.length !== draftSteps.length) return changes;
  savedSteps.sort();
  draftSteps.sort();
  if (savedSteps.every((step, index) => step === draftSteps[index])) return [{ kind: "reordered" }];
  return changes;
}

export function compareObservedDraft({ savedConfig, draftConfig, templates, sample }: {
  savedConfig: HookConfig;
  draftConfig: HookConfig;
  templates: readonly ActionTemplate[];
  sample: Sample;
}) {
  const saved = evaluateObservedRules(savedConfig, templates, sample);
  const draft = evaluateObservedRules(draftConfig, templates, sample);
  const changes: ObservedChange[] = [];
  const result = { saved: saved.preview, draft: draft.preview, changes };
  if (saved.preview.state === "unknown" || draft.preview.state === "unknown") return result;
  if (hasIndependentThresholds(sample.event)) {
    const uncertain = new Set([saved.preview, draft.preview].flatMap(side => side.state === "due" ? side.unknownIds ?? [] : []));
    const remaining = new Map(saved.matches.map(rule => [rule.id, rule]));
    for (const rule of draft.matches) {
      const before = remaining.get(rule.id);
      remaining.delete(rule.id);
      if (uncertain.has(rule.id)) continue;
      const details = before ? compareSteps(before.actions, rule.actions) : [];
      if (before && before.actionListId !== rule.actionListId) details.unshift({ kind: "listChanged" });
      if (!before || details.length) {
        changes.push({ kind: "dueChanged", ruleId: rule.id });
        for (const detail of details) changes.push({ ...detail, ruleId: rule.id });
      }
    }
    for (const ruleId of remaining.keys()) {
      if (!uncertain.has(ruleId)) changes.push({ kind: "dueChanged", ruleId });
    }
    if (!uncertain.size && !changes.length && saved.matches.some((rule, index) => rule.id !== draft.matches[index].id)) {
      changes.push({ kind: "ruleChanged" });
    }
    return result;
  }
  const [before] = saved.matches;
  const [after] = draft.matches;
  if (before?.id !== after?.id) changes.push({ kind: "ruleChanged" });
  if (before && after) {
    if (before.actionListId !== after.actionListId) changes.push({ kind: "listChanged" });
    changes.push(...compareSteps(before.actions, after.actions));
  }
  return result;
}
