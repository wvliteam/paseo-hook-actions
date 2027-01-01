import type { ObservationTicket } from "./rule-observation";
import { isCompactAction, isSessionUpdate, ruleInScope } from "../shared/rules";
import { performSessionUpdate } from "./feedback";
import { randomUUID } from "node:crypto";
import { readFile, readdir, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { types } from "node:util";
import type { PaseoApi, PaseoAgent, AgentPermissionRequest, AgentPermissionResponse } from "./sdk-types";
import type { PluginAgentPermissionDecision, PluginHookAgent, PluginHookEvents, PluginHookPayload } from "@getpaseo/plugin/server";
import type { RecoverySettings, RecoveryStatus } from "../shared/contracts";
import { evaluateHookRule, eventFields, hookActions, selectHookRule } from "../shared/hook-actions";
import { eventSpecificKeys, isObserverEvent, isRequestLaneEvent, projectFields, readField, reminderTimeMatches, requestFieldKeys, testPredicate, type Predicate, type HookEvent, type Facts } from "../shared/event-catalog";
import { failedToolDetails, PERMISSION_FIELDS_VERSION } from "../shared/event-projection";
import type { Controller } from "./controller";
import { requestLane, type HookRunner } from "./hook-runner";
import { isCompletePage } from "./prompt-tracker";
import { REGEX_BUDGET_REASON, RegexWorkBudget } from "../shared/safe-regex";
import { DeliveryUncertain } from "./types";
import { sessionFor } from "./paseo-session";
import { assertIdle, bounded, delay, ruleVersion } from "./recovery";
import { hash, writeAtomic, type Journal } from "./store";
import type { Entry, Session } from "./types";

type RequestEvent = PluginHookPayload<"agent.permission.before">;
type DirectPermissionDecision = Extract<PluginAgentPermissionDecision, { type: "allow" | "deny" }>;
type PermissionExecution = {
  isCurrent: (settings: RecoverySettings | null, currentAgent?: PaseoAgent) => boolean;
} & (
  | { kind: "direct"; decide: (decision: DirectPermissionDecision) => void }
  | { kind: "option"; requestVersion: string; isInvalidated: () => boolean }
);
type ReminderAgent = { id: string; background?: boolean };
type Reminder = { agent: ReminderAgent; event: "slowRequest" | "slowTurn"; id: string; start: number; facts: Facts; fired?: string[]; openId?: string };
// As for readOpenGeneration: null means unreadable, undefined means confirmed absent.
type DeferredReminder = { reminder: Reminder; openId: string | null | undefined };
type Observer = { close(): void; refresh(): void };
function requestFacts(request: AgentPermissionRequest): Facts {
  return { ...projectFields({ request }, requestFieldKeys), "$requestFieldsVersion": PERMISSION_FIELDS_VERSION };
}
// Capture detached data and compare the entire request without executing user code.
// Proxy checks must precede every reflection operation, including on nested values.
type RequestSnapshot = { value: unknown; version: string };
function requestSnapshot(value: unknown, source: "hook" | "snapshot" = "snapshot"): RequestSnapshot | undefined {
  const active = new Set<object>();
  let visited = 0;
  const encode = (current: unknown, depth: number): RequestSnapshot | undefined => {
    if (depth > 128 || ++visited > 100000) return;
    if (current === undefined) return { value: undefined, version: "undefined" };
    if (current === null) return { value: null, version: "null" };
    if (typeof current === "number" && !Number.isFinite(current)) return;
    if (typeof current === "string" || typeof current === "number" || typeof current === "boolean") return { value: current, version: JSON.stringify(current) };
    if (typeof current !== "object" || types.isProxy(current) || active.has(current)) return;
    active.add(current);
    try {
      if (Array.isArray(current)) {
        const length = Object.getOwnPropertyDescriptor(current, "length")?.value;
        if (Object.getPrototypeOf(current) !== Array.prototype || !Number.isSafeInteger(length) || length < 0 || length > 100000 ||
            Reflect.ownKeys(current).length !== length + 1) return;
        const values: string[] = [];
        const copy: unknown[] = [];
        for (let i = 0; i < length; i++) {
          const descriptor = Object.getOwnPropertyDescriptor(current, String(i));
          if (!descriptor || !("value" in descriptor)) return;
          const encoded = encode(descriptor.value, depth + 1);
          if (encoded === undefined) return;
          values.push(encoded.version);
          Object.defineProperty(copy, String(i), { value: encoded.value, enumerable: descriptor.enumerable });
        }
        return { value: Object.freeze(copy), version: `[${values.join(",")}]` };
      }
      const prototype = Object.getPrototypeOf(current);
      if (prototype !== Object.prototype && prototype !== null) return;
      const entries: string[] = [];
      const copy = Object.create(null) as Record<string, unknown>;
      if (Object.getOwnPropertySymbols(current).length) return;
      for (const key of Object.getOwnPropertyNames(current).sort()) {
        const descriptor = Object.getOwnPropertyDescriptor(current, key);
        if (!descriptor || !("value" in descriptor)) return;
        const encoded = encode(descriptor.value, depth + 1);
        if (encoded === undefined) return;
        // The hook retains undefined properties that the JSON pending list omits.
        // Keep them in the copy so projection can still reject invalid request fields.
        if (source !== "hook" || encoded.value !== undefined) {
          entries.push(`${JSON.stringify(key)}:${encoded.version}`);
        }
        Object.defineProperty(copy, key, { value: encoded.value, enumerable: descriptor.enumerable });
      }
      return { value: Object.freeze(copy), version: `{${entries.join(",")}}` };
    } catch {
      return;
    } finally {
      active.delete(current);
    }
  };
  return encode(value, 0);
}
function captureRequest(value: unknown, source: "hook" | "snapshot") {
  const snapshot = requestSnapshot(value, source);
  const request = snapshot?.value;
  if (!request || typeof request !== "object" || Array.isArray(request)) return;
  const id = Object.getOwnPropertyDescriptor(request, "id")?.value;
  if (typeof id !== "string" || !id.length) return;
  return { request: request as AgentPermissionRequest, requestId: id, requestVersion: snapshot!.version };
}
function permissionRuleVersion(settings: RecoverySettings, agent: PluginHookAgent | PaseoAgent, facts: Facts) {
  if (!settings.enabled) return;
  const selection = selectHookRule(settings.hookRules, "permission", agent.provider, agent.workspaceId,
    { ...eventFields(agent), ...facts }, settings.actionLists);
  return selection.status === "matched" ? ruleVersion(selection.rule, settings.actionLists) : undefined;
}
function asHookAgent(agent: PaseoAgent): PluginHookAgent {
  return { id: agent.id, workspaceId: agent.workspaceId ?? null, title: agent.title, provider: agent.provider,
    cwd: agent.cwd, background: agent.background ?? false, metadata: agent.metadata ?? {}, parentAgentId: null };
}
async function readState<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}
function isReminder(value: unknown): value is Reminder {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const reminder = value as Record<string, unknown>;
  const agent = reminder.agent;
  return !!agent && typeof agent === "object" && !Array.isArray(agent) &&
    typeof (agent as Record<string, unknown>).id === "string" && !!(agent as Record<string, unknown>).id &&
    ((agent as Record<string, unknown>).background === undefined || typeof (agent as Record<string, unknown>).background === "boolean") &&
    (reminder.event === "slowRequest" || reminder.event === "slowTurn") &&
    typeof reminder.id === "string" && !!reminder.id &&
    typeof reminder.start === "number" && Number.isFinite(reminder.start) &&
    !!reminder.facts && typeof reminder.facts === "object" && !Array.isArray(reminder.facts) &&
    (reminder.openId === undefined || typeof reminder.openId === "string" && reminder.openId.length > 0) &&
    (reminder.fired === undefined || Array.isArray(reminder.fired) && reminder.fired.every(id => typeof id === "string"));
}
// Each valid AND group has a positive gte. Other numeric tests can delay
// activation or exclude individual instants. Only these four comparisons can
// turn true as time advances; use the shared matcher for all bounds (incl. lt/lte).
function waitBoundaries(group: Predicate[], event: Reminder["event"]) {
  const waits = group.filter(test => test.field === "wait.minutes");
  const candidates = new Set<number>();
  for (const { op, value } of waits) {
    if (op !== "gte" && op !== "gt" && op !== "equal" && op !== "not_equal") continue;
    const minutes = Number(value);
    const ms = Math.round(minutes * 60_000);
    if (!Number.isSafeInteger(ms)) continue;
    // Compare on the same millisecond clock as hookMatches, including fractional
    // minutes whose multiplication by 60000 rounds just above/below an integer.
    const reached = op === "gt" || op === "not_equal" ? ms / 60_000 > minutes : ms / 60_000 >= minutes;
    candidates.add(reached ? ms : ms + 1);
  }
  return [...candidates].filter(ms => waits.every(test => testPredicate(test, { "wait.minutes": ms / 60_000 }, event)));
}
const EVENT_RETENTION_MS = 30 * 86400000;
const REMINDER_RETRY_MS = 30_000;
const OBSERVER_IO_TIMEOUT_MS = 15_000;
const PERMISSION_PENDING_TIMEOUT_MS = 30_000;
const PERMISSION_PENDING_POLL_MS = 100;
const OBSERVER_LIST_MAX_PAGES = 100;
const OBSERVER_REPLAY_MAX_PAGES = 40;
// The plugin targets Node 24; React Native's shared ambient declarations omit
// these Node globals' static members in the combined project typecheck.
const observerAbort = AbortSignal as typeof AbortSignal & {
  any(signals: AbortSignal[]): AbortSignal;
  timeout(ms: number): AbortSignal;
};
type AgentActivity = "active" | "inactive" | "missing" | "unknown";

