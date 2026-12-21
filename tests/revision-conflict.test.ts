import assert from "node:assert/strict";
import test from "node:test";
import { serializeDirtySnapshot } from "../client/config-snapshot";
import { buildConflictOverwritePlan, formatConflictValidationError, summarizeRemoteChanges } from "../client/revision-conflict";
import { calibrateReadableColor, contrastRatio, opaqueSurface, parseHexColor } from "../client/theme-contrast";
import type { ActionTemplate } from "../shared/action-templates";
import { recoveryCatalog, settingsSchema, viewRecovery } from "../shared/contracts";
import type { Target } from "../shared/hook-actions";
import { explainRuleSample } from "../shared/rule-explanation";
import { builtinMessage } from "../shared/i18n";

const base = settingsSchema.parse({
  enabled: true,
  compactTimeoutMs: 600_000,
  rules: [
    {
      id: "rule-a",
      enabled: true,
      providers: ["codex"],
      conditions: [[{ field: "error.code", op: "equal", value: "session_turn_limit_exceeded" }]],
      trigger: { errorCodes: [], messageContains: [] },
      actions: [{ type: "continue", prompt: "go-a", stepId: "s-a" }],
    },
    {
      id: "rule-b",
      enabled: true,
      providers: ["codex"],
      conditions: [[{ field: "error.code", op: "equal", value: "other" }]],
      trigger: { errorCodes: [], messageContains: [] },
      actions: [{ type: "note", text: "note-b", stepId: "s-b" }],
    },
  ],
  hookRules: [
    {
      id: "hook-a",
      event: "completed",
      enabled: false,
      providers: ["*"],
      actions: [{ type: "note", text: "hook-a", stepId: "h-a" }],
    },
  ],
  actionLists: [
    {
      id: "chain-a",
      name: "Chain A",
      revision: 1,
      actions: [{ type: "note", text: "chain", stepId: "c-a" }],
    },
  ],
  targets: [
    { kind: "webhook", id: "alerts", url: "https://example.invalid/hook" },
  ],
});

test("same-value concurrent edits are not marked as overwrites while scalars from remote are preserved", () => {
  const remoteValues = settingsSchema.parse({
    ...structuredClone(base),
    enabled: false,
    compactTimeoutMs: 120_000,
    maxRecoveriesPerHourPerAgent: 9,
    rules: [
      { ...structuredClone(base.rules[0]), enabled: false },
      structuredClone(base.rules[1]),
    ],
  });
  const localDraft = {
    rules: [
      { ...structuredClone(base.rules[0]), enabled: false, displayName: undefined },
      structuredClone(base.rules[1]),
    ],
    hookRules: structuredClone(base.hookRules),
    actionLists: structuredClone(base.actionLists),
  };

  const plan = buildConflictOverwritePlan({
    remoteWire: remoteValues,
    localDraft,
    templates: [],
    targetDependenciesKnown: true,
  });

  assert.equal(plan.validationError, null);
  assert.deepEqual(plan.items, []);
  assert.equal(plan.preservedRemote.enabled, false);
  assert.equal(plan.checkedValues?.enabled, false);
  assert.equal(plan.checkedValues?.compactTimeoutMs, 120_000);
  assert.equal(plan.checkedValues?.maxRecoveriesPerHourPerAgent, 9);
});

