import assert from "node:assert/strict";
import test from "node:test";
import { settingsSchema } from "../shared/contracts";
import type { Execution } from "../shared/hook-actions";
import {
  advancedDraftEqual,
  advancedDraftFromSettings,
  reconcileAdvancedDraft,
  reconcileStandaloneDraft,
} from "../client/settings-draft";
import { classifyExecutionRecord, matchesExecutionFilter } from "../client/status-classification";

test("reconcileStandaloneDraft isolates independent settings forms and flags only true external conflicts", () => {
  const initial = settingsSchema.parse({});
  const initialAdvanced = advancedDraftFromSettings(initial);
  const editedAdvanced = { ...initialAdvanced, maxRecoveriesPerHourPerAgent: "7" };

  // 1. User edited advanced guards, then saved compactTimeoutMs or toggled enabled (remote advanced unchanged).
  const afterCompactSave = reconcileStandaloneDraft({
    draft: editedAdvanced,
    base: initialAdvanced,
    remote: initialAdvanced,
    equals: advancedDraftEqual,
  });
  assert.deepEqual(afterCompactSave.draft, editedAdvanced);
  assert.equal(afterCompactSave.conflict, false);

  // 2. Reverse: user edited compactTimeout, then saved advanced guards (remote compactTimeout unchanged).
  const afterAdvancedSave = reconcileStandaloneDraft({
    draft: "300",
    base: "600",
    remote: "600",
    equals: (a, b) => a.trim() === b.trim(),
  });
  assert.equal(afterAdvancedSave.draft, "300");
  assert.equal(afterAdvancedSave.conflict, false);

  // 3. External update changed the SAME setting while user has a dirty draft -> preserve draft and flag conflict.
  const externalConflict = reconcileStandaloneDraft({
    draft: "300",
    base: "600",
    remote: "450",
    equals: (a, b) => a.trim() === b.trim(),
  });
  assert.equal(externalConflict.draft, "300");
  assert.equal(externalConflict.conflict, true);

  // 4. Clean form adopts remote updates seamlessly without conflict.
  const cleanAdopt = reconcileStandaloneDraft({
    draft: "600",
    base: "600",
    remote: "450",
    equals: (a, b) => a.trim() === b.trim(),
  });
  assert.equal(cleanAdopt.draft, "450");
  assert.equal(cleanAdopt.base, "450");
  assert.equal(cleanAdopt.conflict, false);
});

test("advanced guard drafts merge disjoint external changes into the subsequent saved settings", () => {
  const initial = settingsSchema.parse({});
  const base = advancedDraftFromSettings(initial);
  const remote = settingsSchema.parse({ ...initial, maxConcurrentCompactions: 4 });
  const merged = reconcileAdvancedDraft({
    draft: { ...base, maxRecoveriesPerHourPerAgent: "7" },
    base,
    remote: advancedDraftFromSettings(remote),
  });

  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.draft, { ...base, maxRecoveriesPerHourPerAgent: "7", maxConcurrentCompactions: "4" });
  assert.deepEqual(merged.base, { ...base, maxConcurrentCompactions: "4" });
  const saved = settingsSchema.parse({
    ...remote,
    maxRecoveriesPerHourPerAgent: Number(merged.draft.maxRecoveriesPerHourPerAgent),
    maxConcurrentCompactions: Number(merged.draft.maxConcurrentCompactions),
    resumeObservationTimeoutMs: Number(merged.draft.resumeObservationTimeoutSec) * 1000,
    settleWindowMs: Number(merged.draft.settleWindowMs),
    maxHookTurnsPerHour: Number(merged.draft.maxHookTurnsPerHour),
  });
  assert.equal(saved.maxRecoveriesPerHourPerAgent, 7);
  assert.equal(saved.maxConcurrentCompactions, 4);
});

test("advanced guard drafts conflict only where local and remote changed the same field differently", () => {
  const initial = settingsSchema.parse({});
  const base = advancedDraftFromSettings(initial);
  const remote = advancedDraftFromSettings(settingsSchema.parse({
    ...initial, maxRecoveriesPerHourPerAgent: 5, maxConcurrentCompactions: 4, resumeObservationTimeoutMs: 900000,
  }));
  const merged = reconcileAdvancedDraft({
    draft: { ...base, maxRecoveriesPerHourPerAgent: "7", maxHookTurnsPerHour: "8" },
    base,
    remote,
  });

  assert.deepEqual(merged.conflicts, ["maxRecoveriesPerHourPerAgent"]);
  assert.deepEqual(merged.draft, { ...remote, maxRecoveriesPerHourPerAgent: "7", maxHookTurnsPerHour: "8" });
  assert.deepEqual(merged.base, { ...remote, maxRecoveriesPerHourPerAgent: "3" });
});

