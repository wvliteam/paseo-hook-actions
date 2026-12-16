import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";
import { Controller } from "../server/controller";
import { Store } from "../server/store";
import type { Entry, Live, Page, Session, TurnEvent } from "../server/types";
import { settingsSchema, type HookExecutionStatus } from "../shared/contracts";
import { LIMIT_CODE } from "../shared/error";
import { DEFAULT_RECOVERY_RULES } from "../shared/rules";

const error = JSON.stringify({error: {code: LIMIT_CODE, message: "limit"}});
async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "paseo-final-settings-"));
  const settings = structuredClone(settingsSchema.parse({}));
  settings.targets = [{ id: "receiver", kind: "webhook", url: "https://old.example.com/notify" }];
  settings.settleWindowMs = 1;
  const store = new Store(directory);
  // Real reads yield a fresh settings snapshot, not a shared mutable object.
  const controller = new Controller(store, async () => structuredClone(settings), 1);
  t.after(async () => { await controller.dispose(); await rm(directory, { recursive: true, force: true }); });
  const id = "agent";
  const agent = { id, provider: "codex", cwd: "/workspace", workspaceId: "workspace", model: "test",
    status: "error", activeTurn: null, pendingPermissions: [], lastError: error, background: false };
  const rows: Entry[] = [];
  const sent: string[] = [];
  const observers = new Set<(live: Live) => void>();
  function add(item: Entry["item"], turnId?: string) {
    const seq = rows.length + 1;
    rows.push({ item, turnId, seqStart: seq, seqEnd: seq } as Entry);
    for (const listener of observers) {
      listener({ agentId: id, seq, epoch: "epoch", event: { type: "timeline", provider: "codex", item, turnId } } as Live);
    }
  }
  function page(entries: Entry[]) {
    return { agentId: id, epoch: "epoch", entries, window: { maxSeq: rows.length }, hasNewer: false } as Page;
  }
  const hooks = { onStatus: (_status: HookExecutionStatus) => {}, onCompact: () => {} };
  const session: Session = {
    id, snapshot: async () => agent as unknown as Awaited<ReturnType<Session["snapshot"]>>, commands: async () => true,
    page: async () => page(rows), after: async (_, seq) => page(rows.filter(row => row.seqEnd > seq)),
    observe: listener => {
      observers.add(listener);
      return { ready: Promise.resolve(), close: () => { observers.delete(listener); } };
    },
    send: async (text, clientMessageId) => {
      sent.push(text);
      add({ type: "user_message", text, clientMessageId });
      if (text === "/compact") {
        add({ type: "compaction", status: "completed", trigger: "manual" });
        hooks.onCompact();
      }
    },
    appendNote: async () => {}, publish: async () => {},
    publishHookExecution: async status => { hooks.onStatus(status); },
  };
  const event = (outcome: TurnEvent["outcome"]): TurnEvent => ({
    agent: { id, parentAgentId: null, metadata: {}, title: null, cwd: agent.cwd, provider: agent.provider, workspaceId: agent.workspaceId, background: false },
    outcome, turnId: "source",
  });
  const notify = { type: "notify", target: "receiver", text: "synthetic" } as const;
  const prompt = { type: "prompt", prompt: "synthetic next step", completion: "accepted" } as const;
  return { settings, controller, store, session, hooks, sent, add, event, notify, prompt };
}

for (const kind of ["generic", "success-model", "failed-model"] as const) {
  test(`${kind}: target URL changed after the notice reservation is saved`, async t => {
    const f = await fixture(t);
    const addresses: string[] = [];
    const latest = "https://new.example.com/notify";
    const rotate = () => {
      f.settings.targets = [{ id: "receiver", kind: "webhook", url: latest }];
    };
    t.mock.method(globalThis, "fetch", async (url: string) => {
      addresses.push(url);
      return new Response(null, { status: 204 });
    });
    if (kind === "failed-model") {
      f.add({ type: "user_message", text: "source" }, "source");
      f.add({ type: "error", message: error }, "source");
      f.settings.rules = [{ ...DEFAULT_RECOVERY_RULES[0], actions: [f.notify, f.prompt] }];
      const write = f.store.write.bind(f.store);
      f.store.write = async row => {
        await write(row);
        if (row.steps?.[0]?.submission === "unknown") rotate();
      };
      f.controller.turn(f.event({ kind: "failed", error: { message: error } }), f.session);
      await f.controller.waitIdle();
    } else {
      const model = kind === "success-model";
      f.settings.hookRules = [{ id: "notification", event: "completed", enabled: true, providers: ["codex"],
        workspaceIds: ["workspace"], actions: model ? [f.notify, f.prompt] : [f.notify] }];
      f.hooks.onStatus = status => {
        if (status.state === (model ? "uncertain" : "running")) rotate();
      };
      f.add({ type: "user_message", text: "source", clientMessageId: await f.controller.hooks.userInput(f.session.id) }, "source");
      await f.controller.hooks.turn(f.event({ kind: "completed" }), f.session, f.session.appendNote);
    }
    assert.deepEqual(addresses, [latest]);
    assert.deepEqual(f.sent, kind === "generic" ? [] : [f.prompt.prompt]);
  });
}

