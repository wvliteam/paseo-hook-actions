import assert from "node:assert/strict";
import test from "node:test";
import { compareObservedRules } from "../client/observed-rule-preview";
import { hookRuleSchema, type HookConfig } from "../shared/hook-actions";
import type { Predicate } from "../shared/event-catalog";
import { RegexWorkBudget } from "../shared/safe-regex";
import { DEFAULT_RECOVERY_RULES } from "../shared/rules";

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
