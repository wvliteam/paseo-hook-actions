import { readFile, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { executionSchema, isFinishedUnknownDelivery, type Execution } from "../shared/hook-actions";
import { hash, Store } from "./store";
import { readJson } from "./prompt-tracker";
import { HistoryLedger } from "./history-ledger";
import { HistoryReader } from "./history-reader";

export const notificationLane = (agentHash: string, file: string) => JSON.stringify(["notify-budget", agentHash, file]);
const MAX_HISTORY_RECORDS_PER_AGENT = 100;
const HISTORY_RETENTION_MS = 30 * 86400000;
const MESSAGE_RECEIPT_RETENTION_MS = 7 * 86400000;
export const NOTIFY_WINDOW_MS = 3600000;
// Strictly past the 1-hour rolling budget window so active rate limits are never pruned.
const NOTIFY_RETENTION_MS = 2 * NOTIFY_WINDOW_MS;
// Compact old individual markers after 90 days; their suppression facts are never expired.
const AUTOMATIC_TURN_RETENTION_MS = 90 * 86400000;
const MAINTENANCE_INTERVAL_MS = 6 * 3600000;
const MAINTENANCE_INITIAL_DELAY_MS = 60000;
const MAINTENANCE_LOCK_RETRY_MS = 25;
const MAINTENANCE_LOCK_TIMEOUT_MS = 5000;
const AGENT_HASH_DIR = /^[a-f0-9]{64}$/;
const receiptSchema = z.union([
  z.strictObject({ execution: z.string().min(1) }),
  z.strictObject({ user: z.literal(true), turn: z.string().optional(), issuedAt: z.number().optional() }),
  z.strictObject({ recovery: z.literal(true) }),
]);

// A JSON null is invalid ownership evidence, distinct from a file removed since readdir.
async function readEntry(path: string): Promise<unknown> {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
export type PruneOptions = {
  maxRecords?: number;
  retentionMs?: number;
  receiptRetentionMs?: number;
  notifyRetentionMs?: number;
  automaticTurnRetentionMs?: number;
  now?: number;
};

// Shared across replacement runners; Store locks cover separate processes.
const maintenanceQueues = new Map<string, Promise<unknown>>();
export class HistoryMaintenance {
  private maintenanceTimer?: ReturnType<typeof setTimeout>;
  private maintenanceLocks: Store;
  constructor(private store: Store, private lifetime: AbortSignal, private tasks: Set<Promise<unknown>>,
    private ledger: HistoryLedger, private reader: HistoryReader,
    private serial: <T>(lane: string, work: () => Promise<T>) => Promise<T>,
    private onMaintenanceLockRetry?: (agentHash: string) => void, private onMaintenance?: () => Promise<unknown>) {
    this.maintenanceLocks = new Store(join(store.directory, "hooks", "maintenance-locks"));
  }
  stop() {
    if (this.maintenanceTimer) { clearTimeout(this.maintenanceTimer); this.maintenanceTimer = undefined; }
  }
  private async acquireMaintenanceLock(agentHash: string): Promise<() => Promise<void>> {
    const deadline = Date.now() + MAINTENANCE_LOCK_TIMEOUT_MS;
    while (true) {
      if (this.lifetime.aborted) throw new Error("历史维护已停止");
      try {
        return await this.maintenanceLocks.acquire(agentHash);
      } catch (error) {
        const busy = error instanceof Error && error.message === "另一个恢复任务持有会话锁";
        if (!busy || Date.now() >= deadline) throw error;
        this.onMaintenanceLockRetry?.(agentHash);
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.lifetime.removeEventListener("abort", onAbort);
            resolve();
          }, MAINTENANCE_LOCK_RETRY_MS);
          const onAbort = () => {
            clearTimeout(timer);
            reject(new Error("历史维护已停止"));
          };
          this.lifetime.addEventListener("abort", onAbort, { once: true });
        });
      }
    }
  }
  private waitForPredecessor(previous: Promise<unknown>): Promise<void> {
    if (this.lifetime.aborted) return Promise.reject(new Error("历史维护已停止"));
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        reject(new Error("历史维护已停止"));
      };
      this.lifetime.addEventListener("abort", onAbort, { once: true });
      const done = () => {
        if (settled) return;
        settled = true;
        this.lifetime.removeEventListener("abort", onAbort);
        resolve();
      };
      void previous.then(done, done);
    });
  }
  private serializePrune<T>(agentHash: string, fn: () => Promise<T>): Promise<T> {
    const key = join(this.maintenanceLocks.directory, hash(agentHash));
    const previous = maintenanceQueues.get(key) ?? Promise.resolve();
    let releaseTurn!: () => void;
    const turnDone = new Promise<void>(resolve => { releaseTurn = resolve; });
    // Keep subsequent runners (C) ordered behind both `previous` (A) and this turn (B).
    // If B aborts while queued behind A, B resolves its own turnDone immediately so B.stop() completes,
    // while `tail` stays pending until A finishes so C never overtakes A.
    const tail = previous.catch(() => {}).then(() => turnDone);
    maintenanceQueues.set(key, tail);
    void tail.finally(() => {
      if (maintenanceQueues.get(key) === tail) maintenanceQueues.delete(key);
    }).catch(() => {});

    const task = (async () => {
      try {
        await this.waitForPredecessor(previous);
        if (this.lifetime.aborted) throw new Error("历史维护已停止");
        const release = await this.acquireMaintenanceLock(agentHash);
        try {
          if (this.lifetime.aborted) throw new Error("历史维护已停止");
          return await fn();
        } finally {
          await release();
        }
      } finally {
        releaseTurn();
      }
    })();
    this.tasks.add(task);
    void task.finally(() => {
      this.tasks.delete(task);
    }).catch(() => {});
    return task;
  }
  private async pruneAgentHash(agentHash: string, options: PruneOptions = {}) {
    return this.serializePrune(agentHash, async () => {
      const now = options.now ?? Date.now();
      const maxRecords = options.maxRecords ?? MAX_HISTORY_RECORDS_PER_AGENT;
      const cutoff = now - (options.retentionMs ?? HISTORY_RETENTION_MS);
      const receiptCutoff = now - (options.receiptRetentionMs ?? MESSAGE_RECEIPT_RETENTION_MS);
      const agentDir = join(this.store.directory, "hooks", agentHash);
      const runsDir = join(agentDir, "runs");
      const messagesDir = join(agentDir, "messages");
      const historyDir = join(this.store.directory, "history", agentHash);

      // Validate dedup ledger BEFORE any deletion (messages, runs, or history) so a corrupted ledger leaves all files untouched.
      await this.ledger.readDedup(agentDir);
      await this.ledger.readAutomatic(agentDir);

      const pendingModelId = await this.store.pendingModel(agentHash);

      // Step 1: Collect live/protected execution IDs from runs/ so message pruning never drops receipts for active runs.
      const activeExecutionIds = new Set<string>(pendingModelId ? [pendingModelId] : []);
      const inspectRuns = async (directory: string) => {
        let files: string[];
        try { files = await readdir(directory); }
        catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return [] as { path: string; record: Execution }[]; throw e; }
        const parsed: { path: string; record: Execution }[] = [];
        for (const file of files) {
          if (!file.endsWith(".json")) continue;
          const path = join(directory, file);
          const raw = await readEntry(path).catch(error => {
            // Display-only recovery records never own receipts. Keep damaged files for inspection.
            if (directory === historyDir && error instanceof SyntaxError) return undefined;
            throw error;
          });
          if (raw === undefined) continue;
          const checked = executionSchema.safeParse(raw);
          if (!checked.success) {
            // Unknown hook runs may still own receipts and automatic turn markers.
            if (directory === runsDir) throw new Error("Unrecognized hook execution; history maintenance paused");
            continue;
          }
          parsed.push({ path, record: checked.data });
        }
        return parsed;
      };
      const runEntries = await inspectRuns(runsDir);
      for (const { record } of runEntries) {
        if ((record.state === "pending" || record.state === "uncertain") && !isFinishedUnknownDelivery(record)) {
          activeExecutionIds.add(record.id);
        }
      }

      // Step 2: Plan expired message receipts, but keep them until every run selected for migration can be recorded.
      const referencedExecutionIds = new Set<string>();
      const expiredReceipts: string[] = [];
      const msgFiles = await readdir(messagesDir).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return [] as string[]; throw e; });
      for (const file of msgFiles) {
        if (!file.endsWith(".json")) continue;
        const path = join(messagesDir, file);
        // Stop this agent's sweep if receipt ownership or deletion cannot be confirmed.
        const [info, receipt] = await Promise.all([
          stat(path).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return null;
            throw error;
          }),
          readEntry(path),
        ]);
        if (receipt === undefined) continue;
        const owner = receiptSchema.parse(receipt);
        const execRef = "execution" in owner ? owner.execution : null;
        const expired = !!info && info.mtimeMs < receiptCutoff;
        if (expired && (!execRef || !activeExecutionIds.has(execRef))) {
          expiredReceipts.push(path);
        } else if (execRef) {
          referencedExecutionIds.add(execRef);
        }
      }

      // Step 3: Prune runs/. Finished ordinary delivery uncertainty may age
      // out; active/ambiguous pending or uncertain records, model.pending,
      // and any record referenced by a live receipt remain protected.
      // Combination semantics: unprotected terminal records are retained ONLY when BOTH index < maxRecords AND updatedAt >= cutoff.
      // Before removing a runs/ file, persist its compact idempotency entry in dedup.json so replayed events never re-execute.
      const unprotectedRuns = runEntries.filter(({ record }) =>
        !activeExecutionIds.has(record.id) && !referencedExecutionIds.has(record.id));
      unprotectedRuns.sort((a, b) => b.record.startedAt - a.record.startedAt || b.record.updatedAt - a.record.updatedAt);
      const toPruneRuns = unprotectedRuns.filter((entry, index) => index >= maxRecords || entry.record.updatedAt < cutoff);
      if (toPruneRuns.length) {
        await this.ledger.recordDedup(agentDir, toPruneRuns.map(({ record }) => ({
          id: record.id, ruleId: record.ruleId, event: record.event, at: record.updatedAt,
        })));
      } else {
        await this.ledger.compactDedup(agentDir);
      }
      for (const path of expiredReceipts) await rm(path, { force: true });
      const removedMessages = expiredReceipts.length;
      for (const entry of toPruneRuns) await rm(entry.path, { force: true });

      // Step 4: Prune recovery display history/ (recovery idempotency lives in Journal.processed, not history/).
      const historyEntries = await inspectRuns(historyDir);
      const unprotectedHistory = historyEntries.filter(({ record }) => record.state !== "pending" && record.state !== "uncertain");
      unprotectedHistory.sort((a, b) => b.record.startedAt - a.record.startedAt || b.record.updatedAt - a.record.updatedAt);
      const toPruneHistory = unprotectedHistory.filter((entry, index) => index >= maxRecords || entry.record.updatedAt < cutoff);
      for (const entry of toPruneHistory) {
        await rm(entry.path, { force: true });
      }

      // Step 5: Prune expired notify-*.json rate-limit files once strictly past the 2-hour cutoff and 1-hour window.
      const notifyCutoff = now - (options.notifyRetentionMs ?? NOTIFY_RETENTION_MS);
      let removedNotifications = 0;
      const agentFiles = await readdir(agentDir).catch((e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") return [] as string[];
        throw e;
      });
      for (const file of agentFiles) {
        if (!file.startsWith("notify-") || !file.endsWith(".json")) continue;
        const path = join(agentDir, file);
        const removed = await this.serial(notificationLane(agentHash, file), async () => {
          if (this.lifetime.aborted) return false;
          const info = await stat(path).catch(() => null);
          if (!info || info.mtimeMs >= notifyCutoff) return false;
          let raw: unknown;
          let parseFailed = false;
          try {
            raw = await readJson(path);
          } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return false;
            if (!(err instanceof SyntaxError)) return false;
            parseFailed = true;
          }
          const isNumberArray = !parseFailed && Array.isArray(raw) && raw.every((at): at is number => typeof at === "number" && Number.isFinite(at));
          const expired = !isNumberArray || (raw as number[]).every(at => now - at >= NOTIFY_WINDOW_MS);
          if (!expired) return false;
          await rm(path, { force: true });
          return true;
        }).catch(error => {
          // A different process is using this budget. Defer cleanup and keep scanning other files.
          if (error instanceof Error && error.message === "另一个恢复任务持有会话锁") return false;
          throw error;
        });
        if (removed) removedNotifications++;
      }

      // Step 6: Compact old, unreferenced automatic-turn markers without dropping replay suppression.
      const prunedRunPaths = new Set(toPruneRuns.map(entry => entry.path));
      const remainingRunIds = new Set<string>(activeExecutionIds);
      for (const id of referencedExecutionIds) remainingRunIds.add(id);
      for (const entry of runEntries) {
        if (!prunedRunPaths.has(entry.path)) remainingRunIds.add(entry.record.id);
      }
      const automaticTurnsDir = join(agentDir, "automatic-turns");
      const automaticTurnCutoff = now - (options.automaticTurnRetentionMs ?? AUTOMATIC_TURN_RETENTION_MS);
      let removedAutomaticTurns = 0;
      const compactMarkers: Array<{ path: string; turnHash: string }> = [];
      const automaticTurnFiles = await readdir(automaticTurnsDir).catch((e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") return [] as string[];
        throw e;
      });
      for (const file of automaticTurnFiles) {
        if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
        const path = join(automaticTurnsDir, file);
        const info = await stat(path).catch(() => null);
        if (!info || info.mtimeMs >= automaticTurnCutoff) continue;
        let raw: unknown;
        try {
          raw = await readJson(path);
        } catch { continue; }
        // Unknown/corrupt ownership is preserved for inspection, rather than becoming an executable replay.
        if (typeof raw !== "string" || !raw || remainingRunIds.has(raw)) continue;
        compactMarkers.push({ path, turnHash: file.slice(0, -5) });
      }
      await this.ledger.recordAutomatic(agentDir, compactMarkers.map(marker => marker.turnHash));
      for (const marker of compactMarkers) {
        await rm(marker.path, { force: true });
        removedAutomaticTurns++;
      }

      this.reader.invalidate(runsDir);
      this.reader.invalidate(historyDir);
      const [runsLeft, historyLeft] = await Promise.all([
        readdir(runsDir).catch(() => [] as string[]),
        readdir(historyDir).catch(() => [] as string[]),
      ]);
      if (!runsLeft.some(file => file.endsWith(".json"))) {
        await rm(this.reader.historyIndexPath(runsDir), { force: true }).catch(() => {});
      }
      if (!historyLeft.some(file => file.endsWith(".json"))) {
        await rm(this.reader.historyIndexPath(historyDir), { force: true }).catch(() => {});
      }

      return {
        runs: toPruneRuns.length,
        history: toPruneHistory.length,
        messages: removedMessages,
        notifications: removedNotifications,
        automaticTurns: removedAutomaticTurns,
      };
    });
  }
  async pruneHistory(agent: string, options: PruneOptions = {}) {
    return this.pruneAgentHash(hash(agent), options);
  }
  async pruneAllAgents(options: PruneOptions = {}) {
    const roots = [join(this.store.directory, "hooks"), join(this.store.directory, "history")];
    const agentHashes = new Set<string>();
    for (const root of roots) {
      const names = await readdir(root).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return [] as string[]; throw e; });
      for (const name of names) {
        if (AGENT_HASH_DIR.test(name)) agentHashes.add(name);
      }
    }
    const totals = { agents: 0, runs: 0, history: 0, messages: 0, notifications: 0, automaticTurns: 0 };
    for (const agentHash of agentHashes) {
      if (this.lifetime.aborted) break;
      try {
        const result = await this.pruneAgentHash(agentHash, options);
        totals.agents++;
        totals.runs += result.runs;
        totals.history += result.history;
        totals.messages += result.messages;
        totals.notifications += result.notifications;
        totals.automaticTurns += result.automaticTurns;
      } catch {
        console.error("Hook history maintenance failed", { directory: agentHash });
      }
    }
    return totals;
  }
  startMaintenance(
    intervalMs = MAINTENANCE_INTERVAL_MS,
    initialDelayMs = MAINTENANCE_INITIAL_DELAY_MS,
    onMaintenance: (() => Promise<unknown>) | undefined = this.onMaintenance,
  ) {
    if (this.maintenanceTimer || this.lifetime.aborted) return;
    const schedule = (delay: number) => {
      if (this.lifetime.aborted) return;
      const timer = setTimeout(() => {
        this.maintenanceTimer = undefined;
        if (this.lifetime.aborted) return;
        const sweep = (async () => {
          try {
            await this.pruneAllAgents();
          } catch {
            console.error("Hook periodic maintenance sweep failed");
          }
          if (!this.lifetime.aborted && onMaintenance) {
            try {
              await onMaintenance();
            } catch {
              console.error("Hook external periodic maintenance failed");
            }
          }
        })().finally(() => {
          if (!this.lifetime.aborted) schedule(intervalMs);
        });
        this.tasks.add(sweep);
        void sweep.finally(() => this.tasks.delete(sweep));
      }, Math.max(1, delay));
      timer.unref();
      this.maintenanceTimer = timer;
    };
    schedule(initialDelayMs);
  }
}
