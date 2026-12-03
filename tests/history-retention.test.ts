import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PluginHookAgent } from "@getpaseo/plugin/server";
import { settingsSchema } from "../shared/contracts";
import type { Execution } from "../shared/hook-actions";
import { DedupLedgerError, HookRunner } from "../server/hook-runner";
import { readJson } from "../server/prompt-tracker";
import { hash, Store, writeAtomic } from "../server/store";
import type { Session } from "../server/types";

function makeAgent(id: string): PluginHookAgent {
  return {
    id,
    workspaceId: "ws-1",
    title: "Test Agent",
    provider: "codex",
    cwd: "/tmp",
    background: false,
    metadata: {},
    parentAgentId: null,
  };
}

function makeExec(id: string, state: Execution["state"], startedAt: number, updatedAt = startedAt): Execution {
  return {
    schemaVersion: 3,
    id,
    ruleId: "r-started",
    event: "started",
    source: "event",
    turnId: null,
    configHash: "h1",
    state,
    reason: "ok",
    startedAt,
    updatedAt,
    steps: [],
  };
}

const startedConfig = settingsSchema.parse({
  enabled: true,
  hookRules: [{
    id: "r-started",
    enabled: true,
    event: "started",
    providers: ["*"],
    actions: [{ type: "note", text: "started" }],
  }],
});

