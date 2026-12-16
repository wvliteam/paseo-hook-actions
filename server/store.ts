import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, open, readFile, readdir, rename, stat, unlink } from "node:fs/promises";
import { uptime } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { phaseLabels, statusSchema } from "../shared/contracts";
import { contractSnapshotSchema } from "../shared/execution-contract";
import { executionStepSchema, type Execution } from "../shared/hook-actions";
import { recoveryRuleSchema } from "../shared/rules";

const execFileAsync = promisify(execFile);
const SECOND_MS = 1_000;
const PS_TIMEOUT_MS = 2 * SECOND_MS;
const PS_START_TOLERANCE_MS = 10 * SECOND_MS;
const PS_LOCK_TOLERANCE_MS = 2 * SECOND_MS;
const SELF_START_TOLERANCE_MS = 2 * SECOND_MS;
const LEGACY_LOCK_TOLERANCE_MS = 5 * SECOND_MS;
const SELF_PROCESS_STARTED_AT = Math.round(Date.now() - process.uptime() * SECOND_MS);

/**
 * Return the kernel's process-start identity on Linux.
 *
 * `/proc/<pid>/stat` field 22 is measured in clock ticks since boot. It is an
 * opaque identity for a PID lifetime and avoids comparing `Date.now()` with
 * the wall-clock value printed by `ps`, which can come from a different time
 * namespace or be adjusted independently.
 */
async function readLinuxProcessStartId(pid: number): Promise<string | undefined> {
  if (process.platform !== "linux") return undefined;
  const raw = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => undefined);
  if (!raw) return undefined;
  const commandEnd = raw.lastIndexOf(")");
  if (commandEnd < 0) return undefined;
  // The command can contain spaces and parentheses. The suffix begins at field 3 (state).
  const stateField = 3;
  const startTimeField = 22;
  const fieldsFromState = raw.slice(commandEnd + 1).trim().split(/\s+/);
  const startTicks = fieldsFromState[startTimeField - stateField];
  if (!startTicks || !/^\d+$/.test(startTicks)) return undefined;
  return startTicks;
}

const SELF_PROCESS_START_IDENTITY_PROMISE = readLinuxProcessStartId(process.pid);
const heldInProcess = new Set<string>();
const inProcessQueue = new Map<string, Promise<void>>();

async function serializeInProcess<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = inProcessQueue.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  const tail = previous.catch(() => {}).then(() => current);
  inProcessQueue.set(key, tail);
  await previous.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (inProcessQueue.get(key) === tail) inProcessQueue.delete(key);
  }
}

type LockInfo = {
  pid: number;
  startedAt?: number;
  processStartedAt?: number;
  processStartId?: string;
};

async function readLockInfo(path: string, raw: string): Promise<LockInfo> {
  let pid = Number(raw);
  let startedAt: number | undefined;
  let processStartedAt: number | undefined;
  let processStartId: string | undefined;
  if (!Number.isInteger(pid) || pid <= 0) {
    try {
      const parsed = JSON.parse(raw) as { pid?: unknown; startedAt?: unknown; processStartedAt?: unknown; processStartId?: unknown };
      pid = Number(parsed?.pid);
      if (typeof parsed?.startedAt === "number" && Number.isFinite(parsed.startedAt)) startedAt = parsed.startedAt;
      if (typeof parsed?.processStartedAt === "number" && Number.isFinite(parsed.processStartedAt)) processStartedAt = parsed.processStartedAt;
      if (typeof parsed?.processStartId === "string" && /^\d+$/.test(parsed.processStartId)) processStartId = parsed.processStartId;
    } catch { pid = NaN; }
  } else {
    const info = await stat(path).catch(() => null);
    if (info) startedAt = info.mtimeMs;
  }
  return { pid, startedAt, processStartedAt, processStartId };
}

