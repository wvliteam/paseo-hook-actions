import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { settingsSchema } from "../shared/contracts";
import { builtinToolNames, isValidCustomToolMetadataKey } from "../shared/builtin-tools";
import { actionChainIssue } from "../shared/hook-actions";
import { CUSTOM_METADATA_PREFIX } from "../shared/plugin-id";
import { sanitizeStatusReason } from "../server/builtin-tools";
import { HookRunner } from "../server/hook-runner";
import type { JsonValue } from "../server/sdk-types";
import { Store } from "../server/store";

test("actionChainIssue rejects duplicate built-in tool names in startup rules", () => {
  const issue = actionChainIssue(
    "create",
    [
      { type: "tool", name: "session_context" },
      { type: "tool", name: "session_context" },
    ],
    ["wks-1"],
    [],
  );
  assert.equal(issue, "启动配置键重复：tool.session_context");

  const distinct = actionChainIssue(
    "create",
    [
      { type: "tool", name: "session_context" },
      { type: "tool", name: "hook_metadata_get" },
      { type: "tool", name: "hook_metadata_set" },
      { type: "tool", name: "hook_notify" },
      { type: "tool", name: "hook_status" },
    ],
    ["wks-1"],
    [],
  );
  assert.equal(distinct, undefined);
});

test("isValidCustomToolMetadataKey blocks prototype pollution and leading dots", () => {
  assert.equal(isValidCustomToolMetadataKey("stage"), true);
  assert.equal(isValidCustomToolMetadataKey("release.step_1"), true);
  assert.equal(isValidCustomToolMetadataKey(".hidden"), false);
  assert.equal(isValidCustomToolMetadataKey("__proto__"), false);
  assert.equal(isValidCustomToolMetadataKey("a.constructor.b"), false);
  assert.equal(isValidCustomToolMetadataKey("a.prototype"), false);
});

