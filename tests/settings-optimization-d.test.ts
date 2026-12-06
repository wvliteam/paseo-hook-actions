import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { countRuleDraftChanges, ruleSearchHaystack, summarizeFailureCondition } from "../client/rule-condition-summary";
import { applyEditedRuleToDraft, createRuleEditSession, inspectRuleEditConflict, resolveEditTargetIndex } from "../client/rule-edit-session";
import { accentTextColor, blendHex, calibrateReadableColor, contrastRatio, primaryButtonFill } from "../client/theme-contrast";
import { matchConditions } from "../shared/conditions";
import { settingsSchema } from "../shared/contracts";
import { DEFAULT_RECOVERY_RULES, recoveryRuleSchema, type RecoveryRule } from "../shared/rules";

const lightTheme = {
  colors: {
    surface0: "#ffffff",
    surface1: "#f5f7fb",
    surface2: "#ebeff6",
    border: "#dfe5ef",
    foreground: "#0f172a",
    foregroundMuted: "#5b6b82",
    accent: "#2563eb",
    accentForeground: "#ffffff",
    statusSuccess: "#059669",
    statusWarning: "#c26d00",
    statusDanger: "#dc2626",
  },
};

const darkTheme = {
  colors: {
    surface0: "#131926",
    surface1: "#0b0f17",
    surface2: "#1d2638",
    border: "#253147",
    foreground: "#edf2fb",
    foregroundMuted: "#8e9fb9",
    accent: "#4f7cff",
    accentForeground: "#ffffff",
    statusSuccess: "#34d399",
    statusWarning: "#f5b942",
    statusDanger: "#f87171",
  },
};

test("light and dark theme contrast calibration meets WCAG AA thresholds", () => {
  const lightSuccessBg = blendHex(lightTheme.colors.statusSuccess, lightTheme.colors.surface0, 0.1);
  const rawLightRatio = contrastRatio(lightTheme.colors.statusSuccess, lightSuccessBg);
  assert.ok(rawLightRatio < 4.5, "baseline light statusSuccess tint starts below 4.5:1");

  const calibratedLightSuccess = calibrateReadableColor(lightTheme.colors.statusSuccess, lightSuccessBg, 4.8);
  assert.ok(contrastRatio(calibratedLightSuccess, lightSuccessBg) >= 4.8);

  const rawDarkButtonRatio = contrastRatio(darkTheme.colors.accentForeground, darkTheme.colors.accent);
  assert.ok(rawDarkButtonRatio < 4.5, "baseline dark primary button starts below 4.5:1");

  const calibratedDarkFill = primaryButtonFill(darkTheme);
  assert.ok(contrastRatio(darkTheme.colors.accentForeground, calibratedDarkFill) >= 4.5);

  const lightFill = primaryButtonFill(lightTheme);
  assert.ok(contrastRatio(lightTheme.colors.accentForeground, lightFill) >= 4.5);

  assert.ok(contrastRatio(accentTextColor(lightTheme), lightTheme.colors.surface0) >= 4.5);
  assert.ok(contrastRatio(accentTextColor(darkTheme), darkTheme.colors.surface0) >= 4.5);
});

test("contrast calibration meets requested ratios on intermediate-brightness backgrounds", () => {
  for (const { color, background, minRatio } of [
    { color: "#9c9c9c", background: "#808080", minRatio: 4.5 },
    { color: "#9c9c9c", background: "#808080", minRatio: 4.8 },
    { color: "#8098ac", background: "#7c8490", minRatio: 4.5 },
    { color: "#9c9c9c", background: "#888888", minRatio: 4.5 },
    { color: "#909090", background: "#707070", minRatio: 4.8 },
  ]) {
    const calibrated = calibrateReadableColor(color, background, minRatio);
    assert.ok(
      contrastRatio(calibrated, background) >= minRatio,
      `${color} on ${background} should reach ${minRatio}:1 after calibration (got ${calibrated})`,
    );
  }
  assert.equal(calibrateReadableColor("#000000", "#808080"), "#000000");
  assert.equal(calibrateReadableColor("#ffffff", "#707070", 4.8), "#ffffff");
});