async function isLockStale(path: string, raw: string): Promise<boolean> {
  const { pid, processStartId, startedAt, processStartedAt } = await readLockInfo(path, raw);
  if (!Number.isInteger(pid) || pid <= 0) throw new Error("恢复锁不可读");
  try {
    process.kill(pid, 0);
  } catch (probe) {
    const code = (probe as NodeJS.ErrnoException).code;
    // ESRCH: dead process; EPERM: PID reused by another user (cannot own a 0700 lock dir).
    if (code !== "ESRCH" && code !== "EPERM") throw probe;
    return true;
  }

  // Never override a kernel identity with wall time, even if /proc temporarily fails.
  if (processStartId) {
    const currentStartId = await readLinuxProcessStartId(pid);
    if (currentStartId === undefined) return false;
    return currentStartId !== processStartId;
  }

  // For legacy locks, the live process must be newer than every available timestamp.
  // A clock adjustment can put the recorded process start well before the lock itself.
  if (pid === process.pid) {
    if (startedAt !== undefined && SELF_PROCESS_STARTED_AT <= startedAt + LEGACY_LOCK_TOLERANCE_MS) return false;
    if (processStartedAt !== undefined) return SELF_PROCESS_STARTED_AT > processStartedAt + SELF_START_TOLERANCE_MS;
    return startedAt !== undefined;
  }

  if (startedAt === undefined) return false;
  const liveStart = await readProcessStartWithPs(pid);
  if (liveStart === undefined) {
    // Only the oldest locks lack both a kernel identity and a recorded process start.
    if (processStartedAt !== undefined) return false;
    const bootTime = Date.now() - uptime() * SECOND_MS;
    return bootTime > startedAt + LEGACY_LOCK_TOLERANCE_MS;
  }
  if (liveStart <= startedAt + PS_LOCK_TOLERANCE_MS) return false;
  if (processStartedAt === undefined) return true;
  return liveStart > processStartedAt + PS_START_TOLERANCE_MS;
}

async function readProcessStartWithPs(pid: number): Promise<number | undefined> {
  if (process.platform === "win32") return undefined;
  try {
    const { stdout } = await execFileAsync("ps", ["-p", String(pid), "-o", "lstart="], {
      timeout: PS_TIMEOUT_MS,
      env: { ...process.env, LC_ALL: "C" },
    });
    const startedAt = Date.parse(stdout.trim());
    return Number.isFinite(startedAt) ? startedAt : undefined;
  } catch {
    return undefined;
  }
}

export const journalSchema = statusSchema.extend({
  schemaVersion: z.literal(1), provider: z.string(), failedTurnId: z.string().nullable(),
  epoch: z.string(), baselineSeq: z.number(), userSeq: z.number(), configHash: z.string(),
  compactMessageId: z.string(), resumeMessageId: z.string(),
  rule: recoveryRuleSchema.optional(), contract: contractSnapshotSchema.optional(),
  ruleConfigHash: z.string().optional(), actionListId: z.string().optional(), revision: z.number().optional(),
  steps: z.array(executionStepSchema).optional(),
  lastFailure: z.object({
    turnId: z.string(), inputSeq: z.number(), messageHash: z.string(), code: z.string().optional(),
  }).optional(),
  resumeTurnId: z.string().nullable().default(null), resumeUserSeq: z.number().nullable().default(null),
  compactSentAt: z.number().nullable().default(null), resumeSentAt: z.number().nullable().default(null),
  attempts: z.array(z.number()), processed: z.array(z.string()), startedAt: z.number(),
});
export type Journal = z.infer<typeof journalSchema>;
export const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export const terminal = new Set(["recovered", "accepted", "paused", "uncertain", "tripped"]);

function expired(record: Journal) {
  return ["recovered", "accepted", "paused"].includes(record.phase) && Date.now() - record.updatedAt > 30 * 86400000;
}

const thresholdSchema = z.object({
  messageId: z.string().min(1), epoch: z.string().min(1), baselineSeq: z.number().int(), startedAt: z.number(),
});
export type ThresholdSubmission = z.infer<typeof thresholdSchema>;
const modelOwnerSchema = z.object({ pending: z.string().min(1).nullable() });
type WorkflowKind = "prompt" | "compact" | "recovery" | "inspectThreshold";

