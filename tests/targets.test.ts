import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { settingsSchema } from "../shared/contracts";
import { targetSchema } from "../shared/hook-actions";
import { stdioArgumentIssue, stdioCommandIssue, webhookUrlIssue } from "../shared/targets";
import { deliverFeedback } from "../server/feedback";
import { mcpConnection, webhookRequest } from "../server/targets";

test("coverage: webhook supports secret header references, body templates and custom method", async t => {
  const deliveries: { method?: string; authorization?: string; body: string }[] = [];
  const server = createServer(async (req, res) => { let body = ""; for await (const chunk of req) body += chunk; deliveries.push({ method: req.method, authorization: req.headers.authorization, body }); res.writeHead(204).end(); });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); delete process.env.HOOK_AUDIT_TOKEN; });
  process.env.HOOK_AUDIT_TOKEN = "test-secret";
  const target = targetSchema.parse({ id: "hook", kind: "webhook", url: "http://127.0.0.1:" + (server.address() as AddressInfo).port, allowPrivateNetwork: true, method: "PUT", headers: { Authorization: { env: "HOOK_AUDIT_TOKEN" } }, body: { content: "{{text}}", source: { agent: "{{agentId}}" } }, timeoutMs: 1000 });
  await deliverFeedback({ type: "notify", target: "hook", text: "hello \"{{event}}\"" }, "delivery", settingsSchema.parse({ targets: [target] }), new AbortController().signal, "completed", "agent", async () => { });
  assert.deepEqual(deliveries, [{ method: "PUT", authorization: "test-secret", body: JSON.stringify({ content: "hello \"{{event}}\"", source: { agent: "agent" } }) }]);
  assert.equal(JSON.stringify(target).includes("test-secret"), false);
});
test("coverage: MCP targets support stdio and HTTP/SSE headers without requiring URL for stdio", () => {
  const stdio = targetSchema.parse({ id: "local", kind: "mcp", transport: "stdio", command: "node", args: ["server.mjs"], env: { TOKEN: { env: "MCP_TOKEN" } }, alwaysLoad: true });
  assert.equal(stdio.command, "node");
  for (const transport of ["http", "sse"]) assert.equal(targetSchema.parse({ id: "remote", kind: "mcp", transport, url: "https://example.com/mcp", headers: { Authorization: { env: "MCP_TOKEN" } } }).transport, transport);
  assert.equal(targetSchema.safeParse({ id: "bad", kind: "webhook", transport: "stdio", command: "node" }).success, false);
});
test("connection environment references resolve at runtime without mutating the saved target", () => {
  const old = process.env.HOOK_TEST_RUNTIME_SECRET;
  process.env.HOOK_TEST_RUNTIME_SECRET = "runtime-only";
  try {
    const target = targetSchema.parse({ id: "m", kind: "mcp", transport: "stdio", command: "node", args: ["server.mjs"], env: { TOKEN: { env: "HOOK_TEST_RUNTIME_SECRET" } }, alwaysLoad: true });
    assert.deepEqual(mcpConnection(target), { type: "stdio", command: "node", args: ["server.mjs"], env: { TOKEN: "runtime-only" }, alwaysLoad: true });
    assert.equal(JSON.stringify(target).includes("runtime-only"), false);
    const remote = targetSchema.parse({ id: "m", kind: "mcp", transport: "sse", url: "https://example.com/mcp", headers: { Authorization: { env: "HOOK_TEST_RUNTIME_SECRET" } } });
    assert.deepEqual(mcpConnection(remote), { type: "sse", url: "https://example.com/mcp", headers: { authorization: "runtime-only" } });
  } finally { if (old === undefined) delete process.env.HOOK_TEST_RUNTIME_SECRET; else process.env.HOOK_TEST_RUNTIME_SECRET = old; }
});
test("missing or malformed header secrets fail before any network request", async () => {
  for (const value of [undefined, "bad\r\nheader"]) {
    const old = process.env.HOOK_TEST_HEADER;
    if (value === undefined) delete process.env.HOOK_TEST_HEADER; else process.env.HOOK_TEST_HEADER = value;
    try {
      const config = settingsSchema.parse({ targets: [{ id: "h", kind: "webhook", url: "http://127.0.0.1:1", allowPrivateNetwork: true, headers: { Authorization: { env: "HOOK_TEST_HEADER" } } }] });
      await assert.rejects(deliverFeedback({ type: "notify", target: "h", text: "test" }, "id", config, new AbortController().signal, "completed", "a", async () => { }), /环境变量|换行/);
    } finally { if (old === undefined) delete process.env.HOOK_TEST_HEADER; else process.env.HOOK_TEST_HEADER = old; }
  }
});

test("external targets use an explicit private-network capability and shell-free stdio commands", () => {
  assert.match(webhookUrlIssue({ url: "http://127.0.0.1:1" }) ?? "", /私有网络/);
  assert.equal(webhookUrlIssue({ url: "http://127.0.0.1:1", allowPrivateNetwork: true }), undefined);
  assert.equal(targetSchema.safeParse({ id: "private", kind: "webhook", url: "http://127.0.0.1:1" }).success, false);
  assert.equal(targetSchema.safeParse({ id: "private", kind: "webhook", url: "http://127.0.0.1:1", allowPrivateNetwork: true }).success, true);
  assert.equal(targetSchema.safeParse({ id: "credentials", kind: "webhook", url: "https://user:pass@example.com/hook" }).success, false);
  assert.match(stdioCommandIssue("node; touch /tmp/pwned") ?? "", /Shell/);
  assert.match(stdioCommandIssue("../node") ?? "", /父目录/);
  assert.match(stdioArgumentIssue(["ok\nnot-ok"]) ?? "", /控制字符/);
  assert.throws(() => webhookRequest({ id: "private", kind: "webhook", url: "http://127.0.0.1:1" }, { text: "x", event: "test", agentId: "a", deliveryId: "d" }), /私有网络/);
});
test("connection schema rejects transport mismatches and runtime-managed headers", () => {
  for (const name of ["Host", "idempotency-key", "Content-Length", "bad header"]) {
    assert.equal(targetSchema.safeParse({ id: "h", kind: "webhook", url: "https://example.com", headers: { [name]: "x" } }).success, false);
  }
  assert.equal(targetSchema.safeParse({ id: "m", kind: "mcp", url: "https://example.com", command: "node" }).success, false);
  assert.equal(targetSchema.safeParse({ id: "h", kind: "webhook", url: "https://example.com", timeoutMs: 0 }).success, false);
});
