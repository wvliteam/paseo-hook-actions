import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fsPromises from "node:fs/promises";
import { access, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PluginHookAgent } from "@getpaseo/plugin/server";
import { historyRpc, settingsSchema } from "../shared/contracts";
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

function beforeTimeout<T>(promise: Promise<T>, label: string, ms = 15000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), ms);
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
}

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

    const dedupRaw = JSON.parse(await readFile(join(dir, "hooks", hash(agent.id), "dedup.json"), "utf8")) as { version: number; executions: Record<string, string> };
    assert.equal(dedupRaw.version, 2);
    assert.equal(Object.keys(dedupRaw.executions).length, 2, "both pruned events must be recorded in dedup.json");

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

      const dedup = JSON.parse(await readFile(join(dir, "hooks", hash(agent.id), "dedup.json"), "utf8")) as { version: number; executions: Record<string, string> };
      assert.equal(dedup.version, 2);
      assert.equal(Object.keys(dedup.executions).length, 2, "both cross-process pruned entries must survive in dedup.json");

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

test("receipt read failures preserve expired receipts and their associated executions", async t => {
  for (const state of ["pending", "uncertain", "confirmed"] as const) {
    await t.test(state, async () => {
      const directory = await mkdtemp(join(tmpdir(), "paseo-receipt-read-error-"));
      const runner = new HookRunner(new Store(directory), async () => startedConfig, () => false);
      const originalReadFile = fsPromises.readFile;
      try {
        const agentId = "receipt-read-error";
        const now = Date.now();
        const runPath = join(directory, "hooks", hash(agentId), "runs", "execution.json");
        const receiptPath = join(directory, "hooks", hash(agentId), "messages", "receipt.json");
        await writeAtomic(runPath, makeExec("execution", state, now - 45 * 86400000));
        await writeAtomic(receiptPath, { execution: "execution" });
        const expiredAt = new Date(now - 14 * 86400000);
        await utimes(receiptPath, expiredAt, expiredAt);

        fsPromises.readFile = (async (...args: Parameters<typeof fsPromises.readFile>) => {
          if (String(args[0]) === receiptPath) throw Object.assign(new Error("temporary receipt read failure"), { code: "EIO" });
          return Reflect.apply(originalReadFile, fsPromises, args);
        }) as typeof fsPromises.readFile;
        syncBuiltinESMExports();
        await assert.rejects(runner.pruneHistory(agentId, { now, maxRecords: 0 }), { code: "EIO" });
        fsPromises.readFile = originalReadFile;
        syncBuiltinESMExports();

        assert.deepEqual(await readJson(receiptPath), { execution: "execution" });
        assert.equal((await readJson(runPath) as Execution).state, state);
      } finally {
        fsPromises.readFile = originalReadFile;
        syncBuiltinESMExports();
        await runner.stop();
        await rm(directory, { recursive: true, force: true });
      }
    });
  }
});

