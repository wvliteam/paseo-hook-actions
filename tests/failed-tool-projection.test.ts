import assert from "node:assert/strict";
import test from "node:test";
import { testPredicate } from "../shared/event-catalog";
import { failedToolDetails } from "../shared/event-projection";
import { renderActions } from "../shared/hook-actions";

test("tool failure match fields preserve the whole bounded value, not a matching prefix", () => {
  const prefix = "a".repeat(4000);
  const suffix = "END";
  const command = prefix + suffix;
  const facts = failedToolDetails({ detail: { command }, error: "a".repeat(65536 - suffix.length) + suffix });
  assert.equal(facts["tool.command"], command);
  assert.equal(testPredicate({ field: "tool.command", op: "contains", value: suffix }, facts, "toolFailed"), true);
  assert.equal(testPredicate({ field: "tool.command", op: "equal", value: prefix }, facts, "toolFailed"), false);
  assert.equal((facts["tool.error.message"] as string).length, 65536);
});

test("over-limit tool text is invalid rather than absent or a prefix match", () => {
  const facts = failedToolDetails({ detail: { command: "marker" + "a".repeat(65536) } });
  assert.deepEqual(facts["tool.command"], { invalid: true });
  assert.equal(testPredicate({ field: "tool.command", op: "contains", value: "marker" }, facts, "toolFailed"), false);
  assert.equal(testPredicate({ field: "tool.command", op: "not_exists", value: "" }, facts, "toolFailed"), false);
  assert.equal(testPredicate({ field: "tool.command", op: "not_exists", value: "" }, failedToolDetails({}), "toolFailed"), true);
});

test("input summary limits both projected fields and serialized size without cutting JSON", () => {
  const escapes = '"\\\n'.repeat(1000);
  const details = { type: "execution", command: escapes, cwd: escapes, filePath: escapes, url: escapes, query: "safe" };
  const summary = failedToolDetails({ detail: details })["tool.inputSummary"] as string;
  assert.ok(summary.length <= 4000);
  assert.deepEqual(JSON.parse(summary), { type: "execution", command: escapes.slice(0, 1000), query: "safe" });
});

test("full tool facts still render bounded, valid action text without changing match evidence", () => {
  const prefix = "a".repeat(3999);
  const original = prefix + "🍀 tail";
  const facts = failedToolDetails({ detail: { command: original } });
  const [note] = renderActions([{ type: "note", text: "{{tool.command}}", substitute: true }], facts, "toolFailed");
  assert.equal(note.text, prefix);
  assert.equal(facts["tool.command"], original);
  assert.equal(testPredicate({ field: "tool.command", op: "contains", value: "tail" }, facts, "toolFailed"), true);
});
