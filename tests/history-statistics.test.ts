import assert from "node:assert/strict";
import test from "node:test";
import {
  averageStepDuration,
  orderRuleStatistics,
  readRuleStatistics,
  type RuleStatistics,
} from "../client/history-statistics";
import type { Execution } from "../shared/hook-actions";

const record: Execution = {
  id: "first",
  event: "completed",
  source: "event",
  ruleId: "notify",
  state: "confirmed",
  reason: "private-provider-message",
  turnId: null,
  configHash: "private-config",
  startedAt: 100,
  updatedAt: 130,
  steps: [{ type: "note", state: "ok", durationMs: 0 }],
};

test("rule statistics include all records but count only classified outcomes and measured durations", async () => {
  const loaded = [
    record,
    {
      ...record,
      id: "accepted",
      steps: [{ type: "command", state: "sent", completion: "accepted", submission: "accepted" }],
    },
    { ...record, id: "waiting", state: "pending", steps: [] },
    { ...record, id: "skipped", ruleId: "other", state: "skipped", steps: [] },
    { ...record, id: "canceled", ruleId: "other", state: "canceled", steps: [] },
  ] satisfies Execution[];
  const result = await readRuleStatistics({
    loadedPages: [
      { records: loaded, nextCursor: "older" },
      { records: [{ ...record, id: "resolved", state: "settled", steps: [] }], nextCursor: "last" },
    ],
    signal: new AbortController().signal,
    loadNextPage: async cursor => {
      assert.equal(cursor, "last");
      return {
        records: [{
          ...record,
          id: "failed",
          state: "failed",
          steps: [
            { type: "note", state: "ok", durationMs: 12 },
            { type: "notify", state: "failed", failed: true, durationMs: 48 },
          ],
        }],
        nextCursor: null,
      };
    },
  });
  assert.deepEqual(result, {
    partial: false,
    rules: [
      {
        ruleId: "notify",
        total: 5,
        skipped: 0,
        confirmed: 1,
        failed: 1,
        failureCounts: { notification: 1 },
        measuredSteps: 3,
        durationMs: 60,
      },
      {
        ruleId: "other",
        total: 2,
        skipped: 2,
        confirmed: 0,
        failed: 0,
        failureCounts: {},
        measuredSteps: 0,
        durationMs: 0,
      },
    ],
  });
});

test("each failed execution contributes one category per rule across pages", async () => {
  const failedTurn: Execution = {
    ...record,
    state: "failed",
    steps: [
      { type: "prompt", state: "ended", observation: { outcome: "failed" } },
      { type: "notify", state: "failed", failed: true },
    ],
  };
  const { rules } = await readRuleStatistics({
    loadedPages: [{
      records: [
        failedTurn,
        { ...failedTurn, id: "uncertain", state: "uncertain" },
        { ...failedTurn, id: "legacy", steps: [] },
      ],
      nextCursor: "older",
    }],
    signal: new AbortController().signal,
    loadNextPage: async () => ({
      records: [
        { ...failedTurn, id: "earlier-turn" },
        { ...failedTurn, id: "another-rule", ruleId: "retry" },
      ],
      nextCursor: null,
    }),
  });
  const [notify, retry] = rules;
  assert.deepEqual(notify.failureCounts, { turn: 2, other: 1 });
  assert.equal(notify.failed, 3);
  assert.deepEqual(retry.failureCounts, { turn: 1 });
  assert.equal(retry.failed, 1);
});

test("ordering preserves first appearance on ties and puts unmeasured steps after zero duration", () => {
  const pending: RuleStatistics = {
    ruleId: "pending",
    total: 1,
    skipped: 0,
    confirmed: 0,
    failed: 0,
    failureCounts: {},
    measuredSteps: 0,
    durationMs: 0,
  };
  const instant = { ...pending, ruleId: "instant", confirmed: 1, measuredSteps: 1 };
  const notifications = {
    ...pending,
    ruleId: "notifications",
    total: 2,
    failed: 2,
    failureCounts: { notification: 2 },
    measuredSteps: 4,
    durationMs: 5,
  };
  const startup = {
    ...pending,
    ruleId: "startup",
    failed: 1,
    failureCounts: { startup: 1 },
    measuredSteps: 3,
    durationMs: 4,
  };
  const rules = Object.freeze([pending, instant, notifications, startup]);
  assert.equal(averageStepDuration(pending), undefined);
  assert.equal(averageStepDuration(instant), 0);
  assert.equal(averageStepDuration(startup), 4 / 3);
  assert.deepEqual(orderRuleStatistics(rules, "failed"), [notifications, startup, pending, instant]);
  assert.deepEqual(orderRuleStatistics(rules, "duration"), [startup, notifications, instant, pending]);
  assert.deepEqual(orderRuleStatistics(rules, "recent"), [pending, instant, notifications, startup]);
});

test("a gap after the loaded pages leaves a partial summary and stops pagination", async () => {
  const result = await readRuleStatistics({
    loadedPages: [{ records: [record], nextCursor: "older" }],
    signal: new AbortController().signal,
    loadNextPage: async cursor => {
      assert.equal(cursor, "older");
      return { records: [{ ...record, id: "older" }], partial: true, nextCursor: null };
    },
  });
  assert.equal(result.partial, true);
  assert.equal(result.rules[0].total, 2);
});
