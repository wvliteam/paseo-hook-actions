import assert from "node:assert/strict";
import test from "node:test";
import { compareObservedDraft, compareObservedRules } from "../client/observed-rule-preview";
import { hookRuleSchema, type HookAction, type HookConfig } from "../shared/hook-actions";
import type { Predicate } from "../shared/event-catalog";
import { RegexWorkBudget } from "../shared/safe-regex";
import { DEFAULT_RECOVERY_RULES, editableActions } from "../shared/rules";
import { LIMIT_CODE } from "../shared/error";

test("observed comparison checks saved and draft independently without running note actions", () => {
  const note = hookRuleSchema.parse({ id: "note", enabled: true, event: "completed", providers: ["*"], workspaceIds: ["workspace"],
    actions: [{ type: "note", text: "private note" }] });
  const config: HookConfig = { rules: [], hookRules: [note], actionLists: [] };
  const sample = { event: "completed" as const, workspaceId: "workspace", hasTurn: true };
  assert.deepEqual(compareObservedRules(config, [], sample), { state: "match", id: "note", steps: ["note"] });
  assert.deepEqual(compareObservedRules({ ...config, hookRules: [{ ...note, enabled: false }] }, [], sample), { state: "none" });
  assert.deepEqual(compareObservedRules(config, [], sample, false), { state: "disabled" });
  assert.deepEqual(compareObservedRules(config, [], { ...sample, workspaceId: undefined }), { state: "unknown" });
});

test("redaction does not turn an unverified higher-priority failure into a confirmed non-match", () => {
  const fallback = { ...DEFAULT_RECOVERY_RULES[0], id: "fallback", providers: ["*"],
    conditions: undefined, trigger: { errorCodes: [], messageContains: [] } };
  const redacted = { ...fallback, id: "higher", trigger: { errorCodes: [], messageContains: ["private"] } };
  const config = { rules: [redacted, fallback], hookRules: [], actionLists: [] };
  const sample = { event: "failed" as const, provider: "codex", hasTurn: true, errorCode: "session_turn_limit_exceeded" };
  assert.deepEqual(compareObservedRules(config, [], sample), { state: "unknown" });
  assert.equal(compareObservedRules({ ...config, rules: [DEFAULT_RECOVERY_RULES[0]] }, [], sample).state, "match");
});

const yes: Predicate = {field: "provider", op: "equal", value: "codex"};
const no: Predicate = {field: "provider", op: "equal", value: "not-codex"};
const regex: Predicate = {field: "provider", op: "regex", value: "codex"};
const hidden: Predicate = {field: "agent.title", op: "not_exists", value: ""};
const hiddenRegex: Predicate = {field: "agent.title", op: "regex", value: "title"};
const completed = {event: "completed" as const, provider: "codex", workspaceId: "workspace", hasTurn: true};
const failed = {event: "failed" as const, provider: "codex", workspaceId: "workspace", hasTurn: true};
const fallback = { ...DEFAULT_RECOVERY_RULES[0], id: "fallback", providers: ["*"],
  conditions: undefined, trigger: {errorCodes: [], messageContains: []} };
const note = hookRuleSchema.parse({id: "note", enabled: true, event: "completed", providers: ["*"],
  actions: [{type: "note", text: "note"}]});
const doneConfig = (tests?: Predicate[][]): HookConfig => ({rules: [], hookRules: [{ ...note, tests }], actionLists: []});

test("permission samples enforce the tool-only response guard and keep omitted request details unknown", () => {
  const response = hookRuleSchema.parse({
    id: "deny-tool",
    event: "permission",
    providers: ["*"],
    enabled: true,
    actions: [{ type: "permission", decision: "deny" }],
  });
  const feedback = hookRuleSchema.parse({ ...note, event: "permission" });
  const config = { rules: [], hookRules: [response, feedback], actionLists: [] };
  const tool = { event: "permission", requestKind: "tool", hasTurn: false } as const;
  assert.deepEqual(compareObservedRules(config, [], tool), {
    state: "match", id: response.id, steps: ["permission"],
  });
  assert.deepEqual(compareObservedRules(config, [], { ...tool, requestKind: "plan" }), {
    state: "match", id: feedback.id, steps: ["note"],
  });
  for (const field of ["request.hasOptions", "request.command"]) {
    const restricted = hookRuleSchema.parse({
      ...response,
      tests: [[{ field, op: "not_exists", value: "" }]],
    });
    const draftConfig = { ...config, hookRules: [restricted, feedback] };
    const comparison = compareObservedDraft({ savedConfig: config, draftConfig, templates: [], sample: tool });
    assert.deepEqual(comparison.draft, { state: "unknown" });
    assert.deepEqual(comparison.changes, []);
  }
});