export class EventRuntime {
  private permissionGuards = new Map<string, (settings: RecoverySettings | null) => void>();
  private observers = new Map<string, Observer>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  // New reminders stay in memory until both the open marker and settings are readable.
  private waitingForOpen = new Map<string, DeferredReminder>();
  private settingsRetry?: ReturnType<typeof setTimeout>;
  private tasks = new Map<string, Promise<void>>();
  private maintenanceTasks = new Set<Promise<unknown>>();
  private lifetime = new AbortController();
  private api?: PaseoApi;
  private openIds = new Map<string, string>();
  private openWrites = new Map<string, Promise<void>>();
  private removingRequests = new Map<string, { facts?: Facts }>();
  private requestFiles = {
    stat: (path: string) => stat(path),
    read: (path: string) => readState<{ agentId?: unknown; requestId?: unknown; done?: unknown; facts?: Facts }>(path),
    remove: (path: string) => rm(path, { force: true }),
  };
  private changes = Promise.resolve();
  constructor(private directory: string, private runner: HookRunner, private controller: Controller, private settings: () => Promise<RecoverySettings>) {}

  private enqueue(agent: string, fn: (signal: AbortSignal) => Promise<void>, lane = agent, observeAfterCancel = false) {
    const previous = this.tasks.get(lane) ?? Promise.resolve();
    const task = this.runner.runForAgent(agent, signal => previous.catch(() => {}).then(() => {
      if (!this.lifetime.signal.aborted && (!signal.aborted || observeAfterCancel)) return fn(signal);
    }));
    this.tasks.set(lane, task);
    void task.finally(() => { if (this.tasks.get(lane) === task) this.tasks.delete(lane); })
      .catch(() => console.error("Hook event processing failed", { agent }));
    return task;
  }
  connect(paseo: PaseoApi) {
    if (this.api) return;
    this.api = paseo;
    void this.runner.prompts.restore(id => sessionFor(paseo, id), paseo.agents).catch(() => console.error("Unable to restore hook prompt observers"));
    this.settingsChanged();
  }
  private observerSignal(signal = this.lifetime.signal) {
    return signal === this.lifetime.signal ? signal : observerAbort.any([signal, this.lifetime.signal]);
  }
  private async reminderSettings(signal = this.lifetime.signal) {
    try {
      if (!signal.aborted) return await bounded(this.settings(), signal, OBSERVER_IO_TIMEOUT_MS);
    } catch { /* An unavailable settings read is retryable. */ }
  }
  private retrySettings() {
    if (this.settingsRetry || this.lifetime.signal.aborted) return;
    this.settingsRetry = setTimeout(() => {
      this.settingsRetry = undefined;
      this.settingsChanged();
    }, 30_000);
    this.settingsRetry.unref();
  }
  settingsChanged(settings?: RecoverySettings | null) {
    if (settings !== undefined) for (const check of this.permissionGuards.values()) check(settings);
    if (!this.api || this.lifetime.signal.aborted) return;
    if (settings === null) return this.retrySettings();
    this.changes = this.changes.then(async () => {
      if (this.lifetime.signal.aborted) return;
      const config = await this.reminderSettings();
      if (this.lifetime.signal.aborted) return;
      if (!config) {
        console.error("Unable to read hook settings; will retry observer refresh");
        this.retrySettings();
        return;
      }
      clearTimeout(this.settingsRetry);
      this.settingsRetry = undefined;
      for (const key of this.waitingForOpen.keys()) this.clearReminderTimer(key);
      // Retry independently: one failed lane must not prevent observer restoration.
      const retries = Array.from(this.waitingForOpen, ([key, r]) => this.retryOpen(key, r));
      await Promise.all([this.restore(), Promise.allSettled(retries)]);
      const rules = config.enabled ? config.hookRules.filter(r => r.enabled && isObserverEvent(r.event)) : [];
      if (!rules.length) {
        for (const observer of this.observers.values()) observer.close();
        this.observers.clear();
        return;
      }
      const signal = this.observerSignal(observerAbort.timeout(OBSERVER_IO_TIMEOUT_MS));
      const deadline = performance.now() + OBSERVER_IO_TIMEOUT_MS;
      const cursors = new Set<string>();
      let cursor: string | undefined;
      for (let pages = 0; pages < OBSERVER_LIST_MAX_PAGES && !signal.aborted; pages++) {
        const remaining = Math.ceil(deadline - performance.now());
        if (remaining <= 0) throw new Error("Observer listing deadline");
        const active = await bounded(this.api!.agents.list({
          scope: "active", filter: { statuses: ["running", "idle"] }, page: { cursor, limit: 100 },
          signal, timeout: remaining,
        }), signal, remaining);
        for (const { agent } of active.entries) {
          if (signal.aborted || performance.now() >= deadline) break;
          if (!agent.background && !agent.archivedAt && (agent.status === "running" || agent.status === "idle")) {
            await bounded(this.enqueue(agent.id, laneSignal => {
              if (!signal.aborted) return this.watch(asHookAgent(agent), laneSignal);
              return Promise.resolve();
            }), signal, Math.max(1, Math.ceil(deadline - performance.now())));
          }
        }
        if (this.lifetime.signal.aborted) return;
        if (signal.aborted || performance.now() >= deadline) throw new Error("Observer listing deadline");
        const nextCursor = active.pageInfo.nextCursor;
        if (!nextCursor) return;
        if (cursors.has(nextCursor)) throw new Error("Observer listing cursor did not progress");
        cursors.add(nextCursor);
        cursor = nextCursor;
      }
      if (!this.lifetime.signal.aborted) throw new Error("Observer listing page budget");
    }).catch(() => {
      if (this.lifetime.signal.aborted) return;
      console.error("Unable to refresh event observers");
      this.retrySettings();
    });
  }
  private openPath(agentId: string) { return join(this.directory, "opens", hash(agentId) + ".json"); }
  private queueOpenState<T>(agentId: string, update: () => Promise<T>): Promise<T> {
    const previous = this.openWrites.get(agentId);
    const next = (previous ?? Promise.resolve()).then(update);
    const settled = next.then(() => {}, () => {});
    this.openWrites.set(agentId, settled);
    void settled.then(() => { if (this.openWrites.get(agentId) === settled) this.openWrites.delete(agentId); });
    return next;
  }
  opened(agentId: string) {
    if (this.lifetime.signal.aborted) return Promise.resolve();
    this.cancelOpenRetries(agentId);
    const id = randomUUID();
    this.openIds.set(agentId, id);
    return this.queueOpenState(agentId, () => writeAtomic(this.openPath(agentId), { id, agentId, updatedAt: Date.now(), generationBoundReminders: true }))
      .catch(() => { if (!this.lifetime.signal.aborted) console.error("Unable to persist session open id", { agentId }); });
  }

