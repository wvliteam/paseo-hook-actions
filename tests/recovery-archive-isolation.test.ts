import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Controller } from "../server/controller";
import { Store, hash, writeAtomic } from "../server/store";
import type { Entry, Page, Session, TurnEvent } from "../server/types";
import { settingsSchema, type RecoveryStatus } from "../shared/contracts";
import { LIMIT_CODE } from "../shared/error";

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "recovery-journal-"));
  const settings = structuredClone(settingsSchema.parse({}));
  settings.settleWindowMs = 1;
  settings.resumeObservationTimeoutMs = 1000;
  const first = new Controller(new Store(directory), async () => settings, 2);
  t.after(async () => {
    await first.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  const agent = { id: "session", provider: "codex" as const, cwd: "/", workspaceId: "space", title: null,
    background: false, parentAgentId: null, metadata: {} };
  const failure = JSON.stringify({ error: { code: LIMIT_CODE } });
  const snapshot = { ...agent, status: "idle", activeTurn: null, pendingPermissions: [], lastError: failure } as unknown as NonNullable<Page["agent"]>;
  const entries: Entry[] = [], sent: string[] = [], statuses: RecoveryStatus[] = [];
  const add = (item: Entry["item"], turnId?: string) => {
    const seq = entries.length + 1;
    entries.push({ seqStart: seq, seqEnd: seq, item, turnId } as Entry);
  };
  const fail = (turnId: string): TurnEvent => {
    add({ type: "user_message", text: "task" }, turnId);
    add({ type: "error", message: failure }, turnId);
    return { agent, turnId, outcome: { kind: "failed", error: { message: failure } } };
  };
  const page = (seq: number) => ({ epoch: "e", window: { maxSeq: entries.length },
    entries: entries.filter(e => e.seqEnd > seq), hasNewer: false } as Page);
  const session: Session = {
    id: agent.id, snapshot: async () => snapshot, commands: async () => true,
    page: async () => page(0), after: async (_, seq) => page(seq),
    observe: () => ({ ready: Promise.resolve(), close() {} }),
    publish: async status => { statuses.push({ ...status }); }, appendNote: async () => {},
    send: async (text, clientMessageId) => {
      sent.push(text);
      const turnId = text === "/compact" ? undefined : "resume-" + sent.length;
      add({ type: "user_message", text, clientMessageId }, turnId);
      if (turnId) first.turn({ agent, turnId, outcome: { kind: "completed" } }, session);
      else add({ type: "compaction", trigger: "manual", status: "completed" });
    },
  };
  return { first, session, sent, statuses, fail, directory };
}

test("a display-only final write failure preserves recovered journal, status, and filtered pagination", async t => {
  const { first, session, sent, statuses, fail, directory } = await fixture(t);
  const historyDir = join(directory, "history", hash(session.id));
  const rename = fsPromises.rename;
  let rejected = 0;
  let failedArchive = "";
  fsPromises.rename = async (source, target) => {
    if (String(target).startsWith(historyDir + "/")) {
      const next = JSON.parse(await readFile(source, "utf8"));
      if (next.state === "confirmed" && next.startedAt > 1) {
        rejected++;
        failedArchive = String(target);
        throw Object.assign(new Error("synthetic display EIO"), { code: "EIO" });
      }
    }
    await rename(source, target);
  };
  syncBuiltinESMExports();
  t.after(() => { fsPromises.rename = rename; syncBuiltinESMExports(); });

  await writeAtomic(join(historyDir, "older.json"), {
    schemaVersion: 2, id: "older", event: "failed", source: "unknown", turnId: null,
    ruleId: "", configHash: "config", state: "confirmed", reason: "older", steps: [], startedAt: 1, updatedAt: 1,
  });
  first.turn(fail("a"), session);
  await first.waitIdle();
  const current = await first.store.read(session.id);
  assert.equal(rejected, 1);
  assert.equal(current?.phase, "recovered");
  assert.equal(statuses.at(-1)?.phase, "recovered");
  assert.equal(sent.length, 2);
  const stale = JSON.parse(await readFile(failedArchive, "utf8"));
  assert.equal(stale.id, current.incidentId);
  assert.equal(stale.state, "pending");

  const filter = { state: "confirmed" as const };
  const page = await first.hooks.historyPage(session.id, { limit: 1, filter });
  assert.deepEqual(page.records.map(row => [row.id, row.state]), [[current.incidentId, "confirmed"]]);
  assert.ok(page.nextCursor);
  assert.ok(!page.partial);
  const more = await first.hooks.historyPage(session.id, { limit: 1, filter, cursor: page.nextCursor });
  assert.deepEqual(more.records.map(row => row.id), ["older"]);
  assert.equal(more.nextCursor, null);
  assert.deepEqual((await first.hooks.history(session.id)).map(row => row.id), [current.incidentId, "older"]);

  await writeFile(join(directory, hash(session.id) + ".json"), "{");
  const unavailable = await first.hooks.historyPage(session.id, { limit: 1 });
  assert.equal(unavailable.partial, true);
  assert.equal(unavailable.nextCursor, null);
});

test("a main journal write failure is still a failed commit", async t => {
  const { first, session, sent, fail, directory } = await fixture(t);
  const rename = fsPromises.rename;
  let rejected = 0;
  fsPromises.rename = async (source, target) => {
    if (String(target) === join(directory, hash(session.id) + ".json")) {
      rejected++;
      throw Object.assign(new Error("synthetic journal EIO"), { code: "EIO" });
    }
    await rename(source, target);
  };
  syncBuiltinESMExports();
  t.after(() => { fsPromises.rename = rename; syncBuiltinESMExports(); });

  first.turn(fail("a"), session);
  await first.waitIdle();
  assert.ok(rejected > 0);
  assert.deepEqual(sent, []);
  assert.equal(await first.store.read(session.id), null);
  assert.deepEqual((await first.hooks.historyPage(session.id)).records, []);
});