test("future reminders skip redacted regular expressions; turn presence needs no raw ID", () => {
  const sample = { event: "slowTurn", hasTurn: true, waitMinutes: 5 } as const;
  const wait = (value: number): Predicate => ({ field: "wait.minutes", op: "gte", value });
  const reminder = { ...note, event: sample.event, tests: [[hiddenRegex, wait(10)]] };
  const config = { rules: [], hookRules: [reminder], actionLists: [] };
  assert.deepEqual(compareObservedRules(config, [], sample), { state: "none" });
  for (const op of ["exists", "not_null", "is_null", "not_exists", "equal"] as const) {
    reminder.tests = [[wait(5), { field: "turn.id", op, value: "private" }]];
    const result = compareObservedRules(config, [], sample);
    if (op === "equal") assert.deepEqual(result, { state: "due", rules: [], unknownIds: [note.id] });
    else assert.equal(result.state, op === "exists" || op === "not_null" ? "due" : "none");
  }
});

test("a redacted title can exhaust the regex budget shared by later reminders", () => {
  const sample = { event: "slowTurn", provider: "codex", hasTurn: true, waitMinutes: 5 } as const;
  const wait: Predicate = { field: "wait.minutes", op: "gte", value: 5 };
  const reminder = { ...note, event: sample.event };
  // A 3,500-character title of all "a"s exhausts the shared budget before the provider check.
  const title = { ...hiddenRegex, value: ".".repeat(230) + "Z" };
  const hookRules = [
    { ...reminder, id: "title", tests: [[wait, title]] },
    { ...reminder, id: "provider", tests: [[wait, regex]] },
    { ...reminder, id: "known", tests: [[wait, yes], [wait, regex]] },
  ];
  assert.deepEqual(compareObservedRules({ rules: [], hookRules, actionLists: [] }, [], sample), {
    state: "due",
    rules: [{ id: "known", steps: ["note"] }],
    unknownIds: ["title", "provider"],
  });
});

test("indeterminate reminders do not hide known changes or imply a removed match", () => {
  const sample = { event: "slowTurn", hasTurn: true, waitMinutes: 5 } as const;
  const wait: Predicate = { field: "wait.minutes", op: "gte", value: 5 };
  const known = { ...note, event: sample.event, tests: [[wait]] };
  const other = { ...known, id: "other" };
  const savedConfig = { rules: [], hookRules: [other, known], actionLists: [] };
  for (const predicate of [hidden, hiddenRegex]) {
    const draftConfig = { ...savedConfig, hookRules: [
      { ...other, tests: [[predicate, wait]] },
      { ...known, actions: [{ type: "note" as const, text: "changed privately" }] },
    ] };
    const comparison = compareObservedDraft({ savedConfig, draftConfig, templates: [], sample });
    assert.deepEqual(comparison.draft, { state: "due", rules: [{ id: known.id, steps: ["note"] }], unknownIds: [other.id] });
    assert.deepEqual(comparison.changes, [{ kind: "dueChanged", ruleId: known.id },
      { kind: "parametersChanged", ruleId: known.id, step: 1 }]);
    assert.doesNotMatch(JSON.stringify(comparison), /privately/);
  }
});