test("advanced guard drafts become clean when the remote value catches up with the local edit", () => {
  const initial = settingsSchema.parse({});
  const base = advancedDraftFromSettings(initial);
  const draft = { ...base, maxRecoveriesPerHourPerAgent: "7" };
  const remote = advancedDraftFromSettings(settingsSchema.parse({ ...initial, maxRecoveriesPerHourPerAgent: 7 }));
  const merged = reconcileAdvancedDraft({ draft, base, remote });

  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.draft, remote);
  assert.deepEqual(merged.base, remote);
  assert.equal(advancedDraftEqual(merged.draft, merged.base), true);
});

test("resolving a guard conflict by restoring its baseline or adopting remote retains other local edits", () => {
  const initial = settingsSchema.parse({});
  const base = advancedDraftFromSettings(initial);
  const remote = advancedDraftFromSettings(settingsSchema.parse({ ...initial, maxRecoveriesPerHourPerAgent: 5 }));
  const conflicted = reconcileAdvancedDraft({
    draft: { ...base, maxRecoveriesPerHourPerAgent: "7", maxHookTurnsPerHour: "8" },
    base,
    remote,
  });
  assert.deepEqual(conflicted.conflicts, ["maxRecoveriesPerHourPerAgent"]);

  for (const resolvedValue of ["3", "5"]) {
    const resolved = reconcileAdvancedDraft({
      draft: { ...conflicted.draft, maxRecoveriesPerHourPerAgent: resolvedValue },
      base: conflicted.base,
      remote,
    });
    assert.deepEqual(resolved.conflicts, []);
    assert.deepEqual(resolved.draft, { ...remote, maxHookTurnsPerHour: "8" });
    assert.deepEqual(resolved.base, remote);
  }
});

test("guard conflicts survive unrelated revisions and clear when remote catches up or reverts", () => {
  const initial = settingsSchema.parse({});
  const originalBase = advancedDraftFromSettings(initial);
  const draft = { ...originalBase, maxRecoveriesPerHourPerAgent: "7", settleWindowMs: "1500", maxHookTurnsPerHour: "8" };
  const firstRemote = advancedDraftFromSettings(settingsSchema.parse({
    ...initial, maxRecoveriesPerHourPerAgent: 5, maxConcurrentCompactions: 4,
  }));
  const first = reconcileAdvancedDraft({ draft, base: originalBase, remote: firstRemote });
  assert.deepEqual(first.conflicts, ["maxRecoveriesPerHourPerAgent"]);

  const secondRemote = { ...firstRemote, resumeObservationTimeoutSec: "900" };
  const second = reconcileAdvancedDraft({ draft: first.draft, base: first.base, remote: secondRemote });
  assert.deepEqual(second.conflicts, ["maxRecoveriesPerHourPerAgent"]);
  assert.deepEqual(second.draft, { ...draft, maxConcurrentCompactions: "4", resumeObservationTimeoutSec: "900" });
  assert.deepEqual(second.base, { ...originalBase, maxConcurrentCompactions: "4", resumeObservationTimeoutSec: "900" });

  const thirdRemote = { ...secondRemote, maxRecoveriesPerHourPerAgent: "7", maxConcurrentCompactions: "6", settleWindowMs: "2000" };
  const third = reconcileAdvancedDraft({ draft: second.draft, base: second.base, remote: thirdRemote });
  assert.deepEqual(third.conflicts, ["settleWindowMs"]);
  assert.deepEqual(third.draft, { ...draft, maxConcurrentCompactions: "6", resumeObservationTimeoutSec: "900" });
  assert.deepEqual(third.base, { ...originalBase, maxRecoveriesPerHourPerAgent: "7", maxConcurrentCompactions: "6", resumeObservationTimeoutSec: "900" });

  const revertedRemote = { ...thirdRemote, settleWindowMs: "1000" };
  const reverted = reconcileAdvancedDraft({ draft: third.draft, base: third.base, remote: revertedRemote });
  assert.deepEqual(reverted.conflicts, []);
  assert.equal(reverted.draft.settleWindowMs, "1500");
  assert.equal(reverted.base.settleWindowMs, "1000");
  assert.equal(reverted.draft.maxHookTurnsPerHour, "8");
  assert.equal(reverted.base.maxHookTurnsPerHour, "3");
});