async function readOptional(path: string) {
  try { return await readFile(path, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

const MAX_REAP_GENERATIONS = 16;

type LockReleaseIO = { read: typeof readOptional; unlink: typeof unlink };
const lockReleaseIO: LockReleaseIO = { read: readOptional, unlink };
// Only this process may retry cleanup of its released token while the PID is live.
const releasedLocks = new Map<string, string>();

async function cleanupReleasedLock(path: string, io: LockReleaseIO) {
  const content = releasedLocks.get(path);
  if (content === undefined) return;
  if ((await io.read(path))?.trim() === content) {
    try { await io.unlink(path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  releasedLocks.delete(path);
}

/**
 * Atomically publishes a complete, fsynced lock file via temp-file + hard link,
 * so a process killed mid-creation never leaves a 0-byte lock or reap file behind.
 */
async function createExclusiveLockFile(target: string, io: LockReleaseIO): Promise<{ release: () => Promise<void> }> {
  const token = randomUUID();
  const processStartId = await SELF_PROCESS_START_IDENTITY_PROMISE;
  const content = JSON.stringify({
    pid: process.pid,
    startedAt: Date.now(),
    processStartedAt: SELF_PROCESS_STARTED_AT,
    processStartId,
    token,
  });
  const temporary = `${target}.${token}.tmp`;
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(content);
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temporary, target);
  } finally {
    await unlink(temporary).catch(() => {});
  }
  let released = false;
  return {
    release: async () => {
      if (released) return;
      released = true;
      releasedLocks.set(target, content);
      try { await cleanupReleasedLock(target, io); }
      catch { await cleanupReleasedLock(target, io); }
    },
  };
}

async function acquireReapClaim(lockPath: string, staleRaw: string, io: LockReleaseIO): Promise<{
  cleanup: (reapedStaleLock: boolean) => Promise<void>;
} | null> {
  const fingerprint = hash(staleRaw).slice(0, 16);
  const dir = dirname(lockPath);
  const prefix = `${basename(lockPath)}.reap.${fingerprint}.`;
  const staleGenerations: string[] = [];
  let startGen = 0;
  const entries = await readdir(dir).catch(() => [] as string[]);
  const existingGens: { gen: number; path: string }[] = [];
  for (const name of entries) {
    if (!name.startsWith(prefix)) continue;
    const suffix = name.slice(prefix.length);
    if (!/^\d+$/.test(suffix)) continue;
    existingGens.push({ gen: Number(suffix), path: join(dir, name) });
  }
  existingGens.sort((a, b) => a.gen - b.gen);
  for (const { gen, path: claimPath } of existingGens) {
    await cleanupReleasedLock(claimPath, io);
    const existing = await readOptional(claimPath);
    if (existing === null) continue;
    const trimmed = existing.trim();
    if (trimmed) {
      const stale = await isLockStale(claimPath, trimmed).catch(() => false);
      if (!stale) throw new Error("另一个恢复任务持有会话锁");
    }
    staleGenerations.push(claimPath);
    startGen = Math.max(startGen, gen + 1);
  }
  for (let offset = 0; offset < MAX_REAP_GENERATIONS; offset++) {
    const claimPath = `${lockPath}.reap.${fingerprint}.${startGen + offset}`;
    try {
      const claim = await createExclusiveLockFile(claimPath, io);
      return {
        cleanup: async (reapedStaleLock: boolean) => {
          // A reap-claim cleanup failure must not discard a main lock already
          // acquired by this call. The released token remains retryable.
          await claim.release().catch(() => console.error("Unable to clean up released lock reap claim"));
          if (reapedStaleLock) {
            await Promise.all(staleGenerations.map(p => unlink(p).catch(() => {})));
          }
        },
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const existing = await readOptional(claimPath);
      if (existing === null) return null;
      const trimmed = existing.trim();
      if (trimmed) {
        const stale = await isLockStale(claimPath, trimmed).catch(() => false);
        if (!stale) throw new Error("另一个恢复任务持有会话锁");
      }
      // Never unlink a stale claim file to take over: advance to the next generation instead
      // so concurrent reapers cannot delete each other's newly created live claim.
      staleGenerations.push(claimPath);
    }
  }
  throw new Error("无法取得恢复锁");
}

export class Store {
  constructor(readonly directory: string, private lockIO: LockReleaseIO = lockReleaseIO) {}
  private path(agentId: string) { return join(this.directory, `${hash(agentId)}.json`); }
  async pendingModel(agentHash: string) {
    const model = await readOptional(join(this.directory, "hooks", agentHash, "model.json"));
    return model === null ? null : modelOwnerSchema.parse(JSON.parse(model)).pending;
  }
  async workflowBlock(agent: string, kind: WorkflowKind, continuing?: string): Promise<string | undefined> {
    const pending = await this.pendingModel(hash(agent));
    if (pending && pending !== continuing) return "此会话的自动提示结果待确认";
    if (kind !== "inspectThreshold" && await this.thresholdSubmission(agent)) return "此会话的阈值压缩结果待确认";
    // Recovery verifies whether newer user input supersedes its own journal under the incident lock.
    if (kind !== "recovery") {
      const incident = await this.read(agent);
      if (incident && (incident.phase === "uncertain" || !terminal.has(incident.phase))) return "此会话已有未完成的恢复任务";
    }
  }
  async claimWorkflow(agent: string, kind: WorkflowKind, continuing?: string): Promise<() => Promise<void>> {
    const workflowLocks = new Store(join(this.directory, "workflow-locks"));
    const release = await workflowLocks.acquire(agent);
    try {
      const blocked = await this.workflowBlock(agent, kind, continuing);
      if (blocked) throw new Error(blocked);
      return release;
    } catch (error) {
      await release();
      throw error;
    }
  }
  private thresholdPath(agent: string) { return join(this.directory, "hooks", hash(agent), "threshold.json"); }
  async thresholdSubmission(agent: string): Promise<ThresholdSubmission | null> {
    const value = await readOptional(this.thresholdPath(agent));
    return value === null ? null : thresholdSchema.parse(JSON.parse(value));
  }
  async writeThreshold(agent: string, record: ThresholdSubmission) { await writeAtomic(this.thresholdPath(agent), record); }
  async clearThreshold(agent: string) { await unlink(this.thresholdPath(agent)); }

  async acquire(agentId: string): Promise<() => Promise<void>> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const path = `${this.path(agentId)}.lock`;
    return serializeInProcess(path, async () => {
      if (heldInProcess.has(path)) throw new Error("另一个恢复任务持有会话锁");
      await cleanupReleasedLock(path, this.lockIO);
      const createLock = async () => {
        const lock = await createExclusiveLockFile(path, this.lockIO);
        heldInProcess.add(path);
        let released = false;
        return async () => {
          await serializeInProcess(path, async () => {
            if (released) return;
            released = true;
            try {
              await lock.release();
            } finally {
              heldInProcess.delete(path);
            }
          });
        };
      };
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return await createLock();
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          const raw = (await readOptional(path))?.trim();
          if (raw === undefined) continue;
          if (!await isLockStale(path, raw)) throw new Error("另一个恢复任务持有会话锁");
          // Serialize cross-process stale-lock replacement with generation-scoped claims
          // so stale claims are never unlinked to take over and empty files are never published.
          const claim = await acquireReapClaim(path, raw, this.lockIO);
          if (!claim) continue;
          let reapedStaleLock = false;
          try {
            const latest = (await readOptional(path))?.trim();
            if (latest !== undefined) {
              if (latest !== raw) {
                reapedStaleLock = true;
                if (!await isLockStale(path, latest)) throw new Error("另一个恢复任务持有会话锁");
                continue;
              }
              await unlink(path).catch(() => {});
            }
            reapedStaleLock = true;
            try {
              return await createLock();
            } catch (createError) {
              if ((createError as NodeJS.ErrnoException).code === "EEXIST") throw new Error("另一个恢复任务持有会话锁");
              throw createError;
            }
          } finally {
            await claim.cleanup(reapedStaleLock);
          }
        }
      }
      throw new Error("无法取得恢复锁");
    });
  }
  async read(agentId: string): Promise<Journal | null> {
    try {
      const record = journalSchema.parse(JSON.parse(await readFile(this.path(agentId), "utf8")));
      if (record.agentId !== agentId) throw new Error("Journal agent mismatch");
      return record;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new Error("恢复日志不可读或版本不兼容，已停止自动恢复");
    }
  }
  async isUserInput(agent: string, ids: string[], turnId: string): Promise<boolean> {
    for (const id of ids) {
      const receipt = await readOptional(join(this.directory, "hooks", hash(agent), "messages", hash(id) + ".json"));
      if (receipt !== null) {
        const value = JSON.parse(receipt);
        if (value?.user === true && (!value.turn || value.turn === turnId)) return true;
      }
    }
    return false;
  }
  async rememberRecoveryMessage(agentId: string, messageId: string) {
    await writeAtomic(join(this.directory, "hooks", hash(agentId), "messages", hash(messageId) + ".json"), { recovery: true });
  }
  async write(record: Journal): Promise<void> {
    journalSchema.parse(record);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const target = this.path(record.agentId);
    await writeAtomic(target, record);
    if (record.steps) {
      // A committed journal is authoritative. A failed display projection must
      // not stop dispatch or reverse a completed recovery.
      await this.archive(record).catch(() => console.error("Unable to update recovery display history"));
    }
  }
  private async archive(record: Journal) {
    const path = join(this.directory, "history", hash(record.agentId), hash(record.incidentId) + ".json");
    await writeAtomic(path, recoveryHistoryEntry(record));
  }
  // As with write(), the caller must hold the agent lock and supply the current journal.
  async pruneExpired(record: Journal) {
    if (expired(record)) await unlink(this.path(record.agentId));
  }
  async list(): Promise<Journal[]> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const result: Journal[] = [];
    for (const name of await readdir(this.directory)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      // Never replace a damaged journal with fresh state. Keep it for inspection.
      let value: unknown;
      try { value = JSON.parse(await readFile(join(this.directory, name), "utf8")); }
      catch { console.error("Skipped unreadable recovery journal", { file: name }); continue; }
      const parsed = journalSchema.safeParse(value);
      if (!parsed.success) continue;
      const record = parsed.data;
      // Only nominate candidates here; by the time we take the lock even an
      // expired terminal record can have been replaced by a live submission.
      if (name === hash(record.agentId) + ".json" && (!terminal.has(record.phase) || expired(record))) result.push(record);
    }
    return result;
  }
}

export function recoveryHistoryEntry(record: Journal): Execution {
  const phase = record.phase;
  const state: Execution["state"] = phase === "recovered" || phase === "accepted" ? "confirmed" : phase === "uncertain" ? "uncertain"
    : phase === "paused" || phase === "tripped" ? "failed" : "pending";
  return { schemaVersion: record.contract ? 3 : 2, ...(record.contract !== undefined && { contract: record.contract }),
    cursor: { epoch: record.epoch, baselineSeq: record.baselineSeq, observedTurnId: record.resumeTurnId, inputSeq: record.resumeUserSeq }, id: record.incidentId, event: "failed", source: "unknown", turnId: record.failedTurnId,
    ruleId: record.rule?.id ?? "", configHash: record.ruleConfigHash ?? record.configHash,
    ...(record.actionListId !== undefined && { actionListId: record.actionListId }),
    ...(record.revision !== undefined && { revision: record.revision }), steps: record.steps ?? [], state, reason: record.reason || phaseLabels[phase] || phase,
    startedAt: record.startedAt, updatedAt: record.updatedAt };
}

export async function writeAtomic(target: string, value: unknown) {
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    const file = await open(temporary, "wx", 0o600);
    try { await file.writeFile(JSON.stringify(value)); await file.sync(); } finally { await file.close(); }
    await rename(temporary, target);
    if (process.platform !== "win32") {
      const dir = await open(dirname(target), "r");
      try { await dir.sync(); } finally { await dir.close(); }
    }
  } finally { await unlink(temporary).catch(() => {}); }
}
