import { isCompactAction, isSessionUpdate, ruleInScope } from "../shared/rules";
import { performSessionUpdate } from "./feedback";
import { randomUUID } from "node:crypto";
import { readFile, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { types } from "node:util";
import type { PaseoApi, PaseoAgent, AgentPermissionRequest, AgentPermissionResponse } from "./sdk-types";
import type { PluginHookAgent, PluginHookEvents } from "@getpaseo/plugin/server";
import type { RecoverySettings, RecoveryStatus } from "../shared/contracts";
import { eventFields, hookActions, hookMatches } from "../shared/hook-actions";
import { eventSpecificKeys, isObserverEvent, isRequestLaneEvent, projectFields, readField, requestFieldKeys, type HookEvent, type Facts } from "../shared/event-catalog";
import { failedToolDetails, PERMISSION_FIELDS_VERSION } from "../shared/event-projection";
import type { Controller } from "./controller";
import { requestLane, type HookRunner } from "./hook-runner";
import { isCompletePage } from "./prompt-tracker";
import { DeliveryUncertain } from "./types";
import { sessionFor } from "./paseo-session";
import { assertIdle, bounded, ruleVersion } from "./recovery";
import { hash, writeAtomic, type Journal } from "./store";
import type { Entry, Session } from "./types";

type RequestEvent = PluginHookEvents["agent.permission.before"];
type ReminderAgent = { id: string; background?: boolean };
type Reminder = { agent: ReminderAgent; event: "slowRequest" | "slowTurn"; id: string; start: number; facts: Facts; fired?: string[] };
type Observer = { close(): void; refresh(): void };
function requestFacts(request: AgentPermissionRequest): Facts {
  return { ...projectFields({ request }, requestFieldKeys), "$requestFieldsVersion": PERMISSION_FIELDS_VERSION };
}
// Capture detached data and compare the entire request without executing user code.
// Proxy checks must precede every reflection operation, including on nested values.
type RequestSnapshot = { value: unknown; version: string };
function requestSnapshot(value: unknown): RequestSnapshot | undefined {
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
        entries.push(`${JSON.stringify(key)}:${encoded.version}`);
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
function captureRequest(value: unknown) {
  const snapshot = requestSnapshot(value);
  const request = snapshot?.value;
  if (!request || typeof request !== "object" || Array.isArray(request)) return;
  const id = Object.getOwnPropertyDescriptor(request, "id")?.value;
  if (typeof id !== "string" || !id.length) return;
  return { request: request as AgentPermissionRequest, requestId: id, requestVersion: snapshot!.version };
}
function permissionRuleVersion(settings: RecoverySettings, agent: PluginHookAgent | PaseoAgent, facts: Facts) {
  if (!settings.enabled) return;
  const winner = settings.hookRules.find(rule => hookMatches(rule, "permission", agent.provider, agent.workspaceId,
    { ...eventFields(agent), ...facts }, settings.actionLists));
  return winner && ruleVersion(winner, settings.actionLists);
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
    (reminder.fired === undefined || Array.isArray(reminder.fired) && reminder.fired.every(id => typeof id === "string"));
}
const EVENT_RETENTION_MS = 30 * 86400000;
type AgentActivity = "active" | "inactive" | "unknown";

export class EventRuntime {
  private permissionGuards = new Map<string, (settings: RecoverySettings | null) => void>();
  private observers = new Map<string, Observer>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private tasks = new Map<string, Promise<void>>();
  private maintenanceTasks = new Set<Promise<unknown>>();
  private lifetime = new AbortController();
  private api?: PaseoApi;
  private openIds = new Map<string, string>();
  private openWrites = new Map<string, Promise<void>>();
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
  settingsChanged(settings?: RecoverySettings | null) {
    if (settings !== undefined) for (const check of this.permissionGuards.values()) check(settings);
    if (settings === null || !this.api || this.lifetime.signal.aborted) return;
    this.changes = this.changes.then(async () => {
      if (this.lifetime.signal.aborted) return;
      const config = await this.settings();
      for (const timer of this.timers.values()) clearTimeout(timer);
      this.timers.clear();
      await this.restore();
      const rules = config.enabled ? config.hookRules.filter(r => r.enabled && isObserverEvent(r.event)) : [];
      if (!rules.length) {
        for (const observer of this.observers.values()) observer.close();
        this.observers.clear();
        return;
      }
      let cursor: string | undefined;
      do {
        const active = await this.api!.agents.list({ scope: "active", filter: { statuses: ["running", "idle"] }, page: { cursor, limit: 100 } });
        for (const entry of active.entries) await this.enqueue(entry.agent.id, signal => this.watch(asHookAgent(entry.agent), signal));
        const nextCursor = active.pageInfo.nextCursor ?? undefined;
        if (!nextCursor || nextCursor === cursor) break;
        cursor = nextCursor;
      } while (!this.lifetime.signal.aborted);
    }).catch(() => { if (!this.lifetime.signal.aborted) console.error("Unable to refresh event observers"); });
  }
  private openPath(agentId: string) { return join(this.directory, "opens", hash(agentId) + ".json"); }
  opened(agentId: string) {
    if (this.lifetime.signal.aborted) return Promise.resolve();
    const id = randomUUID();
    this.openIds.set(agentId, id);
    const prev = this.openWrites.get(agentId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(() => writeAtomic(this.openPath(agentId), { id, agentId, updatedAt: Date.now() }))
      .catch(() => { if (!this.lifetime.signal.aborted) console.error("Unable to persist session open id", { agentId }); });
    this.openWrites.set(agentId, next);
    void next.finally(() => { if (this.openWrites.get(agentId) === next) this.openWrites.delete(agentId); });
    return next;
  }
  private async reminderRequestPaths() {
    const protectedPaths = new Set<string>();
    const dir = join(this.directory, "reminders");
    let names: string[];
    try { names = await readdir(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; return protectedPaths; }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const r = await readState<Reminder>(join(dir, name)).catch(() => undefined);
      if (r?.agent?.id && r.id) protectedPaths.add(this.requestPath(r.agent.id, r.id));
    }
    return protectedPaths;
  }
  private async agentActivity(agentId: string): Promise<AgentActivity> {
    if (!this.api || this.lifetime.signal.aborted) return "unknown";
    try {
      const snapshot = await bounded(sessionFor(this.api, agentId).snapshot(), this.lifetime.signal);
      return snapshot.archivedAt || snapshot.status === "closed" ? "inactive" : "active";
    } catch (error) {
      return error instanceof Error && error.message === "会话不存在" ? "inactive" : "unknown";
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
      // Closing or archiving does not bound how late a permission.after callback
      // can arrive, including after the agent reopens. Keep its joined facts until
      // resolution; only settled request snapshots have a retention deadline.
      if (data?.done !== true) continue;
      const agentId = typeof data.agentId === "string" && data.agentId.length > 0 ? data.agentId : undefined;
      const requestId = typeof data?.requestId === "string" && data.requestId.length > 0 ? data.requestId : undefined;
      const confirmAndRemove = async (): Promise<boolean> => {
        if (this.lifetime.signal.aborted || protectedRequestPaths.has(path)) return false;
        const latestInfo = await this.requestFiles.stat(path).catch(() => null);
        if (!latestInfo || latestInfo.mtimeMs >= cutoff) return false;
        const latest = await this.requestFiles.read(path).catch(() => undefined);
        if (latest?.done !== true || this.lifetime.signal.aborted) return false;
        try {
          await this.requestFiles.remove(path);
          return true;
        } catch {
          return false;
        }
      };
      if (agentId && hasActiveLane(agentId, requestId)) continue;
      let deleted = false;
      if (agentId && requestId) {
        await this.enqueue(agentId, async () => {
          deleted = await confirmAndRemove();
        }, requestLane(agentId, requestId), true);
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
          check = this.agentActivity(agentId).then(activity => activity === "inactive");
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
    await this.pruneRequests(Date.now() - EVENT_RETENTION_MS, await this.reminderRequestPaths());
    const dir = join(this.directory, "reminders");
    let names: string[];
    try { names = await readdir(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; return; }
    for (const name of names.filter(n => n.endsWith(".json"))) {
      const path = join(dir, name);
      try {
        const value = await readState<unknown>(path);
        if (value === undefined) continue;
        if (!isReminder(value)) {
          console.error("Skipped invalid persisted hook reminder", { file: name });
          continue;
        }
        const r = value;
        await this.enqueue(r.agent.id, signal => this.schedule(r, true, signal),
          isRequestLaneEvent(r.event) ? requestLane(r.agent.id, r.id) : r.agent.id);
      } catch {
        // One damaged reminder must not prevent restoration of other reminders or active observers.
        console.error("Unable to restore persisted hook reminder", { file: name });
      }
    }
  }
  private reminderPath(agent: string, event: string, id: string) {
    return join(this.directory, "reminders", hash(JSON.stringify([agent, event, id])) + ".json");
  }
  private async forget(path: string) {
    clearTimeout(this.timers.get(path)); this.timers.delete(path);
    await rm(path, { force: true });
  }
  private async schedule(r: Reminder, existing: boolean, signal: AbortSignal) {
    const path = this.reminderPath(r.agent.id, r.event, r.id);
    if (r.agent.background || signal.aborted || this.lifetime.signal.aborted || this.timers.has(path)) return;
    const stored = await readState<Reminder>(path);
    if (existing && !stored) return;
    const state: Reminder = stored ?? { ...r, agent: { id: r.agent.id, background: r.agent.background } };
    const eligible = (config: RecoverySettings) => config.enabled ? config.hookRules.filter(rule => rule.enabled && rule.event === r.event && !state.fired?.includes(rule.id)) : [];
    const thresholds = (config: RecoverySettings) => eligible(config).flatMap(rule => rule.tests?.flatMap(group => group.filter(t => t.field === "wait.minutes" && t.op === "gte").map(t => Number(t.value))) ?? []);
    const config = await this.settings();
    if (!thresholds(config).length) { if (existing) await this.forget(path); return; }
    if (signal.aborted) return;
    if (!existing) await writeAtomic(path, state);
    const arm = (after: number) => {
      if (signal.aborted || this.lifetime.signal.aborted) return;
      const timer = setTimeout(() => {
        this.timers.delete(path);
        void this.enqueue(r.agent.id, async signal => {
          if (!await readState(path)) return;
          const current = await this.settings();
          if (!current.enabled) { await this.forget(path); return; }
          let snapshot: PaseoAgent;
          try { snapshot = await sessionFor(this.api!, r.agent.id).snapshot(); }
          catch (error) {
            if (error instanceof Error && error.message === "会话不存在") {
              await this.forget(path);
              return;
            }
            if (!signal.aborted) arm(30000);
            return;
          }
          const pending = r.event === "slowTurn" ? snapshot.activeTurn?.turnId === r.id : snapshot.pendingPermissions.some(p => p.id === r.id);
          if (!pending || snapshot.archivedAt || snapshot.status === "closed") { await this.forget(path); return; }
          const minutes = (Date.now() - state.start) / 60000;
          const facts = { ...r.facts, "wait.minutes": minutes };
          const agent = asHookAgent(snapshot);
          const remaining = thresholds(current);
          // Permission waits defer, rather than consume, elapsed wall-clock thresholds.
          if (r.event === "slowTurn" && snapshot.pendingPermissions.length && remaining.length) {
            arm(Math.min(1000, Math.max(10, Math.min(...remaining) * 60000))); return;
          }
          const winner = eligible(current).find(rule => hookMatches(rule, r.event, agent.provider, agent.workspaceId,
            { ...eventFields(agent), ...facts }, current.actionLists));
          if (winner) {
            // Stable per-request/turn AND per-rule identity permits escalation and survives reloads.
            await this.dispatch(r.event, agent, JSON.stringify([r.id, winner.id]), facts, signal, winner.id);
            if (signal.aborted) return;
            state.fired = [...(state.fired ?? []), winner.id];
            await writeAtomic(path, state);
          }
          const next = thresholds(current).filter(t => t > minutes).sort((a,b) => a-b)[0];
          const due = eligible(current).some(rule => hookMatches(rule, r.event, agent.provider, agent.workspaceId,
            { ...eventFields(agent), ...facts }, current.actionLists));
          if (signal.aborted) return;
          if (due) arm(1);
          else if (next !== undefined) arm((next - minutes) * 60000);
          else await this.forget(path);
        }, isRequestLaneEvent(r.event) ? requestLane(r.agent.id, r.id) : r.agent.id);
      }, Math.min(2147483647, Math.max(1, Math.ceil(after))));
      timer.unref(); this.timers.set(path, timer);
    };
    arm(state.start + Math.min(...thresholds(config)) * 60000 - Date.now());
  }
  private dispatch(event: HookEvent, agent: PluginHookAgent, identity: string, facts: Facts, signal?: AbortSignal, ruleId?: string, initialRequestVersion?: string) {
    if (signal?.aborted) return Promise.resolve();
    let noteOrdinal = 0;
    return this.runner.dispatch(event, agent, identity, facts, async (action, delivery, config, signal, beforePermission, startSubmissionTimer) => {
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
        const ruleVersion = permissionRuleVersion(config, agent, facts);
        const skipped = (reason: string) => ({ state: "skipped" as const, reason });
        if (!ruleVersion || initialRequestVersion === undefined) return skipped("请求或规则已变更");
        let invalidated = false;
        const checkSettings = (settings: RecoverySettings | null) => {
          if (!settings || permissionRuleVersion(settings, agent, facts) !== ruleVersion) invalidated = true;
        };
        const currentRequest = async () => {
          const refreshed = await bounded(sdk.refresh(), signal).catch(() => undefined);
          const snapshot = requestSnapshot(refreshed)?.value as { agent?: PaseoAgent } | undefined;
          const target = snapshot?.agent;
          if (!target || target.id !== agent.id || target.provider !== agent.provider || target.background ||
              target.archivedAt || target.status === "closed" || (target.workspaceId ?? null) !== agent.workspaceId) return;
          const pending = requestSnapshot(target.pendingPermissions)?.value;
          if (!Array.isArray(pending)) return;
          const captured = pending.map(captureRequest).find(p => p?.requestId === identity);
          if (!captured || captured.request.kind !== "tool" || captured.requestVersion !== initialRequestVersion) return;
          return { target, ...captured };
        };
        const lane = requestLane(agent.id, identity);
        this.permissionGuards.set(lane, checkSettings);
        try {
          const first = await currentRequest();
          if (!first) return skipped("会话或权限请求已变更");
          const choice = first.request.actions?.find(a => a.id === action.option);
          if (action.decision === "option" && !choice) throw new Error("当前请求缺少指定选项");
          const behavior = action.decision === "option" ? choice!.behavior : action.decision;
          const selected = action.decision === "option" ? { selectedActionId: choice!.id } : {};
          const denyMessage = action.decision === "option" ? action.optionDenyReason : action.reason;
          const response: AgentPermissionResponse = { behavior, ...selected, ...(behavior === "deny" && denyMessage && { message: denyMessage }) };
          const requestVersion = first.requestVersion;
          const fresh = await this.settings();
          if (signal.aborted || invalidated || permissionRuleVersion(fresh, first.target, { ...requestFacts(first.request), "agent.parentAgentId": agent.parentAgentId }) !== ruleVersion) {
            return skipped("请求或规则已变更");
          }
          await beforePermission({ behavior, ...selected });
          const settings = await this.settings().catch(() => undefined);
          const latest = await currentRequest();
          if (!latest || latest.requestVersion !== requestVersion) return skipped("会话或权限请求已变更");
          if (signal.aborted || invalidated || !settings || permissionRuleVersion(settings, latest.target, { ...requestFacts(latest.request), "agent.parentAgentId": agent.parentAgentId }) !== ruleVersion) {
            return skipped("请求或规则已变更");
          }
          const finish = startSubmissionTimer();
          try {
            await bounded(sdk.respondToPermission({ requestId: identity, response }), signal).catch(() => { throw new DeliveryUncertain("权限应答结果待确认"); });
          } finally { finish(); }
          return { state: "pending", reason: "权限应答已提交" };
        } finally {
          this.permissionGuards.delete(lane);
        }
      }
      if (isCompactAction(action) && event === "contextHigh") {
        const session = sessionFor(this.api!, agent.id);
        const winner = config.hookRules.find(r => hookMatches(r, event, agent.provider, agent.workspaceId, { ...eventFields(agent), ...facts }, config.actionLists));
        await this.controller.compact(session, delivery, signal, async () => {
          const now = await session.snapshot();
          const used = now.lastUsage?.contextWindowUsedTokens, max = now.lastUsage?.contextWindowMaxTokens;
          if (used === undefined || !max || now.workspaceId !== agent.workspaceId) return false;
          const next = await this.settings();
          const current = next.hookRules.find(r => hookMatches(r, event, now.provider, now.workspaceId, { ...eventFields(now), "context.percent": 100 * used / max }, next.actionLists));
          return !!winner && !!current && next.enabled && ruleVersion(winner, config.actionLists) === ruleVersion(current, next.actionLists);
        }, startSubmissionTimer);
        return "上下文已压缩";
      }
      throw new Error("此事件不支持该动作");
    }, ruleId, sessionFor(this.api!, agent.id));
  }
  async permission(event: RequestEvent) {
    const safeEvent = requestSnapshot(event)?.value as RequestEvent | undefined;
    if (!safeEvent) return;
    const captured = captureRequest(safeEvent.request);
    if (!captured) return;
    const { request, requestId } = captured;
    return this.enqueue(safeEvent.agent.id, async signal => {
      const { agent } = safeEvent;
      const config = await this.settings();
      if (agent.background || !config.enabled || !config.hookRules.some(r => r.enabled && isRequestLaneEvent(r.event))) return;
      const path = this.requestPath(agent.id, requestId);
      if ((await readState<{ done?: boolean }>(path))?.done) return;
      const facts = requestFacts(request);
      await writeAtomic(path, { agentId: agent.id, requestId, done: false, facts });
      await this.schedule({ agent, event: "slowRequest", id: requestId, start: Date.now(), facts }, false, signal);
      await this.dispatch("permission", agent, requestId, facts, signal, undefined, captured.requestVersion);
    }, requestLane(safeEvent.agent.id, requestId));
  }
  private requestPath(agent: string, id: string) { return join(this.directory, "requests", hash(JSON.stringify([agent,id])) + ".json"); }
  async resolved(event: PluginHookEvents["agent.permission.after"]) {
    this.permissionGuards.get(requestLane(event.agent.id, event.requestId))?.(null);
    return this.enqueue(event.agent.id, async signal => {
      const { agent, requestId, resolution } = event;
      const path = this.requestPath(agent.id, requestId);
      const old = await readState<{ facts?: Facts }>(path);
      const session = this.api ? sessionFor(this.api, agent.id) : undefined;
      const settle = async () => {
        await this.forget(this.reminderPath(agent.id, "slowRequest", requestId));
        await this.runner.resolved(agent.id, requestId, { behavior: resolution.behavior, selectedActionId: resolution.selectedActionId }, session);
      };
      // Former versions could persist an empty joined snapshot. Its existence
      // is not evidence that request-based rule selection is safe to repeat.
      if (old !== undefined && (!old || typeof old !== "object" || Array.isArray(old) ||
          !old.facts || typeof old.facts !== "object" || Array.isArray(old.facts) ||
          old.facts["request.id"] !== requestId ||
          readField("permission", "request.kind", old.facts).status !== "value")) return settle();
      if (!old) {
        const config = await this.settings();
        if (agent.background || !config.enabled || !config.hookRules.some(r => r.enabled && isRequestLaneEvent(r.event))) return settle();
        if (await this.agentActivity(agent.id) !== "active") return settle();
      }
      await writeAtomic(path, { agentId: agent.id, requestId, done: true, facts: old?.facts });
      await settle();
      const resolutionKeys = eventSpecificKeys("resolved").filter(k => !requestFieldKeys.includes(k));
      await this.dispatch("resolved", agent, requestId, { ...old?.facts, "request.id": requestId,
        ...projectFields({ resolution }, resolutionKeys) }, signal);
    }, requestLane(event.agent.id, event.requestId), true);
  }
  async started({ agent, turnId }: PluginHookEvents["agent.turn.before"]) {
    return this.enqueue(agent.id, async signal => {
      await this.watch(agent, signal);
      const facts = { "turn.id": turnId };
      if (!turnId) return;
      await this.schedule({ agent, event: "slowTurn", id: turnId, start: Date.now(), facts }, false, signal);
      await this.dispatch("started", agent, turnId, facts, signal);
    });
  }
  async ended({ agent, turnId, outcome }: PluginHookEvents["agent.turn.after"]) {
    return this.enqueue(agent.id, async signal => {
      if (turnId) await this.forget(this.reminderPath(agent.id, "slowTurn", turnId));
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
      const snapshot = await session.snapshot();
      await this.dispatch(event, asHookAgent(snapshot), status.incidentId, {
        "incident.id": status.incidentId, "rule.id": status.rule?.id, "recovery.reason": status.reason }, signal);
    });
  }
  async closed(agent: PluginHookAgent, archivedAt?: string) {
    this.runner.cancelAgent(agent.id);
    this.controller.stopAgent(agent.id);
    this.observers.get(agent.id)?.close(); this.observers.delete(agent.id);
    return this.enqueue(agent.id, async signal => {
      const dir = join(this.directory, "reminders");
      const names = await readdir(dir).catch((err: NodeJS.ErrnoException) => { if (err.code === "ENOENT") return []; throw err; });
      for (const name of names) {
        const path = join(dir, name);
        if (name.endsWith(".json") && (await readState<Reminder>(path))?.agent.id === agent.id) await this.forget(path);
      }
      await (this.openWrites.get(agent.id) ?? Promise.resolve());
      const openPath = this.openPath(agent.id);
      const persisted = await readState<{ id?: unknown }>(openPath).catch(() => undefined);
      const persistedId = typeof persisted?.id === "string" && persisted.id.length > 0 ? persisted.id : undefined;
      const closeId = this.openIds.get(agent.id) ?? persistedId ?? "initial";
      this.openIds.delete(agent.id);
      await rm(openPath, { force: true });
      await this.dispatch(archivedAt ? "archived" : "closed", agent, archivedAt ?? closeId, { "archive.time": archivedAt }, signal);
    }, agent.id, true);
  }
  async stop() {
    this.lifetime.abort();
    for (const timer of this.timers.values()) clearTimeout(timer);
    for (const o of this.observers.values()) o.close();
    this.observers.clear(); this.timers.clear();
    await this.changes;
    await Promise.allSettled([...this.tasks.values(), ...this.openWrites.values(), ...this.maintenanceTasks.values()]);
  }
  async watch(agent: PluginHookAgent, signal: AbortSignal = this.lifetime.signal) {
    if (this.observers.has(agent.id) || agent.background || this.lifetime.signal.aborted) return;
    const config = await this.settings();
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
      if (!active || !turn || tool.type !== "tool_call" || tool.status === "running") return;
      const key = JSON.stringify([turn, tool.callId]);
      if (seen.has(key)) return;
      seen.add(key);
      const counter = JSON.stringify([turn, tool.name]);
      if (tool.status !== "failed") { counts.delete(counter); return; }
      const failures = (counts.get(counter) ?? 0) + 1; counts.set(counter, failures);
      await this.dispatch("toolFailed", agent, key, { "turn.id": turn, "tool.name": tool.name, "tool.failures": failures, ...failedToolDetails(tool) }, signal);
    };
    const sample = async (snapshot: PaseoAgent, signal: AbortSignal) => {
      if (!active) return;
      const used = snapshot.lastUsage?.contextWindowUsedTokens, max = snapshot.lastUsage?.contextWindowMaxTokens;
      if (used === undefined || !max || max <= 0) return;
      const facts = { ...eventFields(snapshot), "context.percent": 100 * used / max };
      const config = await this.settings();
      const rule = config.enabled && config.hookRules.find(r => hookMatches(r, "contextHigh", snapshot.provider, snapshot.workspaceId, facts, config.actionLists));
      if (!rule) {
        if (crossing) { await rm(crossingPath, { force: true }); crossing = undefined; }
        return;
      }
      if (crossing?.rule === rule.id) return;
      if (isCompactAction(hookActions(rule, config.actionLists)[0])) {
        try { assertIdle(snapshot); } catch { return; }
        if (this.controller.busy(agent.id) || await this.controller.store.workflowBlock(agent.id, "compact")) return;
      }
      const next = { agentId: agent.id, rule: rule.id, id: randomUUID() };
      await writeAtomic(crossingPath, next);
      crossing = next;
      await this.dispatch("contextHigh", asHookAgent(snapshot), next.id, facts, signal);
    };
    const onUpdate = sdk.subscribe(update => {
      if (update.kind === "upsert") {
        agent = asHookAgent(update.agent);
        void this.enqueue(agent.id, signal => sample(update.agent, signal));
      }
    });
    const timeline = session.observe(event => {
      void this.enqueue(agent.id, async signal => {
        if (!active) return;
        const e = event.event;
        if (e.type === "timeline" && "seq" in event && typeof event.seq === "number") {
          if (cursor && cursor.epoch === event.epoch && cursor.seq >= event.seq) return;
          await item(e.item, e.turnId, signal); if (event.epoch) cursor = { epoch: event.epoch, seq: event.seq };
        } else if (e.type === "subscription_restored" && cursor) {
          let page = await session.after(cursor.epoch, cursor.seq);
          while (isCompletePage(page, { allowNewer: true }) && page.epoch === cursor.epoch) {
            for (const entry of page.entries) await item(entry.item, entry.turnId ?? undefined, signal);
            if (!page.hasNewer && !page.endCursor) return;
            if (!page.endCursor || page.endCursor.seq <= cursor.seq) break;
            cursor = page.endCursor;
            if (!page.hasNewer) return;
            page = await session.after(cursor.epoch, cursor.seq);
          }
          counts.clear(); seen.clear(); cursor = undefined;
        } else if (e.type === "replacement") { counts.clear(); seen.clear(); cursor = undefined; }
        else if (e.type === "turn_started") { counts.clear(); seen.clear(); }
      });
    });
    const refresh = () => { void this.enqueue(agent.id, async signal => { if (active) await sample(await session.snapshot(), signal); }); };
    const observer = { close: () => { active = false; onUpdate(); timeline.close(); }, refresh };
    this.observers.set(agent.id, observer);
    try { await bounded(timeline.ready, this.lifetime.signal); if (!signal.aborted) refresh(); }
    catch (error) {
      observer.close();
      if (this.observers.get(agent.id) === observer) this.observers.delete(agent.id);
      throw error;
    }
  }
}