test("advanced guard reconciliation compares whitespace equivalently without discarding unsaved edits", () => {
  const initial = settingsSchema.parse({});
  const base = advancedDraftFromSettings(initial);
  const remote = advancedDraftFromSettings(settingsSchema.parse({
    ...initial, maxRecoveriesPerHourPerAgent: 5, resumeObservationTimeoutMs: 900000,
  }));
  const merged = reconcileAdvancedDraft({
    draft: { ...base, maxRecoveriesPerHourPerAgent: " 3 ", maxConcurrentCompactions: " 2 ", resumeObservationTimeoutSec: " 900 ", maxHookTurnsPerHour: " 8 " },
    base,
    remote,
  });

  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.draft, { ...remote, maxHookTurnsPerHour: " 8 " });
  assert.deepEqual(merged.base, remote);
});

test("advanced guard drafts initialize from the current settings when no baseline exists", () => {
  const initial = settingsSchema.parse({});
  const remote = advancedDraftFromSettings(settingsSchema.parse({
    ...initial, maxRecoveriesPerHourPerAgent: 5, maxConcurrentCompactions: 4,
    resumeObservationTimeoutMs: 900000, settleWindowMs: 1500, maxHookTurnsPerHour: 8,
  }));
  const initialized = reconcileAdvancedDraft({ draft: advancedDraftFromSettings(initial), base: null, remote });

  assert.deepEqual(initialized, { draft: remote, base: remote, conflicts: [] });
});

test("classifyExecutionRecord distinguishes manual release, unknown submission, permission settled, and true confirmed records", () => {
  const manualReleaseUnknown: Pick<Execution, "state" | "steps" | "permission" | "reason"> = {
    state: "settled",
    reason: "已人工核对并解除占用，原轮次结果未知",
    steps: [{ stepId: "s1", type: "prompt", completion: "turn_finished", submission: "unknown", state: "已人工核对并解除占用，原轮次结果未知" }],
  };
  const manualClass = classifyExecutionRecord(manualReleaseUnknown);
  assert.equal(manualClass.tone, "warning");
  assert.equal(manualClass.label, "已解除（结果未知）");
  assert.equal(manualClass.bucket, "settled");
  assert.equal(matchesExecutionFilter(manualReleaseUnknown, "confirmed"), false);
  assert.equal(matchesExecutionFilter(manualReleaseUnknown, "settled"), true);

  const permSettledUnknown: Pick<Execution, "state" | "steps" | "permission" | "reason"> = {
    state: "settled",
    reason: "权限应答结果待确认 · 请求最终 allow",
    permission: { requestId: "req-1", submission: "unknown", final: { behavior: "allow" } },
    steps: [{ stepId: "s1", type: "permission", completion: "request_submitted", submission: "unknown", state: "请求最终 allow" }],
  };
  assert.equal(classifyExecutionRecord(permSettledUnknown).tone, "warning");
  assert.equal(matchesExecutionFilter(permSettledUnknown, "confirmed"), false);
  assert.equal(matchesExecutionFilter(permSettledUnknown, "settled"), true);

  const permSettledAccepted: Pick<Execution, "state" | "steps" | "permission" | "reason"> = {
    state: "settled",
    reason: "权限应答已提交 · 请求最终 deny",
    permission: { requestId: "req-2", submission: "accepted", final: { behavior: "deny" } },
    steps: [{ stepId: "s1", type: "permission", completion: "request_submitted", submission: "accepted", state: "请求最终 deny" }],
  };
  const permAcceptedClass = classifyExecutionRecord(permSettledAccepted);
  assert.equal(permAcceptedClass.tone, "muted");
  assert.equal(permAcceptedClass.label, "请求已结束");
  assert.equal(matchesExecutionFilter(permSettledAccepted, "confirmed"), false);
  assert.equal(matchesExecutionFilter(permSettledAccepted, "settled"), true);

  const acceptedOnlyConfirmed: Pick<Execution, "state" | "steps" | "permission" | "reason"> = {
    state: "confirmed",
    reason: "SDK 已接收",
    steps: [{ stepId: "s1", type: "prompt", completion: "accepted", submission: "accepted", state: "SDK 已接收" }],
  };
  const acceptedClass = classifyExecutionRecord(acceptedOnlyConfirmed);
  assert.equal(acceptedClass.tone, "accent");
  assert.equal(acceptedClass.label, "SDK 已接收");
  assert.equal(acceptedClass.bucket, "settled");

  const trueConfirmed: Pick<Execution, "state" | "steps" | "permission" | "reason"> = {
    state: "confirmed",
    reason: "备注已写入",
    steps: [{ stepId: "s1", type: "note", completion: "acknowledged", submission: "accepted", state: "备注已写入" }],
  };
  const confirmedClass = classifyExecutionRecord(trueConfirmed);
  assert.equal(confirmedClass.tone, "success");
  assert.equal(confirmedClass.label, "已完成");
  assert.equal(matchesExecutionFilter(trueConfirmed, "confirmed"), true);
});
