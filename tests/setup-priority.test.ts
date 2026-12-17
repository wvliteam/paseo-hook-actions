import assert from "node:assert/strict";
import test from "node:test";
import { firstNoteRule } from "../shared/setup-health";
import { setupPriority } from "../shared/setup-priority";
import type { HookRule } from "../shared/hook-actions";

const first = firstNoteRule("chosen", []);
const earlier: HookRule = { ...first, id: "earlier", enabled: true };
const evaluate = (rule: HookRule, complete = true) =>
  setupPriority({ rules: [], hookRules: [rule], actionLists: [], targets: [] }, [], first, complete);

test("setup priority confirms only known matching earlier rules", () => {
  assert.deepEqual(evaluate(earlier), { kind: "shadowed", ruleId: "earlier" });
  assert.deepEqual(evaluate({ ...earlier, tests: [[{ field: "workspace.id", op: "equal", value: "chosen" }]] }),
    { kind: "shadowed", ruleId: "earlier" });
  assert.deepEqual(evaluate({ ...earlier, workspaceIds: ["other"] }), { kind: "clear" });
  assert.deepEqual(evaluate({ ...earlier, enabled: false }), { kind: "clear" });
  assert.deepEqual(evaluate({ ...earlier, event: "canceled" }), { kind: "clear" });
  assert.equal(first.enabled, false);
});

test("setup priority distinguishes unknown provider, fields and unavailable rules", () => {
  assert.deepEqual(evaluate({ ...earlier, providers: ["codex"] }), { kind: "possible", ruleId: "earlier" });
  assert.deepEqual(evaluate({ ...earlier, tests: [[{ field: "agent.title", op: "not_exists", value: null }]] }),
    { kind: "possible", ruleId: "earlier" });
  assert.deepEqual(evaluate(earlier, false), { kind: "unknown" });
});