test("summarizeFailureCondition distinguishes wildcard, contains, and regex and matches runtime semantics", () => {
  const makeMessageRule = (id: string, op: "contains" | "wildcard" | "regex", value: string): RecoveryRule =>
    recoveryRuleSchema.parse({
      id,
      enabled: true,
      providers: ["*"],
      trigger: { errorCodes: [], messageContains: [] },
      conditions: [[
        { field: "provider", op: "equal", value: "codex" },
        { field: "error.message", op, value },
      ]],
      actions: [{ type: "prompt", prompt: "continue" }],
    });

  const containsRule = makeMessageRule("contains-rule", "contains", "timeout");
  const wildcardRule = makeMessageRule("wildcard-rule", "wildcard", "timeout");
  const regexRule = makeMessageRule("regex-rule", "regex", "timeout|temporarily unavailable");

  assert.equal(summarizeFailureCondition(containsRule, "zh-CN").caption, "错误信息包含");
  assert.equal(summarizeFailureCondition(containsRule, "en").caption, "Error message contains");
  assert.equal(summarizeFailureCondition(wildcardRule, "zh-CN").caption, "错误信息通配");
  assert.equal(summarizeFailureCondition(wildcardRule, "en").caption, "Error message wildcard");
  assert.equal(summarizeFailureCondition(regexRule, "zh-CN").caption, "错误信息匹配");
  assert.equal(summarizeFailureCondition(regexRule, "en").caption, "Error message matches");

  // Confirm actual matching semantics remain distinct.
  assert.equal(matchConditions(containsRule.conditions!, "codex", "request timeout while waiting", []), true);
  assert.equal(matchConditions(wildcardRule.conditions!, "codex", "request timeout while waiting", []), false);
  assert.equal(matchConditions(wildcardRule.conditions!, "codex", "timeout", []), true);
});

test("summarizeFailureCondition separates caption and value while preserving full conditions", () => {
  const turnLimit = recoveryRuleSchema.parse({
    ...DEFAULT_RECOVERY_RULES[0],
    conditions: [[
      { field: "provider", op: "equal", value: "codex" },
      { field: "error.code", op: "equal", value: "session_turn_limit_exceeded" },
    ]],
  });
  const zhSingle = summarizeFailureCondition(turnLimit, "zh-CN");
  assert.equal(zhSingle.caption, "错误码等于");
  assert.equal(zhSingle.value, "session_turn_limit_exceeded");

  const enSingle = summarizeFailureCondition(turnLimit, "en");
  assert.equal(enSingle.caption, "Error code equals");
  assert.equal(enSingle.value, "session_turn_limit_exceeded");

  const multiAnd: RecoveryRule = recoveryRuleSchema.parse({
    id: "multi-and",
    enabled: true,
    providers: ["*"],
    trigger: { errorCodes: [], messageContains: [] },
    conditions: [[
      { field: "provider", op: "equal", value: "codex" },
      { field: "error.code", op: "equal", value: "rate_limit" },
      { field: "error.message", op: "contains", value: "retry" },
    ]],
    actions: [{ type: "prompt", prompt: "continue" }],
  });
  const andSummary = summarizeFailureCondition(multiAnd, "zh-CN");
  assert.equal(andSummary.caption, "满足全部 2 项条件");
  assert.ok(andSummary.value.includes("rate_limit"));
  assert.ok(andSummary.value.includes("retry"));

  const multiOr: RecoveryRule = recoveryRuleSchema.parse({
    id: "multi-or",
    enabled: true,
    providers: ["*"],
    trigger: { errorCodes: [], messageContains: [] },
    conditions: [
      [{ field: "error.code", op: "equal", value: "timeout" }],
      [{ field: "error.message", op: "regex", value: "temporarily unavailable" }],
    ],
    actions: [{ type: "prompt", prompt: "continue" }],
  });
  const orSummary = summarizeFailureCondition(multiOr, "zh-CN");
  assert.equal(orSummary.caption, "满足任一条件组（2 组）");
  assert.ok(orSummary.value.includes("timeout"));
  assert.ok(orSummary.value.includes("temporarily unavailable"));

  const haystack = ruleSearchHaystack(
    turnLimit,
    { all: "全部引擎", unconfigured: "未配置", conditional: "按条件匹配" },
    ["/compact", "接续提示"],
    "zh-CN",
  );
  assert.ok(haystack.includes("session_turn_limit_exceeded"));
  assert.ok(haystack.includes("codex"));
  assert.ok(haystack.includes("/compact"));
  assert.ok(haystack.includes("错误码等于"));
});

