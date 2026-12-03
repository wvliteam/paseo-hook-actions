import assert from "node:assert/strict";
import test from "node:test";
import { migratePreferences, preferences, settingsSchema, testWebhookRpc, viewRecovery } from "../shared/contracts";
import { targetSchema, type Target } from "../shared/hook-actions";
import { classifyWebhookNetworkError, deliverFeedback, testWebhookTarget } from "../server/feedback";
import { connectionValues } from "../server/targets";
import { createWebhookTestController, webhookConfigSignature } from "../client/webhook-test-guard";

test("testWebhookTarget never leaks Authorization tokens or URL credentials in error messages", async () => {
  const secretToken = "SUPER_SECRET_BEARER_TOKEN_XYZ987";
  const secretUser = "alice_secret";
  const secretPass = "hunter2_secret";

  // 1. Pass a literal fixed header containing a real NUL byte (NOT via process.env which truncates at NUL).
  const nulResult = await testWebhookTarget({
    id: "wh-nul",
    kind: "webhook",
    url: "https://example.invalid/hook",
    headers: { Authorization: `Bearer ${secretToken}\u0000bad` },
  });
  assert.equal(nulResult.ok, false);
  assert.equal(nulResult.message.includes(secretToken), false, `Must not leak token, got: ${nulResult.message}`);
  assert.equal(nulResult.message, "请求地址或请求头格式无效，请检查目标配置");

  // 2. Simulated fetch throwing an error containing full URL with embedded credentials and Authorization token.
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => {
      const err = new TypeError(`fetch failed for https://${secretUser}:${secretPass}@internal.example/hook with Bearer ${secretToken}`);
      throw err;
    }) as typeof fetch;

    const result = await testWebhookTarget({
      id: "wh-cred",
      kind: "webhook",
      url: `https://${secretUser}:${secretPass}@internal.example/hook`,
    });
    assert.equal(result.ok, false);
    assert.equal(result.message.includes(secretUser), false);
    assert.equal(result.message.includes(secretPass), false);
    assert.equal(result.message.includes(secretToken), false);
    assert.equal(result.message, "请求地址或请求头格式无效，请检查目标配置");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("targetSchema rejects case-insensitive duplicate HTTP header names without echoing values", () => {
  const secretA = "SECRET_ALPHA_VALUE";
  const secretB = "SECRET_BETA_VALUE";
  const dup = targetSchema.safeParse({
    id: "wh-dup",
    kind: "webhook",
    url: "https://example.com/hook",
    headers: { Authorization: secretA, authorization: secretB },
  });
  assert.equal(dup.success, false);
  const message = dup.error.issues.map(i => i.message).join("\n");
  assert.match(message, /大小写重复/);
  assert.match(message, /authorization/);
  assert.equal(message.includes(secretA), false);
  assert.equal(message.includes(secretB), false);

  const valid = targetSchema.safeParse({
    id: "wh-ok",
    kind: "webhook",
    url: "https://example.com/hook",
    headers: { Authorization: secretA, "X-Custom": secretB },
  });
  assert.equal(valid.success, true);
});

test("classifyWebhookNetworkError maps network error codes safely without raw messages", () => {
  const withCode = (code: string, secret: string) => Object.assign(new Error(secret), { cause: { code } });
  const secret = "Bearer DO_NOT_ECHO_ME";

  assert.equal(classifyWebhookNetworkError(withCode("ENOTFOUND", secret), 5000, false, false), "无法解析目标域名，请检查服务地址");
  assert.equal(classifyWebhookNetworkError(withCode("ECONNREFUSED", secret), 5000, false, false), "目标服务拒绝连接，请检查端口与服务状态");
  assert.equal(classifyWebhookNetworkError(withCode("CERT_HAS_EXPIRED", secret), 5000, false, false), "TLS 证书校验失败，请检查目标 HTTPS 配置");
  assert.equal(classifyWebhookNetworkError(withCode("UND_ERR_CONNECT_TIMEOUT", secret), 5000, false, false), "连接目标服务超时，请检查网络连通性");
  assert.equal(classifyWebhookNetworkError(new Error(secret), 5000, true, false), "请求超时（>5000 ms）");
  assert.equal(classifyWebhookNetworkError(new Error(secret), 5000, false, true), "测试请求已取消");
  assert.equal(classifyWebhookNetworkError(new Error(secret), 5000, false, false), "网络请求失败，请检查地址与网络连通性");
});

test("webhookConfigSignature matches lowercase-override header semantics and distinguishes undefined, null, NaN, and duplicates", () => {
  const base: Target = { id: "wh-1", kind: "webhook", url: "https://a.example/hook", method: "POST" };
  const sigUndefined = webhookConfigSignature({ ...base, body: undefined });
  const sigNull = webhookConfigSignature({ ...base, body: null });
  const sigInvalid = webhookConfigSignature({ ...base, body: Number.NaN as unknown as Target["body"] });
  const sigTaggedArray = webhookConfigSignature({ ...base, body: ["n"] });
  const sigEmptyObj = webhookConfigSignature({ ...base, body: {} });
  const sigEmptyStr = webhookConfigSignature({ ...base, body: "" });
  const sigZero = webhookConfigSignature({ ...base, body: 0 });
  const sigFalse = webhookConfigSignature({ ...base, body: false });

  const all = [sigUndefined, sigNull, sigInvalid, sigTaggedArray, sigEmptyObj, sigEmptyStr, sigZero, sigFalse];
  assert.equal(new Set(all).size, all.length, "all body variants must produce distinct signatures");

  // Case-insensitive duplicate header key reordering changes effective credential -> MUST change signature.
  const dupOrderA = webhookConfigSignature({ ...base, headers: { Authorization: "alpha", authorization: "beta" } });
  const dupOrderB = webhookConfigSignature({ ...base, headers: { authorization: "beta", Authorization: "alpha" } });
  const cleanBeta = webhookConfigSignature({ ...base, headers: { authorization: "beta" } });
  assert.notEqual(dupOrderA, dupOrderB, "reordering duplicate case-insensitive headers changes effective value and must change signature");
  assert.notEqual(dupOrderA, cleanBeta, "duplicate header draft must differ from valid deduplicated header");

  // Reordering distinct non-duplicate headers sends the same effective headers -> same canonical signature.
  const distinctOrderA = webhookConfigSignature({ ...base, headers: { Authorization: "alpha", "X-Trace": "1" } });
  const distinctOrderB = webhookConfigSignature({ ...base, headers: { "X-Trace": "1", Authorization: "alpha" } });
  assert.equal(distinctOrderA, distinctOrderB);

  // Also distinguish headers undefined vs invalid JSON draft (NaN) vs empty object, and timeoutMs undefined vs NaN.
  assert.notEqual(
    webhookConfigSignature({ ...base, headers: undefined }),
    webhookConfigSignature({ ...base, headers: Number.NaN as unknown as Target["headers"] }),
  );
  assert.notEqual(
    webhookConfigSignature({ ...base, headers: undefined }),
    webhookConfigSignature({ ...base, headers: {} }),
  );
  assert.notEqual(
    webhookConfigSignature({ ...base, timeoutMs: undefined }),
    webhookConfigSignature({ ...base, timeoutMs: Number.NaN }),
  );
});

test("webhook test controller invalidates both in-flight and completed results across body and header switches", () => {
  const controller = createWebhookTestController();
  const defaultBodyTarget: Target = { id: "wh-1", kind: "webhook", url: "https://a.example/hook", method: "POST" };
  const nullBodyTarget: Target = { ...defaultBodyTarget, body: null };

  const sigDefault = webhookConfigSignature(defaultBodyTarget);
  const sigNull = webhookConfigSignature(nullBodyTarget);
  assert.notEqual(sigDefault, sigNull);

  const tokenA = controller.start(sigDefault);
  assert.equal(controller.isCurrent(tokenA, sigDefault), true);
  assert.equal(controller.syncSignature(sigNull), true);
  assert.equal(controller.isCurrent(tokenA, sigNull), false);

  const tokenB = controller.start(sigNull);
  assert.equal(controller.isCurrent(tokenB, sigNull), true);
  assert.equal(controller.syncSignature(sigDefault), true);
  assert.equal(controller.isCurrent(tokenB, sigDefault), false);

  // Header duplicate key-order swap while in-flight invalidates stale token.
  const sigHeaderA = webhookConfigSignature({ ...defaultBodyTarget, headers: { Authorization: "alpha", authorization: "beta" } });
  const sigHeaderB = webhookConfigSignature({ ...defaultBodyTarget, headers: { authorization: "beta", Authorization: "alpha" } });
  const tokenH = controller.start(sigHeaderA);
  assert.equal(controller.syncSignature(sigHeaderB), true);
  assert.equal(controller.isCurrent(tokenH, sigHeaderB), false);
});

test("v8->v9 settings migration normalizes legacy duplicate HTTP headers with last-wins semantics while preserving env refs and other settings", () => {
  assert.equal(preferences.version, 9);

  const legacyV8 = {
    enabled: true,
    compactTimeoutMs: 240000,
    maxHookTurnsPerHour: 7,
    targets: [
      {
        id: "wh-order-a",
        kind: "webhook",
        url: "https://example.com/a",
        headers: { Authorization: "Bearer old-a", authorization: "Bearer new-a", "X-Trace": "t1" },
      },
      {
        id: "wh-order-b",
        kind: "webhook",
        url: "https://example.com/b",
        headers: { authorization: "Bearer old-b", Authorization: "Bearer new-b" },
      },
      {
        id: "mcp-http-env",
        kind: "mcp",
        transport: "http",
        url: "https://mcp.example.com/http",
        headers: {
          "X-Api-Key": { env: "OLD_MCP_KEY_NOT_SET" },
          "x-api-key": { env: "NEW_MCP_KEY_NOT_SET" },
          Authorization: "Bearer literal-old",
          authorization: { env: "FINAL_AUTH_ENV_NOT_SET" },
        },
      },
      {
        id: "mcp-sse-dup",
        kind: "mcp",
        transport: "sse",
        url: "https://mcp.example.com/sse",
        headers: { "X-Mode": "first", "x-mode": "second" },
      },
      {
        id: "mcp-stdio",
        kind: "mcp",
        transport: "stdio",
        command: "node",
        args: ["server.js"],
        env: { TOKEN: { env: "STDIO_TOKEN_NOT_SET" } },
      },
    ],
    rules: [],
  };

  // Without migration, strict schema rejects legacy v8 duplicate headers.
  assert.equal(preferences.schema.safeParse(legacyV8).success, false);

  // Migrating from v8 succeeds through preferences.schema and viewRecovery without resolving env vars.
  const migratedOnce = migratePreferences(legacyV8, 8);
  const parsedOnce = preferences.schema.parse(migratedOnce);
  const viewed = viewRecovery(parsedOnce);
  assert.equal(viewed.frozen, undefined);
  assert.equal(viewed.values.enabled, true);
  assert.equal(viewed.values.compactTimeoutMs, 240000);
  assert.equal(viewed.values.maxHookTurnsPerHour, 7);

  const byId = new Map(viewed.values.targets.map(t => [t.id, t]));
  assert.deepEqual(byId.get("wh-order-a")?.headers, { authorization: "Bearer new-a", "x-trace": "t1" });
  assert.deepEqual(byId.get("wh-order-b")?.headers, { authorization: "Bearer new-b" });
  assert.deepEqual(byId.get("mcp-http-env")?.headers, {
    "x-api-key": { env: "NEW_MCP_KEY_NOT_SET" },
    authorization: { env: "FINAL_AUTH_ENV_NOT_SET" },
  });
  assert.deepEqual(byId.get("mcp-sse-dup")?.headers, { "x-mode": "second" });
  assert.deepEqual(byId.get("mcp-stdio")?.env, { TOKEN: { env: "STDIO_TOKEN_NOT_SET" } });

  // Migration is strictly idempotent when run repeatedly (whether from v8 or v9).
  const migratedTwiceFrom8 = migratePreferences(migratedOnce, 8);
  const migratedFrom9 = migratePreferences(migratedOnce, 9);
  assert.deepEqual(migratedTwiceFrom8, migratedOnce);
  assert.deepEqual(migratedFrom9, migratedOnce);

  // Frozen higher-version documents remain completely untouched by v8->v9 migration.
  const frozenDoc = {
    definitionVersion: 99,
    enabled: true,
    targets: [{ id: "wh-future", kind: "webhook", url: "https://example.com/f", headers: { Authorization: "a", authorization: "b" } }],
  };
  assert.deepEqual(migratePreferences(frozenDoc, 8), frozenDoc);

  // New/edited drafts and testWebhookRpc continue rejecting duplicate headers without echoing values.
  const secret1 = "SECRET_DRAFT_ONE";
  const secret2 = "SECRET_DRAFT_TWO";
  const rpcCheck = testWebhookRpc.input.safeParse({
    target: {
      id: "wh-new-draft",
      kind: "webhook",
      url: "https://example.com/new",
      headers: { Authorization: secret1, authorization: secret2 },
    },
  });
  assert.equal(rpcCheck.success, false);
  const rpcErr = rpcCheck.error.issues.map(i => i.message).join("\n");
  assert.match(rpcErr, /大小写重复/);
  assert.equal(rpcErr.includes(secret1), false);
  assert.equal(rpcErr.includes(secret2), false);
});

test("migrated target headers stay semantically identical across connectionValues, formal deliverFeedback, testWebhookTarget, and webhookConfigSignature", async () => {
  const legacyTarget = {
    id: "wh-consistent",
    kind: "webhook" as const,
    url: "https://example.invalid/consistent",
    headers: { Authorization: "Bearer old-cred", authorization: "Bearer winning-cred", "X-Env": "prod" },
  };
  const legacyEffective = connectionValues(legacyTarget.headers, true);
  const migratedDoc = preferences.schema.parse(migratePreferences({ enabled: true, targets: [legacyTarget] }, 8));
  const config = settingsSchema.parse(migratedDoc);
  const migratedTarget = config.targets[0];

  assert.deepEqual(connectionValues(migratedTarget.headers, true), legacyEffective);

  // Signature of migrated target matches canonical lowercase signature regardless of distinct key order.
  const reorderedMigrated: Target = {
    ...migratedTarget,
    headers: { "x-env": "prod", authorization: "Bearer winning-cred" },
  };
  assert.equal(webhookConfigSignature(migratedTarget), webhookConfigSignature(reorderedMigrated));

  // Capture actual outbound headers from both formal deliverFeedback and testWebhookTarget.
  const originalFetch = globalThis.fetch;
  const captured: Array<Record<string, string>> = [];
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const h = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]),
    );
    captured.push(h);
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  try {
    await deliverFeedback(
      { type: "notify", target: "wh-consistent", text: "hello" },
      "del-consistent",
      config,
      new AbortController().signal,
      "completed",
      "agent-1",
      async () => {},
    );
    const testRes = await testWebhookTarget(migratedTarget);
    assert.equal(testRes.ok, true);
    assert.equal(captured.length, 2);
    for (const sent of captured) {
      assert.equal(sent["authorization"], legacyEffective["authorization"]);
      assert.equal(sent["x-env"], legacyEffective["x-env"]);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