test("preserves remote target updates and additions when local draft only edits rules", () => {
  const remoteValues = settingsSchema.parse({
    ...structuredClone(base),
    enabled: false,
    rules: [
      structuredClone(base.rules[1]),
      { ...structuredClone(base.rules[0]), actions: [{ type: "continue", prompt: "remote-a", stepId: "s-a" }] },
    ],
    hookRules: [
      ...structuredClone(base.hookRules),
      { id: "remote-hook", event: "started", enabled: true, providers: ["*"], actions: [{ type: "note", text: "remote", stepId: "rh" }] },
    ],
    targets: [
      { kind: "webhook", id: "alerts", url: "https://example.invalid/updated-hook" },
      { kind: "mcp", id: "remote-mcp", transport: "http", url: "https://example.invalid/mcp" },
    ],
  });
  const localDraft = {
    rules: [
      { ...structuredClone(base.rules[0]), actions: [{ type: "continue" as const, prompt: "local-a", stepId: "s-a" }] },
      structuredClone(base.rules[1]),
      { ...structuredClone(base.rules[0]), id: "local-new", actions: [{ type: "note" as const, text: "added", stepId: "ln" }] },
    ],
    hookRules: structuredClone(base.hookRules),
    actionLists: structuredClone(base.actionLists),
  };

  const plan = buildConflictOverwritePlan({
    remoteWire: remoteValues,
    localDraft,
    templates: [],
    targetDependenciesKnown: true,
  });

  assert.equal(plan.validationError, null);
  assert.deepEqual(plan.items, [
    { group: "rules", id: "rule-a", kind: "changedAndMoved" },
    { group: "rules", id: "rule-b", kind: "moved" },
    { group: "rules", id: "local-new", kind: "added" },
    { group: "hookRules", id: "remote-hook", kind: "removed" },
  ]);
  assert.equal(plan.checkedValues?.enabled, false);
  assert.deepEqual(
    plan.checkedValues?.targets.map(t => ({ kind: t.kind, id: t.id, url: t.url })),
    [
      { kind: "webhook", id: "alerts", url: "https://example.invalid/updated-hook" },
      { kind: "mcp", id: "remote-mcp", url: "https://example.invalid/mcp" },
    ],
  );
});

test("appends staged targets and preserves remote additions, changes, and deletions", () => {
  const saved = settingsSchema.parse({
    ...base,
    targets: [
      ...base.targets,
      { kind: "webhook", id: "retired", url: "https://example.invalid/retired" },
    ],
  });
  const remoteValues = settingsSchema.parse({
    ...saved,
    targets: [
      { kind: "webhook", id: "alerts", url: "https://example.invalid/updated-hook" },
      { kind: "mcp", id: "remote-mcp", transport: "http", url: "https://example.invalid/mcp" },
    ],
  });
  const stagedTarget: Target = { kind: "webhook", id: "draft-alerts", url: "https://example.invalid/draft" };
  const plan = buildConflictOverwritePlan({
    remoteWire: remoteValues,
    localDraft: {
      rules: saved.rules,
      hookRules: [{
        ...saved.hookRules[0],
        actions: [{ type: "notify", target: stagedTarget.id, text: "draft notification", stepId: "h-a" }],
      }],
      actionLists: saved.actionLists,
    },
    stagedTargets: [stagedTarget],
    templates: [],
    targetDependenciesKnown: true,
  });

  assert.equal(plan.validationError, null);
  assert.deepEqual(plan.items, [
    { group: "hookRules", id: "hook-a", kind: "changed" },
    { group: "targets", id: stagedTarget.id, kind: "added", targetKind: "webhook" },
  ]);
  const expectedTargets = [...remoteValues.targets, stagedTarget];
  assert.deepEqual(plan.checkedValues?.targets, expectedTargets);
  assert.deepEqual(plan.checkedWire?.targets, expectedTargets);
});

test("reuses an identical staged target already saved in the remote revision", () => {
  const remoteValues = settingsSchema.parse({
    ...base,
    targets: [{
      kind: "webhook",
      id: "alerts",
      url: "https://example.invalid/hook",
      headers: { Authorization: { env: "WEBHOOK_TOKEN" }, "X-Topic": "alerts" },
    }],
  });
  const stagedTarget: Target = {
    ...remoteValues.targets[0],
    headers: { "X-Topic": "alerts", Authorization: { env: "WEBHOOK_TOKEN" } },
    timeoutMs: undefined,
  };
  const plan = buildConflictOverwritePlan({
    remoteWire: remoteValues,
    localDraft: { rules: base.rules, hookRules: base.hookRules, actionLists: base.actionLists },
    stagedTargets: [stagedTarget],
    templates: [],
    targetDependenciesKnown: true,
  });

  assert.equal(plan.validationError, null);
  assert.deepEqual(plan.items, []);
  assert.deepEqual(plan.checkedWire?.targets, remoteValues.targets);
});