test("default 100-record pruning preserves idempotency so replaying event #1 does not re-execute", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-retention-dedup-"));
  try {
    const store = new Store(dir);
    const runner = new HookRunner(store, async () => startedConfig, () => false);
    const agent = makeAgent("agent-dedup-1");
    let performCount = 0;
    const perform = async () => {
      performCount++;
      return "备注已写入";
    };

    for (let i = 1; i <= 101; i++) {
      await runner.dispatch("started", agent, `turn-${i}`, { "turn.id": `turn-${i}` }, perform);
    }
    assert.equal(performCount, 101);

    const pruned = await runner.pruneHistory(agent.id);
    assert.equal(pruned.runs, 1);

    const runsDir = join(dir, "hooks", hash(agent.id), "runs");
    assert.equal((await readdir(runsDir)).filter(f => f.endsWith(".json")).length, 100);

    await runner.dispatch("started", agent, "turn-1", { "turn.id": "turn-1" }, perform);
    assert.equal(performCount, 101);

    await runner.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("two HookRunner instances sharing a Store serialize pruning and never overwrite dedup entries", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-retention-xinstance-"));
  try {
    const store = new Store(dir);
    const agent = makeAgent("agent-xinstance-1");
    let performCount = 0;
    const perform = async () => {
      performCount++;
      return "备注已写入";
    };

    let enteredFirstRead!: () => void;
    const firstReadStarted = new Promise<void>(resolve => { enteredFirstRead = resolve; });
    let releaseFirstRead!: () => void;
    const allowFirstRead = new Promise<void>(resolve => { releaseFirstRead = resolve; });
    let pausedOnce = false;

    const runner1 = new HookRunner(store, async () => startedConfig, () => false, undefined, {
      readDedupRawFile: async filePath => {
        if (!pausedOnce) {
          pausedOnce = true;
          enteredFirstRead();
          await allowFirstRead;
        }
        return readFile(filePath, "utf8");
      },
    });
    const runner2 = new HookRunner(store, async () => startedConfig, () => false);

    for (let i = 1; i <= 101; i++) {
      await runner2.dispatch("started", agent, `turn-${i}`, { "turn.id": `turn-${i}` }, perform);
    }
    assert.equal(performCount, 101);

    const prune1Promise = runner1.pruneHistory(agent.id);
    await firstReadStarted;

    await runner2.dispatch("started", agent, "turn-102", { "turn.id": "turn-102" }, perform);
    assert.equal(performCount, 102);

    let prune2Finished = false;
    const prune2Promise = runner2.pruneHistory(agent.id).then(res => {
      prune2Finished = true;
      return res;
    });

    await Promise.resolve();
    assert.equal(prune2Finished, false, "runner2 must not enter maintenance critical section while runner1 holds lock");

    releaseFirstRead();
    const [res1, res2] = await Promise.all([prune1Promise, prune2Promise]);
    assert.equal(res1.runs + res2.runs, 2);

    const dedupRaw = JSON.parse(await readFile(join(dir, "hooks", hash(agent.id), "dedup.json"), "utf8")) as Record<string, unknown>;
    assert.equal(Object.keys(dedupRaw).length, 2, "both pruned events must be recorded in dedup.json");

    await runner2.dispatch("started", agent, "turn-1", { "turn.id": "turn-1" }, perform);
    await runner2.dispatch("started", agent, "turn-2", { "turn.id": "turn-2" }, perform);
    assert.equal(performCount, 102);

    await Promise.all([runner1.stop(), runner2.stop()]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("queued runner B cancels immediately on stop() while runner A is blocked, and runner C still waits for A", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-retention-queue-cancel-"));
  try {
    const store = new Store(dir);
    const agent = makeAgent("agent-queue-cancel-1");
    const runsDir = join(dir, "hooks", hash(agent.id), "runs");
    const now = 1_800_000_000_000;
    for (let i = 1; i <= 102; i++) {
      await writeAtomic(join(runsDir, `e${i}.json`), makeExec(`e${i}`, "confirmed", now - (103 - i) * 1000));
    }

    let enteredA!: () => void;
    const aStarted = new Promise<void>(resolve => { enteredA = resolve; });
    let releaseA!: () => void;
    const allowA = new Promise<void>(resolve => { releaseA = resolve; });
    let aPausedOnce = false;
    let bEnteredCleanup = false;
    let cEnteredCleanup = false;

    const runnerA = new HookRunner(store, async () => startedConfig, () => false, undefined, {
      readDedupRawFile: async filePath => {
        if (!aPausedOnce) {
          aPausedOnce = true;
          enteredA();
          await allowA;
        }
        return readFile(filePath, "utf8");
      },
    });
    const runnerB = new HookRunner(store, async () => startedConfig, () => false, undefined, {
      readDedupRawFile: async filePath => {
        bEnteredCleanup = true;
        return readFile(filePath, "utf8");
      },
    });
    const runnerC = new HookRunner(store, async () => startedConfig, () => false, undefined, {
      readDedupRawFile: async filePath => {
        cEnteredCleanup = true;
        return readFile(filePath, "utf8");
      },
    });

    // 1. A starts and pauses inside readDedupRawFile (holding the maintenance lock).
    const pruneA = runnerA.pruneHistory(agent.id, { now });
    await aStarted;

    // 2. B and C enqueue behind A for the same agent.
    const pruneB = runnerB.pruneHistory(agent.id, { now }).then(
      () => ({ ok: true as const }),
      err => ({ ok: false as const, message: (err as Error).message }),
    );
    const pruneC = runnerC.pruneHistory(agent.id, { now });

    // 3. B.stop() MUST resolve immediately while A is STILL blocked!
    await runnerB.stop();
    const bOutcome = await pruneB;
    assert.equal(bOutcome.ok, false);
    assert.equal(bOutcome.message, "历史维护已停止");
    assert.equal(bEnteredCleanup, false, "canceled runner B must never enter cleanup");

    // 4. After B cancels, C MUST still be waiting for A (must NOT overtake A).
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(cEnteredCleanup, false, "runner C must not overtake still-blocked runner A");

    // 5. Release A -> A finishes, then C runs cleanly.
    releaseA();
    const [resA, resC] = await Promise.all([pruneA, pruneC]);
    assert.equal(resA.runs, 2);
    assert.equal(resC.runs, 0);
    assert.equal(cEnteredCleanup, true, "runner C must execute after A releases");
    assert.equal(bEnteredCleanup, false);

    await Promise.all([runnerA.stop(), runnerC.stop()]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("stopping a runner while contending on an external file lock cancels cleanly", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-retention-lock-cancel-"));
  try {
    const store = new Store(dir);
    const agent = "agent-lock-cancel-1";
    const maintenanceLocks = new Store(join(dir, "hooks", "maintenance-locks"));
    const releaseExternal = await maintenanceLocks.acquire(hash(agent));
    try {
      const runner = new HookRunner(store, async () => startedConfig, () => false);
      const prunePromise = runner.pruneHistory(agent).then(
        () => ({ ok: true as const }),
        err => ({ ok: false as const, message: (err as Error).message }),
      );
      await new Promise(resolve => setTimeout(resolve, 15));
      await runner.stop();
      const outcome = await prunePromise;
      assert.equal(outcome.ok, false);
      assert.equal(outcome.message, "历史维护已停止");
    } finally {
      await releaseExternal();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("two independent OS processes forced into lock contention via IPC serialize maintenance without losing dedup entries", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-retention-xproc-ipc-"));
  try {
    const store = new Store(dir);
    const agent = makeAgent("agent-xproc-ipc-1");
    const runsDir = join(dir, "hooks", hash(agent.id), "runs");
    const now = 1_800_000_000_000;

    // Seed 101 terminal executions first so Process 1 wants to prune turn-1.
    for (let i = 1; i <= 101; i++) {
      const id = hash(JSON.stringify([agent.id, "started", `turn-${i}`]));
      await writeAtomic(join(runsDir, hash(id) + ".json"), makeExec(id, "confirmed", now - (103 - i) * 1000));
    }

    const workerScript = `
      import { readFile } from "node:fs/promises";
      import { Store } from "./server/store.ts";
      import { HookRunner } from "./server/hook-runner.ts";
      import { settingsSchema } from "./shared/contracts.ts";
      const store = new Store(process.env.TEST_DIR);
      const pause = process.env.TEST_PAUSE === "1";
      let pausedOnce = false;
      let reportedContention = false;
      let reportedCritical = false;
      const runner = new HookRunner(store, async () => settingsSchema.parse({}), () => false, undefined, {
        onMaintenanceLockRetry: () => {
          if (!pause && !reportedContention) {
            reportedContention = true;
            process.send?.({ type: "contending" });
          }
        },
        readDedupRawFile: async filePath => {
          if (pause && !pausedOnce) {
            pausedOnce = true;
            process.send?.({ type: "in-lock" });
            await new Promise(resolve => {
              const onMsg = msg => {
                if (msg && msg.type === "release") {
                  process.off("message", onMsg);
                  resolve();
                }
              };
              process.on("message", onMsg);
            });
          } else if (!pause && !reportedCritical) {
            reportedCritical = true;
            process.send?.({ type: "entered-critical" });
          }
          return readFile(filePath, "utf8");
        },
      });
      const res = await runner.pruneHistory(process.env.TEST_AGENT, { now: Number(process.env.TEST_NOW) });
      await runner.stop();
      process.send?.({ type: "done", res });
      process.disconnect?.();
    `;

    type WorkerMsg = { type?: string; res?: { runs: number } };
    const spawnWorker = (pause: boolean) => {
      const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", workerScript], {
        env: { ...process.env, TEST_DIR: dir, TEST_AGENT: agent.id, TEST_NOW: String(now), TEST_PAUSE: pause ? "1" : "0" },
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      });
      const stderrChunks: string[] = [];
      child.stderr?.on("data", chunk => stderrChunks.push(String(chunk)));
      return { child, stderr: () => stderrChunks.join("") };
    };

    const withSafetyTimeout = <T>(promise: Promise<T>, label: string, ms = 15000): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), ms);
        promise.then(
          val => { clearTimeout(timer); resolve(val); },
          err => { clearTimeout(timer); reject(err); },
        );
      });

    const p1 = spawnWorker(true);
    let p2: ReturnType<typeof spawnWorker> | undefined;
    try {
      let p1InLock = false;
      let p1Done: { runs: number } | null = null;
      let resolveP1InLock!: () => void;
      let rejectP1InLock!: (err: Error) => void;
      const p1InLockPromise = new Promise<void>((resolve, reject) => {
        resolveP1InLock = resolve;
        rejectP1InLock = reject;
      });
      let resolveP1Done!: (res: { runs: number }) => void;
      let rejectP1Done!: (err: Error) => void;
      const p1DonePromise = new Promise<{ runs: number }>((resolve, reject) => {
        resolveP1Done = resolve;
        rejectP1Done = reject;
      });
      void p1DonePromise.catch(() => {});

      p1.child.on("message", (msg: WorkerMsg) => {
        if (msg?.type === "in-lock") {
          p1InLock = true;
          resolveP1InLock();
        } else if (msg?.type === "done" && msg.res) {
          p1Done = msg.res;
          resolveP1Done(msg.res);
        }
      });
      p1.child.on("error", err => {
        rejectP1InLock(err);
        rejectP1Done(err);
      });
      p1.child.on("exit", (code, signal) => {
        if (!p1InLock) rejectP1InLock(new Error(`p1 exited before entering lock (${code ?? signal}): ${p1.stderr()}`));
        if (!p1Done || code !== 0) rejectP1Done(new Error(`p1 exited abnormally (${code ?? signal}): ${p1.stderr()}`));
      });

      // 1. Wait for Process 1 to hold the maintenance file lock and pause inside the critical section.
      await withSafetyTimeout(p1InLockPromise, "p1 in-lock");

      // 2. Add turn-102 while Process 1 holds the lock, then launch Process 2.
      const id102 = hash(JSON.stringify([agent.id, "started", "turn-102"]));
      await writeAtomic(join(runsDir, hash(id102) + ".json"), makeExec(id102, "confirmed", now - 500));

      p2 = spawnWorker(false);
      let p1Released = false;
      let p2Contended = false;
      let p2EnteredCritical = false;
      let p2Done: { runs: number } | null = null;
      let resolveP2Contending!: () => void;
      let rejectP2Contending!: (err: Error) => void;
      const p2ContendingPromise = new Promise<void>((resolve, reject) => {
        resolveP2Contending = resolve;
        rejectP2Contending = reject;
      });
      let resolveP2Done!: (res: { runs: number }) => void;
      let rejectP2Done!: (err: Error) => void;
      const p2DonePromise = new Promise<{ runs: number }>((resolve, reject) => {
        resolveP2Done = resolve;
        rejectP2Done = reject;
      });
      void p2DonePromise.catch(() => {});

      p2.child.on("message", (msg: WorkerMsg) => {
        if (msg?.type === "contending") {
          p2Contended = true;
          resolveP2Contending();
        } else if (msg?.type === "entered-critical") {
          p2EnteredCritical = true;
          if (!p1Released) {
            const err = new Error("Process 2 entered critical section while Process 1 still held maintenance lock");
            rejectP2Contending(err);
            rejectP2Done(err);
          }
        } else if (msg?.type === "done" && msg.res) {
          p2Done = msg.res;
          if (!p1Released) {
            const err = new Error("Process 2 finished before Process 1 released maintenance lock");
            rejectP2Contending(err);
            rejectP2Done(err);
            return;
          }
          resolveP2Done(msg.res);
        }
      });
      p2.child.on("error", err => {
        rejectP2Contending(err);
        rejectP2Done(err);
      });
      p2.child.on("exit", (code, signal) => {
        if (!p2Contended) rejectP2Contending(new Error(`p2 exited without contending on lock (${code ?? signal}): ${p2!.stderr()}`));
        if (!p2Done || code !== 0) rejectP2Done(new Error(`p2 exited abnormally (${code ?? signal}): ${p2!.stderr()}`));
      });

      // 3. Deterministic contention proof: Process 2 MUST hit the busy lock and report "contending"
      // without entering the critical section or finishing while Process 1 still holds the lock.
      await withSafetyTimeout(p2ContendingPromise, "p2 lock contention");
      assert.equal(p2Contended, true);
      assert.equal(p2EnteredCritical, false, "Process 2 must not enter critical section while Process 1 holds lock");
      assert.equal(p2Done, null, "Process 2 must not finish while Process 1 holds lock");

      // 4. Release Process 1 -> Process 1 writes turn-1 and unlocks -> Process 2 acquires lock and writes turn-2.
      p1Released = true;
      p1.child.send({ type: "release" });
      const [r1, r2] = await withSafetyTimeout(Promise.all([p1DonePromise, p2DonePromise]), "p1 and p2 completion");
      assert.equal(p2EnteredCritical, true, "Process 2 must enter critical section after Process 1 releases lock");
      assert.equal(r1.runs + r2.runs, 2);

      const dedup = JSON.parse(await readFile(join(dir, "hooks", hash(agent.id), "dedup.json"), "utf8")) as Record<string, unknown>;
      assert.equal(Object.keys(dedup).length, 2, "both cross-process pruned entries must survive in dedup.json");

      const runner = new HookRunner(store, async () => startedConfig, () => false);
      let performCount = 0;
      await runner.dispatch("started", agent, "turn-1", { "turn.id": "turn-1" }, async () => { performCount++; return "ok"; });
      await runner.dispatch("started", agent, "turn-2", { "turn.id": "turn-2" }, async () => { performCount++; return "ok"; });
      assert.equal(performCount, 0);
      await runner.stop();
    } finally {
      const waitExit = (child?: ReturnType<typeof spawn>) => {
        if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
        return new Promise<void>(resolve => {
          child.once("exit", () => resolve());
          child.kill("SIGKILL");
        });
      };
      await Promise.all([waitExit(p1.child), waitExit(p2?.child)]);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("corrupted or unreadable dedup ledger stops execution and pruning before deleting expired receipts or logs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-retention-corrupt-"));
  try {
    const store = new Store(dir);
    const agent = makeAgent("agent-corrupt-1");
    let performCount = 0;
    const perform = async () => {
      performCount++;
      return "备注已写入";
    };

    const runner = new HookRunner(store, async () => startedConfig, () => false);
    for (let i = 1; i <= 101; i++) {
      await runner.dispatch("started", agent, `turn-${i}`, { "turn.id": `turn-${i}` }, perform);
    }
    assert.equal(performCount, 101);
    assert.equal((await runner.pruneHistory(agent.id)).runs, 1);
    await runner.stop();

    const dedupFile = join(dir, "hooks", hash(agent.id), "dedup.json");
    const runsDir = join(dir, "hooks", hash(agent.id), "runs");
    const messagesDir = join(dir, "hooks", hash(agent.id), "messages");

    // Seed an expired message receipt (> 7 days old) to verify corrupted dedup halts BEFORE deleting any receipts!
    const expiredReceipt = join(messagesDir, hash("expired-msg-1") + ".json");
    await writeAtomic(expiredReceipt, { user: true });
    const oldDate = new Date(Date.now() - 14 * 86400000);
    await utimes(expiredReceipt, oldDate, oldDate);

    const cases: Array<{ name: string; content: string }> = [
      { name: "truncated JSON", content: "{\"abc\":" },
      { name: "JSON null", content: "null" },
      { name: "JSON array", content: "[]" },
      { name: "invalid entry shape", content: JSON.stringify({ id1: { ruleId: "", event: "started", at: -1 } }) },
      { name: "reserved key", content: "{\"__proto__\":{\"ruleId\":\"r1\",\"event\":\"started\",\"at\":1}}" },
    ];

    for (const c of cases) {
      await writeFile(dedupFile, c.content, "utf8");
      const freshRunner = new HookRunner(store, async () => startedConfig, () => false);

      await assert.rejects(
        () => freshRunner.dispatch("started", agent, "turn-1", { "turn.id": "turn-1" }, perform),
        DedupLedgerError,
        `case ${c.name}: dispatch must reject on corrupted ledger`,
      );
      assert.equal(performCount, 101, `case ${c.name}: perform must not run`);

      await assert.rejects(
        () => freshRunner.pruneHistory(agent.id, { maxRecords: 10 }),
        DedupLedgerError,
        `case ${c.name}: pruneHistory must reject on corrupted ledger`,
      );
      assert.equal(await readFile(dedupFile, "utf8"), c.content, `case ${c.name}: corrupted file must be preserved`);
      assert.equal((await readdir(runsDir)).filter(f => f.endsWith(".json")).length, 100, `case ${c.name}: runs/ must not be deleted`);
      await assert.doesNotReject(() => access(expiredReceipt), `case ${c.name}: expired message receipt must NOT be deleted when dedup ledger is corrupted`);
      await freshRunner.stop();
    }

    const ioErrRunner = new HookRunner(store, async () => startedConfig, () => false, undefined, {
      readDedupRawFile: async () => {
        const err = Object.assign(new Error("permission denied"), { code: "EACCES" });
        throw err;
      },
    });
    await assert.rejects(
      () => ioErrRunner.dispatch("started", agent, "turn-1", { "turn.id": "turn-1" }, perform),
      DedupLedgerError,
    );
    await assert.rejects(
      () => ioErrRunner.pruneHistory(agent.id, { maxRecords: 10 }),
      DedupLedgerError,
    );
    assert.equal(performCount, 101);
    assert.equal((await readdir(runsDir)).filter(f => f.endsWith(".json")).length, 100);
    await assert.doesNotReject(() => access(expiredReceipt), "expired message receipt must remain intact on EACCES");
    await ioErrRunner.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("fresh execution receipt protects accepted execution from pruning, and missing record on late turn() is handled safely", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-retention-receipt-"));
  try {
    const store = new Store(dir);
    const config = settingsSchema.parse({
      enabled: true,
      hookRules: [{
        id: "r-completed",
        enabled: true,
        event: "completed",
        providers: ["*"],
        actions: [{ type: "note", text: "done" }],
      }],
    });
    const runner = new HookRunner(store, async () => config, () => false);
    const agent = makeAgent("agent-receipt-1");
    const now = 1_800_000_000_000;
    const runsDir = join(dir, "hooks", hash(agent.id), "runs");
    const messagesDir = join(dir, "hooks", hash(agent.id), "messages");

    const acceptedExecId = "exec-accepted-1";
    const acceptedExec: Execution = {
      ...makeExec(acceptedExecId, "confirmed", now - 200_000),
      event: "completed",
      deliveryId: "hook-msg-accepted-1",
      steps: [{ stepId: "s1", type: "prompt", completion: "accepted", state: "SDK 已接收", submission: "accepted", deliveryId: "hook-msg-accepted-1" }],
    };
    await writeAtomic(join(runsDir, hash(acceptedExecId) + ".json"), acceptedExec);
    const receiptPath = join(messagesDir, hash("hook-msg-accepted-1") + ".json");
    await writeAtomic(receiptPath, { execution: acceptedExecId });
    const freshDate = new Date(now - 1000);
    await utimes(receiptPath, freshDate, freshDate);

    for (let i = 1; i <= 101; i++) {
      const id = `newer-${i}`;
      await writeAtomic(join(runsDir, hash(id) + ".json"), makeExec(id, "confirmed", now - (102 - i) * 1000));
    }

    const pruned = await runner.pruneHistory(agent.id, { now });
    assert.equal(pruned.runs, 1);
    assert.ok(await readJson(join(runsDir, hash(acceptedExecId) + ".json")), "referenced execution record must survive pruning");

    const missingExecId = "exec-already-archived";
    await writeAtomic(join(messagesDir, hash("hook-msg-missing") + ".json"), { execution: missingExecId });
    const fakeSession: Session = {
      id: agent.id,
      snapshot: async () => ({ ...agent, status: "idle", pendingPermissions: [], lastError: null, archivedAt: null } as unknown as Awaited<ReturnType<Session["snapshot"]>>),
      commands: async () => false,
      page: async () => ({
        epoch: "ep-1",
        window: { minSeq: 1, maxSeq: 2 },
        entries: [{
          seqStart: 1,
          seqEnd: 1,
          turnId: "turn-late-1",
          item: { type: "user_message", text: "auto", clientMessageId: "hook-msg-missing" },
        }],
        hasNewer: false,
      } as unknown as Awaited<ReturnType<Session["page"]>>),
      after: async () => ({ epoch: "ep-1", window: { minSeq: 1, maxSeq: 2 }, entries: [], hasNewer: false } as unknown as Awaited<ReturnType<Session["after"]>>),
      observe: () => ({ ready: Promise.resolve(), close: () => {} }),
      send: async () => {},
      appendNote: async () => {},
      publish: async () => {},
    };
    const consumed = await runner.turn(
      { agent, turnId: "turn-late-1", outcome: { kind: "completed" } },
      fakeSession,
      async () => {},
    );
    assert.equal(consumed, true);

    await runner.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("deterministic concurrent interleaving between history() read and pruneHistory() never fails", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-retention-race-"));
  try {
    const store = new Store(dir);
    const agent = "agent-race-1";
    const runsDir = join(dir, "hooks", hash(agent), "runs");
    const now = 1_800_000_000_000;

    await writeAtomic(join(runsDir, "r1.json"), makeExec("r1", "confirmed", now - 3000));
    await writeAtomic(join(runsDir, "r2.json"), makeExec("r2", "confirmed", now - 2000));
    await writeAtomic(join(runsDir, "r3.json"), makeExec("r3", "confirmed", now - 1000));

    let enteredVictimRead!: () => void;
    const victimReadStarted = new Promise<void>(resolve => { enteredVictimRead = resolve; });
    let releaseVictimRead!: () => void;
    const allowVictimRead = new Promise<void>(resolve => { releaseVictimRead = resolve; });

    const runner = new HookRunner(store, async () => settingsSchema.parse({}), () => false, undefined, {
      readRecordFile: async filePath => {
        if (filePath.endsWith("r1.json")) {
          enteredVictimRead();
          await allowVictimRead;
        }
        return readJson(filePath);
      },
    });

    const historyPromise = runner.history(agent);
    await victimReadStarted;

    const pruned = await runner.pruneHistory(agent, { maxRecords: 2, now });
    assert.equal(pruned.runs, 1);

    releaseVictimRead();
    const rows = await historyPromise;
    assert.deepEqual(rows.map(r => r.id), ["r3", "r2"]);

    await runner.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("periodic maintenance timer actually fires, survives a sweep error, prunes unqueried agents, and halts on stop()", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-retention-timer-"));
  try {
    const store = new Store(dir);
    const unqueriedAgent = "agent-timer-unqueried";
    const runsDir = join(dir, "hooks", hash(unqueriedAgent), "runs");
    const now = Date.now();

    for (let i = 1; i <= 102; i++) {
      await writeAtomic(join(runsDir, `e${i}.json`), makeExec(`e${i}`, "confirmed", now - (103 - i) * 1000));
    }

    let sweepCalls = 0;
    let resolveSecondSweep!: () => void;
    const secondSweepDone = new Promise<void>(resolve => { resolveSecondSweep = resolve; });

    const runner = new HookRunner(store, async () => settingsSchema.parse({}), () => false, undefined, {
      readDedupRawFile: async filePath => {
        sweepCalls++;
        // First scheduled sweep encounters an error; subsequent sweep must still be scheduled and succeed.
        if (sweepCalls === 1) {
          throw Object.assign(new Error("transient read failure"), { code: "EIO" });
        }
        const result = await readFile(filePath, "utf8").catch(err => {
          if (sweepCalls === 2) resolveSecondSweep();
          throw err;
        });
        if (sweepCalls === 2) resolveSecondSweep();
        return result;
      },
    });

    runner.startMaintenance(15, 10);
    await secondSweepDone;

    // Wait briefly for the 2nd sweep's prune to finish writing & unlinking, then stop.
    await new Promise(resolve => setTimeout(resolve, 60));
    await runner.stop();
    const callsAtStop = sweepCalls;

    assert.ok(callsAtStop >= 2, `expected at least 2 timer sweeps, got ${callsAtStop}`);
    assert.equal((await readdir(runsDir)).filter(f => f.endsWith(".json")).length, 100);

    // After stop(), no further scheduled sweeps may fire.
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(sweepCalls, callsAtStop, "no maintenance sweeps may fire after stop()");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