for (const kind of ["generic", "success-model", "failed-model"] as const) {
  test(kind + ": a header invalidated during quota reservation fails before transport and refunds the quota", async t => {
    const f = await fixture(t);
    const notify = { ...f.notify, maxPerHour: 1 };
    const ruleId = kind === "failed-model" ? DEFAULT_RECOVERY_RULES[0].id : "notification";
    const reserve = f.controller.hooks.reserveNotificationAttempt.bind(f.controller.hooks);
    f.controller.hooks.reserveNotificationAttempt = async (agent, rule, limit) => {
      const quota = await reserve(agent, rule, limit);
      f.settings.targets = [{ ...f.settings.targets[0], headers: { "x-label": "示例" } }];
      return quota;
    };
    const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));
    if (kind === "failed-model") {
      f.add({ type: "user_message", text: "source" }, "source");
      f.add({ type: "error", message: error }, "source");
      f.settings.rules = [{ ...DEFAULT_RECOVERY_RULES[0], actions: [notify, f.prompt] }];
      f.controller.turn(f.event({ kind: "failed", error: { message: error } }), f.session);
      await f.controller.waitIdle();
    } else {
      f.settings.hookRules = [{ id: ruleId, event: "completed", enabled: true, providers: ["codex"],
        workspaceIds: ["workspace"], actions: kind === "generic" ? [notify] : [notify, f.prompt] }];
      f.add({ type: "user_message", text: "source", clientMessageId: await f.controller.hooks.userInput(f.session.id) }, "source");
      await f.controller.hooks.turn(f.event({ kind: "completed" }), f.session, f.session.appendNote);
    }
    assert.equal(fetch.mock.calls.length, 0);
    assert.deepEqual(f.sent, []);
    const [row] = await f.controller.hooks.history(f.session.id);
    assert.equal(row.state, "failed");
    assert.equal(row.steps[0].submission, undefined);
    assert.match(row.reason, /请求地址或请求头格式无效/);
    const returned = await reserve(f.session.id, ruleId, 1);
    assert.ok(returned, "a transport never invoked must not consume the only quota slot");
    await returned.refund();
  });
}

test("a higher priority failure rule becoming the first match during compact stops the old chain", async t => {
  const f = await fixture(t);
  f.add({ type: "user_message", text: "source" }, "source");
  f.add({ type: "error", message: error }, "source");
  const original = DEFAULT_RECOVERY_RULES[0];
  const replacement = { ...original, id: "priority-override", actions: [{ ...f.prompt, prompt: "new winner" }] };
  f.settings.rules = [original, replacement];
  f.hooks.onCompact = () => { f.settings.rules = [replacement, original]; };
  f.controller.turn(f.event({ kind: "failed", error: { message: error } }), f.session);
  await f.controller.waitIdle();
  assert.deepEqual(f.sent, ["/compact"]);
  assert.match((await f.store.read(f.session.id))?.reason ?? "", /恢复规则发生变化/);
});

for (const phase of ["preflight", "after reservation", "unknown delivery"] as const) {
  test(`failed recovery notification quota: ${phase}`, async t => {
    const f = await fixture(t);
    f.add({ type: "user_message", text: "source" }, "source");
    f.add({ type: "error", message: error }, "source");
    f.settings.rules = [{ ...DEFAULT_RECOVERY_RULES[0], actions: [{ ...f.notify, maxPerHour: 1 }, f.prompt] }];
    const invalidate = () => {
      f.settings.targets = [{ id: "receiver", kind: "webhook", url: "https://old.example.com/notify", headers: { "X-Test": "invalid\nheader" } }];
    };
    let reserved = 0, refunded = 0, invoked = 0;
    f.controller.hooks.reserveNotificationAttempt = async () => {
      reserved++;
      if (phase === "after reservation") invalidate();
      return { refund: async () => { refunded++; } };
    };
    if (phase === "preflight") invalidate();
    t.mock.method(globalThis, "fetch", async () => {
      invoked++;
      throw new Error("synthetic connection ended before response");
    });
    f.controller.turn(f.event({ kind: "failed", error: { message: error } }), f.session);
    await f.controller.waitIdle();
    const row = await f.store.read(f.session.id);
    assert.equal(reserved, phase === "preflight" ? 0 : 1);
    assert.equal(refunded, phase === "after reservation" ? 1 : 0);
    assert.equal(invoked, phase === "unknown delivery" ? 1 : 0);
    assert.equal(row?.steps?.[0].submission, phase === "unknown delivery" ? "unknown" : undefined);
    assert.deepEqual(f.sent, []);
  });
}