test("a staged target ID collision blocks confirmation without exposing either connection definition", () => {
  const remoteValues = settingsSchema.parse({
    ...base,
    targets: [{
      kind: "webhook", id: "alerts", url: "https://example.invalid/private-hook",
      headers: { Authorization: "remote-fixture-secret" },
    }],
  });
  const conflictingTargets: Target[] = [
    { ...remoteValues.targets[0], headers: { Authorization: "staged-fixture-secret" } },
    { kind: "mcp", id: "alerts", transport: "stdio", command: "fixture-mcp" },
  ];
  for (const stagedTarget of conflictingTargets) {
    const plan = buildConflictOverwritePlan({
      remoteWire: remoteValues,
      localDraft: { rules: base.rules, hookRules: base.hookRules, actionLists: base.actionLists },
      stagedTargets: [stagedTarget],
      templates: [],
      targetDependenciesKnown: true,
    });

    assert.equal(plan.checkedValues, null);
    assert.equal(plan.checkedWire, null);
    assert.deepEqual(plan.items, []);
    assert.match(plan.validationError ?? "", /^alerts · 目标标识已被占用/);
    assert.match(plan.validationError ?? "", /「动作与目标 → 通知与 MCP」/);
    const translated = formatConflictValidationError(plan, message => builtinMessage(message, "en"));
    assert.equal(translated, "alerts · This target ID is already used by a different remote definition. If nothing in the draft references the staged target, rename it directly. Otherwise, open Actions & targets → Notifications & MCP and stage a replacement under a different ID. Update the draft rules or shared action chains to use it, then remove the original staged target and review the differences again.");
    assert.doesNotMatch(plan.validationError ?? "", /fixture-secret|fixture-mcp|private-hook/);
  }
});

test("preserves the remote target used by a saved action even if the local snapshot lacks it", () => {
  const templates: ActionTemplate[] = [
    { id: "saved-notify", name: "Notify", action: { type: "notify", target: "alerts", text: "hi" } },
  ];
  const remoteValues = settingsSchema.parse({
    ...structuredClone(base),
    targets: [
      { kind: "webhook", id: "alerts", url: "https://example.invalid/hook" },
      { kind: "webhook", id: "remote-only", url: "https://example.invalid/other" },
    ],
  });
  const localDraft = {
    rules: structuredClone(base.rules),
    hookRules: structuredClone(base.hookRules),
    actionLists: structuredClone(base.actionLists),
  };

  const plan = buildConflictOverwritePlan({
    remoteWire: remoteValues,
    localDraft,
    templates,
    targetDependenciesKnown: true,
  });

  assert.equal(plan.validationError, null);
  assert.deepEqual(plan.checkedWire?.targets, remoteValues.targets);
});

test("identical concurrent entries do not show an overwrite solely because the wire adds definitionVersion", () => {
  const newRule = { ...base.rules[0], id: "same", definitionVersion: undefined };
  const remoteWire = recoveryCatalog.schema.parse({ ...base, rules: [newRule] });
  const remote = viewRecovery(remoteWire);
  const plan = buildConflictOverwritePlan({
    remoteWire,
    localDraft: { ...remote.values, rules: [newRule] },
    templates: [],
    targetDependenciesKnown: true,
  });
  assert.equal(plan.validationError, null);
  assert.ok(plan.checkedValues);
  assert.deepEqual(remote.serialize(plan.checkedValues).rules, remoteWire.rules);
  assert.deepEqual(plan.items, []);
});

test("priority summary identifies the middle rule of an actual reversed precedence", () => {
  const middle = { ...base.rules[0], id: "middle" };
  const remote = settingsSchema.parse({ ...base, rules: [base.rules[0], middle, base.rules[1]] });
  const pending = { ...remote, rules: [base.rules[1], middle, base.rules[0]] };
  const sample = { provider: "codex", error: { code: "session_turn_limit_exceeded", message: "" } };
  assert.equal(explainRuleSample(remote, [], "failed", sample, {}).firing[0]?.id, "rule-a");
  assert.equal(explainRuleSample(pending, [], "failed", sample, {}).firing[0]?.id, "middle");
  const plan = buildConflictOverwritePlan({
    remoteWire: remote, localDraft: pending, templates: [], targetDependenciesKnown: true,
  });
  assert.equal(plan.validationError, null);
  assert.deepEqual(plan.items, ["rule-b", "middle", "rule-a"].map(id => ({ group: "rules", id, kind: "moved" })));
});

