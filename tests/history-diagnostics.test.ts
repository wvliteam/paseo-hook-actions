import test from "node:test";
import assert from "node:assert/strict";
import { diagnosticJson, failureCategory, historyBoundary } from "../client/history-diagnostics";
import type { Execution } from "../shared/hook-actions";

const privateText = "provider-private-content";
const row: Execution = {
  id: privateText, ruleId: "rule-7", event: "completed", state: "failed", source: "event", startedAt: 100, updatedAt: 130,
  turnId: privateText, configHash: privateText, actionListId: privateText, reason: privateText,
  permission: { requestId: privateText, submission: "not_sent", decision: "option", option: privateText },
  steps: [
    { type: "note", stepId: privateText, state: "ok", submission: "accepted", durationMs: 0 },
    { type: "notify", stepId: privateText, deliveryId: privateText, state: privateText, failed: true, durationMs: 28 },
    { type: privateText, state: "未提交" },
  ],
};

test("local history range accepts open, inclusive day and minute boundaries and rejects calendar rollover", () => {
  assert.equal(historyBoundary(" ", false), undefined);
  assert.equal(historyBoundary("2024-02-29", false), new Date(2024, 1, 29).getTime());
  assert.equal(historyBoundary("2024-02-29", true), new Date(2024, 2, 1).getTime() - 1);
  assert.equal(historyBoundary("2024-02-29 10:30", true), new Date(2024, 1, 29, 10, 31).getTime() - 1);
  for (const invalid of ["2025-02-29", "2024-13-12", "2024-12-31 24:00", "2024-12-01 03:60", "2024-1-2", "not a date"]) {
    assert.ok(Number.isNaN(historyBoundary(invalid, false)), invalid);
  }
});

test("diagnostics project only known result fields and preserve zero versus unmeasured durations", () => {
  const json = diagnosticJson([row], true, false);
  assert.ok(!json.includes(privateText));
  const summary = JSON.parse(json);
  assert.equal(summary.partial, true);
  assert.equal(summary.hasMore, false);
  assert.equal(summary.records[0].failure, "notification");
  assert.deepEqual(summary.records[0].steps, [
    { type: "note", result: "accepted", durationMs: 0, submission: "accepted" },
    { type: "notify", result: "failed", durationMs: 28 }, { type: "unknown", result: "not_sent" },
  ]);
});

test("failure categories use recorded evidence and never guess based on a later unsubmitted step", () => {
  assert.equal(failureCategory(row), "notification");
  assert.equal(failureCategory({ ...row, reason: "different" }), "notification");
  assert.equal(failureCategory({ ...row, state: "uncertain" }), undefined);
  assert.equal(failureCategory({ ...row, steps: [{ ...row.steps[1], failed: undefined }] }), "other");
  assert.equal(failureCategory({ ...row, steps: [{ type: "continue", state: "ended", observation: { outcome: "failed" } }] }), "turn");
});

test("diagnostics distinguish step results and permission submission without copying free text", () => {
  const steps = ["已加入请求", "未应用", "未提交", privateText].map(state => ({ type: "env", state }));
  const redacted = JSON.parse(diagnosticJson([{ ...row, state: "settled", steps, permission: {
    submission: "unknown", requestId: privateText, final: { behavior: "allow", selectedActionId: privateText },
  } }], false, false)).records[0];
  assert.deepEqual(redacted.permission, { submission: "unknown", resolved: true });
  assert.deepEqual(redacted.steps.map((s: { result: string }) => s.result), ["applied", "not_applied", "not_sent", "unknown"]);
  assert.ok(!JSON.stringify(redacted).includes(privateText));
});

test("local history bounds cover repeated minutes and dates with skipped midnight", () => {
  const tz = process.env.TZ;
  try {
    process.env.TZ = "America/New_York";
    assert.equal(historyBoundary("2026-11-01 01:30", false), Date.parse("2026-11-01T05:30:00Z"));
    assert.equal(historyBoundary("2026-11-01 01:30", true), Date.parse("2026-11-01T06:30:59.999Z"));
    assert.ok(Number.isNaN(historyBoundary("2026-03-08 02:15", false)));
    process.env.TZ = "America/Sao_Paulo";
    assert.equal(historyBoundary("2018-11-04", false), Date.parse("2018-11-04T03:00:00Z"));
    assert.equal(historyBoundary("2018-11-04", true), Date.parse("2018-11-05T01:59:59.999Z"));
  } finally {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
});