for (const event of ["slowTurn", "slowRequest"] as const) {
  test(`${event} compares all due reminders and reports changed actions without exposing values`, () => {
    function reminder(minutes: number, text: string) {
      const tests: Predicate[] = [{ field: "wait.minutes", op: "gte", value: minutes }];
      if (event === "slowRequest") tests.push({ field: "request.kind", op: "equal", value: "tool" });
      return hookRuleSchema.parse({
        ...note,
        event,
        id: `wait-${minutes}`,
        tests: [tests],
        actions: [{ type: "note", text }],
      });
    }
    const sample = {
      event,
      hasTurn: event === "slowTurn",
      requestKind: event === "slowRequest" ? "tool" as const : undefined,
      waitMinutes: 10,
    };
    const first = reminder(5, "private warning");
    const second = reminder(10, "private escalation");
    const later = reminder(15, "private follow-up");
    const savedConfig = { rules: [], hookRules: [first, second, later], actionLists: [] };
    const draftConfig = { ...savedConfig, hookRules: [reminder(5, "updated warning"), later] };
    const comparison = compareObservedDraft({ savedConfig, draftConfig, templates: [], sample });
    assert.deepEqual(comparison.saved, {
      state: "due",
      rules: [{ id: first.id, steps: ["note"] }, { id: second.id, steps: ["note"] }],
    });
    assert.deepEqual(comparison.draft, { state: "due", rules: [{ id: first.id, steps: ["note"] }] });
    assert.deepEqual(comparison.changes, [
      { kind: "dueChanged", ruleId: first.id },
      { kind: "parametersChanged", ruleId: first.id, step: 1 },
      { kind: "dueChanged", ruleId: second.id },
    ]);
    assert.deepEqual(compareObservedRules(savedConfig, [], { ...sample, waitMinutes: 0 }), { state: "none" });
  });
}

test("observed draft reports the affected step without exposing private arguments or internal IDs", () => {
  const savedConfig = doneConfig();
  const draftConfig = doneConfig();
  const [draftRule] = draftConfig.hookRules;
  draftRule.actions = [{ type: "note", stepId: "edited", text: "private draft text" }];
  const comparison = compareObservedDraft({ savedConfig, draftConfig, templates: [], sample: completed });
  const match = { state: "match", id: note.id, steps: ["note"] };
  assert.deepEqual(comparison, {
    saved: match,
    draft: match,
    changes: [{ kind: "parametersChanged", step: 1 }],
  });

  const [noteAction] = note.actions;
  const template = { id: "named-note", name: "Named note", action: noteAction };
  draftRule.actions = [{ ...noteAction, stepId: "copied", shortcutId: template.id }];
  const bound = compareObservedDraft({ savedConfig, draftConfig, templates: [template], sample: completed });
  assert.deepEqual(bound.changes, []);
});

test("editing the default recovery rule preserves compact and the default completion mode", () => {
  const [defaultRule] = DEFAULT_RECOVERY_RULES;
  const savedConfig: HookConfig = { rules: [defaultRule], hookRules: [], actionLists: [] };
  const actions = editableActions(defaultRule.actions);
  for (const action of actions) {
    if (action.type === "continue") action.completion = "turn_finished";
  }
  const edited = {
    ...defaultRule,
    displayName: "Renamed recovery",
    actions,
  };
  const draftConfig = { ...savedConfig, rules: [edited] };
  const sample = { ...failed, errorCode: LIMIT_CODE };
  const comparison = compareObservedDraft({ savedConfig, draftConfig, templates: [], sample });
  assert.equal(comparison.saved.state, "match");
  assert.deepEqual(comparison.saved, comparison.draft);
  assert.deepEqual(comparison.changes, []);
});

test("observed draft distinguishes changed order, new steps, removed steps and replacement actions", () => {
  const first: HookAction = { type: "note", text: "first" };
  const second: HookAction = { type: "note", text: "second" };
  const prompt: HookAction = { type: "prompt", prompt: "private prompt" };
  const config = (actions: HookAction[]): HookConfig => ({
    rules: [],
    hookRules: [{ ...note, workspaceIds: [completed.workspaceId], actions }],
    actionLists: [],
  });
  const savedConfig = config([first, second]);
  function compare(actions: HookAction[]) {
    return compareObservedDraft({ savedConfig, draftConfig: config(actions), templates: [], sample: completed }).changes;
  }
  assert.deepEqual(compare([second, first]), [{ kind: "reordered" }]);
  assert.deepEqual(compare([first, second, prompt]), [{ kind: "added", step: 3 }]);
  assert.deepEqual(compare([first]), [{ kind: "removed", step: 2 }]);
  assert.deepEqual(compare([first, prompt]), [{ kind: "typeChanged", step: 2 }]);
});