test("overwrite reports a bound action whose stored snapshot changes in the payload", () => {
  const templates: ActionTemplate[] = [{ id: "note-id", name: "Note", action: { type: "note", text: "new template note" } }];
  const wire = viewRecovery({
    ...base,
    rules: [base.rules[0], { ...base.rules[1], actions: [{ type: "note", text: "stored old note", shortcutId: "note-id", stepId: "s-b" }] }],
  });
  const plan = buildConflictOverwritePlan({
    remoteWire: wire.values,
    localDraft: wire.values,
    templates,
    targetDependenciesKnown: true,
  });
  assert.equal(plan.validationError, null);
  assert.ok(plan.checkedValues);
  const written = viewRecovery(wire.serialize(plan.checkedValues)).values;
  assert.equal(written.rules[1]?.actions[0]?.type === "note" && written.rules[1].actions[0].text, "new template note");
  assert.deepEqual(plan.items, [{ group: "rules", id: "rule-b", kind: "changed" }]);
});

const futureRule = { id: "opaque-future", definitionVersion: 3, futureFields: { order: ["keep", "this"] } };
const opaqueChain = { id: "opaque-chain", definitionVersion: 3, futureFields: { command: "not a v2 field" } };

test("a serialized disabled prepend preserves the priority and first match if the future rule is supported", () => {
  const matchingFuture = { ...base.rules[0], ...futureRule };
  const remoteWire = recoveryCatalog.schema.parse({ ...base, rules: [base.rules[0], matchingFuture, base.rules[1]] });
  const remote = viewRecovery(remoteWire);
  const disabled = { ...base.rules[0], id: "disabled-new", enabled: false };
  const plan = buildConflictOverwritePlan({
    remoteWire,
    localDraft: { ...remote.values, rules: [disabled, ...remote.values.rules] },
    templates: [], targetDependenciesKnown: true,
  });
  assert.equal(plan.validationError, null);
  assert.ok(plan.checkedValues);
  const payload = recoveryCatalog.schema.parse(plan.checkedWire ?? remote.serialize(plan.checkedValues));
  assert.deepEqual((payload.rules as Array<{ id: string }>).map(rule => rule.id), ["disabled-new", "rule-a", "opaque-future", "rule-b"]);
  assert.deepEqual((payload.rules as unknown[])[2], matchingFuture);
  const sample = { provider: "codex", error: { code: "session_turn_limit_exceeded", message: "" } };
  // Interpret the fixture as a newer plugin that understands the reserved rule.
  const firstWhenSupported = (wire: Record<string, unknown>) => {
    const rules = (wire.rules as Array<Record<string, unknown>>).map(({ definitionVersion, ...entry }) => entry);
    return explainRuleSample(settingsSchema.parse({ ...wire, rules }), [], "failed", sample, {}).firing[0]?.id;
  };
  assert.equal(firstWhenSupported(remoteWire), "rule-a");
  assert.equal(firstWhenSupported(payload), "rule-a");
  assert.deepEqual(plan.items, [{ group: "rules", id: "disabled-new", kind: "added" }]);
});

test("rejects an overwrite before confirmation if its two surviving anchors would cross a future rule", () => {
  const remoteWire = recoveryCatalog.schema.parse({ ...base, rules: [base.rules[0], futureRule, base.rules[1]] });
  const remote = viewRecovery(remoteWire);
  const plan = buildConflictOverwritePlan({
    remoteWire,
    localDraft: { ...remote.values, rules: [...remote.values.rules].reverse() },
    templates: [], targetDependenciesKnown: true,
  });
  assert.match(plan.validationError ?? "", /opaque-future/);
  assert.equal(plan.checkedValues, null);
  assert.equal(plan.checkedWire, null);
});

test("a removed neighbor does not shift a preserved rule across another surviving neighbor", () => {
  const survivor = { ...base.rules[1], id: "other" };
  const remoteWire = recoveryCatalog.schema.parse({ ...base, rules: [base.rules[0], futureRule, base.rules[1], survivor] });
  const remote = viewRecovery(remoteWire);
  const plan = buildConflictOverwritePlan({
    remoteWire,
    localDraft: { ...remote.values, rules: remote.values.rules.slice(1) },
    templates: [], targetDependenciesKnown: true,
  });
  assert.equal(plan.validationError, null);
  assert.ok(plan.checkedValues);
  const payload = recoveryCatalog.schema.parse(plan.checkedWire ?? remote.serialize(plan.checkedValues));
  assert.deepEqual((payload.rules as Array<{ id: string }>).map(rule => rule.id), ["opaque-future", "rule-b", "other"]);
  assert.deepEqual(plan.items, [{ group: "rules", id: "rule-a", kind: "removed" }]);
});