test("HookRunner attaches all 5 built-in tools and executes metadata, notify, and status safely", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-builtin-tools-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const store = new Store(dir);
  const config = settingsSchema.parse({
    enabled: true,
    targets: [{ id: "ops", kind: "webhook", url: "https://example.invalid/hook", headers: { authorization: "Bearer secret" } }],
    hookRules: [{
      id: "startup-tools",
      enabled: true,
      event: "create",
      providers: ["*"],
      workspaceIds: ["wks-1"],
      actions: builtinToolNames.map(name => ({ type: "tool" as const, name })),
    }],
  });

  const runner = new HookRunner(store, async () => config, () => false);
  t.after(() => runner.stop());

  const opened = await runner.open({
    agentId: "agent-1",
    provider: "codex",
    workspaceId: "wks-1",
    cwd: "/tmp/demo",
    title: "Demo",
    background: false,
    reason: "create",
    purpose: "interactive",
    labels: {},
    metadata: {},
    env: {},
    tools: [],
    mcpServers: {},
  });

  assert.ok(opened);
  assert.deepEqual(opened.tools.map(tool => tool.name), [...builtinToolNames]);

  const byName = new Map(opened.tools.map(tool => [tool.name, tool]));
  const metadataStore: Record<string, JsonValue> = {
    "other.plugin.key": "ignore-me",
    [CUSTOM_METADATA_PREFIX + "__proto__"]: { inheritedMarker: "SHOULD_NOT_LEAK" },
  };
  const fakePaseo = {
    agents: {
      ref: () => ({
        refresh: async () => ({ agent: { metadata: { ...metadataStore } } }),
        setMetadata: async (patch: Record<string, JsonValue>) => {
          for (const [k, v] of Object.entries(patch)) {
            if (v === null) delete metadataStore[k];
            else metadataStore[k] = v;
          }
        },
      }),
    },
  };
  const context = {
    agent: {
      id: "agent-1",
      provider: "codex",
      workspaceId: "wks-1",
      parentAgentId: null,
      cwd: "/tmp/demo",
      title: "Demo",
      background: false,
      metadata: metadataStore,
    },
    paseo: fakePaseo as never,
    signal: new AbortController().signal,
  };

  // 1. session_context
  const ctxResult = await byName.get("session_context")!.execute({}, context);
  assert.deepEqual(ctxResult.structuredContent, { id: "agent-1", workspaceId: "wks-1", provider: "codex" });

  // 2. hook_metadata_set & hook_metadata_get (scoped to custom namespace)
  const setResult = await byName.get("hook_metadata_set")!.execute({ key: "stage", value: "verifying" }, context);
  assert.deepEqual(setResult.structuredContent, { key: "stage", deleted: false, value: "verifying" });
  assert.equal(metadataStore[CUSTOM_METADATA_PREFIX + "stage"], "verifying");

  const getAll = await byName.get("hook_metadata_get")!.execute({}, context);
  assert.deepEqual(getAll.structuredContent, { values: { stage: "verifying" } });
  const returnedValues = (getAll.structuredContent as { values: Record<string, unknown> }).values;
  assert.equal(Object.getPrototypeOf(returnedValues), Object.prototype);
  assert.equal("inheritedMarker" in returnedValues, false);

  const getOne = await byName.get("hook_metadata_get")!.execute({ key: "stage" }, context);
  assert.deepEqual(getOne.structuredContent, { key: "stage", exists: true, value: "verifying" });

  const delResult = await byName.get("hook_metadata_set")!.execute({ key: "stage", value: null }, context);
  assert.deepEqual(delResult.structuredContent, { key: "stage", deleted: true, value: null });
  const getMissing = await byName.get("hook_metadata_get")!.execute({ key: "stage" }, context);
  assert.deepEqual(getMissing.structuredContent, { key: "stage", exists: false, value: null });

  // 3. hook_notify (rejects unknown target; delivers without exposing URL/headers)
  const missingTarget = await byName.get("hook_notify")!.execute({ target: "unknown", text: "hi" }, context);
  assert.equal(missingTarget.isError, true);

  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedBody = "";
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(url);
    capturedBody = String(init?.body ?? "");
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  try {
    const notifyResult = await byName.get("hook_notify")!.execute({ target: "ops", text: "build passed" }, context);
    assert.equal(notifyResult.isError, undefined);
    assert.equal(capturedUrl, "https://example.invalid/hook");
    assert.ok(capturedBody.includes("build passed"));
    const serialized = JSON.stringify(notifyResult);
    assert.ok(!serialized.includes("example.invalid"));
    assert.ok(!serialized.includes("Bearer secret"));
  } finally {
    globalThis.fetch = originalFetch;
  }

  // 4. hook_status (reads current recovery state and recent execution summary)
  const statusResult = await byName.get("hook_status")!.execute({}, context);
  const content = statusResult.structuredContent as {
    agentId: string;
    recovery: unknown;
    recentExecutions: Array<{ ruleId: string; event: string }>;
  };
  assert.equal(content.agentId, "agent-1");
  assert.equal(content.recovery, null);
  assert.equal(content.recentExecutions[0]?.ruleId, "startup-tools");
  assert.equal(content.recentExecutions[0]?.event, "create");
});

test("sanitizeStatusReason scrubs common credential patterns and caps length", () => {
  const raw = "Upstream failed: Bearer super-secret-token https://alice:pass123@example.invalid/hook?token=xyz987";
  const clean = sanitizeStatusReason(raw);
  assert.ok(!clean.includes("super-secret-token"));
  assert.ok(!clean.includes("alice:pass123"));
  assert.ok(!clean.includes("xyz987"));
  assert.ok(clean.includes("[REDACTED]"));
  assert.ok(clean.includes("Upstream failed:"));

  const longText = "a".repeat(300);
  const capped = sanitizeStatusReason(longText);
  assert.equal(capped.length, 240);
  assert.ok(capped.endsWith("…"));
});
