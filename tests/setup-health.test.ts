import assert from "node:assert/strict";
import test from "node:test";
import { readSetupHealth } from "../server/setup-health";
import { settingsSchema } from "../shared/contracts";
import { hookMatches } from "../shared/hook-actions";
import { firstNoteRule } from "../shared/setup-health";

test("read-only setup check reports effective toggle and hides read errors", async () => {
  for (const enabled of [true, false]) {
    const values = settingsSchema.parse({ enabled });
    assert.deepEqual(await readSetupHealth({ readSettings: async () => values }), { effective: "ready", enabled });
  }
  assert.deepEqual(await readSetupHealth({ readSettings: async () => { throw Error("local path / credentials"); } }),
    { effective: "unavailable" });
});

test("first-rule draft is disabled, unique, one-workspace and timeline-only", () => {
  const rule = firstNoteRule("workspace-one", ["first-workspace-note", "first-workspace-note-2"], "A local note");
  assert.equal(rule.id, "first-workspace-note-3");
  assert.deepEqual(rule.workspaceIds, ["workspace-one"]);
  assert.equal(rule.event, "completed");
  assert.equal(rule.enabled, false);
  assert.deepEqual(rule.actions.map(action => action.type), ["note"]);
  assert.equal(hookMatches(rule, "completed", "codex", "workspace-one"), false);
  assert.equal(hookMatches({ ...rule, enabled: true }, "completed", "codex", "workspace-one"), true);
  assert.equal(hookMatches({ ...rule, enabled: true }, "completed", "codex", "another"), false);
  assert.equal(hookMatches({ ...rule, enabled: true }, "canceled", "codex", "workspace-one"), false);
  assert.throws(() => firstNoteRule("", []));
});
