import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import { settingsSchema } from "../shared/contracts";
import { targetSchema, type Target } from "../shared/hook-actions";
import { webhookMethods } from "../shared/targets";
import { deliverFeedback, deliverWorkspaceNotification, NotificationNotSent, testWebhookTarget } from "../server/feedback";
import { webhookRequest } from "../server/targets";
import { createWebhookTestController, webhookConfigSignature } from "../client/webhook-test-guard";

type Captured = { method?: string; body: Buffer; headers: Record<string, string | string[] | undefined> };
async function receiver(t: TestContext) {
  const requests: Captured[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    requests.push({ method: request.method, body: Buffer.concat(chunks), headers: request.headers });
    response.writeHead(204).end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = server.address() as AddressInfo;
  const localWebhook = {
    kind: "webhook" as const,
    url: `http://127.0.0.1:${port}/hook`,
    allowPrivateNetwork: true,
  };
  return { localWebhook, requests };
}

async function bothPaths(target: Target) {
  const config = settingsSchema.parse({ rules: [], targets: [target] });
  await deliverFeedback({ type: "notify", target: target.id, text: "你好 & + {{event}}" }, "delivery-real", config,
    new AbortController().signal, "completed", "agent-real", async () => {});
  const result = await testWebhookTarget(target);
  assert.equal(result.ok, true);
  assert.equal(result.status, 204);
}

test("all supported webhook methods reach real HTTP with GET and HEAD bodyless", async t => {
  const fixture = await receiver(t);
  for (const method of webhookMethods) {
    const start = fixture.requests.length;
    const target = targetSchema.parse({
      ...fixture.localWebhook,
      id: "hook",
      method,
    });
    await bothPaths(target);
    const sent = fixture.requests.slice(start);
    assert.equal(sent.length, 2);
    for (const request of sent) {
      assert.equal(request.method, method);
      assert.ok(request.headers["idempotency-key"]);
      if (method === "GET" || method === "HEAD") {
        assert.equal(request.body.byteLength, 0);
        assert.equal(request.headers["content-type"], undefined);
      } else {
        assert.equal(request.headers["content-type"], "application/json");
        const body = JSON.parse(request.body.toString("utf8"));
        assert.equal(body.deliveryId, request.headers["idempotency-key"]);
        assert.equal(body.event, request === sent[0] ? "completed" : "test");
        assert.equal(body.agentId, request === sent[0] ? "agent-real" : "test");
      }
    }
  }
});

test("old webhook targets still default to POST and the unchanged JSON envelope", async t => {
  const fixture = await receiver(t);
  const target = targetSchema.parse({ ...fixture.localWebhook, id: "old" });
  assert.equal(target.bodyFormat, undefined);
  await bothPaths(target);
  assert.equal(fixture.requests[0].method, "POST");
  assert.equal(fixture.requests[0].body.toString("utf8"), JSON.stringify({
    text: "你好 & + {{event}}", event: "completed", agentId: "agent-real", deliveryId: "delivery-real",
  }));
  assert.equal(fixture.requests[0].headers["content-type"], "application/json");
  const testRequest = fixture.requests[1];
  assert.deepEqual(JSON.parse(testRequest.body.toString("utf8")), {
    text: "Paseo Hook Actions Webhook 连通性测试通知",
    event: "test",
    agentId: "test",
    deliveryId: testRequest.headers["idempotency-key"],
  });
});

test("workspace creation and archival send the workspace ID in the default webhook envelope", async t => {
  const { localWebhook, requests } = await receiver(t);
  const target = targetSchema.parse({ ...localWebhook, id: "workspace" });
  const config = settingsSchema.parse({ targets: [target] });
  const signal = new AbortController().signal;
  const text = "Repository workspace updated";
  const workspaceId = "workspace-real";
  const events = ["workspaceCreated", "workspaceArchived"] as const;

  for (const event of events) {
    const deliveryId = `delivery-${event}`;
    await deliverWorkspaceNotification({
      action: { type: "notify", target: target.id, text },
      config, signal, event, workspaceId, deliveryId,
    });
    const request = requests.at(-1);
    assert.ok(request);
    assert.equal(request.headers["idempotency-key"], deliveryId);
    assert.deepEqual(JSON.parse(request.body.toString("utf8")), { text, event, workspaceId, deliveryId });
  }
  assert.equal(requests.length, events.length);
});

test("a custom webhook body can interpolate the real workspace ID and can be tested", async t => {
  const { localWebhook, requests } = await receiver(t);
  const target = targetSchema.parse({
    ...localWebhook,
    id: "workspace-template",
    body: { source: { workspace: "{{workspaceId}}" }, content: "{{text}}" },
  });
  const text = "Archived {{event}}";
  await deliverWorkspaceNotification({
    action: { type: "notify", target: target.id, text },
    config: settingsSchema.parse({ targets: [target] }),
    signal: new AbortController().signal,
    event: "workspaceArchived",
    workspaceId: "workspace-real",
    deliveryId: "delivery-archive",
  });
  assert.equal((await testWebhookTarget(target)).ok, true);

  assert.deepEqual(requests.map(request => JSON.parse(request.body.toString("utf8"))), [
    { source: { workspace: "workspace-real" }, content: text },
    { source: { workspace: "test" }, content: "Paseo Hook Actions Webhook 连通性测试通知" },
  ]);
});

test("notifications with an ID placeholder unavailable for their event fail before HTTP", async t => {
  const { localWebhook, requests } = await receiver(t);
  const agentTarget = targetSchema.parse({ ...localWebhook, id: "agent", body: { workspace: "{{workspaceId}}" } });
  const workspaceTarget = targetSchema.parse({ ...localWebhook, id: "workspace", body: { agent: "{{agentId}}" } });
  const signal = new AbortController().signal;

  await assert.rejects(deliverFeedback(
    { type: "notify", target: agentTarget.id, text: "Agent finished" },
    "delivery-agent",
    settingsSchema.parse({ targets: [agentTarget] }),
    signal,
    "completed",
    "agent-real",
    async () => {},
  ), error => {
    assert.ok(error instanceof NotificationNotSent);
    assert.match(error.message, /workspaceId/);
    return true;
  });
  await assert.rejects(deliverWorkspaceNotification({
    action: { type: "notify", target: workspaceTarget.id, text: "Workspace created" },
    config: settingsSchema.parse({ targets: [workspaceTarget] }),
    signal,
    event: "workspaceCreated",
    workspaceId: "workspace-real",
    deliveryId: "delivery-workspace",
  }), error => {
    assert.ok(error instanceof NotificationNotSent);
    assert.match(error.message, /agentId/);
    return true;
  });
  assert.deepEqual(requests, []);
});

test("plain text sends UTF-8 bytes once and never JSON-quotes substitutions", async t => {
  const fixture = await receiver(t);
  const target = targetSchema.parse({
    ...fixture.localWebhook,
    id: "text",
    method: "DELETE",
    bodyFormat: "text",
    body: "{{text}}\n{{event}}|{{agentId}}|{{deliveryId}}",
  });
  await bothPaths(target);
  const first = fixture.requests[0];
  assert.deepEqual(first.body, Buffer.from("你好 & + {{event}}\ncompleted|agent-real|delivery-real", "utf8"));
  assert.equal(first.headers["content-type"], "text/plain; charset=utf-8");
  const second = fixture.requests[1];
  const delivery = second.headers["idempotency-key"];
  assert.deepEqual(second.body, Buffer.from(`Paseo Hook Actions Webhook 连通性测试通知\ntest|test|${delivery}`, "utf8"));
  assert.equal(second.headers["content-type"], "text/plain; charset=utf-8");
});

test("URL encoded forms encode Unicode and reserved bytes and repeat array keys", async t => {
  const fixture = await receiver(t);
  const target = targetSchema.parse({
    ...fixture.localWebhook,
    id: "form",
    method: "OPTIONS",
    bodyFormat: "form",
    body: {
      content: "{{text}}",
      tags: ["a b", "c+d&=", "中文"],
      count: 2,
      enabled: false,
      delivery: "{{deliveryId}}",
      empty: [],
    },
  });
  await bothPaths(target);
  const first = fixture.requests[0];
  assert.deepEqual(first.body, Buffer.from("content=%E4%BD%A0%E5%A5%BD+%26+%2B+%7B%7Bevent%7D%7D&tags=a+b&tags=c%2Bd%26%3D&tags=%E4%B8%AD%E6%96%87&count=2&enabled=false&delivery=delivery-real"));
  for (const request of fixture.requests) {
    assert.equal(request.headers["content-type"], "application/x-www-form-urlencoded; charset=utf-8");
    const form = new URLSearchParams(request.body.toString("utf8"));
    assert.deepEqual(form.getAll("tags"), ["a b", "c+d&=", "中文"]);
    assert.equal(form.get("delivery"), request.headers["idempotency-key"]);
    assert.equal(form.has("empty"), false);
    assert.equal(form.get("count"), "2");
    assert.equal(form.get("enabled"), "false");
  }
});

test("blank text and form bodies use their documented notification defaults", async t => {
  const fixture = await receiver(t);
  const textTarget = targetSchema.parse({
    ...fixture.localWebhook,
    id: "text",
    bodyFormat: "text",
  });
  await bothPaths(textTarget);
  assert.equal(fixture.requests[0].body.toString("utf8"), "你好 & + {{event}}");

  const formTarget = targetSchema.parse({
    ...fixture.localWebhook,
    id: "form",
    bodyFormat: "form",
  });
  await bothPaths(formTarget);
  const form = new URLSearchParams(fixture.requests[2].body.toString("utf8"));
  assert.deepEqual(Object.fromEntries(form), { text: "你好 & + {{event}}", event: "completed", agentId: "agent-real", deliveryId: "delivery-real" });
});

test("custom Content-Type and secret headers remain authoritative for both delivery paths", async t => {
  const fixture = await receiver(t);
  const previousType = process.env.HOOK_FORMAT_TEST_TYPE;
  const previousToken = process.env.HOOK_FORMAT_TEST_TOKEN;
  process.env.HOOK_FORMAT_TEST_TYPE = "text/markdown; charset=utf-8";
  process.env.HOOK_FORMAT_TEST_TOKEN = "runtime-secret-only";
  t.after(() => {
    if (previousType === undefined) delete process.env.HOOK_FORMAT_TEST_TYPE; else process.env.HOOK_FORMAT_TEST_TYPE = previousType;
    if (previousToken === undefined) delete process.env.HOOK_FORMAT_TEST_TOKEN; else process.env.HOOK_FORMAT_TEST_TOKEN = previousToken;
  });
  const target = targetSchema.parse({
    ...fixture.localWebhook,
    id: "headers",
    bodyFormat: "text",
    body: "{{text}}",
    headers: {
      "Content-Type": { env: "HOOK_FORMAT_TEST_TYPE" },
      Authorization: { env: "HOOK_FORMAT_TEST_TOKEN" },
    },
  });
  await bothPaths(target);
  for (const request of fixture.requests) {
    assert.equal(request.headers["content-type"], "text/markdown; charset=utf-8");
    assert.equal(request.headers.authorization, "runtime-secret-only");
  }
  assert.equal(JSON.stringify(target).includes("runtime-secret-only"), false);
  const getTarget = targetSchema.parse({
    ...fixture.localWebhook,
    id: "get",
    method: "GET",
    headers: { "Content-Type": "application/custom" },
  });
  await bothPaths(getTarget);
  assert.equal(fixture.requests[2].headers["content-type"], "application/custom");
  assert.equal(fixture.requests[2].body.byteLength, 0);
});

test("schema rejects bodies on GET/HEAD, invalid format shapes and MCP webhook formats", () => {
  const base = { id: "shape", kind: "webhook", url: "https://example.com/hook" };
  for (const method of ["GET", "HEAD"]) {
    for (const body of [null, false, 0, "", {}, []]) assert.equal(targetSchema.safeParse({ ...base, method, body }).success, false);
    assert.equal(targetSchema.safeParse({ ...base, method, bodyFormat: "text" }).success, true);
  }
  for (const body of [null, 0, false, {}, []]) assert.equal(targetSchema.safeParse({ ...base, bodyFormat: "text", body }).success, false);
  for (const body of [null, "x", [], { nested: {} }, { null: null }, { nested: [[1]] }]) {
    assert.equal(targetSchema.safeParse({ ...base, bodyFormat: "form", body }).success, false);
  }
  assert.equal(targetSchema.safeParse({ ...base, bodyFormat: "form", body: { str: "", num: 0, bool: false, array: ["x", 1, true] } }).success, true);
  assert.equal(targetSchema.safeParse({ ...base, bodyFormat: "xml" }).success, false);
  assert.equal(targetSchema.safeParse({ ...base, method: "TRACE" }).success, false);
  assert.equal(targetSchema.safeParse({ ...base, kind: "mcp", bodyFormat: "json" }).success, false);
});

test("JSON primitive bodies remain explicit and GET/HEAD helpers omit the body member", () => {
  const envelope = { text: "hello", event: "completed", agentId: "a", deliveryId: "d" };
  const target: Target = { id: "json", kind: "webhook", url: "https://example.com" };
  for (const body of [null, false, 0, "", []]) {
    assert.equal(webhookRequest({ ...target, body }, envelope).body, JSON.stringify(body));
  }
  for (const method of ["GET", "HEAD"] as const) {
    const request = webhookRequest({ ...target, method }, envelope);
    assert.equal(Object.hasOwn(request, "body"), false);
    assert.equal(Object.hasOwn(request.headers, "content-type"), false);
    assert.throws(() => webhookRequest({ ...target, method, body: "bad" }, envelope), /GET 和 HEAD/);
  }
});

test("unsupported placeholders and invalid direct configurations fail before HTTP", async t => {
  const fixture = await receiver(t);
  const base: Target = { ...fixture.localWebhook, id: "invalid" };
  const targets: Target[] = [
    { ...base, method: "GET", body: "explicit" },
    { ...base, bodyFormat: "text", body: {} },
    { ...base, bodyFormat: "form", body: { nested: {} } },
    { ...base, bodyFormat: "text", body: "{{unsupported}}" },
  ];
  for (const target of targets) {
    const result = await testWebhookTarget(target);
    assert.equal(result.ok, false);
    const config = { ...settingsSchema.parse({ rules: [] }), targets: [target] };
    await assert.rejects(deliverFeedback({ type: "notify", target: target.id, text: "hello" }, "d", config,
      new AbortController().signal, "completed", "a", async () => {}));
  }
  assert.equal(fixture.requests.length, 0);
});

test("changing body format invalidates a pending webhook test while omitted JSON stays equivalent", () => {
  const base: Target = { id: "signature", kind: "webhook", url: "https://example.com", body: "same bytes input" };
  const initial = webhookConfigSignature(base);
  assert.equal(initial, webhookConfigSignature({ ...base, bodyFormat: "json" }));
  const controller = createWebhookTestController();
  const token = controller.start(initial);
  const next = webhookConfigSignature({ ...base, bodyFormat: "text" });
  assert.notEqual(initial, next);
  assert.equal(controller.syncSignature(next), true);
  assert.equal(controller.isCurrent(token, next), false);
  assert.notEqual(next, webhookConfigSignature({ ...base, bodyFormat: "form" }));
});