test("preflight rejects a future action list collision in the complete encoded document", () => {
  const remoteWire = recoveryCatalog.schema.parse({ ...base, actionLists: [opaqueChain] });
  const remote = viewRecovery(remoteWire);
  const plan = buildConflictOverwritePlan({
    remoteWire,
    localDraft: { ...remote.values, actionLists: [{ ...base.actionLists[0], id: opaqueChain.id }] },
    templates: [], targetDependenciesKnown: true,
  });
  assert.match(plan.validationError ?? "", /opaque-chain/);
  assert.equal(plan.checkedValues, null);
  assert.equal(plan.checkedWire, null);
});

test("a preserved remote target appears in the baseline delta, but not the actual overwrite impact", () => {
  const remoteWire = recoveryCatalog.schema.parse({ ...base, targets: [...base.targets, {
    kind: "mcp", id: "ops", transport: "http", url: "https://example.invalid/mcp",
  }] });
  const plan = buildConflictOverwritePlan({ remoteWire, localDraft: base, templates: [], targetDependenciesKnown: true });
  assert.deepEqual(plan.items, []);
  assert.deepEqual(plan.checkedWire?.targets, remoteWire.targets);
  assert.deepEqual(summarizeRemoteChanges(base, remoteWire), [{group:"targets",id:"ops",kind:"added",targetKind:"mcp"}]);
  assert.equal(summarizeRemoteChanges(undefined, remoteWire), null);
});

test("dynamic rule IDs are preserved but local priority reasons are translated", () => {
  const remoteWire = recoveryCatalog.schema.parse({ ...base, rules: [base.rules[0], {...futureRule, id:"Cancel"}, base.rules[1]] });
  const remote = viewRecovery(remoteWire);
  const plan = buildConflictOverwritePlan({ remoteWire, localDraft: {
    ...remote.values, rules: [...remote.values.rules].reverse(),
  }, templates: [], targetDependenciesKnown: true });
  assert.match(formatConflictValidationError(plan, value => builtinMessage(value, "en")), /^Cancel · Cannot keep the original priority/);
  assert.match(formatConflictValidationError(plan, value => builtinMessage(value, "zh-CN")), /^Cancel · 无法保留高版本规则/);
});

test("a removed remote target blocks a newly referencing rule with a localized reason and unchanged rule ID", () => {
  const ops = { kind: "webhook", id: "ops", url: "https://example.invalid/ops" } as const;
  const localDraft = {
    ...base,
    hookRules: [{ ...base.hookRules[0], id: "local-rule", actions: [{
      type: "notify" as const, target: "ops", text: "notify", stepId: "n1",
    }] }],
  };
  // Targets were not edited by this draft, so only the reviewed remote target set determines validity.
  const { targets: _unused, ...ruleDraft } = localDraft;
  const r0 = buildConflictOverwritePlan({ remoteWire: { ...base, targets: [ops] }, localDraft: ruleDraft, templates: [], targetDependenciesKnown: true });
  assert.ok(r0.checkedWire, r0.validationError ?? undefined);
  const r1 = buildConflictOverwritePlan({
    remoteWire: { ...base, targets: [] },
    localDraft: ruleDraft,
    stagedTargets: [{ kind: "webhook", id: "other-target", url: "https://example.invalid/other" }],
    templates: [],
    targetDependenciesKnown: true,
  });
  assert.equal(r1.checkedWire, null);
  assert.match(formatConflictValidationError(r1, message => builtinMessage(message, "en")), /hookRules\.0 · local-rule · Select a registered target/);
});

test("serializeDirtySnapshot distinguishes null, NaN, undefined, and non-finite numbers", () => {
  assert.notEqual(serializeDirtySnapshot({ body: null }), serializeDirtySnapshot({ body: Number.NaN }));
  assert.notEqual(serializeDirtySnapshot({ body: null }), serializeDirtySnapshot({ body: undefined }));
  assert.notEqual(serializeDirtySnapshot({ body: Number.NaN }), serializeDirtySnapshot({ body: undefined }));
  assert.notEqual(serializeDirtySnapshot({ n: 0 }), serializeDirtySnapshot({ n: -0 }));
  assert.equal(serializeDirtySnapshot({ b: 1, a: 2 }), serializeDirtySnapshot({ a: 2, b: 1 }));
});