test("observed draft distinguishes a new shared chain reference from edits inside the same chain", () => {
  function withSharedNote(actionListId: string, text: string): HookConfig {
    const rule = { ...note, actions: [], actionListId };
    const chain = {
      id: actionListId,
      name: "Shared notes",
      revision: 1,
      actions: [{ type: "note" as const, text }],
    };
    return { rules: [], hookRules: [rule], actionLists: [chain] };
  }
  const savedConfig = withSharedNote("saved-chain", "private note");
  const compare = (draftConfig: HookConfig) =>
    compareObservedDraft({ savedConfig, draftConfig, templates: [], sample: completed }).changes;
  assert.deepEqual(compare(withSharedNote("other-chain", "private note")), [{ kind: "listChanged" }]);
  assert.deepEqual(compare(withSharedNote("saved-chain", "edited note")), [{ kind: "parametersChanged", step: 1 }]);
  assert.deepEqual(compare(doneConfig([[hidden]])), []);
  assert.deepEqual(compare(doneConfig([[no]])), [{ kind: "ruleChanged" }]);
});

test("uses ordered three-valued short-circuiting and does not read redaction as absence", () => {
  const decide = (groups: Predicate[][]) => compareObservedRules(doneConfig(groups), [], completed).state;
  assert.equal(decide([[hidden], [yes]]), "match");
  assert.equal(decide([[yes], [hidden]]), "match");
  assert.equal(decide([[hidden, no]]), "none");
  assert.equal(decide([[no, hidden]]), "none");
  assert.equal(decide([[hidden]]), "unknown");
  assert.equal(decide([[hiddenRegex], [yes]]), "unknown");
  assert.equal(decide([[yes], [hiddenRegex]]), "match");
});

test("hard regex budget exhaustion preserves runtime OR and AND order", () => {
  const decide = (groups: Predicate[][]) =>
    compareObservedRules(doneConfig(groups), [], completed, true, new RegexWorkBudget(0)).state;
  assert.equal(decide([[yes], [regex]]), "match");
  assert.equal(decide([[regex], [yes]]), "unknown");
  assert.equal(decide([[no, regex]]), "none");
  assert.equal(decide([[regex, no]]), "unknown");
  const rules = [{ ...note, id: "first", tests: [[{ ...regex, value: "^other$" }]] }, note];
  assert.equal(compareObservedRules({ ...doneConfig(), hookRules: rules }, [], completed, true, new RegexWorkBudget(0)).state, "unknown");
});

test("respects event, old recovery provider, conditional recovery, and workspace scope separately", () => {
  const withRules = (...rules: HookConfig["rules"]): HookConfig => ({rules, hookRules: [], actionLists: []});
  assert.equal(compareObservedRules(withRules({ ...fallback, providers: ["other"] }), [], failed).state, "none");
  assert.equal(compareObservedRules(withRules({ ...fallback, providers: ["other"], conditions: [[yes]] }), [], failed).state, "match");
  assert.equal(compareObservedRules(withRules({ ...fallback, providers: ["other"], workspaceIds: ["other"], conditions: [[yes]] }), [], failed).state, "none");
  assert.equal(compareObservedRules({ ...doneConfig(), hookRules: [{ ...note, providers: ["other"], tests: [[yes]] }] }, [], completed).state, "none");
});

test("distinguishes production-isolated binding failures and selected invalid actions", () => {
  const badNamed = { ...note, id: "broken-named", actions: [{ ...note.actions[0], shortcutId: "removed" }] };
  const missingChain = { ...note, id: "broken-chain", actionListId: "deleted", actions: [] };
  const withRules = (...rules: HookConfig["hookRules"]): HookConfig => ({rules: [], hookRules: rules, actionLists: []});
  assert.equal(compareObservedRules(withRules(badNamed, note), [], completed).state, "match");
  assert.equal(compareObservedRules(withRules(missingChain, note), [], completed).state, "unknown");
  assert.equal(compareObservedRules(withRules({ ...missingChain, providers: ["other"] }, note), [], completed).state, "match");
  assert.equal(compareObservedRules(withRules(note, note), [], completed).state, "unknown");
});

