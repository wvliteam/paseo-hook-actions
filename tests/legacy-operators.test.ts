import assert from "node:assert/strict";
import test from "node:test";
import { conditionGroupsSchema, failureOperators, matchConditions, type RuleCondition } from "../shared/conditions";
import { errorCodes } from "../shared/error";
import { recoveryRulesSchema } from "../shared/rules";
import { matchRecoveryRule } from "../server/recovery";
import type { Facts } from "../shared/event-catalog";

const group = (field: string, op: RuleCondition["op"], value: RuleCondition["value"] = "") => [[{ field, op, value }]];

test("legacy failure fields offer in and presence operators without changing other field operators", () => {
  for (const field of ["provider", "error.code", "error.message"]) {
    assert.deepEqual(failureOperators(field).map(option => option.value), ["equal", "not_equal", "contains", "wildcard", "regex", "in", "exists", "not_exists"]);
  }
  assert.equal(failureOperators("agent.title").some(option => option.value === "in"), false);
});

test("legacy in requires a nonempty list of nonempty strings and round-trips typed lists", () => {
  for (const field of ["provider", "error.code", "error.message"]) {
    const parsed = conditionGroupsSchema.parse(group(field, "in", ["first", "second,with-comma"]));
    assert.deepEqual(JSON.parse(JSON.stringify(parsed)), group(field, "in", ["first", "second,with-comma"]));
    for (const value of [[], [""], [" "], ["valid", ""], "codex", 1, null, ["valid", 2]]) {
      assert.equal(conditionGroupsSchema.safeParse([[{ field, op: "in", value }]]).success, false);
    }
    for (const op of ["exists", "not_exists"] as const) {
      assert.equal(conditionGroupsSchema.safeParse([[{ field, op }]]).success, true);
    }
  }
});

test("provider and error.message in use whole case-sensitive values", () => {
  const providers = conditionGroupsSchema.parse(group("provider", "in", ["codex", "claude"]));
  assert.equal(matchConditions(providers, "claude", "failure", []), true);
  assert.equal(matchConditions(providers, "Codex", "failure", []), false);
  assert.equal(matchConditions(providers, "codex-next", "failure", []), false);
  const messages = conditionGroupsSchema.parse(group("error.message", "in", ["try later", "busy, retry"]));
  assert.equal(matchConditions(messages, "codex", "busy, retry", []), true);
  assert.equal(matchConditions(messages, "codex", "TRY LATER", []), false);
  assert.equal(matchConditions(messages, "codex", "please try later", []), false);
});

test("error.code in checks every normalized code plus complete text tokens", () => {
  const conditions = conditionGroupsSchema.parse(group("error.code", "in", ["turn_limit", "rate.limit+"]));
  assert.equal(matchConditions(conditions, "codex", "failure", ["busy", "turn_limit"]), true);
  assert.equal(matchConditions(conditions, "codex", "failed: (rate.limit+)", []), true);
  assert.equal(matchConditions(conditions, "codex", "turn_limit_extra", []), false);
  assert.equal(matchConditions(conditions, "codex", "xturn_limit", []), false);
  assert.equal(matchConditions(conditions, "codex", "TURN_LIMIT", []), false);
  const message = JSON.stringify({ code: "outer", error: { code: "turn_limit" } });
  assert.equal(matchConditions(conditions, "codex", message, [...errorCodes({ message })]), true);
  assert.equal(matchConditions(group("error.code", "in", []), "codex", "turn_limit", []), false);
  assert.equal(matchConditions(group("error.code", "in", [""]), "codex", "turn_limit", []), false);
});

test("legacy presence uses supplied valid evidence and distinguishes missing normalized code", () => {
  assert.equal(matchConditions(group("provider", "exists"), "codex", "failure", []), true);
  assert.equal(matchConditions(group("provider", "not_exists"), "codex", "failure", []), false);
  assert.equal(matchConditions(group("error.message", "exists"), "codex", "", []), true);
  assert.equal(matchConditions(group("error.message", "not_exists"), "codex", "", []), false);
  assert.equal(matchConditions(group("error.code", "exists"), "codex", "failure", ["busy", "limit"]), true);
  assert.equal(matchConditions(group("error.code", "not_exists"), "codex", "plain failure", []), true);
  assert.equal(matchConditions(group("error.code", "exists"), "codex", "plain failure", []), false);
  assert.equal(matchConditions(group("error.code", "exists"), "codex", "failure", [], { "outcome.error.code": "structured" }), true);
});

test("legacy presence never treats unknown, invalid or unavailable evidence as missing", () => {
  for (const op of ["exists", "not_exists"] as const) {
    assert.equal(matchConditions(group("provider", op), "", "failure", []), false);
    assert.equal(matchConditions(group("error.message", op), "codex", undefined as unknown as string, []), false);
    for (const field of ["provider", "error.code", "error.message"]) {
      assert.equal(matchConditions(group(field, op), "codex", "failure", [], { [field]: { invalid: true } }), false);
    }
    for (const facts of [
      { "outcome.kind": "completed" },
      { "outcome.error.code": { invalid: true } },
      { "error.message": { invalid: true } },
    ] as Facts[]) {
      assert.equal(matchConditions(group("error.code", op), "codex", "failure", [], facts), false);
    }
    assert.equal(matchConditions(group("error.code", op), "codex", undefined as unknown as string, []), false);
    assert.equal(matchConditions(group("error.code", op), "codex", "failure", [42] as unknown as string[]), false);
  }
});

test("old equality, inequality and text operators retain their behavior", () => {
  assert.equal(matchConditions(group("error.code", "equal", "limit"), "codex", "failure (limit)", []), true);
  assert.equal(matchConditions(group("error.code", "equal", "limit"), "codex", "failure limit_suffix", []), false);
  assert.equal(matchConditions(group("error.code", "not_equal", "limit"), "codex", "failure", []), false);
  assert.equal(matchConditions(group("error.code", "not_equal", "limit"), "codex", "failure", ["busy", "limit"]), false);
  assert.equal(matchConditions(group("error.code", "not_equal", "limit"), "codex", "failure", ["busy"]), true);
  assert.equal(matchConditions(group("error.message", "contains", "try later"), "codex", "Please TRY LATER", []), true);
  assert.equal(matchConditions(group("error.message", "wildcard", "error [x].*"), "codex", "error [x].detail", []), true);
  assert.equal(matchConditions(group("error.message", "regex", "["), "codex", "failure", []), false);
});

test("new operators participate in real first-match failure-rule selection", () => {
  const rules = recoveryRulesSchema.parse([
    { id: "specific", enabled: true, providers: ["*"], trigger: { errorCodes: [], messageContains: [] },
      conditions: [[{ field: "provider", op: "in", value: ["codex", "claude"] }, { field: "error.code", op: "in", value: ["limit", "busy"] }]],
      actions: [{ type: "note", text: "specific" }] },
    { id: "missing-code", enabled: true, providers: ["*"], trigger: { errorCodes: [], messageContains: [] },
      conditions: [[{ field: "error.code", op: "not_exists" }]], actions: [{ type: "note", text: "missing" }] },
  ]);
  assert.equal(matchRecoveryRule(rules, "claude", { code: "busy", message: "failure" })?.id, "specific");
  assert.equal(matchRecoveryRule(rules, "codex", { message: "failure without code" })?.id, "missing-code");
  assert.equal(matchRecoveryRule(rules, "other", { code: "busy", message: "failure" }), undefined);
});
