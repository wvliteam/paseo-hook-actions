import { snapshotContract } from "../shared/execution-contract";
import { completionFor, chainIssue, isModelAction } from "../shared/action-bindings";
import { runSuccessChain, type OwnedCompact } from "./success-chain";
import { NOTIFY_QUOTA_EXCEEDED, performSessionUpdate } from "./feedback";
import { randomUUID } from "node:crypto";
import { readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { PluginHookAgent, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { createBuiltinTools } from "./builtin-tools";
import { stepIdentity, type RecoveryRule } from "../shared/rules";
import { isRequestLaneEvent, type HookEvent, type Facts } from "../shared/event-catalog";
import type { HookAction } from "../shared/hook-actions";
import { executionSchema, eventFields, boundList, hookActions, hookMatches, renderActions, type Execution, type PermissionResult } from "../shared/hook-actions";
import type { RecoverySettings } from "../shared/contracts";
import { hash, Store, writeAtomic } from "./store";
import { assertIdle, assertUsable, bounded, latestInput, ruleVersion, sessionConfigHash } from "./recovery";
import { hookExecutionStatusForRecord, publishHookExecutionSafely } from "./paseo-session";
import type { Page, Session, TurnEvent } from "./types";

import { isCompletePage, PromptTracker, messageIds, readJson } from "./prompt-tracker";
import { DeliveryUncertain } from "./types";
import { mcpConnection } from "./targets";

type HookRuleIdentity = { id: string; actionListId?: string };
type Perform = (action: HookAction, id: string, config: RecoverySettings, signal: AbortSignal,
      beforePermission: (attempt: PermissionResult) => Promise<void>) => Promise<string | { state: Execution["state"]; reason: string }>;

type Receipt = { user: true; turn?: string; issuedAt?: number } | { execution: string } | { recovery: true };
const dedupEntrySchema = z.strictObject({
  ruleId: z.string().min(1).max(128),
  event: z.string().min(1).max(64),
  at: z.number().finite().nonnegative(),
});
const dedupLedgerSchema = z.record(z.string().min(1).max(256), dedupEntrySchema);
type DedupLedger = z.infer<typeof dedupLedgerSchema>;
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
export class DedupLedgerError extends Error {
  constructor(message = "去重账本不可读或已损坏，已停止依赖该账本的自动执行与历史清理；原文件已保留供排查。") {
    super(message);
    this.name = "DedupLedgerError";
  }
}
const modelLane = (agent: string) => JSON.stringify(["success", agent]);
export const requestLane = (agent: string, request: string) => JSON.stringify(["permission", agent, request]);
const MAX_HISTORY_RECORDS_PER_AGENT = 100;
const HISTORY_RETENTION_MS = 30 * 86400000;
const MESSAGE_RECEIPT_RETENTION_MS = 7 * 86400000;
const MAINTENANCE_INTERVAL_MS = 6 * 3600000;
const MAINTENANCE_INITIAL_DELAY_MS = 60000;
const MAINTENANCE_LOCK_RETRY_MS = 25;
const MAINTENANCE_LOCK_TIMEOUT_MS = 5000;
const AGENT_HASH_DIR = /^[a-f0-9]{64}$/;

// A replacement runner can receive an event while its predecessor is finishing a journal write.
const journalQueues = new Map<string, Promise<unknown>>();
// Cross-instance in-process queue for maintenance locks, paired with Store file locks for cross-process exclusivity.
const maintenanceQueues = new Map<string, Promise<unknown>>();
export class HookRunner {
  private tasks = new Set<Promise<unknown>>();
  private maintenanceTimer?: ReturnType<typeof setTimeout>;
  private abort = new AbortController();
  private readRecordFile: (path: string) => Promise<unknown>;
  private readDedupRawFile: (path: string) => Promise<string>;
  private onMaintenanceLockRetry?: (agentHash: string) => void;
  private read<T>(promise: Promise<T>) { return bounded(promise, this.abort.signal); }
  private locks: Store;
  private maintenanceLocks: Store;
  private builtinTool: ReturnType<typeof createBuiltinTools>;
  readonly prompts: PromptTracker;
  constructor(
    private store: Store,
    private settings: () => Promise<RecoverySettings>,
    private busy: (agentId: string) => boolean,
    private compact?: OwnedCompact,
    options?: { readRecordFile?: (path: string) => Promise<unknown>; readDedupRawFile?: (path: string) => Promise<string>; onMaintenanceLockRetry?: (agentHash: string) => void },
  ) {
    this.readRecordFile = options?.readRecordFile ?? readJson;
    this.readDedupRawFile = options?.readDedupRawFile ?? (path => readFile(path, "utf8"));
    this.onMaintenanceLockRetry = options?.onMaintenanceLockRetry;
    this.locks = new Store(join(store.directory, "hooks", "locks"));
    this.maintenanceLocks = new Store(join(store.directory, "hooks", "maintenance-locks"));
    this.prompts = new PromptTracker(store.directory, settings, (agent, work) => this.serial(modelLane(agent), work), this.abort.signal);
    this.builtinTool = createBuiltinTools({
      store,
      settings,
      history: agentId => this.history(agentId),
      reserveNotification: (agentId, ruleId, limit) => this.reserveNotification(agentId, ruleId, limit),
    });
  }
  private dir(agent: string) { return this.prompts.dir(agent); }
  private path(agent: string, id: string) { return this.prompts.path(agent, id); }
  private receipt(agent: string, id: string) { return join(this.dir(agent), "messages", hash(id) + ".json"); }
  async userInput(agent: string) {
    const id = "hook-input-" + randomUUID();
    await writeAtomic(this.receipt(agent, id), { user: true, issuedAt: Date.now() } satisfies Receipt);
    return id;
  }
  private serial<T>(agent: string, fn: () => Promise<T>) {
    const key = join(this.locks.directory, hash(agent));
    const previous = journalQueues.get(key) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      const release = await this.locks.acquire(agent);
      try { return await fn(); } finally { await release(); }
    });
    journalQueues.set(key, task);
    this.tasks.add(task);
    void task.finally(() => {
      this.tasks.delete(task);
      if (journalQueues.get(key) === task) journalQueues.delete(key);
    }).catch(() => {});
    return task;
  }
  // Capture the signal when a task is enqueued, including permission lanes for the same agent.
  private agentWork = new Map<string, { abort: AbortController; users: number }>();
  async runForAgent<T>(agent: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.abort.signal.aborted) return run(this.abort.signal);
    const work = this.agentWork.get(agent) ?? { abort: new AbortController(), users: 0 };
    this.agentWork.set(agent, work);
    work.users++;
    try { return await run(work.abort.signal); }
    finally {
      if (--work.users === 0 && this.agentWork.get(agent) === work) this.agentWork.delete(agent);
    }
  }
  hasAgentWork(agent: string) { return this.agentWork.has(agent); }
  cancelAgent(agent: string) {
    this.prompts.cancelNext(agent);
    const work = this.agentWork.get(agent);
    if (work) {
      this.agentWork.delete(agent);
      work.abort.abort();
    }
  }
  cancelAll() { this.prompts.cancelAllNext(); for (const agent of this.agentWork.keys()) this.cancelAgent(agent); }
  async stop() {
    if (this.maintenanceTimer) { clearTimeout(this.maintenanceTimer); this.maintenanceTimer = undefined; }
    this.abort.abort(); this.prompts.stop(); this.cancelAll(); await Promise.allSettled(this.tasks);
  }
  private dedupPath(agentDir: string) { return join(agentDir, "dedup.json"); }
  private async readDedup(agentDir: string): Promise<DedupLedger> {
    let text: string;
    try {
      text = await this.readDedupRawFile(this.dedupPath(agentDir));
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return Object.create(null) as DedupLedger;
      throw new DedupLedgerError();
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new DedupLedgerError();
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new DedupLedgerError();
    }
    for (const key of Object.keys(raw as Record<string, unknown>)) {
      if (RESERVED_KEYS.has(key)) throw new DedupLedgerError();
    }
    const parsed = dedupLedgerSchema.safeParse(raw);
    if (!parsed.success) throw new DedupLedgerError();
    return Object.assign(Object.create(null), parsed.data) as DedupLedger;
  }
  private async recordDedup(agentDir: string, entries: Array<{ id: string; ruleId: string; event: string; at: number }>) {
    if (!entries.length) return;
    const ledger = await this.readDedup(agentDir);
    let changed = false;
    for (const entry of entries) {
      if (RESERVED_KEYS.has(entry.id)) continue;
      if (!Object.hasOwn(ledger, entry.id)) {
        ledger[entry.id] = { ruleId: entry.ruleId, event: entry.event, at: entry.at };
        changed = true;
      }
    }
    if (changed) await writeAtomic(this.dedupPath(agentDir), ledger);
  }
  private async executionRecord(agent: string, id: string): Promise<{ ruleId?: string } | null> {
    const live = await readJson(this.path(agent, id));
    if (live && typeof live === "object" && !Array.isArray(live)) return live as { ruleId?: string };
    const ledger = await this.readDedup(this.dir(agent));
    return Object.hasOwn(ledger, id) ? ledger[id] : null;
  }
  private async acquireMaintenanceLock(agentHash: string): Promise<() => Promise<void>> {
    const deadline = Date.now() + MAINTENANCE_LOCK_TIMEOUT_MS;
    while (true) {
      if (this.abort.signal.aborted) throw new Error("历史维护已停止");
      try {
        return await this.maintenanceLocks.acquire(agentHash);
      } catch (error) {
        const busy = error instanceof Error && error.message === "另一个恢复任务持有会话锁";
        if (!busy || Date.now() >= deadline) throw error;
        this.onMaintenanceLockRetry?.(agentHash);
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.abort.signal.removeEventListener("abort", onAbort);
            resolve();
          }, MAINTENANCE_LOCK_RETRY_MS);
          const onAbort = () => {
            clearTimeout(timer);
            reject(new Error("历史维护已停止"));
          };
          this.abort.signal.addEventListener("abort", onAbort, { once: true });
        });
      }
    }
  }
  private waitForPredecessor(previous: Promise<unknown>): Promise<void> {
    if (this.abort.signal.aborted) return Promise.reject(new Error("历史维护已停止"));
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        reject(new Error("历史维护已停止"));
      };
      this.abort.signal.addEventListener("abort", onAbort, { once: true });
      const done = () => {
        if (settled) return;
        settled = true;
        this.abort.signal.removeEventListener("abort", onAbort);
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
        if (this.abort.signal.aborted) throw new Error("历史维护已停止");
        const release = await this.acquireMaintenanceLock(agentHash);
        try {
          if (this.abort.signal.aborted) throw new Error("历史维护已停止");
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
  private async pruneAgentHash(agentHash: string, options: { maxRecords?: number; retentionMs?: number; receiptRetentionMs?: number; now?: number } = {}) {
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
      await this.readDedup(agentDir);

      const modelRaw = await readJson(join(agentDir, "model.json")).catch(() => null);
      const pendingModelId = modelRaw && typeof modelRaw === "object" && typeof (modelRaw as { pending?: unknown }).pending === "string"
        ? (modelRaw as { pending: string }).pending : null;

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
          const raw = await readJson(path).catch(() => null);
          if (!raw) continue;
          const checked = executionSchema.safeParse(raw);
          if (!checked.success) continue;
          parsed.push({ path, record: checked.data });
        }
        return parsed;
      };
      const runEntries = await inspectRuns(runsDir);
      for (const { record } of runEntries) {
        if (record.state === "pending" || record.state === "uncertain") activeExecutionIds.add(record.id);
      }

      // Step 2: Prune expired message receipts (skipping receipts for active/pending executions) and collect still-live execution references.
      const referencedExecutionIds = new Set<string>();
      let removedMessages = 0;
      const msgFiles = await readdir(messagesDir).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return [] as string[]; throw e; });
      for (const file of msgFiles) {
        if (!file.endsWith(".json")) continue;
        const path = join(messagesDir, file);
        const [info, receipt] = await Promise.all([stat(path).catch(() => null), readJson(path).catch(() => null)]);
        const execRef = receipt && typeof receipt === "object" && typeof (receipt as { execution?: unknown }).execution === "string"
          ? (receipt as { execution: string }).execution : null;
        const expired = !!info && info.mtimeMs < receiptCutoff;
        if (expired && (!execRef || !activeExecutionIds.has(execRef))) {
          await rm(path, { force: true }).catch(() => {});
          removedMessages++;
        } else if (execRef) {
          referencedExecutionIds.add(execRef);
        }
      }

      // Step 3: Prune runs/ (protecting pending, uncertain, model.pending, and any record referenced by a live receipt).
      // Combination semantics: unprotected terminal records are retained ONLY when BOTH index < maxRecords AND updatedAt >= cutoff.
      // Before removing a runs/ file, persist its compact idempotency entry in dedup.json so replayed events never re-execute.
      const unprotectedRuns = runEntries.filter(({ record }) =>
        record.state !== "pending" && record.state !== "uncertain" &&
        record.id !== pendingModelId && !referencedExecutionIds.has(record.id));
      unprotectedRuns.sort((a, b) => b.record.startedAt - a.record.startedAt || b.record.updatedAt - a.record.updatedAt);
      const toPruneRuns = unprotectedRuns.filter((entry, index) => index >= maxRecords || entry.record.updatedAt < cutoff);
      if (toPruneRuns.length) {
        await this.recordDedup(agentDir, toPruneRuns.map(({ record }) => ({
          id: record.id, ruleId: record.ruleId, event: record.event, at: record.updatedAt,
        })));
        for (const entry of toPruneRuns) {
          await rm(entry.path, { force: true }).catch(() => {});
        }
      }

      // Step 4: Prune recovery display history/ (recovery idempotency lives in Journal.processed, not history/).
      const historyEntries = await inspectRuns(historyDir);
      const unprotectedHistory = historyEntries.filter(({ record }) => record.state !== "pending" && record.state !== "uncertain");
      unprotectedHistory.sort((a, b) => b.record.startedAt - a.record.startedAt || b.record.updatedAt - a.record.updatedAt);
      const toPruneHistory = unprotectedHistory.filter((entry, index) => index >= maxRecords || entry.record.updatedAt < cutoff);
      for (const entry of toPruneHistory) {
        await rm(entry.path, { force: true }).catch(() => {});
      }

      return { runs: toPruneRuns.length, history: toPruneHistory.length, messages: removedMessages };
    });
  }
  async pruneHistory(agent: string, options: { maxRecords?: number; retentionMs?: number; receiptRetentionMs?: number; now?: number } = {}) {
    return this.pruneAgentHash(hash(agent), options);
  }
  async pruneAllAgents(options: { maxRecords?: number; retentionMs?: number; receiptRetentionMs?: number; now?: number } = {}) {
    const roots = [join(this.store.directory, "hooks"), join(this.store.directory, "history")];
    const agentHashes = new Set<string>();
    for (const root of roots) {
      const names = await readdir(root).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return [] as string[]; throw e; });
      for (const name of names) {
        if (AGENT_HASH_DIR.test(name)) agentHashes.add(name);
      }
    }
    const totals = { agents: 0, runs: 0, history: 0, messages: 0 };
    for (const agentHash of agentHashes) {
      if (this.abort.signal.aborted) break;
      try {
        const result = await this.pruneAgentHash(agentHash, options);
        totals.agents++;
        totals.runs += result.runs;
        totals.history += result.history;
        totals.messages += result.messages;
      } catch {
        console.error("Hook history maintenance failed", { directory: agentHash });
      }
    }
    return totals;
  }
  startMaintenance(intervalMs = MAINTENANCE_INTERVAL_MS, initialDelayMs = MAINTENANCE_INITIAL_DELAY_MS) {
    if (this.maintenanceTimer || this.abort.signal.aborted) return;
    const schedule = (delay: number) => {
      if (this.abort.signal.aborted) return;
      const timer = setTimeout(() => {
        this.maintenanceTimer = undefined;
        if (this.abort.signal.aborted) return;
        const sweep = this.pruneAllAgents().catch(() => {
          console.error("Hook periodic maintenance sweep failed");
        }).finally(() => {
          if (!this.abort.signal.aborted) schedule(intervalMs);
        });
        this.tasks.add(sweep);
        void sweep.finally(() => this.tasks.delete(sweep));
      }, Math.max(1, delay));
      timer.unref();
      this.maintenanceTimer = timer;
    };
    schedule(initialDelayMs);
  }
  private async records(directory: string) {
    let files: string[];
    try { files = await readdir(directory); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
    const recent: Execution[] = [];
    const records = files.filter(file => file.endsWith(".json"));
    for (let offset = 0; offset < records.length; offset += 20) {
      const batch = await Promise.all(records.slice(offset, offset + 20).map(async file => {
        try {
          const raw = await this.readRecordFile(join(directory, file));
          if (!raw) return null;
          const parsed = executionSchema.safeParse(raw);
          return parsed.success ? parsed.data : null;
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
          return null;
        }
      }));
      for (const item of batch) if (item) recent.push(item);
      recent.sort((a, b) => b.startedAt - a.startedAt || b.updatedAt - a.updatedAt);
      recent.splice(20);
    }
    return recent;
  }
  async history(agent: string) {
    const [hooks, recovery] = await Promise.all([this.records(join(this.dir(agent), "runs")),
      this.records(join(this.store.directory, "history", hash(agent)))]);
    return [...hooks, ...recovery].sort((a,b) => b.startedAt - a.startedAt).slice(0, 20);
  }
  private async origin(agent: string, turn: string | null, page: Page) {
    if (!turn || !isCompletePage(page)) return;
    const entries = page.entries.filter(e => e.turnId === turn);
    const inputs = entries.filter(e => latestInput([e]));
    if (inputs.length !== 1) return;
    const input = inputs[0];
    let user: { id: string; issuedAt?: number } | undefined;
    for (const id of messageIds(input)) {
      const receipt = await readJson(this.receipt(agent, id)) as Receipt | null;
      if (!receipt) continue;
      if ("execution" in receipt || "recovery" in receipt) return { receipt, input };
      if (input.item.type === "user_message" && (!receipt.turn || receipt.turn === turn)) user = { id, issuedAt: receipt.issuedAt };
    }
    if (user) {
      const receipt = { user: true, turn, issuedAt: user.issuedAt } as const;
      await writeAtomic(this.receipt(agent, user.id), receipt);
      return { receipt, input };
    }
  }
  async turn(event: TurnEvent, session: Session, append: (id: string, text: string) => Promise<void>): Promise<boolean> {
    const agent = event.agent.id;
    if (this.abort.signal.aborted || event.agent.background) return false;
    return this.runForAgent(agent, signal => this.serial(modelLane(agent), async () => {
      const config = await this.settings().catch(() => undefined);
      const select = (s: RecoverySettings) => s.hookRules.find(r => hookMatches(r, "completed", event.agent.provider, event.agent.workspaceId, { ...eventFields(event.agent), "turn.id": event.turnId, "outcome.kind": event.outcome.kind }, s.actionLists));
      const rule = config?.enabled ? select(config) : undefined;
      // Settle earlier submissions even when their rule was subsequently removed.
      const model = await this.prompts.model(agent);
      if (event.turnId && await readJson(this.prompts.terminalPath(agent, event.turnId))) return true;
      if (!model.pending && !model.attempts.length && !rule && event.outcome.kind === "completed") return false;
      const page = await this.read(session.page()).catch(() => undefined);
      const origin = page && await this.origin(agent, event.turnId, page);
      const terminal = event.turnId ? { turnId: event.turnId, kind: event.outcome.kind } : undefined;
      const pending = await this.prompts.reconcile(session, model, page, terminal,
        origin && "user" in origin.receipt ? { seq: origin.input.seqEnd, issuedAt: origin.receipt.issuedAt } : undefined);
      if (pending?.prompt?.observedTurnId && pending.prompt.observedTurnId === event.turnId) return true;
      if (origin && "recovery" in origin.receipt) return true;
      if (origin && "execution" in origin.receipt && terminal) {
        const raw = await readJson(this.path(agent, origin.receipt.execution));
        const parsed = raw ? executionSchema.safeParse(raw) : null;
        if (parsed?.success) {
          const record = parsed.data;
          if ((record.state === "pending" || record.state === "uncertain" || record.state === "settled") &&
              record.deliveryId && messageIds(origin.input).includes(record.deliveryId)) {
            await this.prompts.finish(session, agent, model, record, terminal);
          }
        }
        return true;
      }
      if (!config || !rule || event.outcome.kind !== "completed") return false;
      const id = hash(JSON.stringify(["completed", agent, event.turnId ?? ["unidentified", page?.epoch, page?.window.maxSeq]]));
      const path = this.path(agent, id);
      if (await this.executionRecord(agent, id)) return false;
      const list = boundList(rule, config.actionLists);
      const actions = hookActions(rule, config.actionLists);
      const record: Execution = { schemaVersion: 3, contract: snapshotContract("completed", agent, event.turnId, rule, actions, event.agent),
        cursor: page && { epoch: page.epoch, baselineSeq: page.window.maxSeq, inputSeq: origin?.input.seqEnd }, id, ruleId: rule.id, event: "completed", source: origin ? "user" : "unknown",
        turnId: event.turnId, configHash: ruleVersion(rule, config.actionLists), actionListId: list?.id, revision: list?.revision,
        state: "skipped", reason: "", updatedAt: Date.now(), startedAt: Date.now(), steps: actions.map((a, i) => ({ stepId: stepIdentity(a, i), type: a.type, completion: completionFor(a), state: "未提交" })) };
      const save = async () => { record.updatedAt = Date.now(); await writeAtomic(path, record); };
      const skip = async (reason: string) => {
        record.state = "skipped"; record.reason = reason;
        if (record.steps[0]) record.steps[0].state = "未提交";
        await save(); this.publishExecutionStatus(session, record); return false;
      };
      const invalidChain = chainIssue("completed", actions);
      if (invalidChain) return skip(invalidChain);
      try {
        const facts = { ...eventFields(event.agent), "turn.id": event.turnId, "outcome.kind": event.outcome.kind };
        const snapshot = await this.read(session.snapshot());
        assertUsable(snapshot, config);
        if ((snapshot.workspaceId ?? null) !== event.agent.workspaceId) return skip("工作区已变更");
        const issue = chainIssue("completed", actions);
        if (issue) return skip(issue);
        if (!actions.some(isModelAction)) {
          if (!event.turnId) return skip("缺少稳定的轮次标识");
          await this.executeSteps(agent, path, record, actions, facts, select, (action, delivery, current, signal) => performSessionUpdate(action, {
            session, delivery, config: current, signal, event: "completed", agentId: agent,
            workspaceId: event.agent.workspaceId, append, unsupportedMessage: "成功反馈规则包含模型动作",
          }), signal, session);
          return false;
        }
        if (!origin || !page) return skip("模型动作需要 /hook-input 确认轮次来源");
        assertIdle(snapshot);
        if (!event.agent.workspaceId || !rule.workspaceIds?.includes(event.agent.workspaceId)) return skip("模型动作需要明确绑定工作区");
        if (this.busy(agent) || model.pending) return skip("已有执行或提交结果待确认");
        const current = async () => {
          const settings = await this.settings();
          const latest = select(settings);
          if (settings.enabled && latest &&
              ruleVersion(latest, settings.actionLists) === record.configHash) return settings;
        };
        await runSuccessChain({
          session, store: this.store, tracker: this.prompts, actions: renderActions(actions, facts, "completed"),
          workspace: event.agent.workspaceId, sessionConfig: sessionConfigHash(snapshot), origin: { epoch: page.epoch, seq: origin.input.seqEnd },
          current, compact: this.compact, append,
          save: async row => { row.updatedAt = Date.now(); await writeAtomic(path, row); this.publishExecutionStatus(session, row); },
          receipt: delivery => writeAtomic(this.receipt(agent, delivery), { execution: id } satisfies Receipt),
          reserveNotify: limit => this.reserveNotification(agent, rule.id, limit),
          runForAgent: work => this.runForAgent(agent, work),
          serial: work => this.serial(modelLane(agent), work),
          background: task => {
            this.tasks.add(task);
            void task.finally(() => this.tasks.delete(task)).catch(() => {});
          },
        }, model, record, 0, signal);
      } catch (error) {
        return skip(error instanceof Error ? error.message : "无法执行成功规则");
      }
      return false;
    }));
  }

  async dispatch(event: HookEvent, agent: PluginHookAgent, identity: string, details: Facts,
    perform: Perform, ruleId?: string, session?: Session) {
    if (agent.background || this.abort.signal.aborted) return;
    const lane = isRequestLaneEvent(event) ? requestLane(agent.id, identity) : agent.id;
    return this.runForAgent(agent.id, signal => this.serial(lane, async () => {
      const config = await this.settings();
      if (!config.enabled || signal.aborted) return;
      const facts = { ...eventFields(agent), ...details };
      const rule = config.hookRules.find(r => (!ruleId || r.id === ruleId) && hookMatches(r, event, agent.provider, agent.workspaceId, facts, config.actionLists));
      if (!rule) return;
      // Earlier releases keyed one timeout delivery by the original turn/request ID.
      // Honor that receipt when upgrading to per-rule escalation identities.
      const previousIdentity = event === "slowTurn" ? details["turn.id"] : event === "slowRequest" ? details["request.id"] : undefined;
      if (ruleId && typeof previousIdentity === "string") {
        const previous = await this.executionRecord(agent.id, hash(JSON.stringify([agent.id, event, previousIdentity])));
        if (previous && previous.ruleId === rule.id) return;
      }
      const id = hash(JSON.stringify([agent.id, event, identity]));
      const path = this.path(agent.id, id);
      if (await this.executionRecord(agent.id, id)) return;
      const list = boundList(rule, config.actionLists);
      const actions = hookActions(rule, config.actionLists);
      const record: Execution = { schemaVersion: 3, contract: snapshotContract(event, agent.id, identity, rule, actions, agent), id, event, ruleId: rule.id, source: "event", actionListId: list?.id, revision: list?.revision,
        turnId: String(details["turn.id"] ?? "") || null, configHash: ruleVersion(rule, config.actionLists), startedAt: Date.now(), updatedAt: Date.now(),
        state: "pending", reason: "准备执行", steps: [] };
      const response = actions.find(a => a.type === "permission");
      if (response) record.permission = {
        requestId: identity, decision: response.decision, option: response.option, submission: "not_sent",
      };
      await this.executeSteps(agent.id, path, record, actions, facts, current =>
        current.hookRules.find(r => (!ruleId || r.id === ruleId) && hookMatches(r, event, agent.provider, agent.workspaceId, facts, current.actionLists)), perform, signal, session);
    }));
  }

  private async executeSteps(agent: string, path: string, record: Execution, actions: HookAction[], facts: Facts,
    winner: (settings: RecoverySettings) => HookRuleIdentity | undefined, perform: Perform, signal: AbortSignal, session?: Session) {
    record.steps = actions.map((action, i) => {
      const stepId = stepIdentity(action, i);
      return { type: action.type, completion: completionFor(action), stepId, deliveryId: "hook-" + record.id + "-" + stepId, state: "未提交" };
    });
    record.deliveryId = record.steps[0]?.deliveryId;
    const save = async () => { record.updatedAt = Date.now(); await writeAtomic(path, record); this.publishExecutionStatus(session, record); };
    let activeStep: Execution["steps"][number] | undefined;
    try {
      const invalidChain = chainIssue(record.event, actions);
      if (invalidChain) throw new Error(invalidChain);
      const rendered = renderActions(actions, facts, record.event);
      for (const [index, action] of rendered.entries()) {
        const step = record.steps[index];
        const current = await this.settings();
        if (signal.aborted) throw new Error("已停止尚未提交的自动动作");
        const rule = winner(current);
        if (!current.enabled || !rule || ruleVersion(rule, current.actionLists) !== record.configHash) {
          record.reason = "规则已变更"; record.state = "skipped"; break;
        }
        if (action.type === "notify" && action.maxPerHour !== undefined && !await this.reserveNotification(agent, rule.id, action.maxPerHour)) {
          record.reason = step.state = NOTIFY_QUOTA_EXCEEDED; record.state = "skipped"; break;
        }
        record.state = "pending"; record.reason = step.state = "提交结果待确认";
        await save();
        if (signal.aborted) {
          step.state = "未提交";
          throw new Error("已停止尚未提交的自动动作");
        }
        activeStep = step;
        const result = await perform(action, step.deliveryId!, current, signal, async attempt => {
          if (!record.permission) throw new Error("缺少权限请求");
          record.permission.attempted = attempt;
          record.permission.submission = "unknown";
          await save();
        });
        if (record.permission?.attempted && typeof result !== "string") {
          record.permission.submission = result.state === "pending" ? "accepted" : "not_sent";
        }
        record.reason = step.state = typeof result === "string" ? result : result.reason;
        record.state = typeof result === "string" ? "confirmed" : result.state;
        if (record.state === "confirmed" || record.permission?.submission === "accepted") step.submission = "accepted";
        if (record.state !== "confirmed") break;
        activeStep = undefined;
        if (index + 1 < actions.length) {
          record.state = "pending"; record.reason = "等待下一步"; await save();
        }
      }
    } catch (error) {
      record.state = error instanceof DeliveryUncertain ? "pending" : signal.aborted ? "canceled" : "failed";
      record.reason = error instanceof Error ? error.message : "动作执行失败";
      if (activeStep) {
        activeStep.state = record.reason;
        if (error instanceof DeliveryUncertain) activeStep.submission = "unknown";
      }
    }
    await save();
  }

  private publishExecutionStatus(session: Session | undefined, record: Execution, stateOverride?: import("../shared/contracts").HookExecutionStatus["state"]) {
    if (!session?.publishHookExecution) return;
    publishHookExecutionSafely(session, hookExecutionStatusForRecord(record, stateOverride));
  }

  reserveNotification(agent: string, rule: string, limit: number) {
    const path = join(this.dir(agent), "notify-" + hash(rule) + ".json");
    return this.serial(JSON.stringify(["notify-budget", agent, rule]), async () => {
      const times = ((await readJson(path) ?? []) as number[]).filter(at => Date.now() - at < 3600000);
      if (times.length >= limit) return false;
      await writeAtomic(path, [...times, Date.now()]);
      return true;
    });
  }

  async hasFailureFeedback(agent: string, incident: string) { return !!(await this.executionRecord(agent, incident)); }

  async failed(agent: string, id: string, turnId: string | null, rule: RecoveryRule, config: RecoverySettings, facts: Facts,
    winner: (settings: RecoverySettings) => RecoveryRule | undefined, append: (id: string, text: string) => Promise<void>, signal: AbortSignal, session?: Session) {
    const path = this.path(agent, id);
    const list = boundList(rule, config.actionLists);
    const record: Execution = { schemaVersion: 3, contract: snapshotContract("failed", agent, turnId ?? id, rule, list?.actions ?? rule.actions, {
      provider: typeof facts.provider === "string" ? facts.provider : undefined,
      workspaceId: typeof facts["workspace.id"] === "string" ? facts["workspace.id"] : null }), id, event: "failed", source: "event", turnId, ruleId: rule.id, actionListId: list?.id,
      revision: list?.revision, configHash: ruleVersion(rule, config.actionLists), startedAt: Date.now(), updatedAt: Date.now(),
      state: "pending", reason: "", steps: [] };
    // The controller holds the failure journal lock across the duplicate check and dispatch.
    await this.executeSteps(agent, path, record, list?.actions ?? rule.actions, facts, winner, (action, delivery, latest, signal) => performSessionUpdate(action, {
      session, delivery, config: latest, signal, event: "failed", agentId: agent,
      workspaceId: typeof facts["workspace.id"] === "string" ? facts["workspace.id"] : null,
      append, unsupportedMessage: "失败反馈规则包含不支持的动作",
    }), signal, session);
  }

  async resolved(agent: string, requestId: string, final: PermissionResult, session?: Session) {
    return this.serial(requestLane(agent, requestId), async () => {
      const path = this.path(agent, hash(JSON.stringify([agent, "permission", requestId])));
      const row = await readJson(path);
      if (!row) return;
      const record = executionSchema.parse(row);
      const step = record.steps.find(s => s.type === "permission");
      if (!step || record.permission?.final) return;
      const evidence = record.permission ?? { requestId, submission: "unknown" as const };
      record.permission = { ...evidence, final };
      // The after hook identifies the request, not the client that answered.
      if (record.state === "pending" && evidence.submission !== "not_sent") record.state = "settled";
      step.state = `${step.state} · 请求最终 ${final.behavior}`;
      record.reason = `${record.reason} · 请求最终 ${final.behavior}`;
      record.updatedAt = Date.now();
      await writeAtomic(path, record);
      this.publishExecutionStatus(session, record);
    });
  }

  async open(request: PluginSessionOpenRequest, session?: Session) {
    if (request.background || request.reason === "import" || request.purpose !== "interactive" || this.abort.signal.aborted) return;
    const event = request.reason;
    const config = await this.settings();
    const facts = eventFields(request);
    const rule = config.enabled && config.hookRules.find(r => hookMatches(r, event, request.provider, request.workspaceId, facts));
    if (!rule) return;
    const list = boundList(rule, config.actionLists);
    const actions = hookActions(rule, config.actionLists);
    const id = event === "create" ? hash(JSON.stringify([event, request.agentId])) : randomUUID();
    const record: Execution = { schemaVersion: 3, contract: snapshotContract(event, request.agentId, id, rule, actions, request), id, event, ruleId: rule.id, source: "creation", turnId: null, configHash: ruleVersion(rule, config.actionLists),
      updatedAt: Date.now(), startedAt: Date.now(), actionListId: list?.id, revision: list?.revision,
      state: "pending", reason: "正在应用启动动作", steps: actions.map((action, i) => ({
        stepId: stepIdentity(action, i), type: action.type, completion: completionFor(action), state: "未提交",
      })) };
    const path = this.path(request.agentId, id);
    const save = async () => { record.updatedAt = Date.now(); await writeAtomic(path, record); this.publishExecutionStatus(session, record); };
    let result = request;
    try {
      await save();
      const rendered = renderActions(actions, facts, event);
      const invalidChain = chainIssue(event, rendered);
      if (invalidChain) throw new Error(invalidChain);
      for (const [i, action] of rendered.entries()) {
        switch (action.type) {
          case "instruction": result = { ...result, appendSystemPrompt: [...new Set([...(result.appendSystemPrompt ?? []), action.text])] }; break;
          case "env": result = { ...result, env: { ...result.env, [action.key]: action.value } }; break;
          case "tool": {
            const tool = this.builtinTool(action.name);
            result = { ...result, tools: [...result.tools.filter(t => t.name !== tool.name), tool] };
            break;
          }
          case "mcp": {
            const target = config.targets.find(t => t.id === action.target && t.kind === "mcp");
            if (!target) throw new Error("MCP 目标不存在");
            result = { ...result, mcpServers: { ...result.mcpServers, [target.id]: mcpConnection(target) } };
            break;
          }
          default: throw new Error("启动事件的动作无效");
        }
        record.steps[i].state = "已加入请求";
        if (i + 1 < rendered.length) record.reason = "等待下一步";
        await save();
      }
      record.state = "confirmed"; record.reason = "已加入本次启动请求";
    } catch (e) {
      record.state = "skipped"; record.reason = (e as Error).message;
      for (const step of record.steps) step.state = "未应用";
      result = request;
    }
    await save();
    return result;
  }
}