test("countRuleDraftChanges tracks rule edits, additions, deletions, and auxiliary updates", () => {
  const base = DEFAULT_RECOVERY_RULES;
  const extras = { hookRules: [], actionLists: [], targets: [] };
  assert.equal(countRuleDraftChanges(base, base, extras, extras), 0);

  const toggled = [{ ...base[0], enabled: false }];
  assert.equal(countRuleDraftChanges(toggled, base, extras, extras), 1);

  const added = [...base, { ...base[0], id: "second-rule" }];
  assert.equal(countRuleDraftChanges(added, base, extras, extras), 1);

  const changedHooks = { ...extras, hookRules: [{ id: "h1" }] };
  assert.equal(countRuleDraftChanges(toggled, base, changedHooks, extras), 2);
});

test("rule edit session freezes baseline revision and tracks external modification, reorder, deletion, and local rename", () => {
  const r1: RecoveryRule = recoveryRuleSchema.parse({
    id: "rule-one",
    enabled: true,
    providers: ["codex"],
    trigger: { errorCodes: ["code_1"], messageContains: [] },
    actions: [{ type: "continue", prompt: "ORIGINAL_PROMPT", stepId: "s1" }],
  });
  const r2: RecoveryRule = recoveryRuleSchema.parse({
    id: "rule-two",
    enabled: true,
    providers: ["codex"],
    trigger: { errorCodes: ["code_2"], messageContains: [] },
    actions: [{ type: "continue", prompt: "SECOND_PROMPT", stepId: "s2" }],
  });
  const baseSettings = settingsSchema.parse({ rules: [r1, r2] });

  // Open from view mode -> freezes rev-1 and stable originalId "rule-one".
  const session = createRuleEditSession({
    rules: baseSettings.rules,
    index: 0,
    actionLists: [],
    isEditing: false,
    draftBase: null,
    latestValues: baseSettings,
    latestRevision: "rev-1",
  });
  assert.ok(session);
  assert.equal(session.openedFromView, true);
  assert.equal(session.originalId, "rule-one");
  assert.equal(session.openedBase.revision, "rev-1");

  // Same revision -> no conflict.
  assert.deepEqual(inspectRuleEditConflict(session, baseSettings, "rev-1"), {
    hasConflict: false,
    kind: "none",
    remoteIndex: 0,
  });

  // External modification -> conflict detected while preserving openedBase.revision === "rev-1".
  const modifiedRemote = settingsSchema.parse({
    rules: [{ ...r1, actions: [{ type: "continue", prompt: "REMOTE_PROMPT", stepId: "s1" }] }, r2],
  });
  assert.deepEqual(inspectRuleEditConflict(session, modifiedRemote, "rev-2"), {
    hasConflict: true,
    kind: "modified",
    remoteIndex: 0,
  });
  assert.equal(session.openedBase.revision, "rev-1");

  // External reorder -> conflict kind is "reordered" with new remoteIndex.
  const reorderedRemote = settingsSchema.parse({ rules: [r2, r1] });
  assert.deepEqual(inspectRuleEditConflict(session, reorderedRemote, "rev-3"), {
    hasConflict: true,
    kind: "reordered",
    remoteIndex: 1,
  });

  // External deletion -> conflict kind is "deleted".
  const deletedRemote = settingsSchema.parse({ rules: [r2] });
  assert.deepEqual(inspectRuleEditConflict(session, deletedRemote, "rev-4"), {
    hasConflict: true,
    kind: "deleted",
    remoteIndex: -1,
  });

  // Local rename updates the exact originalId slot without mutating the input array or duplicating rules.
  const renamed: RecoveryRule = { ...session.rule, id: "rule-one-renamed" };
  assert.equal(resolveEditTargetIndex(baseSettings.rules, session), 0);
  const applied = applyEditedRuleToDraft(baseSettings.rules, session, renamed);
  assert.equal(applied.targetIndex, 0);
  assert.deepEqual(applied.nextRules.map(r => r.id), ["rule-one-renamed", "rule-two"]);
  assert.equal(baseSettings.rules[0].id, "rule-one", "original frozen draft remains unmutated on cancel/close");
});

test("browser fixture host shims export copyText alongside useToast", () => {
  for (const file of ["tests/browser/fixtures/status-host.jsx", "tests/browser/fixtures/i18n-errors-host.jsx"]) {
    const source = readFileSync(file, "utf8");
    assert.match(source, /export\s+(?:const|function)\s+copyText\b/, `${file} must export copyText`);
  }
});
