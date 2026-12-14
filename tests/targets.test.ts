import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { settingsSchema } from "../shared/contracts";
import type { Target } from "../shared/hook-actions";
import { storedTargetSchema, targetSchema } from "../shared/targets";
import { deliverFeedback } from "../server/feedback";
import { mcpConnection, webhookRequest } from "../server/targets";

test("coverage: webhook supports secret header references, body templates and custom method", async t => {
  const deliveries: { method?: string; authorization?: string; body: string }[] = [];
  const server = createServer(async (req, res) => { let body = ""; for await (const chunk of req) body += chunk; deliveries.push({ method: req.method, authorization: req.headers.authorization, body }); res.writeHead(204).end(); });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); delete process.env.HOOK_AUDIT_TOKEN; });
  process.env.HOOK_AUDIT_TOKEN = "test-secret";
  const { port } = server.address() as AddressInfo;
  const target = targetSchema.parse({
    id: "hook",
    kind: "webhook",
    url: `http://127.0.0.1:${port}`,
    allowPrivateNetwork: true,
    method: "PUT",
    headers: { Authorization: { env: "HOOK_AUDIT_TOKEN" } },
    body: {
      content: "{{text}}",
      source: { agent: "{{agentId}}" },
    },
    timeoutMs: 1000,
  });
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
      const config = settingsSchema.parse({
        targets: [{
          id: "h",
          kind: "webhook",
          url: "http://127.0.0.1:1",
          allowPrivateNetwork: true,
          headers: { Authorization: { env: "HOOK_TEST_HEADER" } },
        }],
      });
      await assert.rejects(deliverFeedback({ type: "notify", target: "h", text: "test" }, "id", config, new AbortController().signal, "completed", "a", async () => { }), /环境变量|换行/);
    } finally { if (old === undefined) delete process.env.HOOK_TEST_HEADER; else process.env.HOOK_TEST_HEADER = old; }
  }
});

test("new webhook targets require private access for local addresses and names", () => {
  const privateHosts = [
    "127.0.0.1",
    "10.2.3.4",
    "172.31.4.5",
    "192.168.1.5",
    "169.254.1.5",
    "100.64.0.1",
    "198.18.0.1",
    "198.19.255.254",
    "[::1]",
    "[fc00::1]",
    "[fd12::2]",
    "[fe80::1]",
    "[ff02::1]",
    "[::ffff:192.168.1.5]",
    "[::a00:1]",
    "localhost.",
    "job.LOCALHOST",
    "box.local.",
    "service.internal",
  ];
  for (const host of privateHosts) {
    const target: Target = { id: "private", kind: "webhook", url: `http://${host}/hook` };
    const rejected = targetSchema.safeParse(target);
    assert.equal(rejected.success, false, host);
    assert.match(rejected.error.issues[0].message, /私有网络/, host);
    assert.deepEqual(targetSchema.parse({ ...target, allowPrivateNetwork: true }), { ...target, allowPrivateNetwork: true });
  }
});

test("new webhook targets accept ordinary DNS names and documentation addresses", () => {
  const hosts = [
    "features.example.invalid",
    "ffmpeg.example.invalid",
    "fc.example.invalid",
    "fd.example.invalid",
    "192.0.2.4",
    "198.51.100.3",
    "203.0.113.5",
    "[2001:db8::1]",
    "[::ffff:192.0.2.4]",
  ];
  for (const host of hosts) {
    const target: Target = { id: "webhook", kind: "webhook", url: `https://${host}/hook` };
    assert.deepEqual(targetSchema.parse(target), target);
  }
});

test("stored webhook URLs stay readable while request building enforces the destination policy", () => {
  const envelope = { text: "hello", event: "test", agentId: "agent", deliveryId: "delivery" };
  const privateTarget = { id: "legacy-private", kind: "webhook", url: "http://127.0.0.1/hooks" };
  const storedPrivateTarget = storedTargetSchema.parse(privateTarget);
  assert.deepEqual(storedPrivateTarget, privateTarget);
  assert.throws(() => webhookRequest(storedPrivateTarget, envelope), /私有网络/);
  assert.equal(webhookRequest({ ...storedPrivateTarget, allowPrivateNetwork: true }, envelope).method, "POST");

  for (const url of ["malformed", "file:///tmp/example"]) {
    const target: Target = { id: "invalid-url", kind: "webhook", url, allowPrivateNetwork: true };
    assert.throws(() => webhookRequest(target, envelope), /地址无效/);
  }

  const credentialUrls = [
    "https://hook-user@example.invalid/hook",
    "https://:hook-password@example.invalid/hook",
    "https://hook-user:hook-password@service.internal/hook",
  ];
  for (const url of credentialUrls) {
    for (const allowPrivateNetwork of [false, true]) {
      const target = { id: "legacy-credentials", kind: "webhook", url, allowPrivateNetwork };
      const storedTarget = storedTargetSchema.parse(target);
      assert.deepEqual(storedTarget, target);
      assert.throws(() => targetSchema.parse(target), /用户名或密码/);
      assert.throws(() => webhookRequest(storedTarget, envelope), {
        message: "Webhook 地址不能包含用户名或密码",
      });
    }
  }
});

test("stdio preserves literal commands and arguments and rejects NUL", () => {
  const command = "/Applications/R&D/../Tools/mcp";
  const args = ["--title", "line\nbreak"];
  const target: Target = { id: "stdio", kind: "mcp", transport: "stdio", command, args };
  assert.deepEqual(mcpConnection(targetSchema.parse(target)), { type: "stdio", command, args });

  const invalidCommand = { ...target, command: "mcp\0server" };
  assert.throws(() => targetSchema.parse(invalidCommand), /命令不能包含 NUL/);
  assert.throws(() => mcpConnection(invalidCommand), /命令不能包含 NUL/);

  const invalidArgs = { ...target, args: ["--title", "title\0suffix"] };
  assert.throws(() => targetSchema.parse(invalidArgs), /启动参数不能包含 NUL/);
  assert.throws(() => mcpConnection(invalidArgs), /启动参数不能包含 NUL/);
});

test("connection schema rejects transport mismatches and runtime-managed headers", () => {
  for (const name of ["Host", "idempotency-key", "Content-Length", "bad header"]) {
    assert.equal(targetSchema.safeParse({ id: "h", kind: "webhook", url: "https://example.com", headers: { [name]: "x" } }).success, false);
  }
  assert.equal(targetSchema.safeParse({ id: "m", kind: "mcp", url: "https://example.com", command: "node" }).success, false);
  assert.equal(targetSchema.safeParse({ id: "h", kind: "webhook", url: "https://example.com", timeoutMs: 0 }).success, false);
});