test("normalized limit evidence is constrained to the default matcher and never supplies raw facts", () => {
  const withRules = (...rules: HookConfig["rules"]): HookConfig => ({rules, hookRules: [], actionLists: []});
  const policy = DEFAULT_RECOVERY_RULES[0];
  const sample = (status: "matched" | "not-matched" | "unverified") =>
    ({ ...failed, limitCodeEvidence: {semantics: "codex-limit-legacy-token-v1" as const, status} });
  const matched = compareObservedRules(withRules(policy, fallback), [], sample("matched"));
  assert.equal(matched.state === "match" && matched.id, policy.id);
  const notMatched = compareObservedRules(withRules(policy, fallback), [], sample("not-matched"));
  assert.equal(notMatched.state === "match" && notMatched.id, fallback.id);
  assert.equal(compareObservedRules(withRules(policy, fallback), [], sample("unverified")).state, "unknown");
  assert.equal(compareObservedRules(withRules({ ...policy, trigger: { ...policy.trigger, messageContains: ["foo"] } }, fallback), [], sample("not-matched")).state, "unknown");
  const raw: Predicate = {field: "outcome.error.code", op: "equal", value: "original"};
  const tests = withRules({ ...policy, conditions: [[raw]] });
  assert.equal(compareObservedRules(tests, [], sample("matched")).state, "unknown");
  assert.equal(compareObservedRules(tests, [], { ...sample("matched"), errorCode: "different" }).state, "none");
  assert.equal(compareObservedRules(tests, [], { ...sample("matched"), errorCode: "original" }).state, "match");
  assert.equal(compareObservedRules(withRules({ ...policy, conditions: [[{field: "outcome.error.code", op: "not_exists", value: ""}]] }), [], sample("not-matched")).state, "unknown");
  const exists = withRules({ ...policy, conditions: [[{field: "outcome.error.code", op: "exists", value: ""}]] });
  assert.equal(compareObservedRules(exists, [], sample("matched")).state, "unknown");
  assert.equal(compareObservedRules(exists, [], { ...sample("matched"), errorCode: "original" }).state, "match");
  const membership = withRules({ ...policy, conditions: [[{field: "outcome.error.code", op: "in", value: ["original"]}]] });
  assert.notEqual(compareObservedRules(membership, [], { ...sample("matched"), errorCode: "original" }).state, "match");
  const translated = withRules({ ...policy, conditions: [[yes, {field: "error.code", op: "equal", value: "session_turn_limit_exceeded"}]] }, fallback);
  const translatedNo = compareObservedRules(translated, [], sample("not-matched"));
  assert.equal(translatedNo.state === "match" && translatedNo.id, fallback.id);
  const changed = withRules({ ...policy, conditions: [[yes, {field: "error.code", op: "equal", value: "something_else"}]] }, fallback);
  assert.equal(compareObservedRules(changed, [], sample("not-matched")).state, "unknown");

});

test("marks missing stable turn exclusively for a selected completed non-model rule", () => {
  assert.deepEqual(compareObservedRules(doneConfig(), [], { ...completed, hasTurn: false }),
    {state: "match", id: note.id, steps: ["note"], runtimeBlock: "missing-turn-id"});
  const model = hookRuleSchema.parse({ ...note, workspaceIds: ["workspace"], actions: [{type: "prompt", prompt: "fixture"}] });
  assert.deepEqual(compareObservedRules({ ...doneConfig(), hookRules: [model] }, [], { ...completed, hasTurn: false }),
    {state: "match", id: note.id, steps: ["prompt"]});
});


test("charges a possible second failure candidate only after a regex-visited false result", () => {
  class Meter extends RegexWorkBudget {
    used = 0;
    override spend(work: number) { this.used += work; return super.spend(work); }
  }
  const first = { ...fallback, id: "first", conditions: [[regex, no]] };
  const config = {rules: [first, fallback], hookRules: [], actionLists: []};
  const meter = new Meter();
  assert.equal(compareObservedRules(config, [], failed, true, meter).state, "match");
  assert.ok(meter.used > 0 && meter.used % 2 === 0);
  const onePass = meter.used / 2;
  assert.equal(compareObservedRules(config, [], failed, true, new RegexWorkBudget(onePass)).state, "unknown");
  assert.equal(compareObservedRules(config, [], failed, true, new RegexWorkBudget(meter.used)).state, "match");
  const winningFirst = { ...config, rules: [{ ...first, conditions: [[regex]] }, fallback] };
  const matched = compareObservedRules(winningFirst, [], failed, true, new RegexWorkBudget(onePass));
  assert.equal(matched.state === "match" && matched.id, "first");
  const rawRegex = {field: "outcome.error.code", op: "regex" as const, value: "^original$"};
  const rawConfig = { ...config, rules: [{ ...first, conditions: [[rawRegex]] }, fallback] };
  assert.equal(compareObservedRules(rawConfig, [], { ...failed, errorCode: "original" }, true, new RegexWorkBudget(0)).state, "unknown");
  const projected = compareObservedRules(rawConfig, [], { ...failed, errorCode: "original" });
  assert.equal(projected.state === "match" && projected.id, "first");
});
