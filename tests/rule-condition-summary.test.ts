import assert from "node:assert/strict";
import test from "node:test";
import { hookRuleSearchHaystack, hookTimingCategory, summarizeHookCondition } from "../client/rule-condition-summary";
import type { HookRule } from "../shared/hook-actions";

const baseHook = (overrides: Partial<HookRule> = {}): HookRule => ({
  id: "hook-1",
  enabled: true,
  event: "completed",
  providers: ["*"],
  actions: [{ type: "note", text: "done", stepId: "s1" }],
  ...overrides,
});

test("hookTimingCategory separates startup timings from event and permission timings", () => {
  assert.equal(hookTimingCategory("create"), "startup");
  assert.equal(hookTimingCategory("resume"), "startup");
  assert.equal(hookTimingCategory("refresh"), "startup");
  assert.equal(hookTimingCategory("completed"), "events");
  assert.equal(hookTimingCategory("permission"), "events");
  assert.equal(hookTimingCategory("contextHigh"), "events");
});

test("summarizeHookCondition handles unconditional, workspace-only, single, and grouped tests", () => {
  const unconditional = summarizeHookCondition(baseHook(), "zh-CN");
  assert.equal(unconditional.caption, "匹配条件");
  assert.equal(unconditional.value, "该时机下全部命中");

  const workspaceOnly = summarizeHookCondition(baseHook({ workspaceIds: ["ws-1", "ws-2"] }), "zh-CN");
  assert.equal(workspaceOnly.caption, "工作区范围");
  assert.equal(workspaceOnly.value, "限定 2 个工作区");

  const single = summarizeHookCondition(baseHook({
    event: "permission",
    tests: [[{ field: "tool.name", op: "equal", value: "bash" }]],
  }), "en");
  assert.match(single.caption, /Tool name/i);
  assert.equal(single.value, "bash");

  const grouped = summarizeHookCondition(baseHook({
    event: "contextHigh",
    workspaceIds: ["ws-1"],
    tests: [
      [
        { field: "context.percent", op: "gte", value: 80 },
        { field: "provider", op: "equal", value: "codex" },
      ],
      [{ field: "provider", op: "equal", value: "claude" }],
    ],
  }), "zh-CN");
  assert.equal(grouped.caption, "满足任一条件组（2 组）");
  assert.match(grouped.value, /限定 1 个工作区/);
  assert.match(grouped.value, / 或 /);
});

test("summarizeHookCondition surfaces built-in request.kind=tool for permission actions and /hook-input for completed model actions", () => {
  const permInline = summarizeHookCondition(baseHook({
    event: "permission",
    actions: [{ type: "permission", decision: "allow", stepId: "p1" }],
  }), "zh-CN");
  assert.equal(permInline.caption, "内置约束");
  assert.match(permInline.value, /request\.kind = tool/);

  const permEn = summarizeHookCondition(baseHook({
    event: "permission",
    tests: [[{ field: "tool.name", op: "equal", value: "read_file" }]],
    actions: [{ type: "permission", decision: "allow", stepId: "p1" }],
  }), "en");
  assert.match(permEn.value, /read_file/);
  assert.match(permEn.value, /Built-in constraint: request\.kind = tool/);

  const permViaChain = summarizeHookCondition(
    baseHook({ event: "permission", actions: [], actionListId: "perm-chain" }),
    "zh-CN",
    [{ id: "perm-chain", name: "Allow", revision: 1, actions: [{ type: "permission", decision: "allow", stepId: "c1" }] }],
  );
  assert.match(permViaChain.value, /request\.kind = tool/);

  const completedModel = summarizeHookCondition(baseHook({
    event: "completed",
    workspaceIds: ["ws-1"],
    actions: [{ type: "continue", prompt: "follow up", stepId: "m1" }],
  }), "zh-CN");
  assert.match(completedModel.value, /\/hook-input/);
  assert.match(completedModel.value, /限定 1 个工作区/);

  const completedModelEn = summarizeHookCondition(baseHook({
    event: "completed",
    workspaceIds: ["ws-1"],
    actions: [{ type: "continue", prompt: "follow up", stepId: "m1" }],
  }), "en");
  assert.match(completedModelEn.value, /Requires starting tasks with \/hook-input/);
});

test("hookRuleSearchHaystack includes id, event name, workspace, condition, and step labels", () => {
  const haystack = hookRuleSearchHaystack(
    baseHook({
      id: "auto-allow-read",
      event: "permission",
      workspaceIds: ["ws-alpha"],
      actions: [{ type: "permission", decision: "allow", stepId: "p1" }],
    }),
    { all: "全部引擎", unconfigured: "未配置", conditional: "按条件匹配" },
    ["应答工具权限"],
    "zh-CN",
  );
  assert.ok(haystack.includes("auto-allow-read"));
  assert.ok(haystack.includes("permission"));
  assert.ok(haystack.includes("ws-alpha"));
  assert.ok(haystack.includes("request.kind = tool"));
  assert.ok(haystack.includes("应答工具权限"));
});