test("calibration accounts for a translucent panel layered over its actual background", () => {
  const translucentPanel = "rgba(0, 0, 0, 0.04)";
  const color = calibrateReadableColor("#777777", translucentPanel, 4.5, "#ffffff");
  assert.ok(contrastRatio(color, "#f5f5f5") >= 4.5);
  const darkColor = calibrateReadableColor("#888888", "rgba(255, 255, 255, 0.07)", 4.5, "#222222");
  assert.ok(contrastRatio(darkColor, "#313131") >= 4.5);
});

test("legal HSL palette colors retain their actual lightness and unknown tokens are not replaced", () => {
  const white = "hsl(0, 0%, 100%)";
  const canvas = opaqueSurface(white, "#0f172a");
  assert.equal(canvas, white);
  const muted = calibrateReadableColor("hsl(0, 0%, 35%)", canvas);
  assert.ok(contrastRatio(muted, canvas) >= 4.5);
  assert.equal(opaqueSurface("color(display-p3 0.9 1 0.9)", "#0f172a"), "color(display-p3 0.9 1 0.9)");
  assert.ok(Number.isNaN(contrastRatio("native-system-token", "#fff")));
  const dark = opaqueSurface("hsla(240, 30%, 40%, .18)", "hsl(240, 30%, 10%)");
  const readable = calibrateReadableColor("hsl(45, 20%, 43%)", dark);
  assert.ok(contrastRatio(readable, dark) >= 4.5);
  assert.ok(contrastRatio("#6e7978", "#ffffff") < 4.5);
});

test("theme-contrast parses rgb/rgba (including CSS Color 4) and 8-digit hex colors and calibrates to WCAG AA", () => {
  assert.deepEqual(parseHexColor("rgb(100, 116, 139)"), [100, 116, 139]);
  assert.deepEqual(parseHexColor("rgba(100, 116, 139, 0.7)"), [100, 116, 139]);
  assert.deepEqual(parseHexColor("rgb(100 116 139 / 0.7)"), [100, 116, 139]);
  assert.deepEqual(parseHexColor("rgb(100 116 139 / 70%)"), [100, 116, 139]);
  assert.deepEqual(parseHexColor("#94a3b8cc"), [148, 163, 184]);
  const calibratedLight = calibrateReadableColor("rgba(148, 163, 184, 0.8)", "rgb(255, 255, 255)", 4.5);
  assert.ok(contrastRatio(calibratedLight, "rgb(255, 255, 255)") >= 4.5);
  const calibratedColor4 = calibrateReadableColor("rgb(148 163 184 / 80%)", "rgb(255 255 255)", 4.5);
  assert.ok(contrastRatio(calibratedColor4, "#ffffff") >= 4.5);
  const calibratedDark = calibrateReadableColor("rgb(100, 116, 139)", "#0f172a", 4.5);
  assert.ok(contrastRatio(calibratedDark, "#0f172a") >= 4.5);
});

test("cross-event reorder changes the list but only competing hooks change priority", () => {
  const [completed] = base.hookRules;
  const started = { ...completed, id: "started", event: "started" as const };
  const otherCompleted = { ...completed, id: "other-completed" };
  const remoteWire = recoveryCatalog.schema.parse({
    ...base,
    hookRules: [completed, started, otherCompleted],
  });
  const plan = buildConflictOverwritePlan({
    remoteWire,
    localDraft: { ...base, hookRules: [otherCompleted, started, completed] },
    templates: [],
    targetDependenciesKnown: true,
  });
  assert.deepEqual(plan.items, [
    { group: "hookRules", id: otherCompleted.id, kind: "moved" },
    { group: "hookRules", id: started.id, kind: "listMoved" },
    { group: "hookRules", id: completed.id, kind: "moved" },
  ]);
});