test("receipt deletion failure preserves its execution and a later sweep can retry", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-receipt-remove-error-"));
  const runner = new HookRunner(new Store(directory), async () => startedConfig, () => false);
  const originalRemove = fsPromises.rm;
  try {
    const agentId = "receipt-remove-error";
    const now = Date.now();
    const runPath = join(directory, "hooks", hash(agentId), "runs", "execution.json");
    const receiptPath = join(directory, "hooks", hash(agentId), "messages", "receipt.json");
    await writeAtomic(runPath, makeExec("execution", "confirmed", now - 45 * 86400000));
    await writeAtomic(receiptPath, { execution: "execution" });
    const expiredAt = new Date(now - 14 * 86400000);
    await utimes(receiptPath, expiredAt, expiredAt);

    fsPromises.rm = async (path, options) => {
      if (String(path) === receiptPath) throw Object.assign(new Error("receipt is busy"), { code: "EACCES" });
      return originalRemove(path, options);
    };
    syncBuiltinESMExports();
    await assert.rejects(runner.pruneHistory(agentId, { now, maxRecords: 0 }), { code: "EACCES" });
    assert.deepEqual(await readJson(receiptPath), { execution: "execution" });
    assert.equal((await readJson(runPath) as Execution).state, "confirmed");

    fsPromises.rm = originalRemove;
    syncBuiltinESMExports();
    const result = await runner.pruneHistory(agentId, { now, maxRecords: 0 });
    assert.equal(result.messages, 1);
    assert.equal(result.runs, 1);
    assert.equal(await readJson(receiptPath), null);
    assert.equal(await readJson(runPath), null);
  } finally {
    fsPromises.rm = originalRemove;
    syncBuiltinESMExports();
    await runner.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test("damaged recovery display records do not block unrelated retention", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-display-repair-"));
  const runner = new HookRunner(new Store(directory), async () => startedConfig, () => false);
  const history = join(directory, "history", hash("display"));
  try {
    await writeAtomic(join(history, "old.json"), makeExec("old", "confirmed", 1));
    await writeFile(join(history, "broken.json"), "{");
    const result = await runner.pruneHistory("display");
    assert.equal(result.history, 1);
    assert.equal(await readFile(join(history, "broken.json"), "utf8"), "{");
  } finally {
    await runner.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test("unknown run versions and malformed ownership data stop pruning before deleting receipts, isolated per agent", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-unknown-run-"));
  const runner = new HookRunner(new Store(directory), async () => startedConfig, () => false);
  const agent = "future";
  const root = join(directory, "hooks", hash(agent));
  const path = join(root, "runs", hash("x") + ".json");
  const receipt = join(root, "messages", "receipt.json");
  const model = join(root, "model.json");
  const other = join(directory, "hooks", hash("other"), "runs", "y.json");
  const known = makeExec("x", "confirmed", 1);
  try {
    await writeAtomic(other, makeExec("y", "confirmed", 1));
    await writeAtomic(receipt, { execution: "x" });
    await utimes(receipt, 1, 1);
    await writeAtomic(path, { ...known, state: "uncertain", schemaVersion: 4 });
    const result = await runner.pruneAllAgents();
    assert.equal(result.runs, 1);
    assert.equal(result.agents, 1);
    await assert.rejects(access(other), { code: "ENOENT" });
    await access(receipt);
    for (const bad of [null, { ...known, state: "future" }, { ...known, schemaVersion: 4 }]) {
      await writeAtomic(path, bad);
      await assert.rejects(runner.pruneHistory(agent));
      await access(receipt);
      await access(path);
    }
    await writeAtomic(path, known);
    await writeAtomic(model, { pending: 42 });
    await assert.rejects(runner.pruneHistory(agent));
    await access(receipt);
    await writeAtomic(model, { pending: null });
    await writeAtomic(receipt, { execution: 123 });
    await utimes(receipt, 1, 1);
    await assert.rejects(runner.pruneHistory(agent));
    await access(receipt);
    await access(path);
    await writeAtomic(receipt, { execution: "x" });
    await utimes(receipt, 1, 1);
    const recovered = await runner.pruneHistory(agent);
    assert.equal(recovered.messages, 1);
    assert.equal(recovered.runs, 1);
  } finally {
    await runner.stop();
    await rm(directory, { recursive: true, force: true });
  }
});


test("pruning rejects unmigratable executions before changing receipts, runs or the previous ledger", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-unmigratable-run-"));
  const runner = new HookRunner(new Store(directory), async () => startedConfig, () => false);
  const agent = "unmigratable";
  const root = join(directory, "hooks", hash(agent));
  const path = join(root, "runs", "old.json");
  const good = join(root, "runs", "good.json");
  const receipt = join(root, "messages", "receipt.json");
  const ledger = join(root, "dedup.json");
  try {
    await writeAtomic(ledger, { "previous-id": { event: "started", ruleId: "previous-rule", at: 1 } });
    const previousLedger = await readFile(ledger, "utf8");
    await writeAtomic(good, makeExec("good", "confirmed", 2));
    for (const fields of [{ ruleId: "" }, { ruleId: "r".repeat(129) }, { id: "" }, { id: "x".repeat(257) }]) {
      await writeAtomic(path, { ...makeExec("old", "confirmed", 1), ...fields });
      await writeAtomic(receipt, { execution: "old" });
      await utimes(receipt, 1, 1);
      await assert.rejects(runner.pruneHistory(agent), DedupLedgerError);
      assert.equal(await readFile(ledger, "utf8"), previousLedger);
      await access(good);
      await access(path);
      await access(receipt);
    }
    await writeAtomic(path, makeExec("old", "confirmed", 1));
    const result = await runner.pruneHistory(agent);
    assert.equal(result.messages, 1);
    assert.equal(result.runs, 2);
    assert.deepEqual(JSON.parse(await readFile(ledger, "utf8")), {
      version: 2,
      executions: { "previous-id": "previous-rule", good: "r-started", old: "r-started" },
    });
  } finally {
    await runner.stop();
    await rm(directory, { recursive: true, force: true });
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

test("pruneHistory prunes expired notify-*.json rate-limit files while retaining active ones", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-retention-notify-"));
  try {
    const store = new Store(dir);
    const runner = new HookRunner(store, async () => startedConfig, () => false);
    const agent = "agent-notify-prune-1";
    const agentDir = join(dir, "hooks", hash(agent));
    const now = 1_800_000_000_000;
    const recentMtime = new Date(now - 60 * 60_000);
    const expiredMtime = new Date(now - 3 * 3600_000);

    const recentFile = join(agentDir, "notify-recent.json");
    await writeAtomic(recentFile, [now - 10_000]);
    await utimes(recentFile, recentMtime, recentMtime);

    const activeWindowOldMtime = join(agentDir, "notify-active-window.json");
    await writeAtomic(activeWindowOldMtime, [now - 30 * 60_000]);
    await utimes(activeWindowOldMtime, expiredMtime, expiredMtime);

    const expiredFile = join(agentDir, "notify-expired.json");
    await writeAtomic(expiredFile, [now - 90 * 60_000]);
    await utimes(expiredFile, expiredMtime, expiredMtime);

    const invalidFile = join(agentDir, "notify-invalid.json");
    await writeFile(invalidFile, "{not-json", "utf8");
    await utimes(invalidFile, expiredMtime, expiredMtime);

    const pruned = await runner.pruneHistory(agent, { now });
    assert.equal(pruned.notifications, 2);

    const remaining = (await readdir(agentDir)).filter(f => f.startsWith("notify-")).sort();
    assert.deepEqual(remaining, ["notify-active-window.json", "notify-recent.json"]);

    await runner.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

for (const firstOperation of ["pruning", "reservation"] as const) {
  test(`notification pruning shares a per-file lock across runners with ${firstOperation} first`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-notify-prune-race-"));
    const runner1 = new HookRunner(new Store(dir), async () => startedConfig, () => false);
    const runner2 = new HookRunner(new Store(dir), async () => startedConfig, () => false);
    const agent = "agent-notify-prune-race";
    const rule = "rule-notify-prune-race";
    const file = `notify-${hash(rule)}.json`;
    const path = join(dir, "hooks", hash(agent), file);
    const now = Date.now();
    let readStarted!: () => void;
    const firstRead = new Promise<void>(resolve => { readStarted = resolve; });
    let releaseRead!: () => void;
    const readAllowed = new Promise<void>(resolve => { releaseRead = resolve; });
    const originalReadFile = fsPromises.readFile;
    let paused = false;
    let unexpectedRelease: (() => Promise<void>) | undefined;
    let pruning: ReturnType<HookRunner["pruneHistory"]> | undefined;
    let reserving: Promise<boolean> | undefined;
    try {
      await writeAtomic(path, [now - 90 * 60_000]);
      const old = new Date(now - 3 * 3600_000);
      await utimes(path, old, old);
      // Pause the first operation after it captures the expired contents.
      fsPromises.readFile = (async (...args: Parameters<typeof fsPromises.readFile>) => {
        const raw = await Reflect.apply(originalReadFile, fsPromises, args);
        if (args[0] === path && !paused) {
          paused = true;
          readStarted();
          await readAllowed;
        }
        return raw;
      }) as typeof fsPromises.readFile;
      syncBuiltinESMExports();

      if (firstOperation === "pruning") pruning = runner1.pruneHistory(agent, { now });
      else reserving = runner1.reserveNotification(agent, rule, 1);
      await beforeTimeout(firstRead, "maintenance notification read");
      const budgetLocks = new Store(join(dir, "hooks", "locks"));
      await assert.rejects(async () => {
        unexpectedRelease = await budgetLocks.acquire(JSON.stringify(["notify-budget", hash(agent), file]));
      }, /另一个恢复任务持有会话锁/, "the captured contents must be protected by the reservation's actual file lock");

      if (firstOperation === "pruning") reserving = runner2.reserveNotification(agent, rule, 1);
      else pruning = runner2.pruneHistory(agent, { now });
      assert.equal(await beforeTimeout(runner2.reserveNotification(agent, "independent-rule", 1), "independent notification budget"), true);
      releaseRead();
      assert.equal((await beforeTimeout(pruning!, "notification pruning")).notifications, firstOperation === "pruning" ? 1 : 0);
      assert.equal(await beforeTimeout(reserving!, "queued notification reservation"), true);
      const ledger = await readJson(path) as number[];
      assert.equal(ledger.length, 1, "the fresh reservation must survive pruning");
      assert.ok(ledger[0] >= now);
      assert.equal(await runner1.reserveNotification(agent, rule, 1), false, "pruning must not reset the active max-1 budget");
    } finally {
      releaseRead();
      await unexpectedRelease?.();
      fsPromises.readFile = originalReadFile;
      syncBuiltinESMExports();
      await Promise.allSettled([pruning, reserving]);
      await Promise.all([runner1.stop(), runner2.stop()]);
      await rm(dir, { recursive: true, force: true });
    }
  });
}

test("notification pruning defers an externally locked budget and continues other files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-notify-prune-xproc-"));
  const runner = new HookRunner(new Store(dir), async () => startedConfig, () => false);
  const agent = "agent-notify-prune-xproc";
  const rule = "locked-rule";
  const file = `notify-${hash(rule)}.json`;
  const path = join(dir, "hooks", hash(agent), file);
  const otherPath = join(dir, "hooks", hash(agent), `notify-${hash("other-rule")}.json`);
  const now = Date.now();
  let child: ReturnType<typeof spawn> | undefined;
  let exited: Promise<void> | undefined;
  try {
    for (const ledger of [path, otherPath]) {
      await writeAtomic(ledger, [now - 90 * 60_000]);
      const old = new Date(now - 3 * 3600_000);
      await utimes(ledger, old, old);
    }
    const workerScript = `
      import { Store } from "./server/store.ts";
      const locks = new Store(process.env.TEST_LOCK_DIR);
      const release = await locks.acquire(process.env.TEST_NOTIFY_LANE);
      const resume = new Promise(resolve => process.once("message", resolve));
      process.send?.({ type: "locked" });
      await resume;
      await release();
      process.disconnect?.();
    `;
    child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", workerScript], {
      env: { ...process.env, TEST_LOCK_DIR: join(dir, "hooks", "locks"), TEST_NOTIFY_LANE: JSON.stringify(["notify-budget", hash(agent), file]) },
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    const worker = child;
    let stderr = "";
    worker.stderr?.on("data", chunk => { stderr += String(chunk); });
    const locked = new Promise<void>((resolve, reject) => {
      worker.once("message", message => {
        if ((message as { type?: string })?.type === "locked") resolve();
        else reject(new Error("Unexpected notification lock worker message"));
      });
      worker.once("error", reject);
      worker.once("exit", code => reject(new Error(`Notification lock worker exited before handshake (${code}): ${stderr}`)));
    });
    exited = new Promise<void>((resolve, reject) => {
      worker.once("error", reject);
      worker.once("exit", code => code === 0 ? resolve() : reject(new Error(`Notification lock worker failed (${code}): ${stderr}`)));
    });
    void exited.catch(() => {});
    await beforeTimeout(locked, "external notification budget lock");

    const pruned = await beforeTimeout(runner.pruneHistory(agent, { now }), "pruning around an externally locked budget");
    assert.equal(pruned.notifications, 1);
    assert.deepEqual(await readJson(path), [now - 90 * 60_000], "maintenance must leave the other process's budget untouched");
    await assert.rejects(access(otherPath));
    await assert.rejects(runner.reserveNotification(agent, rule, 1), /另一个恢复任务持有会话锁/, "reservations must use the same cross-process lock");
    assert.equal(await runner.reserveNotification(agent, "other-rule", 1), true);

    worker.send({ type: "release" });
    await beforeTimeout(exited, "external notification lock release");
    assert.equal(await runner.reserveNotification(agent, rule, 1), true);
    assert.equal((await runner.pruneHistory(agent, { now })).notifications, 0);
    assert.equal((await readJson(path) as number[]).length, 1);
    assert.equal(await runner.reserveNotification(agent, rule, 1), false);
  } finally {
    if (child && child.exitCode === null) child.kill();
    if (exited) await Promise.allSettled([exited]);
    await runner.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("pruneHistory compacts unreferenced automatic-turn markers without expiring suppression or deleting unknown ownership", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-retention-autoturn-"));
  try {
    const store = new Store(dir);
    const runner = new HookRunner(store, async () => startedConfig, () => false);
    const agent = "agent-autoturn-prune-1";
    const agentDir = join(dir, "hooks", hash(agent));
    const runsDir = join(agentDir, "runs");
    const autoDir = join(agentDir, "automatic-turns");
    const now = 1_800_000_000_000;

    // Retained execution records in runs/ and model.pending
    await writeAtomic(join(runsDir, "retained.json"), makeExec("exec-retained", "confirmed", now - 1000));
    await writeAtomic(join(runsDir, "pending.json"), makeExec("exec-pending", "pending", now - 120 * 86400000));
    await writeAtomic(join(agentDir, "model.json"), { pending: "exec-model-pending", attempts: [] });

    const within90d = new Date(now - 60 * 86400000);
    const past90d = new Date(now - 95 * 86400000);

    // 1. Within 90 days even when execution record is gone -> MUST keep
    const recentUnref = join(autoDir, hash("turn-within-90d") + ".json");
    await writeAtomic(recentUnref, "exec-already-pruned");
    await utimes(recentUnref, within90d, within90d);

    // 2. Past 90 days, referenced by retained run in runs/ -> MUST keep
    const oldRetainedRef = join(autoDir, hash("turn-old-retained") + ".json");
    await writeAtomic(oldRetainedRef, "exec-retained");
    await utimes(oldRetainedRef, past90d, past90d);

    // 3. Past 90 days, referenced by pending run -> MUST keep
    const oldPendingRef = join(autoDir, hash("turn-old-pending") + ".json");
    await writeAtomic(oldPendingRef, "exec-pending");
    await utimes(oldPendingRef, past90d, past90d);

    // 4. Past 90 days, referenced by model.pending -> MUST keep
    const oldModelRef = join(autoDir, hash("turn-old-model") + ".json");
    await writeAtomic(oldModelRef, "exec-model-pending");
    await utimes(oldModelRef, past90d, past90d);

    // 5. Past 90 days AND unreferenced -> retire the individual file only after persisting suppression.
    const oldUnref = join(autoDir, hash("turn-old-unref") + ".json");
    await writeAtomic(oldUnref, "exec-gone");
    await utimes(oldUnref, past90d, past90d);

    // 6. Unknown ownership is preserved, keeping the original fail-closed behavior.
    const oldInvalid = join(autoDir, hash("turn-old-invalid") + ".json");
    await writeFile(oldInvalid, "{not-valid", "utf8");
    await utimes(oldInvalid, past90d, past90d);

    const pruned = await runner.pruneHistory(agent, { now });
    assert.equal(pruned.automaticTurns, 1);
    assert.deepEqual(await readJson(join(agentDir, "automatic-turns-index.json")), { version: 1, turns: [hash("turn-old-unref")] });

    const remaining = (await readdir(autoDir)).sort();
    assert.deepEqual(remaining, [
      "turn-old-model", "turn-old-pending", "turn-old-retained", "turn-within-90d", "turn-old-invalid",
    ].map(turn => hash(turn) + ".json").sort());

    await runner.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("HookRunner.history respects requested limit (default 20, up to 200) across runs and recovery history", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-history-limit-"));
  try {
    const store = new Store(dir);
    const runner = new HookRunner(store, async () => startedConfig, () => false);
    const agent = "agent-history-limit";
    const runsDir = join(dir, "hooks", hash(agent), "runs");
    const recoveryDir = join(dir, "history", hash(agent));
    const base = 1_800_000_000_000;

    for (let i = 1; i <= 25; i++) {
      await writeAtomic(join(runsDir, `run-${i}.json`), makeExec(`run-${i}`, "confirmed", base + i * 2000));
    }
    for (let i = 1; i <= 20; i++) {
      await writeAtomic(join(recoveryDir, `rec-${i}.json`), makeExec(`rec-${i}`, "confirmed", base + i * 2000 + 1000));
    }

    const defaultRows = await runner.history(agent);
    assert.equal(defaultRows.length, 20);
    assert.equal(defaultRows[0].id, "run-25");

    const pageRows = await runner.history(agent, 35);
    assert.equal(pageRows.length, 35);
    assert.equal(pageRows[0].id, "run-25");
    assert.equal(pageRows[1].id, "run-24");
    assert.equal(pageRows[5].id, "rec-20");

    const clampedMin = await runner.history(agent, 0);
    assert.equal(clampedMin.length, 1);

    const clampedMax = await runner.history(agent, 500);
    assert.equal(clampedMax.length, 45);

    await runner.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("historyRpc input schema accepts optional limit 1..200 and rejects out-of-range values", () => {
  assert.deepEqual(historyRpc.input.parse({ agentId: "a" }), { agentId: "a" });
  assert.deepEqual(historyRpc.input.parse({ agentId: "a", limit: 1 }), { agentId: "a", limit: 1 });
  assert.deepEqual(historyRpc.input.parse({ agentId: "a", limit: 40 }), { agentId: "a", limit: 40 });
  assert.deepEqual(historyRpc.input.parse({ agentId: "a", limit: 200 }), { agentId: "a", limit: 200 });
  assert.equal(historyRpc.input.safeParse({ agentId: "a", limit: 0 }).success, false);
  assert.equal(historyRpc.input.safeParse({ agentId: "a", limit: 201 }).success, false);
  assert.equal(historyRpc.input.safeParse({ agentId: "a", limit: 20.5 }).success, false);
});

test("HookRunner.history caches unchanged files and paginates top-K via external .history-index ordered by startedAt", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-history-index-"));
  try {
    const store = new Store(dir);
    const agent = "agent-index-pagination";
    const runsDir = join(dir, "hooks", hash(agent), "runs");
    const base = 1_800_000_000_000;

    for (let i = 1; i <= 60; i++) {
      await writeAtomic(join(runsDir, `e-${i}.json`), makeExec(`e-${i}`, "confirmed", base + i * 1000));
    }
    // Give oldest startedAt (e-1) a newer mtime and newest startedAt (e-60) an older mtime
    // so sort correctness proves startedAt ordering is preserved rather than mtimeMs.
    const nowSec = Date.now() / 1000;
    await utimes(join(runsDir, "e-1.json"), nowSec + 3600, nowSec + 3600);
    await utimes(join(runsDir, "e-60.json"), nowSec - 3600, nowSec - 3600);

    const readCounts = (reads: string[]) => (filePath: string) => {
      reads.push(filePath.split("/").pop()!);
      return readJson(filePath);
    };

    const reads1: string[] = [];
    const runner1 = new HookRunner(store, async () => startedConfig, () => false, undefined, {
      readRecordFile: readCounts(reads1),
    });
    const coldRows = await runner1.history(agent, 20);
    assert.equal(reads1.length, 60);
    assert.equal(coldRows.length, 20);
    assert.equal(coldRows[0].id, "e-60");
    assert.equal(coldRows[19].id, "e-41");

    // Ensure no index file was placed inside runs/ and external .history-index exists.
    assert.equal((await readdir(runsDir)).filter(f => !f.endsWith(".json")).length, 0);
    assert.equal((await readdir(runsDir)).length, 60);
    const indexPath = join(dir, ".history-index", `${hash(runsDir)}.json`);
    await access(indexPath);

    reads1.length = 0;
    const warm20 = await runner1.history(agent, 20);
    const warm40 = await runner1.history(agent, 40);
    assert.equal(reads1.length, 0);
    assert.equal(warm20.length, 20);
    assert.equal(warm40.length, 40);
    assert.equal(warm40[0].id, "e-60");
    assert.equal(warm40[39].id, "e-21");
    await runner1.stop();

    // Fresh HookRunner sharing the store reads ONLY top-20, then ONLY next-20 on pagination.
    const reads2: string[] = [];
    const runner2 = new HookRunner(store, async () => startedConfig, () => false, undefined, {
      readRecordFile: readCounts(reads2),
    });
    const page20 = await runner2.history(agent, 20);
    assert.equal(page20.length, 20);
    assert.equal(page20[0].id, "e-60");
    assert.equal(page20[19].id, "e-41");
    assert.equal(reads2.length, 20);
    assert.equal(new Set(reads2).size, 20);
    assert.ok(reads2.includes("e-60.json"));
    assert.ok(!reads2.includes("e-1.json"));

    reads2.length = 0;
    const page40 = await runner2.history(agent, 40);
    assert.equal(page40.length, 40);
    assert.equal(page40[0].id, "e-60");
    assert.equal(page40[39].id, "e-21");
    assert.equal(reads2.length, 20);
    assert.ok(reads2.includes("e-40.json"));
    assert.ok(reads2.includes("e-21.json"));
    assert.ok(!reads2.includes("e-60.json"));
    assert.ok(!reads2.includes("e-1.json"));
    await runner2.stop();

    // Mutate one older file and add one new file: fresh runner only reads mutated/added + needed top-K.
    await writeAtomic(join(runsDir, "e-61.json"), makeExec("e-61", "confirmed", base + 61 * 1000));
    await writeAtomic(join(runsDir, "e-10.json"), makeExec("e-10", "failed", base + 10 * 1000, base + 99_000));
    const reads3: string[] = [];
    const runner3 = new HookRunner(store, async () => startedConfig, () => false, undefined, {
      readRecordFile: readCounts(reads3),
    });
    const pageAfterMutate = await runner3.history(agent, 20);
    assert.equal(pageAfterMutate.length, 20);
    assert.equal(pageAfterMutate[0].id, "e-61");
    assert.equal(pageAfterMutate[19].id, "e-42");
    assert.equal(reads3.length, 21);
    assert.ok(reads3.includes("e-61.json"));
    assert.ok(reads3.includes("e-10.json"));
    assert.ok(!reads3.includes("e-1.json"));
    assert.ok(!reads3.includes("e-20.json"));
    await runner3.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("HookRunner.history transparently falls back and rebuilds when .history-index is corrupt", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-history-corrupt-index-"));
  try {
    const store = new Store(dir);
    const agent = "agent-corrupt-index";
    const runsDir = join(dir, "hooks", hash(agent), "runs");
    const base = 1_800_000_000_000;

    for (let i = 1; i <= 25; i++) {
      await writeAtomic(join(runsDir, `c-${i}.json`), makeExec(`c-${i}`, "confirmed", base + i * 1000));
    }

    const runner1 = new HookRunner(store, async () => startedConfig, () => false);
    assert.equal((await runner1.history(agent, 5)).length, 5);
    await runner1.stop();

    const indexPath = join(dir, ".history-index", `${hash(runsDir)}.json`);
    // Case 1: unparseable JSON
    await writeFile(indexPath, "{corrupt-json", "utf8");
    const runner2 = new HookRunner(store, async () => startedConfig, () => false);
    const recovered1 = await runner2.history(agent, 5);
    assert.deepEqual(recovered1.map(r => r.id), ["c-25", "c-24", "c-23", "c-22", "c-21"]);
    await runner2.stop();

    // Repaired index allows top-5 cold read on fresh runner without scanning all 25.
    const readsAfterRepair: string[] = [];
    const runner3 = new HookRunner(store, async () => startedConfig, () => false, undefined, {
      readRecordFile: filePath => {
        readsAfterRepair.push(filePath.split("/").pop()!);
        return readJson(filePath);
      },
    });
    assert.equal((await runner3.history(agent, 5)).length, 5);
    assert.equal(readsAfterRepair.length, 5);
    await runner3.stop();

    // Case 2: schema-invalid index JSON
    await writeFile(indexPath, JSON.stringify({ entries: { "c-1.json": { mtimeMs: "bad" } } }), "utf8");
    const runner4 = new HookRunner(store, async () => startedConfig, () => false);
    const recovered2 = await runner4.history(agent, 5);
    assert.deepEqual(recovered2.map(r => r.id), ["c-25", "c-24", "c-23", "c-22", "c-21"]);
    await runner4.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("HookRunner.history invalidates only modified files on writeAtomic and writeFile updates", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-history-modify-"));
  try {
    const store = new Store(dir);
    const agent = "agent-direct-modify";
    const runsDir = join(dir, "hooks", hash(agent), "runs");
    const base = 1_800_000_000_000;

    for (let i = 1; i <= 5; i++) {
      await writeAtomic(join(runsDir, `m-${i}.json`), makeExec(`m-${i}`, "confirmed", base + i * 1000));
    }

    const reads: string[] = [];
    const runner = new HookRunner(store, async () => startedConfig, () => false, undefined, {
      readRecordFile: filePath => {
        reads.push(filePath.split("/").pop()!);
        return readJson(filePath);
      },
    });

    const initial = await runner.history(agent, 20);
    assert.equal(reads.length, 5);
    assert.equal(initial[0].id, "m-5");

    // Case 1: direct writeAtomic updating state
    reads.length = 0;
    await writeAtomic(join(runsDir, "m-3.json"), makeExec("m-3", "failed", base + 3000, base + 8000));
    const afterAtomic = await runner.history(agent, 20);
    assert.deepEqual(reads, ["m-3.json"]);
    assert.equal(afterAtomic.find(r => r.id === "m-3")?.state, "failed");

    // Case 2: direct in-place writeFile updating startedAt
    reads.length = 0;
    await writeFile(join(runsDir, "m-1.json"), JSON.stringify(makeExec("m-1", "confirmed", base + 10_000)), "utf8");
    const afterWriteFile = await runner.history(agent, 20);
    assert.deepEqual(reads, ["m-1.json"]);
    assert.equal(afterWriteFile[0].id, "m-1");

    await runner.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