  // Only ENOENT proves absence. A damaged or unreadable marker (null) cannot
  // establish that a persisted generation is obsolete.
  private async readOpenGeneration(agentId: string) {
    const persisted = await readState<{ id?: unknown; agentId?: unknown; generationBoundReminders?: unknown; updatedAt?: unknown }>(
      this.openPath(agentId),
    ).catch(() => null);
    if (persisted === undefined) return undefined;
    if (typeof persisted?.id !== "string" || !persisted.id ||
        (persisted.agentId !== undefined && persisted.agentId !== agentId) ||
        (persisted.generationBoundReminders !== undefined && typeof persisted.generationBoundReminders !== "boolean")) return null;
    return { id: persisted.id, generationBoundReminders: persisted.generationBoundReminders === true,
      updatedAt: typeof persisted.updatedAt === "number" ? persisted.updatedAt : undefined };
  }
  private currentOpenGeneration(agentId: string) {
    const current = this.openIds.get(agentId);
    return current ? Promise.resolve({ id: current, generationBoundReminders: true, updatedAt: undefined })
      : this.queueOpenState(agentId, () => this.readOpenGeneration(agentId));
  }
  private async agentActivity(agentId: string): Promise<AgentActivity> {
    if (!this.api || this.lifetime.signal.aborted) return "unknown";
    try {
      const result = await bounded(this.api.agents.ref(agentId).refresh(), this.lifetime.signal);
      if (result === null) return "missing";
      if (!result?.agent || result.agent.id !== agentId) return "unknown";
      return result.agent.archivedAt || result.agent.status === "closed" ? "inactive" : "active";
    } catch {
      return "unknown";
    }
  }
  private async pruneRequests(
    cutoff: number,
    protectedRequestPaths: Set<string>,
  ): Promise<number> {
    const dir = join(this.directory, "requests");
    let names: string[];
    try { names = await readdir(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; return 0; }
    const hasActiveLane = (id: string, reqId?: string) =>
      this.tasks.has(id) || (reqId !== undefined && this.tasks.has(requestLane(id, reqId)));
    let removed = 0;
    for (const name of names) {
      if (this.lifetime.signal.aborted) break;
      if (!name.endsWith(".json")) continue;
      const path = join(dir, name);
      if (protectedRequestPaths.has(path)) continue;
      const info = await this.requestFiles.stat(path).catch(() => null);
      if (!info || info.mtimeMs >= cutoff) continue;
      const data = await this.requestFiles.read(path).catch(() => undefined);
      const agentId = typeof data?.agentId === "string" && data.agentId.length > 0 ? data.agentId : undefined;
      const requestId = typeof data?.requestId === "string" && data.requestId.length > 0 ? data.requestId : undefined;
      const pending = data?.done === false;
      // Closed and archived sessions can reopen and deliver late callbacks. Only
      // a positively missing agent makes a pending snapshot eligible for pruning.
      const agentInUse = (id: string) => this.openIds.has(id) || this.openWrites.has(id) || this.observers.has(id);
      if (data?.done !== true && (!pending || !agentId || !requestId ||
          this.requestPath(agentId, requestId) !== path || agentInUse(agentId))) continue;
      const confirmAndRemove = async (isLaneTail?: () => boolean): Promise<boolean> => {
        if (this.lifetime.signal.aborted || protectedRequestPaths.has(path)) return false;
        if (pending && (!agentId || await this.agentActivity(agentId) !== "missing" || agentInUse(agentId))) return false;
        const latestInfo = await this.requestFiles.stat(path).catch(() => null);
        if (!latestInfo || latestInfo.mtimeMs >= cutoff) return false;
        const latest = await this.requestFiles.read(path).catch(() => undefined);
        if (this.lifetime.signal.aborted) return false;
        if (pending) {
          if (!agentId || latest?.done !== false || latest.agentId !== agentId || latest.requestId !== requestId ||
              await this.agentActivity(agentId) !== "missing" || this.lifetime.signal.aborted || agentInUse(agentId)) return false;
        } else if (latest?.done !== true) return false;
        // A late callback can queue behind this task while the daemon or disk
        // lookup is pending. Leave its facts in place before releasing the lane.
        if (isLaneTail && !isLaneTail()) return false;
        // A resolution arriving during unlink captures this snapshot before
        // joining the same lane. Never restore it over a newer file.
        if (pending) this.removingRequests.set(path, latest);
        try {
          await this.requestFiles.remove(path);
          return true;
        } catch {
          return false;
        } finally {
          if (pending) this.removingRequests.delete(path);
        }
      };
      if (agentId && hasActiveLane(agentId, requestId)) continue;
      let deleted = false;
      if (agentId && requestId) {
        const lane = requestLane(agentId, requestId);
        const pruning = this.enqueue(agentId, async () => {
          deleted = await confirmAndRemove(() => this.tasks.get(lane) === pruning);
        }, lane, true);
        await pruning;
      } else {
        deleted = await confirmAndRemove();
      }
      if (deleted) removed++;
    }
    return removed;
  }
  /**
   * Prunes expired EventRuntime state files while conservatively preserving active,
   * unverified, or legacy agent-scoped files.
   */
  async pruneMaintenance(options: { now?: number; retentionMs?: number } = {}) {
    const empty = { requests: 0, reminders: 0, usage: 0, opens: 0 };
    if (this.lifetime.signal.aborted) return empty;
    const task = (async () => {
      const now = options.now ?? Date.now();
      const cutoff = now - (options.retentionMs ?? EVENT_RETENTION_MS);
      const inactiveCache = new Map<string, Promise<boolean>>();
      const isAgentInactive = (agentId: string): Promise<boolean> => {
        let check = inactiveCache.get(agentId);
        if (!check) {
          check = this.agentActivity(agentId).then(activity => activity === "inactive" || activity === "missing");
          inactiveCache.set(agentId, check);
        }
        return check;
      };

      // 1. Prune orphaned reminders first so active/kept reminders protect their corresponding requests/*.json files.
      const activeRequestPaths = new Set<string>();
      let reminders = 0;
      const remindersDir = join(this.directory, "reminders");
      const reminderNames = await readdir(remindersDir).catch((e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") return [] as string[];
        throw e;
      });
      for (const name of reminderNames) {
        if (this.lifetime.signal.aborted) break;
        if (!name.endsWith(".json")) continue;
        const path = join(remindersDir, name);
        const r = await readState<Reminder>(path).catch(() => undefined);
        const reqPath = r?.agent?.id && r.id ? this.requestPath(r.agent.id, r.id) : undefined;
        const info = await stat(path).catch(() => null);
        const agentId = typeof r?.agent?.id === "string" && r.agent.id.length > 0 ? r.agent.id : undefined;
        const keep =
          this.timers.has(path) ||
          !info ||
          info.mtimeMs >= cutoff ||
          !agentId ||
          this.observers.has(agentId) ||
          this.openIds.has(agentId) ||
          !(await isAgentInactive(agentId)) ||
          this.lifetime.signal.aborted ||
          this.timers.has(path) ||
          this.observers.has(agentId) ||
          this.openIds.has(agentId);
        if (keep) {
          if (reqPath) activeRequestPaths.add(reqPath);
          continue;
        }
        await rm(path, { force: true }).catch(() => {});
        reminders++;
      }

      if (this.lifetime.signal.aborted) return { requests: 0, reminders, usage: 0, opens: 0 };

      // 2. Prune usage/ and opens/ only when age > retentionMs, agentId is known, not actively watched/open, and confirmed inactive.
      const pruneAgentScopedDir = async (subdir: "usage" | "opens"): Promise<number> => {
        const dir = join(this.directory, subdir);
        const names = await readdir(dir).catch((e: NodeJS.ErrnoException) => {
          if (e.code === "ENOENT") return [] as string[];
          throw e;
        });
        let removed = 0;
        const activeInMemory = (agentId: string) =>
          this.observers.has(agentId) || this.openIds.has(agentId) || (subdir === "opens" && this.openWrites.has(agentId));
        for (const name of names) {
          if (this.lifetime.signal.aborted) break;
          if (!name.endsWith(".json")) continue;
          const path = join(dir, name);
          const info = await stat(path).catch(() => null);
          if (!info || info.mtimeMs >= cutoff) continue;
          const data = await readState<{ agentId?: unknown }>(path).catch(() => undefined);
          const agentId = typeof data?.agentId === "string" && data.agentId.length > 0 ? data.agentId : undefined;
          if (!agentId || activeInMemory(agentId)) continue;
          if (!(await isAgentInactive(agentId))) continue;
          if (this.lifetime.signal.aborted || activeInMemory(agentId)) continue;
          await rm(path, { force: true }).catch(() => {});
          removed++;
        }
        return removed;
      };

      const usage = await pruneAgentScopedDir("usage");
      const opens = this.lifetime.signal.aborted ? 0 : await pruneAgentScopedDir("opens");
      const requests = this.lifetime.signal.aborted
        ? 0
        : await this.pruneRequests(cutoff, activeRequestPaths);
      return { requests, reminders, usage, opens };
    })();
    this.maintenanceTasks.add(task);
    void task.finally(() => this.maintenanceTasks.delete(task)).catch(() => {});
    return task;
  }
  private async restore() {
    // Request retention runs independently during periodic maintenance.
    await this.forEachReminder(async (r, path) => {
      const lane = isRequestLaneEvent(r.event) ? requestLane(r.agent.id, r.id) : r.agent.id;
      await this.enqueue(r.agent.id, async signal => {
        // Keep the current timer until the persisted reminder is readable again.
        this.clearReminderTimer(path);
        await this.schedule(r, true, signal);
      }, lane);
    });
  }
  private async readPersistedReminder(path: string) {
    let value: unknown;
    try {
      value = await readState<unknown>(path);
    } catch (error) {
      if (error instanceof SyntaxError) throw error;
      console.warn("Unable to read persisted hook reminder", { file: basename(path) });
      return "unavailable" as const;
    }
    if (value === undefined) return;
    if (isReminder(value)) {
      const expected = this.reminderPath(value.agent.id, value.event, value.id, value.openId);
      if (expected === path) return value;
    }
    console.error("Skipped invalid persisted hook reminder", { file: basename(path) });
  }
  private async forEachReminder(visit: (r: Reminder, path: string) => Promise<void>) {
    const dir = join(this.directory, "reminders");
    let names: string[];
    try { names = await readdir(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; return; }
    for (const name of names.filter(n => n.endsWith(".json"))) {
      const path = join(dir, name);
      try {
        const reminder = await this.readPersistedReminder(path);
        if (reminder && reminder !== "unavailable") await visit(reminder, path);
      } catch {
        // A damaged record or an unlink failure must not block unrelated records or events.
        console.error("Unable to process persisted hook reminder", { file: name });
      }
    }
  }
  private reminderPath(agent: string, event: string, id: string, openId?: string) {
    const identity = openId === undefined ? [agent, event, id] : [agent, event, id, openId];
    return join(this.directory, "reminders", hash(JSON.stringify(identity)) + ".json");
  }
  private clearReminderTimer(key: string) {
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
  }
  private async forget(path: string) {
    this.clearReminderTimer(path);
    await rm(path, { force: true });
  }
  private cancelOpenRetry(key: string) {
    if (!this.waitingForOpen.delete(key)) return;
    this.clearReminderTimer(key);
  }
  private cancelOpenRetries(agentId: string) {
    for (const [key, { reminder }] of this.waitingForOpen) if (reminder.agent.id === agentId) this.cancelOpenRetry(key);
  }
  private retryOpen(key: string, pending: DeferredReminder) {
    const r = pending.reminder;
    const openAtArrival = this.openIds.get(r.agent.id);
    return this.enqueue(r.agent.id, async signal => {
      // Settings refresh, cancellation or an earlier retry may already have consumed it.
      if (this.waitingForOpen.get(key) === pending) await this.schedule(r, false, signal, openAtArrival);
    }, isRequestLaneEvent(r.event) ? requestLane(r.agent.id, r.id) : r.agent.id);
  }
  private async forgetCurrent(agentId: string, event: Reminder["event"], id: string) {
    this.cancelOpenRetry(JSON.stringify([agentId, event, id]));
    const generation = await this.currentOpenGeneration(agentId);
    if (generation === null) return;
    const openId = generation?.id;
    await this.forget(this.reminderPath(agentId, event, id, openId));
    if (openId) await this.forget(this.reminderPath(agentId, event, id)); // Pre-upgrade snapshot.
  }
  private async schedule(r: Reminder, existing: boolean, signal: AbortSignal, openAtArrival?: string, deferSettings = false) {
    // closed() aborts the lane; opened() changes the cached ID synchronously,
    // including while the initial marker read or an automatic retry is in flight.
    const stillCurrent = () => !signal.aborted && !this.lifetime.signal.aborted &&
      (existing || this.openIds.get(r.agent.id) === openAtArrival);
    if (r.agent.background || !stillCurrent()) return;
    const key = JSON.stringify([r.agent.id, r.event, r.id]);
    const waiting = existing ? undefined : this.waitingForOpen.get(key);
    if (waiting) r = waiting.reminder; // Duplicate callbacks must not restart the wait or replace the original facts.
    const generation = await this.currentOpenGeneration(r.agent.id);
    if (!stillCurrent()) return;
    const retry = () => {
      if (!stillCurrent()) return;
      const pending = waiting ?? {
        reminder: { ...r, agent: { id: r.agent.id, background: r.agent.background } },
        openId: generation === null ? null : generation?.id,
      };
      if (!existing) this.waitingForOpen.set(key, pending);
      const path = existing ? this.reminderPath(r.agent.id, r.event, r.id, r.openId) : key;
      if (this.timers.has(path)) return;
      const timer = setTimeout(() => {
        if (this.timers.get(path) !== timer) return;
        this.timers.delete(path);
        if (!existing) { void this.retryOpen(key, pending); return; }
        void this.enqueue(r.agent.id, async retrySignal => {
          const stored = await this.readPersistedReminder(path);
          if (stored === "unavailable") {
            if (!retrySignal.aborted) retry();
            return;
          }
          if (stored) await this.schedule(stored, true, retrySignal);
        }, isRequestLaneEvent(r.event) ? requestLane(r.agent.id, r.id) : r.agent.id);
      }, REMINDER_RETRY_MS);
      timer.unref(); this.timers.set(path, timer);
    };
    if (generation === null) {
      if (!existing && !deferSettings && !this.timers.has(key)) {
        // A failed settings read is not evidence that the rule was disabled.
        const config = await this.reminderSettings();
        if (!stillCurrent()) return;
        if (config && (!config.enabled || !config.hookRules.some(rule => rule.enabled && rule.event === r.event))) {
          this.cancelOpenRetry(key);
          return;
        }
      }
      retry();
      return;
    }
    if (waiting) {
      // A missing marker after a read failure is not a legacy open. Once an
      // ID (or genuine absence) has been seen, require it on every retry.
      if (waiting.openId === null ? !generation || (generation.updatedAt !== undefined && generation.updatedAt > r.start)
        : waiting.openId !== generation?.id) {
        this.cancelOpenRetry(key);
        return;
      }
      waiting.openId = generation?.id;
    }
    if (deferSettings) { retry(); return "deferred"; }
    try {
      if (await this.scheduleVerified(r, existing, generation, stillCurrent, !!waiting) === "deferred") {
        retry();
        return "deferred";
      }
    } catch (error) {
      if (!waiting) throw error;
      retry();
      return "deferred";
    }
    if (waiting && this.waitingForOpen.get(key) === waiting) this.cancelOpenRetry(key);
  }
  private async scheduleVerified(
    r: Reminder, existing: boolean, generation: { id: string; generationBoundReminders: boolean } | undefined,
    stillCurrent: () => boolean, deferred: boolean,
  ) {
    const currentOpenId = generation?.id;
    // Only pre-upgrade opens could have written an unbound reminder. Persist
    // that boundary across restarts: a queued close may never run its cleanup.
    const legacyRestore = existing && r.openId === undefined && !generation?.generationBoundReminders;
    const openId = existing ? r.openId : currentOpenId;
    const path = this.reminderPath(r.agent.id, r.event, r.id, openId);
    if (existing && openId !== currentOpenId && !legacyRestore) {
      await this.forget(path);
      return;
    }
    if (this.timers.has(path)) return;
    const stored = existing ? await this.readPersistedReminder(path) : await readState<Reminder>(path);
    if (stored === "unavailable") return "deferred";
    if (existing && !stored) return;
    const state: Reminder = stored ?? { ...r, openId, agent: { id: r.agent.id, background: r.agent.background } };
    const eligible = (config: RecoverySettings) => config.enabled ? config.hookRules.filter(rule => rule.enabled && rule.event === r.event && !state.fired?.includes(rule.id)) : [];
    const thresholds = (config: RecoverySettings) => eligible(config).flatMap(rule =>
      rule.tests?.flatMap(group => waitBoundaries(group, r.event)) ?? []);
    const config = await this.reminderSettings();
    if (!config) return "deferred";
    // An unavailable first permission read skipped the request snapshot. Join
    // later resolutions to the original facts, never rerun the permission action.
    if (deferred && r.event === "slowRequest" && config.enabled && config.hookRules.some(rule => rule.enabled && isRequestLaneEvent(rule.event))) {
      const request = this.requestPath(r.agent.id, r.id);
      if (await readState(request) === undefined && stillCurrent()) {
        await writeAtomic(request, { agentId: r.agent.id, requestId: r.id, done: false, facts: r.facts });
      }
    }
    const initial = thresholds(config);
    if (!initial.length) { if (existing) await this.forget(path); return; }
    if (!stillCurrent()) return;
    if (!existing) await writeAtomic(path, state);
    let reportedBudgetRule: string | undefined;
    const arm = (after: number, sameSample?: { elapsed: number; ticket?: ObservationTicket }) => {
      if (!stillCurrent()) return;
      const timer = setTimeout(() => {
        if (this.timers.get(path) !== timer) return;
        this.timers.delete(path);
        // Measure before queue and host I/O. A sibling due at this instant
        // keeps the same time sample but must recheck liveness and generation.
        const elapsed = sameSample?.elapsed ?? Date.now() - state.start;
        void this.enqueue(r.agent.id, async signal => {
          const reminder = await this.readPersistedReminder(path);
          if (!reminder || signal.aborted) return;
          if (reminder === "unavailable") {
            arm(REMINDER_RETRY_MS);
            return;
          }
          const observed = await this.currentOpenGeneration(r.agent.id);
          if (observed === null) {
            arm(REMINDER_RETRY_MS);
            return;
          }
          if (observed?.id !== currentOpenId) { await this.forget(path); return; }
          const observerSignal = this.observerSignal(signal);
          const current = await this.reminderSettings(observerSignal);
          if (!current) {
            if (!signal.aborted) arm(REMINDER_RETRY_MS);
            return;
          }
          if (!current.enabled) { await this.forget(path); return; }
          let snapshot: PaseoAgent;
          try {
            if (observerSignal.aborted) return;
            snapshot = await bounded(sessionFor(this.api!, r.agent.id).snapshot(), observerSignal, OBSERVER_IO_TIMEOUT_MS);
            if (observerSignal.aborted) return;
          }
          catch (error) {
            if (error instanceof Error && error.message === "会话不存在") {
              await this.forget(path);
              return;
            }
            if (!signal.aborted) arm(REMINDER_RETRY_MS);
            return;
          }
          const pending = r.event === "slowTurn" ? snapshot.activeTurn?.turnId === r.id : snapshot.pendingPermissions.some(p => p.id === r.id);
          if (!pending || snapshot.archivedAt || snapshot.status === "closed") { await this.forget(path); return; }
          const facts = { ...state.facts, "wait.minutes": elapsed / 60_000 };
          const agent = asHookAgent(snapshot);
          // Permission waits defer, rather than consume, elapsed wall-clock thresholds.
          if (r.event === "slowTurn" && snapshot.pendingPermissions.length) {
            const remaining = thresholds(current);
            if (!remaining.length) { await this.forget(path); return; }
            arm(Math.min(1000, Math.max(10, Math.min(...remaining)))); return;
          }
          const fields = { ...eventFields(agent), ...facts };
          const candidates = eligible(current).filter(rule => reminderTimeMatches(rule.tests, fields, r.event));
          const observation = this.controller.observation;
          let ticket: ObservationTicket | undefined;
          if (candidates.length && !agent.background) {
            // Keep simultaneous decisions on the original sample, even when
            // observation was off or restarted between sibling deliveries.
            ticket = sameSample ? sameSample.ticket : observation.reminder(agent, r.event, facts);
          }
          const budget = new RegexWorkBudget();
          let budgetRule: string | undefined;
          // Slow reminders are independently eligible escalation entries.
          // A budget-unknown rule must not prevent a different rule from proving
          // its match without any more regex work.
          const winnerIndex = candidates.findIndex(rule => {
            const result = evaluateHookRule(rule, r.event, agent.provider, agent.workspaceId, fields, current.actionLists, budget);
            if (result.budgetExhausted) budgetRule ??= rule.id;
            return result.matches;
          });
          const winner = candidates[winnerIndex];
          if (budgetRule && reportedBudgetRule !== budgetRule) console.warn(REGEX_BUDGET_REASON, { event: r.event });
          reportedBudgetRule = budgetRule;
          if (winner) {
            // Stable per-request/turn AND per-rule identity permits escalation and survives reloads.
            const latest = await this.currentOpenGeneration(r.agent.id);
            if (signal.aborted || !stillCurrent()) return;
            if (latest === null) {
              arm(REMINDER_RETRY_MS);
              return;
            }
            if (latest?.id !== currentOpenId) { await this.forget(path); return; }
            const delivery = await this.dispatch(r.event, agent, JSON.stringify([r.id, winner.id]), facts, signal,
              { ruleId: winner.id, origin: { ticket } });
            if (signal.aborted) return;
            if (delivery === "settings-unavailable") {
              console.warn("Unable to read settings for due reminder, will retry", { event: r.event, agentId: r.agent.id });
              arm(REMINDER_RETRY_MS);
              return;
            }
            state.fired = [...(state.fired ?? []), winner.id];
            await writeAtomic(path, state);
          } else if (budgetRule) {
            observation.recordFor(ticket, "budget-exhausted");
          } else if (!sameSample) {
            observation.recordFor(ticket, "no-match");
          }
          if (signal.aborted) return;
          // Recheck still-due siblings on a new, fully fenced sample; do not
          // run a second regex selection merely to decide whether to arm it.
          if (winner && winnerIndex + 1 < candidates.length) {
            arm(1, { elapsed, ticket });
            return;
          }
          const next = Math.min(...thresholds(current).filter(ms => ms > elapsed));
          if (budgetRule) {
            // If no sibling remains due, retain the unconfirmed reminder with
            // backoff instead of retrying the same expensive condition at 1ms.
            arm(Number.isFinite(next) ? Math.max(1000, state.start + next - Date.now()) : REMINDER_RETRY_MS);
            return;
          }
          if (Number.isFinite(next)) arm(state.start + next - Date.now());
          else await this.forget(path);
        }, isRequestLaneEvent(r.event) ? requestLane(r.agent.id, r.id) : r.agent.id);
      }, Math.min(2147483647, Math.max(1, Math.ceil(after))));
      timer.unref(); this.timers.set(path, timer);
    };
    arm(state.start + Math.min(...initial) - Date.now());
  }
  private dispatch(event: HookEvent, agent: PluginHookAgent, identity: string, facts: Facts, parentSignal?: AbortSignal,
    options: {
      ruleId?: string;
      permission?: PermissionExecution;
      compactReservation?: () => void;
      origin?: { ticket?: ObservationTicket };
    } = {}) {
    if (parentSignal?.aborted || this.lifetime.signal.aborted) return Promise.resolve();
    const { ruleId, permission, compactReservation, origin } = options;
    let noteOrdinal = 0;
    return this.runner.dispatch(event, agent, identity, facts, async (action, delivery, config, laneSignal, beforePermission, startSubmissionTimer) => {
      const signal = this.observerSignal(parentSignal ? observerAbort.any([parentSignal, laneSignal]) : laneSignal);
      if (signal.aborted) return { state: "skipped", reason: "已停止尚未提交的自动动作" };
      const sdk = this.api!.agents.ref(agent.id);
      if (isSessionUpdate(action)) return performSessionUpdate(action, {
        session: sessionFor(this.api!, agent.id), delivery, config, signal, event, agentId: agent.id,
        workspaceId: agent.workspaceId, append: async (id, text) => {
          const ordinal = noteOrdinal++;
          const rowId = event === "permission" || event === "resolved"
            ? "permission-" + hash(agent.id + "/" + identity) + (ordinal ? "-" + ordinal : "") : id;
          await sdk.timeline.append({ type: "plugin", id: rowId, kind: "hook-note", version: 1, data: { text } });
        },
      });
      if (action.type === "permission") {
        const skipped = (reason: string) => ({ state: "skipped" as const, reason });
        if (!permission || !permission.isCurrent(config)) return skipped("请求或规则已变更");
        if (permission.kind === "direct") {
          if (action.decision === "option") return skipped("请求或规则已变更");
          await beforePermission({ behavior: action.decision });
          const settings = await this.settings().catch(() => undefined);
          if (signal.aborted || !settings || !permission.isCurrent(settings)) return skipped("请求或规则已变更");
          const decision: DirectPermissionDecision = action.decision === "allow"
            ? { type: "allow" }
            : { type: "deny", ...(action.reason && { message: action.reason }) };
          permission.decide(decision);
          return { state: "confirmed" as const, reason: "已生成权限决定", permissionDecision: true as const };
        }
        if (action.decision !== "option") return skipped("请求或规则已变更");
        const currentRequest = async (lookupSignal: AbortSignal) => {
          const refreshed = await bounded(sdk.refresh(), lookupSignal).catch(() => undefined);
          const snapshot = requestSnapshot(refreshed)?.value as { agent?: PaseoAgent } | undefined;
          const target = snapshot?.agent;
          if (!target || target.id !== agent.id || target.provider !== agent.provider || target.background ||
              target.archivedAt || target.status === "closed" || (target.workspaceId ?? null) !== agent.workspaceId) return null;
          if (!Array.isArray(target.pendingPermissions)) return null;
          const captured = target.pendingPermissions
            .map(request => captureRequest(request, "snapshot"))
            .find(candidate => candidate?.requestId === identity);
          if (!captured) return;
          if (captured.request.kind !== "tool" || captured.requestVersion !== permission.requestVersion) return null;
          return { target, ...captured };
        };
        // A provider option needs the request to be published before the daemon
        // can accept a selectedActionId.
        const waitSignal = observerAbort.any([signal, observerAbort.timeout(PERMISSION_PENDING_TIMEOUT_MS)]);
        let first = await currentRequest(waitSignal);
        while (first === undefined && !waitSignal.aborted && !permission.isInvalidated()) {
          await delay(PERMISSION_PENDING_POLL_MS, waitSignal).catch(() => {});
          if (waitSignal.aborted || permission.isInvalidated()) break;
          first = await currentRequest(waitSignal);
        }
        if (!first) return skipped("未找到可应答的待处理权限请求");
        const choice = first.request.actions?.find(option => option.id === action.option);
        if (!choice) throw new Error("当前请求缺少指定选项");
        const attempt = { behavior: choice.behavior, selectedActionId: choice.id };
        const response: AgentPermissionResponse = {
          ...attempt,
          ...(choice.behavior === "deny" && action.optionDenyReason && { message: action.optionDenyReason }),
        };
        const fresh = await this.settings();
        if (signal.aborted || !permission.isCurrent(fresh, first.target)) return skipped("请求或规则已变更");
        await beforePermission(attempt);
        const settings = await this.settings().catch(() => undefined);
        const latest = await currentRequest(signal);
        if (!latest) return skipped("会话或权限请求已变更");
        if (signal.aborted || !settings || !permission.isCurrent(settings, latest.target)) return skipped("请求或规则已变更");
        const finish = startSubmissionTimer();
        try {
          await bounded(sdk.respondToPermission({ requestId: identity, response }), signal).catch(() => { throw new DeliveryUncertain("权限应答结果待确认"); });
        } finally { finish(); }
        return { state: "pending", reason: "权限应答已提交" };
      }
      if (isCompactAction(action) && event === "contextHigh") {
        const session = sessionFor(this.api!, agent.id);
        const winner = selectHookRule(config.hookRules, event, agent.provider, agent.workspaceId, { ...eventFields(agent), ...facts }, config.actionLists);
        await this.controller.compact(session, delivery, signal, async () => {
          const now = await bounded(session.snapshot(), this.observerSignal(signal), OBSERVER_IO_TIMEOUT_MS);
          const used = now.lastUsage?.contextWindowUsedTokens, max = now.lastUsage?.contextWindowMaxTokens;
          if (used === undefined || !max || now.workspaceId !== agent.workspaceId) return false;
          const next = await this.settings();
          const current = selectHookRule(next.hookRules, event, now.provider, now.workspaceId,
            { ...eventFields(now), "context.percent": 100 * used / max }, next.actionLists);
          return winner.status === "matched" && current.status === "matched" && next.enabled &&
            ruleVersion(winner.rule, config.actionLists) === ruleVersion(current.rule, next.actionLists);
        }, startSubmissionTimer, compactReservation);
        return "上下文已压缩";
      }
      throw new Error("此事件不支持该动作");
    }, ruleId, sessionFor(this.api!, agent.id), origin);
  }
  async permission(event: RequestEvent, hookSignal = this.lifetime.signal): Promise<PluginAgentPermissionDecision> {
    const safeEvent = requestSnapshot(event)?.value as RequestEvent | undefined;
    const observation = this.controller.observation;
    if (!safeEvent) {
      // Do not examine the rejected request or invoke its accessors; use
      // only an own, ordinary agent/id value to associate the skip.
      if (!event || typeof event !== "object" || types.isProxy(event)) return;
      const rawAgent = Object.getOwnPropertyDescriptor(event, "agent")?.value;
      const agentId = rawAgent && typeof rawAgent === "object" && !types.isProxy(rawAgent)
        ? Object.getOwnPropertyDescriptor(rawAgent, "id")?.value : undefined;
      if (typeof agentId === "string") {
        const ticket = observation.begin(agentId, "permission");
        observation.recordFor(ticket, "blocked", { reasonCode: "permission-projection-invalid" });
      }
      return;
    }
    const safeAgent = safeEvent.agent;
    const captured = captureRequest(safeEvent.request, "hook");
    const observedFacts = captured && !safeAgent?.background && observation.isActive(safeAgent?.id)
      ? requestFacts(captured.request) : undefined;
    const ticket = observation.permission(safeAgent, observedFacts);
    if (!captured) {
      observation.recordFor(ticket, "blocked", { reasonCode: "permission-request-invalid" });
      return;
    }
    const { request, requestId } = captured;
    const { agent } = safeEvent;
    const start = Date.now(), openAtArrival = this.openIds.get(agent.id);
    const lane = requestLane(agent.id, requestId);
    let decision: DirectPermissionDecision | undefined;
    await this.enqueue(agent.id, async signal => {
      if (agent.background || hookSignal.aborted) return;
      const config = await this.reminderSettings();
      if (config && (!config.enabled || !config.hookRules.some(r => r.enabled && isRequestLaneEvent(r.event)))) {
        observation.recordFor(ticket, config.enabled ? "no-match" : "disabled");
        return;
      }
      const path = this.requestPath(agent.id, requestId);
      if ((await readState<{ done?: boolean }>(path))?.done) {
        observation.recordFor(ticket, "deduplicated");
        return;
      }
      const facts = observedFacts ?? requestFacts(request);
      if (config) await writeAtomic(path, { agentId: agent.id, requestId, done: false, facts });
      const scheduled = await this.schedule({ agent, event: "slowRequest", id: requestId, start, facts }, false, signal, openAtArrival, !config);
      if (!config || scheduled === "deferred") {
        observation.recordFor(ticket, "deferred", { reasonCode: config ? "permission-schedule-deferred" : "settings-unavailable" });
        return;
      }
      const gateSignal = observerAbort.any([signal, hookSignal]);
      if (gateSignal.aborted) return;
      if (!config.hookRules.some(rule => rule.event === "permission")) {
        observation.recordFor(ticket, "no-match");
        return;
      }
      const selection = selectHookRule(config.hookRules, "permission", agent.provider, agent.workspaceId,
        { ...eventFields(agent), ...facts }, config.actionLists);
      const origin = { ticket };
      if (selection.status !== "matched") {
        await this.dispatch("permission", agent, requestId, facts, gateSignal, { origin });
        return;
      }
      const action = hookActions(selection.rule, config.actionLists).find(step => step.type === "permission");
      if (!action) {
        void this.enqueue(agent.id, async feedbackSignal => {
          await this.dispatch("permission", agent, requestId, facts, feedbackSignal, { origin });
        }, lane).catch(() => {});
        return;
      }
      const revision = ruleVersion(selection.rule, config.actionLists);
      let invalidated = false;
      const isCurrent = (settings: RecoverySettings | null, currentAgent?: PaseoAgent) => {
        const target = currentAgent ?? agent;
        if (!settings || permissionRuleVersion(settings, target, { ...facts, "agent.parentAgentId": agent.parentAgentId }) !== revision) {
          invalidated = true;
        }
        return !invalidated;
      };
      this.permissionGuards.set(lane, isCurrent);
      if (action.decision === "option") {
        // The daemon publishes the pending request only after this hook returns.
        void this.enqueue(agent.id, async optionSignal => {
          await this.dispatch("permission", agent, requestId, facts, optionSignal, {
            permission: { kind: "option", requestVersion: captured.requestVersion, isCurrent, isInvalidated: () => invalidated }, origin,
          });
        }, lane).finally(() => this.permissionGuards.delete(lane)).catch(() => {});
        return;
      }
      try {
        await this.dispatch("permission", agent, requestId, facts, gateSignal, {
          permission: { kind: "direct", isCurrent, decide: result => { decision = result; } }, origin,
        });
        if (decision && !invalidated && !gateSignal.aborted) {
          // Native decisions have no after hook. Keep the join facts, but let
          // existing maintenance expire them if the request never becomes pending.
          await writeAtomic(path, { agentId: agent.id, requestId, done: true, facts });
        }
        if (invalidated || gateSignal.aborted) decision = undefined;
      } finally {
        this.permissionGuards.delete(lane);
      }
    }, lane);
    return hookSignal.aborted ? undefined : decision;
  }
  private requestPath(agent: string, id: string) { return join(this.directory, "requests", hash(JSON.stringify([agent,id])) + ".json"); }
  async resolved(event: PluginHookEvents["agent.permission.after"]) {
    const { agent, requestId, resolution } = event;
    const lane = requestLane(agent.id, requestId);
    this.permissionGuards.get(lane)?.(null);
    const path = this.requestPath(agent.id, requestId);
    const removing = this.removingRequests.get(path);
    return this.enqueue(agent.id, async signal => {
      const stored = await readState<{ facts?: Facts }>(path);
      let old = stored === undefined ? removing : stored;
      const session = this.api ? sessionFor(this.api, agent.id) : undefined;
      const settle = async () => {
        await this.forgetCurrent(agent.id, "slowRequest", requestId);
        await this.runner.resolved(agent.id, requestId, { behavior: resolution.behavior, selectedActionId: resolution.selectedActionId }, session);
      };
      // Former versions could persist an empty joined snapshot. Its existence
      // is not evidence that request-based rule selection is safe to repeat.
      if (old !== undefined && (!old || typeof old !== "object" || Array.isArray(old) ||
          !old.facts || typeof old.facts !== "object" || Array.isArray(old.facts) ||
          old.facts["request.id"] !== requestId ||
          readField("permission", "request.kind", old.facts).status !== "value")) return settle();
      if (!old) {
        const config = await this.reminderSettings();
        if (agent.background || !config?.enabled || !config.hookRules.some(r => r.enabled && isRequestLaneEvent(r.event))) return settle();
        if (await this.agentActivity(agent.id) !== "active") return settle();
        old = this.waitingForOpen.get(JSON.stringify([agent.id, "slowRequest", requestId]))?.reminder;
      }
      await writeAtomic(path, { agentId: agent.id, requestId, done: true, facts: old?.facts });
      await settle();
      const resolutionKeys = eventSpecificKeys("resolved").filter(k => !requestFieldKeys.includes(k));
      await this.dispatch("resolved", agent, requestId, { ...old?.facts, "request.id": requestId,
        ...projectFields({ resolution }, resolutionKeys) }, signal);
    }, lane, true);
  }
  async created(agent: PluginHookAgent) {
    await this.enqueue(agent.id, async signal => {
      await this.dispatch("created", agent, agent.id, {}, signal);
    });
  }

  async started({ agent, turnId }: PluginHookEvents["agent.turn.before"]) {
    const start = Date.now(), openAtArrival = this.openIds.get(agent.id);
    return this.enqueue(agent.id, async signal => {
      await this.watch(agent, signal);
      const facts = { "turn.id": turnId };
      if (!turnId) return;
      await this.schedule({ agent, event: "slowTurn", id: turnId, start, facts }, false, signal, openAtArrival);
      await this.dispatch("started", agent, turnId, facts, signal);
    });
  }
  async ended({ agent, turnId, outcome }: PluginHookEvents["agent.turn.after"]) {
    return this.enqueue(agent.id, async signal => {
      if (turnId) await this.forgetCurrent(agent.id, "slowTurn", turnId);
      await this.watch(agent, signal);
      if (!signal.aborted) this.observers.get(agent.id)?.refresh();
      if (turnId && outcome.kind === "canceled") await this.dispatch("canceled", agent, turnId, projectFields({ turnId, outcome }, eventSpecificKeys("canceled")), signal);
    });
  }
  async recoveryStatus(status: RecoveryStatus & Partial<Pick<Journal, "steps" | "compactSentAt" | "resumeSentAt" | "rule">>, session: Session) {
    if (!this.api || (status.phase !== "tripped" && status.phase !== "uncertain")) return;
    if (status.phase === "uncertain") {
      const submitted = status.steps ? status.steps.some(step => !!step.submission) : status.compactSentAt || status.resumeSentAt;
      if (!submitted) return;
    }
    const event = status.phase;
    await this.runner.runForAgent(session.id, async signal => {
      const observerSignal = this.observerSignal(signal);
      if (observerSignal.aborted) return;
      const snapshot = await bounded(session.snapshot(), observerSignal, OBSERVER_IO_TIMEOUT_MS);
      if (observerSignal.aborted) return;
      await this.dispatch(event, asHookAgent(snapshot), status.incidentId, {
        "incident.id": status.incidentId, "rule.id": status.rule?.id, "recovery.reason": status.reason }, signal);
    });
  }
  async closed(agent: PluginHookAgent, archivedAt?: string) {
    this.cancelOpenRetries(agent.id);
    this.runner.cancelAgent(agent.id);
    this.controller.stopAgent(agent.id);
    this.observers.get(agent.id)?.close(); this.observers.delete(agent.id);
    const openId = this.openIds.get(agent.id);
    this.openIds.delete(agent.id);
    // Claim this generation at callback arrival, before reminder I/O, so a later
    // reopen queues its write after this cleanup instead of being consumed by it.
    const closingGeneration = this.queueOpenState(agent.id, async () => {
      const path = this.openPath(agent.id);
      const closingId = openId ?? (await this.readOpenGeneration(agent.id))?.id;
      await rm(path, { force: true }).catch(() => console.error("Unable to remove session open id", { agentId: agent.id }));
      return closingId;
    });
    return this.enqueue(agent.id, async signal => {
      const closeId = await closingGeneration;
      await this.forEachReminder(async (r, path) => {
        // Legacy paths are disjoint from generation-bound files, even after a reopen.
        if (r.agent.id === agent.id && (r.openId === undefined || r.openId === closeId)) await this.forget(path);
      }).catch(() => console.error("Unable to scan reminders during close", { agentId: agent.id }));
      await this.dispatch(archivedAt ? "archived" : "closed", agent, archivedAt ?? closeId ?? "initial", { "archive.time": archivedAt }, signal);
    }, agent.id, true);
  }
  async stop() {
    this.lifetime.abort();
    clearTimeout(this.settingsRetry);
    this.settingsRetry = undefined;
    this.waitingForOpen.clear();
    for (const timer of this.timers.values()) clearTimeout(timer);
    for (const o of this.observers.values()) o.close();
    this.observers.clear(); this.timers.clear();
    await this.changes;
    await Promise.allSettled([...this.tasks.values(), ...this.openWrites.values(), ...this.maintenanceTasks.values()]);
  }
  async watch(agent: PluginHookAgent, signal: AbortSignal = this.lifetime.signal) {
    try { await this.subscribe(agent, signal); }
    catch {
      if (!signal.aborted && !this.lifetime.signal.aborted) console.error("Unable to subscribe to hook events", { agentId: agent.id });
    }
  }
  private async subscribe(agent: PluginHookAgent, signal: AbortSignal) {
    if (this.observers.has(agent.id) || agent.background || this.lifetime.signal.aborted) return;
    const subscriptionSignal = this.observerSignal(signal);
    if (subscriptionSignal.aborted) return;
    const config = await bounded(this.settings(), subscriptionSignal, OBSERVER_IO_TIMEOUT_MS);
    if (!config.enabled || !config.hookRules.some(r => r.enabled && isObserverEvent(r.event) && ruleInScope(r, agent.provider, agent.workspaceId))) return;
    if (signal.aborted || this.observers.has(agent.id) || this.lifetime.signal.aborted) return;
    const sdk = this.api!.agents.ref(agent.id);
    const session = sessionFor(this.api!, agent.id);
    const seen = new Set<string>();
    const counts = new Map<string, number>();
    let cursor: { epoch: string; seq: number } | undefined;
    let active = true;
    const crossingPath = join(this.directory, "usage", hash(agent.id) + ".json");
    let crossing = await readState<{ agentId?: string; rule: string; id: string }>(crossingPath);
    if (signal.aborted || this.observers.has(agent.id) || this.lifetime.signal.aborted) return;
    const item = async (tool: Entry["item"], turn: string | undefined, signal: AbortSignal) => {
      if (!active || signal.aborted || !turn || tool.type !== "tool_call" || tool.status === "running") return;
      const key = JSON.stringify([turn, tool.callId]);
      if (seen.has(key)) return;
      seen.add(key);
      const counter = JSON.stringify([turn, tool.name]);
      if (tool.status !== "failed") { counts.delete(counter); return; }
      const failures = (counts.get(counter) ?? 0) + 1; counts.set(counter, failures);
      await this.dispatch("toolFailed", agent, key, { "turn.id": turn, "tool.name": tool.name, "tool.failures": failures, ...failedToolDetails(tool) }, signal);
    };
    const pending = new AbortController();
    const observerSignal = (signal: AbortSignal) => observerAbort.any([this.observerSignal(signal), pending.signal]);
    let clearCapacityWait: (() => void) | undefined;
    const waitForCapacity = () => {
      if (clearCapacityWait || !active || pending.signal.aborted) return;
      // Register logical work without keeping the serial event lane occupied.
      // This also lets the normal agent cancel operation cancel an idle waiter.
      void this.runner.runForAgent(agent.id, async workSignal => {
        const signal = observerSignal(workSignal);
        if (signal.aborted) return;
        const released = await new Promise<boolean>(resolve => {
          const finish = (retry: boolean) => {
            clearCapacityWait = undefined;
            unsubscribe();
            signal.removeEventListener("abort", canceled);
            resolve(retry);
          };
          const canceled = () => finish(false);
          const unsubscribe = this.controller.onCompactCapacityReleased(() => finish(true));
          clearCapacityWait = canceled;
          signal.addEventListener("abort", canceled, { once: true });
        });
        if (!released || signal.aborted || !active) return;
        await this.enqueue(agent.id, async laneSignal => {
          const retrySignal = observerAbort.any([signal, laneSignal]);
          if (!active || retrySignal.aborted) return;
          const snapshot = await bounded(session.snapshot(), retrySignal, OBSERVER_IO_TIMEOUT_MS);
          if (active && !retrySignal.aborted) await sample(snapshot, retrySignal);
        });
      }).catch(() => {
        if (active && !pending.signal.aborted) console.error("Unable to retry threshold compact", { agentId: agent.id });
      });
    };
    let reportedContextBudgetRule: string | undefined;
    const sample = async (snapshot: PaseoAgent, signal: AbortSignal) => {
      if (!active || signal.aborted || snapshot.id !== agent.id || snapshot.background || snapshot.archivedAt || snapshot.status === "closed") return;
      const used = snapshot.lastUsage?.contextWindowUsedTokens, max = snapshot.lastUsage?.contextWindowMaxTokens;
      if (used === undefined || !max || max <= 0) return;
      const facts = { ...eventFields(snapshot), "context.percent": 100 * used / max };
      const config = await bounded(this.settings(), signal, OBSERVER_IO_TIMEOUT_MS);
      if (!active || signal.aborted) return;
      const selection = config.enabled ? selectHookRule(config.hookRules, "contextHigh", snapshot.provider, snapshot.workspaceId, facts, config.actionLists) : undefined;
      if (selection?.status === "budget-exhausted") {
        if (reportedContextBudgetRule !== selection.ruleId) console.warn(REGEX_BUDGET_REASON, { event: "contextHigh" });
        reportedContextBudgetRule = selection.ruleId;
        return;
      }
      reportedContextBudgetRule = undefined;
      const rule = selection?.status === "matched" ? selection.rule : undefined;
      if (!rule) {
        clearCapacityWait?.();
        if (crossing) { await rm(crossingPath, { force: true }); crossing = undefined; }
        return;
      }
      if (crossing?.rule === rule.id) return;
      let reservation: (() => void) | undefined;
      if (isCompactAction(hookActions(rule, config.actionLists)[0])) {
        try { assertIdle(snapshot); } catch { return; }
        if (this.controller.busy(agent.id) || await this.controller.store.workflowBlock(agent.id, "compact")) return;
        if (!active || signal.aborted) return;
        reservation = this.controller.reserveThresholdCompact(config.maxConcurrentCompactions);
        if (!reservation) { waitForCapacity(); return; }
      }
      clearCapacityWait?.();
      try {
        if (!active || signal.aborted) return;
        const next = { agentId: agent.id, rule: rule.id, id: randomUUID() };
        await writeAtomic(crossingPath, next);
        crossing = next;
        await this.dispatch("contextHigh", asHookAgent(snapshot), next.id, facts, signal, { compactReservation: reservation });
      } finally { reservation?.(); }
    };
    const onUpdate = sdk.subscribe(update => {
      if (active && update.kind === "upsert") {
        agent = asHookAgent(update.agent);
        void this.enqueue(agent.id, signal => sample(update.agent, observerSignal(signal)));
      }
    });
    const onTimeline: Parameters<typeof session.observe>[0] = event => {
      if (!active) return;
      void this.enqueue(agent.id, async laneSignal => {
        const signal = observerSignal(laneSignal);
        if (!active || signal.aborted) return;
        const e = event.event;
        if (e.type === "timeline" && "seq" in event && typeof event.seq === "number") {
          if (cursor && cursor.epoch === event.epoch && cursor.seq >= event.seq) return;
          await item(e.item, e.turnId, signal);
          if (active && !signal.aborted && event.epoch) cursor = { epoch: event.epoch, seq: event.seq };
        } else if (e.type === "subscription_restored" && cursor) {
          const deadline = performance.now() + OBSERVER_IO_TIMEOUT_MS;
          const replaySignal = observerAbort.any([signal, observerAbort.timeout(OBSERVER_IO_TIMEOUT_MS)]);
          for (let pages = 0; pages < OBSERVER_REPLAY_MAX_PAGES && active && !signal.aborted; pages++) {
            const remaining = Math.ceil(deadline - performance.now());
            if (remaining <= 0) return;
            const from: { epoch: string; seq: number } = cursor;
            const page = await bounded(session.after(from.epoch, from.seq), replaySignal, remaining).catch(() => undefined);
            if (!page || !active || replaySignal.aborted || performance.now() >= deadline) return;
            const end = page.endCursor;
            if (!isCompletePage(page, { allowNewer: true }) || page.epoch !== from.epoch ||
                (end && (end.epoch !== from.epoch || end.seq <= from.seq)) || (page.hasNewer && !end)) {
              counts.clear(); seen.clear(); cursor = undefined;
              return;
            }
            for (const entry of page.entries) {
              if (!active || replaySignal.aborted || performance.now() >= deadline) return;
              await item(entry.item, entry.turnId ?? undefined, replaySignal);
            }
            if (end) cursor = end;
            if (!page.hasNewer) return;
          }
        } else if (e.type === "replacement") { counts.clear(); seen.clear(); cursor = undefined; }
        else if (e.type === "turn_started") { counts.clear(); seen.clear(); }
      });
    };
    let timeline: ReturnType<typeof session.observe>;
    try { timeline = session.observe(onTimeline); }
    catch (error) { active = false; pending.abort(); onUpdate(); throw error; }

    // Registration is serialized, but waiting for the host must never occupy
    // the turn lane. A late ready/rejection belongs only to this subscription.
    let ready = false;
    const observer: Observer = {
      close: () => {
        if (!active) return;
        active = false;
        pending.abort();
        if (this.observers.get(agent.id) === observer) this.observers.delete(agent.id);
        try { onUpdate(); } catch { console.error("Unable to unsubscribe from agent updates", { agentId: agent.id }); }
        try { timeline.close(); } catch { console.error("Unable to unsubscribe from timeline", { agentId: agent.id }); }
      },
      refresh: () => {
        if (active && ready) void this.enqueue(agent.id, async laneSignal => {
          const signal = observerSignal(laneSignal);
          if (!active || signal.aborted) return;
          const snapshot = await bounded(session.snapshot(), signal, OBSERVER_IO_TIMEOUT_MS);
          if (active && !signal.aborted) await sample(snapshot, signal);
        });
      },
    };
    this.observers.set(agent.id, observer);
    void bounded(timeline.ready, pending.signal).then(() => {
      if (!active || signal.aborted || this.lifetime.signal.aborted) return observer.close();
      ready = true;
      observer.refresh();
    }).catch(() => {
      if (!active) return;
      observer.close();
      console.error("Timeline subscription failed", { agentId: agent.id });
    });
  }
}