test("a retained hook does not block reordering hooks of another event", () => {
  const [first] = base.hookRules;
  const last = { ...first, id: "last" };
  const retained = { ...futureRule, event: "started" };
  const remoteWire = recoveryCatalog.schema.parse({
    ...base,
    hookRules: [first, retained, last],
  });
  const plan = buildConflictOverwritePlan({
    remoteWire,
    localDraft: { ...base, hookRules: [last, first] },
    templates: [],
    targetDependenciesKnown: true,
  });
  assert.equal(plan.validationError, null);
  const expected = recoveryCatalog.schema.parse({ ...base, hookRules: [last, retained, first] });
  assert.deepEqual(plan.checkedWire?.hookRules, expected.hookRules);
});

test("reordering independent timeout reminders changes only their list order", () => {
  for (const event of ["slowTurn", "slowRequest"] as const) {
    const reminder = (minutes: number) => ({
      ...base.hookRules[0],
      id: `reminder-${minutes}`,
      event,
      tests: [[{ field: "wait.minutes", op: "gte", value: minutes }]],
    });
    const early = reminder(5);
    const late = reminder(10);
    const before = recoveryCatalog.schema.parse({ ...base, hookRules: [early, late] });
    const after = recoveryCatalog.schema.parse({ ...base, hookRules: [late, early] });
    assert.deepEqual(summarizeRemoteChanges(before, after), [
      { group: "hookRules", id: late.id, kind: "listMoved" },
      { group: "hookRules", id: early.id, kind: "listMoved" },
    ]);
  }
});

test("changing a hook's event does not create a past priority constraint on a retained hook", () => {
  const [last] = base.hookRules;
  const first = { ...last, id: "first", event: "started" as const };
  const retained = { ...futureRule, event: "completed" };
  const remoteWire = recoveryCatalog.schema.parse({
    ...base,
    hookRules: [first, retained, last],
  });
  const changed = { ...first, event: last.event };
  const plan = buildConflictOverwritePlan({
    remoteWire,
    localDraft: { ...base, hookRules: [last, changed] },
    templates: [],
    targetDependenciesKnown: true,
  });
  assert.equal(plan.validationError, null);
  const expected = recoveryCatalog.schema.parse({ ...base, hookRules: [retained, last, changed] });
  assert.deepEqual(plan.checkedWire?.hookRules, expected.hookRules);
});

test("a new unbound chain cannot reference a target deleted remotely", () => {
  const chain = {
    id: "notify-ops",
    name: "Notify operations",
    revision: 1,
    actions: [{ type: "notify" as const, target: "alerts", text: "Alert", stepId: "send" }],
  };
  const remoteWire = { ...base, targets: [] };
  const localDraft = { ...base, actionLists: [...base.actionLists, chain] };
  const plan = buildConflictOverwritePlan({
    remoteWire,
    localDraft,
    templates: [],
    targetDependenciesKnown: true,
  });
  assert.equal(plan.checkedWire, null);
  assert.match(plan.validationError ?? "", /notify-ops.*请选择已登记的目标/);

  const restored = buildConflictOverwritePlan({
    remoteWire,
    localDraft,
    stagedTargets: base.targets,
    templates: [],
    targetDependenciesKnown: true,
  });
  assert.equal(restored.validationError, null);
  assert.deepEqual(restored.checkedWire?.targets, base.targets);
});

test("replacing a referenced staged target with a fresh ID preserves the different remote target", () => {
  const remoteWire = settingsSchema.parse({
    ...base, targets: [{ kind: "webhook", id: "alerts", url: "https://example.invalid/remote" }],
  });
  const original: Target = { kind: "webhook", id: "alerts", url: "https://example.invalid/draft" };
  const replacement: Target = { ...original, id: "draft-alerts" };
  const plan = (target: Target) => buildConflictOverwritePlan({
    remoteWire,
    localDraft: {
      ...base,
      actionLists: [...base.actionLists, {
        id: "draft-notify", name: "Draft notification", revision: 1,
        actions: [{ type: "notify", target: target.id, text: "Draft message", stepId: "send" }],
      }],
    },
    stagedTargets: [target],
    templates: [],
    targetDependenciesKnown: true,
  });
  assert.equal(plan(original).checkedWire, null);
  const recovered = plan(replacement);
  assert.equal(recovered.validationError, null);
  assert.deepEqual(recovered.checkedWire?.targets, [...remoteWire.targets, replacement]);
  const added = recovered.checkedValues?.actionLists.find(list => list.id === "draft-notify");
  assert.equal(added?.actions[0]?.type === "notify" && added.actions[0].target, replacement.id);
});
