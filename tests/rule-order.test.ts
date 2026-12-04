import assert from "node:assert/strict";
import { test } from "node:test";
import { isRuleDragDisabled, moveRuleToIndex, ruleDropTarget } from "../client/rule-order";

test("moving a rule inserts it at its global priority and preserves all other rules", () => {
  const rules = [{ id: "first" }, { id: "hidden" }, { id: "last" }];
  const moved = moveRuleToIndex(rules, "first", 2);
  assert.deepEqual(moved.map(rule => rule.id), ["hidden", "last", "first"]);
  assert.deepEqual(moveRuleToIndex(moved, "first", 0), rules);
  assert.deepEqual(rules.map(rule => rule.id), ["first", "hidden", "last"]);
  assert.equal(moved[2], rules[0]);
});

test("stale rules, invalid positions and unchanged priorities leave the draft untouched", () => {
  const rules = [{ id: "first" }, { id: "last" }];
  for (const target of [-1, 2, 0.5, NaN, 0]) assert.equal(moveRuleToIndex(rules, "first", target), rules);
  assert.equal(moveRuleToIndex(rules, "deleted", 1), rules);
});

test("a tall dragged card can reach either end of a variable-height list", () => {
  const frames = [{ id: "tall", y: 0, height: 300 }, { id: "short", y: 312, height: 48 }, { id: "last", y: 372, height: 60 }];
  assert.equal(ruleDropTarget(frames, "tall", 1000).id, "last");
  assert.equal(ruleDropTarget(frames, "last", -1000).id, "tall");
  assert.equal(ruleDropTarget(frames, "tall", 0).id, "tall");
});

test("filtered drop targets select the visible neighbor while insertion retains hidden rules", () => {
  const frames = [{ id: "first", y: 20, height: 80 }, { id: "last", y: 112, height: 80 }];
  const target = ruleDropTarget(frames, "first", 92);
  const rules = [{ id: "first" }, { id: "hidden" }, { id: "last" }];
  assert.equal(target.after, true);
  assert.deepEqual(moveRuleToIndex(rules, "first", rules.findIndex(rule => rule.id === target.id)).map(rule => rule.id), ["hidden", "last", "first"]);
  assert.deepEqual(ruleDropTarget([], "first", 100), { id: "first", offset: 0, after: false });
});

test("isRuleDragDisabled disables dragging when filtered, blocked, or under two rules", () => {
  assert.equal(isRuleDragDisabled({ ruleCount: 2, hasFilters: false }), false);
  assert.equal(isRuleDragDisabled({ ruleCount: 3, hasFilters: false, blocked: false }), false);

  assert.equal(isRuleDragDisabled({ ruleCount: 3, hasFilters: true }), true);
  assert.equal(isRuleDragDisabled({ ruleCount: 0, hasFilters: false }), true);
  assert.equal(isRuleDragDisabled({ ruleCount: 1, hasFilters: false }), true);
  assert.equal(isRuleDragDisabled({ ruleCount: 3, hasFilters: false, blocked: true }), true);
});
