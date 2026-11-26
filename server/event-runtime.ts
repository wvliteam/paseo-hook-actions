import { isFeedback } from "../shared/rules";
import { deliverFeedback } from "./feedback";
import { randomUUID } from "node:crypto";
import { readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { PaseoApi, PaseoAgent } from "@getpaseo/client";
import type { PluginHookAgent, PluginHookEvents } from "@getpaseo/plugin/server";
import type { AgentPermissionRequest, AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import type { RecoverySettings, RecoveryStatus } from "../shared/contracts";
import { boundList, eventFields, hookActions, hookMatches } from "../shared/hook-actions";
import type { HookEvent, Facts } from "../shared/event-catalog";
import type { Controller } from "./controller";
import { requestLane, type HookRunner } from "./hook-runner";
import { DeliveryUncertain } from "./types";
import { sessionFor } from "./paseo-session";
import { assertIdle, bounded, stable } from "./recovery";
import { hash, writeAtomic, type Journal } from "./store";
import type { Entry, Session } from "./types";

type RequestEvent = PluginHookEvents["agent.permission.before"];
type Reminder = { agent: PluginHookAgent; event: "slowRequest" | "slowTurn"; id: string; start: number; facts: Facts };
type Observer = { close(): void; refresh(): void };
function requestFacts(request: AgentPermissionRequest): Facts {
  return { "request.id": request.id, "request.kind": request.kind, "request.hasOptions": !!request.actions?.length,
    "tool.name": request.kind === "tool" ? request.name : undefined };
}
function asHookAgent(agent: PaseoAgent): PluginHookAgent {
  return { id: agent.id, workspaceId: agent.workspaceId ?? null, title: agent.title, provider: agent.provider,
    cwd: agent.cwd, background: agent.background ?? false, metadata: agent.metadata ?? {}, parentAgentId: null };
}
async function readState<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}
export class EventRuntime {
  private observers = new Map<string, Observer>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private tasks = new Map<string, Promise<void>>();
  private lifetime = new AbortController();
  private api?: PaseoApi;
  private openIds = new Map<string, string>();
  private changes = Promise.resolve();
  constructor(private directory: string, private runner: HookRunner, private controller: Controller, private settings: () => Promise<RecoverySettings>) {}

  private enqueue(agent: string, fn: () => Promise<void>) {
    const task = (this.tasks.get(agent) ?? Promise.resolve()).catch(() => {}).then(() => {
      if (!this.lifetime.signal.aborted) return fn();
    });
    this.tasks.set(agent, task);
    void task.finally(() => { if (this.tasks.get(agent) === task) this.tasks.delete(agent); })
      .catch(() => console.error("Hook event processing failed", { agent }));
    return task;
  }
  connect(paseo: PaseoApi) {
    if (this.api) return;
    this.api = paseo;
    this.settingsChanged();
  }
  settingsChanged() {
    if (!this.api || this.lifetime.signal.aborted) return;
    this.changes = this.changes.then(async () => {
      if (this.lifetime.signal.aborted) return;
      const config = await this.settings();
      for (const timer of this.timers.values()) clearTimeout(timer);
      this.timers.clear();
      await this.restore();
      const rules = config.enabled ? config.hookRules.filter(r => r.enabled && ["contextHigh","toolFailed"].includes(r.event)) : [];
      if (!rules.length) {
        for (const observer of this.observers.values()) observer.close();
        this.observers.clear();
        return;
      }
      let cursor: string | undefined;
      do {
        const active = await this.api!.agents.list({ scope: "active", filter: { statuses: ["running"] }, page: { cursor, limit: 100 } });
        for (const entry of active.entries) await this.enqueue(entry.agent.id, () => this.watch(asHookAgent(entry.agent)));
        cursor = active.pageInfo.nextCursor ?? undefined;
      } while (cursor && !this.lifetime.signal.aborted);
    }).catch(() => { if (!this.lifetime.signal.aborted) console.error("Unable to refresh event observers"); });
  }
  opened(agentId: string) { this.openIds.set(agentId, randomUUID()); }
  private async restore() {
    const dir = join(this.directory, "reminders");
    let names: string[];
    try { names = await readdir(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; return; }
    for (const name of names.filter(n => n.endsWith(".json"))) {
      const path = join(dir, name);
      const r = await readState<Reminder>(path);
      if (r) await this.enqueue(r.event === "slowRequest" ? requestLane(r.agent.id, r.id) : r.agent.id, () => this.schedule(r, true));
    }
  }
  private reminderPath(agent: string, event: string, id: string) {
    return join(this.directory, "reminders", hash(JSON.stringify([agent, event, id])) + ".json");
  }
  private async forget(path: string) {
    clearTimeout(this.timers.get(path)); this.timers.delete(path);
    await rm(path, { force: true });
  }
  private async schedule(r: Reminder, existing = false) {
    const path = this.reminderPath(r.agent.id, r.event, r.id);
    if (this.lifetime.signal.aborted || this.timers.has(path)) return;
    if (existing && !await readState<Reminder>(path)) return;
    const config = await this.settings();
    const thresholdsFor = (config: RecoverySettings) => config.enabled ? config.hookRules.filter(rule => rule.enabled && rule.event === r.event)
      .flatMap(rule => rule.tests?.flatMap(group => group.filter(t => t.field === "wait.minutes" && t.op === "gte").map(t => Number(t.value))) ?? []) : [];
    const thresholds = thresholdsFor(config);
    if (!thresholds.length) { if (existing) await this.forget(path); return; }
    const stored = (await readState<Reminder>(path)) ?? r;
    if (!existing) await writeAtomic(path, stored);
    const arm = (after: number) => {
      if (this.lifetime.signal.aborted) return;
      const timer = setTimeout(() => {
        this.timers.delete(path);
        void this.enqueue(r.event === "slowRequest" ? requestLane(r.agent.id, r.id) : r.agent.id, async () => {
          if (!await readState(path)) return;
          const current = await this.settings();
          if (!current.enabled) { await this.forget(path); return; }
          let snapshot: PaseoAgent;
          try { snapshot = await sessionFor(this.api!, r.agent.id).snapshot(); }
          catch { arm(30000); return; }
          const pending = r.event === "slowTurn" ? snapshot.activeTurn?.turnId === r.id : snapshot.pendingPermissions.some(p => p.id === r.id);
          if (!pending || snapshot.archivedAt || snapshot.status === "closed") { await this.forget(path); return; }
          const minutes = (Date.now() - stored.start) / 60000;
          const facts = { ...r.facts, "wait.minutes": minutes };
          const agent = asHookAgent(snapshot);
          const match = current.hookRules.some(rule => hookMatches(rule, r.event, agent.provider, agent.workspaceId,
            { ...eventFields(agent), ...facts }));
          if (match && !(r.event === "slowTurn" && snapshot.pendingPermissions.length)) {
            await this.dispatch(r.event, agent, r.id, facts);
            await this.forget(path); return;
          }
          const next = thresholdsFor(current).filter(t => t > minutes).sort((a,b) => a-b)[0];
          if (next !== undefined) arm((next - minutes) * 60000);
          else await this.forget(path);
        });
      }, Math.min(2147483647, Math.max(1, Math.ceil(after))));
      timer.unref(); this.timers.set(path, timer);
    };
    arm(stored.start + Math.min(...thresholds) * 60000 - Date.now());
  }
  private dispatch(event: HookEvent, agent: PluginHookAgent, identity: string, facts: Facts) {
    let noteOrdinal = 0;
    return this.runner.dispatch(event, agent, identity, facts, async (action, delivery, config, signal, beforePermission) => {
      const sdk = this.api!.agents.ref(agent.id);
      if (isFeedback(action)) return deliverFeedback(action, delivery, config, signal, event, agent.id, async (id, text) => {
        const ordinal = noteOrdinal++;
        const rowId = event === "permission" || event === "resolved"
          ? "permission-" + hash(agent.id + "/" + identity) + (ordinal ? "-" + ordinal : "") : id;
        await sdk.timeline.append({ type: "plugin", id: rowId, kind: "hook-note", version: 1, data: { text } });
      });
      if (action.type === "permission") {
        const current = (await bounded(sdk.refresh(), signal))?.agent;
        if (!current) throw new Error("无法核对当前权限请求");
        if (current.background || current.archivedAt || current.status === "closed" || (current.workspaceId ?? null) !== agent.workspaceId) {
          return { state: "skipped", reason: "会话已变更" };
        }
        const live = current.pendingPermissions.find(p => p.id === identity);
        if (!live) return { state: "skipped", reason: "请求已结束" };
        if (live.kind !== "tool") return { state: "skipped", reason: "仅回应工具请求" };
        const choice = live.actions?.find(a => a.id === action.option);
        if (action.decision === "option" && !choice) throw new Error("当前请求缺少指定选项");
        const behavior = action.decision === "option" ? choice!.behavior : action.decision;
        const response: AgentPermissionResponse = { behavior, ...(action.decision === "option" && { selectedActionId: choice!.id }),
          ...(behavior === "deny" && action.reason && { message: action.reason }) };
        if (signal.aborted) return { state: "skipped", reason: "已停止应答" };
        const expected = config.hookRules.find(r => hookMatches(r, event, agent.provider, agent.workspaceId,
          { ...eventFields(agent), ...facts }, config.actionLists));
        const fresh = await this.settings();
        const winner = fresh.hookRules.find(r => hookMatches(r, event, current.provider, current.workspaceId,
          { ...eventFields(current), ...requestFacts(live) }, fresh.actionLists));
        if (!fresh.enabled || !expected || !winner || stable([expected, boundList(expected, config.actionLists)]) !==
            stable([winner, boundList(winner, fresh.actionLists)])) return { state: "skipped", reason: "请求或规则已变更" };
        await beforePermission({ behavior, ...(action.decision === "option" && { selectedActionId: choice!.id }) });
        if (signal.aborted) return { state: "skipped", reason: "已停止应答" };
        await bounded(sdk.respondToPermission({ requestId: identity, response }), signal).catch(() => { throw new DeliveryUncertain("权限应答结果待确认"); });
        return { state: "pending", reason: "权限应答已提交" };
      }
      if (action.type === "command" && event === "contextHigh") {
        const session = sessionFor(this.api!, agent.id);
        const winner = config.hookRules.find(r => hookMatches(r, event, agent.provider, agent.workspaceId, { ...eventFields(agent), ...facts }));
        await this.controller.compact(session, delivery, signal, async () => {
          const now = await session.snapshot();
          const used = now.lastUsage?.contextWindowUsedTokens, max = now.lastUsage?.contextWindowMaxTokens;
          if (used === undefined || !max || now.workspaceId !== agent.workspaceId) return false;
          const next = await this.settings();
          const current = next.hookRules.find(r => hookMatches(r, event, now.provider, now.workspaceId, { ...eventFields(now), "context.percent": 100 * used / max }));
          return !!winner && !!current && next.enabled && stable([winner, hookActions(winner, config.actionLists)]) === stable([current, hookActions(current, next.actionLists)]);
        });
        return "上下文已压缩";
      }
      throw new Error("此事件不支持该动作");
    });
  }
  async permission(event: RequestEvent) {
    return this.enqueue(requestLane(event.agent.id, event.request.id), async () => {
      const { agent, request } = event;
      const config = await this.settings();
      if (agent.background || !config.enabled || !config.hookRules.some(r => r.enabled && ["permission", "resolved", "slowRequest"].includes(r.event))) return;
      const path = this.requestPath(agent.id, request.id);
      if ((await readState<{ done: boolean }>(path))?.done) return;
      const facts = requestFacts(request);
      await writeAtomic(path, { done: false, facts });
      await this.schedule({ agent, event: "slowRequest", id: request.id, start: Date.now(), facts });
      await this.dispatch("permission", agent, request.id, facts);
    });
  }
  private requestPath(agent: string, id: string) { return join(this.directory, "requests", hash(JSON.stringify([agent,id])) + ".json"); }
  async resolved(event: PluginHookEvents["agent.permission.after"]) {
    return this.enqueue(requestLane(event.agent.id, event.requestId), async () => {
      const { agent, requestId, resolution } = event;
      const path = this.requestPath(agent.id, requestId);
      const old = await readState<{ facts?: Facts }>(path);
      if (!old) {
        const config = await this.settings();
        if (agent.background || !config.enabled || !config.hookRules.some(r => r.enabled && ["resolved", "permission", "slowRequest"].includes(r.event))) return;
      }
      await writeAtomic(path, { done: true, facts: old?.facts });
      await this.forget(this.reminderPath(agent.id, "slowRequest", requestId));
      await this.runner.resolved(agent.id, requestId, { behavior: resolution.behavior, selectedActionId: resolution.selectedActionId });
      await this.dispatch("resolved", agent, requestId, { ...old?.facts, "request.id": requestId, resolution: resolution.behavior });
    });
  }
  async started({ agent, turnId }: PluginHookEvents["agent.turn.before"]) {
    return this.enqueue(agent.id, async () => {
      await this.watch(agent);
      const facts = { "turn.id": turnId };
      if (!turnId) return;
      await this.schedule({ agent, event: "slowTurn", id: turnId, start: Date.now(), facts });
      await this.dispatch("started", agent, turnId, facts);
    });
  }
  async ended({ agent, turnId, outcome }: PluginHookEvents["agent.turn.after"]) {
    return this.enqueue(agent.id, async () => {
      if (turnId) await this.forget(this.reminderPath(agent.id, "slowTurn", turnId));
      await this.watch(agent);
      this.observers.get(agent.id)?.refresh();
      if (turnId && outcome.kind === "canceled") await this.dispatch("canceled", agent, turnId, { "turn.id": turnId, "cancel.reason": outcome.reason });
    });
  }
  async recoveryStatus(status: RecoveryStatus & Partial<Pick<Journal, "steps" | "compactSentAt" | "resumeSentAt" | "rule">>, session: Session) {
    if (!this.api || (status.phase !== "tripped" && status.phase !== "uncertain")) return;
    if (status.phase === "uncertain") {
      const submitted = status.steps ? status.steps.some(step => !!step.submission) : status.compactSentAt || status.resumeSentAt;
      if (!submitted) return;
    }
    const snapshot = await session.snapshot();
    await this.dispatch(status.phase, asHookAgent(snapshot), status.incidentId, {
      "incident.id": status.incidentId, "rule.id": status.rule?.id, "recovery.reason": status.reason });
  }
  async closed(agent: PluginHookAgent, archivedAt?: string) {
    return this.enqueue(agent.id, async () => {
      this.observers.get(agent.id)?.close(); this.observers.delete(agent.id);
      const dir = join(this.directory, "reminders");
      const names = await readdir(dir).catch((err: NodeJS.ErrnoException) => { if (err.code === "ENOENT") return []; throw err; });
      for (const name of names) {
        const path = join(dir, name);
        if (name.endsWith(".json") && (await readState<Reminder>(path))?.agent.id === agent.id) await this.forget(path);
      }
      const closeId = this.openIds.get(agent.id) ?? "initial";
      if (archivedAt) this.openIds.delete(agent.id);
      await this.dispatch(archivedAt ? "archived" : "closed", agent, archivedAt ?? closeId, { "archive.time": archivedAt });
    });
  }
  async stop() {
    this.lifetime.abort();
    for (const timer of this.timers.values()) clearTimeout(timer);
    for (const o of this.observers.values()) o.close();
    this.observers.clear(); this.timers.clear();
    await this.changes;
    await Promise.allSettled(this.tasks.values());
  }
  async watch(agent: PluginHookAgent) {
    if (this.observers.has(agent.id) || agent.background || this.lifetime.signal.aborted) return;
    const config = await this.settings();
    if (!config.enabled || !config.hookRules.some(r => r.enabled && (r.event === "toolFailed" || r.event === "contextHigh") &&
      (!r.workspaceIds || r.workspaceIds.includes(agent.workspaceId ?? "")) && (r.providers.includes("*") || r.providers.includes(agent.provider)))) return;
    if (this.observers.has(agent.id) || this.lifetime.signal.aborted) return;
    const sdk = this.api!.agents.ref(agent.id);
    const session = sessionFor(this.api!, agent.id);
    const seen = new Set<string>();
    const counts = new Map<string, number>();
    let cursor: { epoch: string; seq: number } | undefined;
    let active = true;
    const crossingPath = join(this.directory, "usage", hash(agent.id) + ".json");
    let crossing = await readState<{ rule: string; id: string }>(crossingPath);
    if (this.observers.has(agent.id) || this.lifetime.signal.aborted) return;
    const item = async (tool: Entry["item"], turn: string | undefined) => {
      if (!active || !turn || tool.type !== "tool_call" || tool.status === "running") return;
      const key = JSON.stringify([turn, tool.callId]);
      if (seen.has(key)) return;
      seen.add(key);
      const counter = JSON.stringify([turn, tool.name]);
      if (tool.status !== "failed") { counts.delete(counter); return; }
      const failures = (counts.get(counter) ?? 0) + 1; counts.set(counter, failures);
      await this.dispatch("toolFailed", agent, key, { "turn.id": turn, "tool.name": tool.name, "tool.failures": failures });
    };
    const sample = async (snapshot: PaseoAgent) => {
      if (!active) return;
      const used = snapshot.lastUsage?.contextWindowUsedTokens, max = snapshot.lastUsage?.contextWindowMaxTokens;
      if (used === undefined || !max || max <= 0) return;
      const facts = { ...eventFields(snapshot), "context.percent": 100 * used / max };
      const config = await this.settings();
      const rule = config.enabled && config.hookRules.find(r => hookMatches(r, "contextHigh", snapshot.provider, snapshot.workspaceId, facts));
      if (!rule) {
        if (crossing) { await rm(crossingPath, { force: true }); crossing = undefined; }
        return;
      }
      if (crossing?.rule === rule.id) return;
      if (hookActions(rule, config.actionLists)[0]?.type === "command") {
        try { assertIdle(snapshot); } catch { return; }
        if (this.controller.busy(agent.id)) return;
      }
      const next = { rule: rule.id, id: randomUUID() };
      await writeAtomic(crossingPath, next);
      crossing = next;
      await this.dispatch("contextHigh", asHookAgent(snapshot), next.id, facts);
    };
    const onUpdate = sdk.subscribe(update => {
      if (update.kind === "upsert") {
        agent = asHookAgent(update.agent);
        void this.enqueue(agent.id, () => sample(update.agent));
      }
    });
    const timeline = session.observe(event => {
      void this.enqueue(agent.id, async () => {
        if (!active) return;
        const e = event.event;
        if (e.type === "timeline" && "seq" in event && typeof event.seq === "number") {
          if (cursor && cursor.epoch === event.epoch && cursor.seq >= event.seq) return;
          await item(e.item, e.turnId); if (event.epoch) cursor = { epoch: event.epoch, seq: event.seq };
        } else if (e.type === "subscription_restored" && cursor) {
          let page = await session.after(cursor.epoch, cursor.seq);
          while (!page.error && !page.reset && !page.gap && !page.staleCursor && page.epoch === cursor.epoch) {
            for (const entry of page.entries) await item(entry.item, entry.turnId ?? undefined);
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
    const refresh = () => { void this.enqueue(agent.id, async () => { if (active) await sample(await session.snapshot()); }); };
    const observer = { close: () => { active = false; onUpdate(); timeline.close(); }, refresh };
    this.observers.set(agent.id, observer);
    try { await bounded(timeline.ready, this.lifetime.signal); refresh(); }
    catch (error) { observer.close(); this.observers.delete(agent.id); throw error; }
  }
}
