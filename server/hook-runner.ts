import { deliverFeedback } from "./feedback";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { PluginHookAgent, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { isFeedback, stepIdentity, type RecoveryRule } from "../shared/rules";
import type { HookEvent, Facts } from "../shared/event-catalog";
import type { HookAction } from "../shared/hook-actions";
import { executionSchema, eventFields, boundList, hookActions, hookMatches, renderActions, type Execution, type PermissionResult } from "../shared/hook-actions";
import type { RecoverySettings } from "../shared/contracts";
import { hash, Store, writeAtomic } from "./store";
import { assertIdle, assertUsable, bounded, latestInput, stable } from "./recovery";
import type { Entry, Page, Session, TurnEvent } from "./types";

import { DeliveryUncertain } from "./types";

type HookRuleIdentity = { id: string; actionListId?: string };
type Perform = (action: HookAction, id: string, config: RecoverySettings, signal: AbortSignal,
      beforePermission: (attempt: PermissionResult) => Promise<void>) => Promise<string | { state: Execution["state"]; reason: string }>;

type Receipt = { user: true; turn?: string } | { execution: string } | { recovery: true };
async function readJson(path: string): Promise<unknown> {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
}
export function messageIds(entry: Entry) {
  const item = entry.item;
  if (item.type === "user_message") return [item.clientMessageId, item.messageId].filter((id): id is string => !!id);
  if (item.type === "tool_call" && item.agentMessage?.event === "message" && item.callId.startsWith("paseo-agent-message:")) return [item.callId.slice("paseo-agent-message:".length)];
  return [];
}

export const requestLane = (agent: string, request: string) => JSON.stringify(["permission", agent, request]);

export class HookRunner {
  private queues = new Map<string, Promise<unknown>>();
  private abort = new AbortController();
  private read<T>(promise: Promise<T>) { return bounded(promise, this.abort.signal); }
  private locks: Store;
  constructor(private store: Store, private settings: () => Promise<RecoverySettings>, private busy: (agentId: string) => boolean) {
    this.locks = new Store(join(store.directory, "hooks", "locks"));
  }
  private dir(agent: string) { return join(this.store.directory, "hooks", hash(agent)); }
  private path(agent: string, id: string) { return join(this.dir(agent), "runs", hash(id) + ".json"); }
  private terminalPath(agent: string, turn: string) { return join(this.dir(agent), "automatic-turns", hash(turn) + ".json"); }
  private receipt(agent: string, id: string) { return join(this.dir(agent), "messages", hash(id) + ".json"); }
  async userInput(agent: string) {
    const id = "hook-input-" + randomUUID();
    await writeAtomic(this.receipt(agent, id), { user: true } satisfies Receipt);
    return id;
  }
  private serial<T>(agent: string, fn: () => Promise<T>) {
    const previous = this.queues.get(agent) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      const release = await this.locks.acquire(agent);
      try { return await fn(); } finally { await release(); }
    });
    this.queues.set(agent, task);
    void task.finally(() => { if (this.queues.get(agent) === task) this.queues.delete(agent); }).catch(() => {});
    return task;
  }
  async stop() { this.abort.abort(); await Promise.allSettled(this.queues.values()); }
  private async records(directory: string) {
    let files: string[];
    try { files = await readdir(directory); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
    const recent: Execution[] = [];
    const records = files.filter(file => file.endsWith(".json"));
    for (let offset = 0; offset < records.length; offset += 20) {
      const batch = await Promise.all(records.slice(offset, offset + 20).map(async file =>
        executionSchema.parse(await readJson(join(directory, file)))));
      recent.push(...batch);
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
    if (!turn || page.error || page.reset || page.gap || page.staleCursor || page.hasNewer) return;
    const entries = page.entries.filter(e => e.turnId === turn);
    const inputs = entries.filter(e => latestInput([e]));
    if (inputs.length !== 1) return;
    const input = inputs[0];
    let userId: string | undefined;
    for (const id of messageIds(input)) {
      const receipt = await readJson(this.receipt(agent, id)) as Receipt | null;
      if (!receipt) continue;
      if ("execution" in receipt || "recovery" in receipt) return { receipt, input };
      if (input.item.type === "user_message" && (!receipt.turn || receipt.turn === turn)) userId = id;
    }
    if (userId) {
      const receipt = { user: true, turn } as const;
      await writeAtomic(this.receipt(agent, userId), receipt);
      return { receipt, input };
    }
  }
  async turn(event: TurnEvent, session: Session, append: (id: string, text: string) => Promise<void>): Promise<boolean> {
    const agent = event.agent.id;
    if (this.abort.signal.aborted || event.agent.background) return false;
    return this.serial(agent, async () => {
      const config = await this.settings();
      const select = (s: RecoverySettings) => s.hookRules.find(r => hookMatches(r, "completed", event.agent.provider, event.agent.workspaceId, { ...eventFields(event.agent), "turn.id": event.turnId }));
      const rule = config.enabled ? select(config) : undefined;
      // Settle earlier submissions even when their rule was subsequently removed.
      const budgetPath = join(this.dir(agent), "model.json");
      const model = (await readJson(budgetPath) ?? { pending: null, attempts: [] }) as { pending: string | null; attempts: { at: number; rule: string }[] };
      if (model.pending) {
        const previous = executionSchema.parse(await readJson(this.path(agent, model.pending)));
        if (previous.state !== "pending") { model.pending = null; await writeAtomic(budgetPath, model); }
      }
      if (event.turnId) {
        const settled = await readJson(this.terminalPath(agent, event.turnId));
        if (settled && settled !== model.pending) return true;
      }
      if (!model.pending && (!rule || event.outcome.kind !== "completed")) return false;
      const page = await this.read(session.page()).catch(() => undefined);
      const origin = page && await this.origin(agent, event.turnId, page);
      if (origin && "recovery" in origin.receipt) return true;
      if (origin && "execution" in origin.receipt) {
        const id = origin.receipt.execution;
        const path = this.path(agent, id);
        const record = executionSchema.parse(await readJson(path));
        record.state = event.outcome.kind === "completed" ? "confirmed" : event.outcome.kind === "failed" ? "failed" : "canceled";
        record.steps[0].state = record.state;
        record.reason = "自动轮次" + (record.state === "confirmed" ? "已完成" : "已结束");
        record.updatedAt = Date.now();
        if (event.turnId) await writeAtomic(this.terminalPath(agent, event.turnId), id);
        await writeAtomic(path, record);
        if (model.pending === id) { model.pending = null; await writeAtomic(budgetPath, model); }
        return true;
      }
      if (!rule || event.outcome.kind !== "completed") return false;
      const id = hash(JSON.stringify(["completed", agent, event.turnId ?? ["unidentified", page?.epoch, page?.window.maxSeq]]));
      const path = this.path(agent, id);
      if (await readJson(path)) return false;
      const list = boundList(rule, config.actionLists);
      const actions = hookActions(rule, config.actionLists);
      const record: Execution = { schemaVersion: 2, id, ruleId: rule.id, event: "completed", source: origin ? "user" : "unknown",
        turnId: event.turnId, configHash: hash(stable([rule, list])), actionListId: list?.id, revision: list?.revision,
        state: "skipped", reason: "", updatedAt: Date.now(), startedAt: Date.now(), steps: actions.map((a, i) => ({ stepId: stepIdentity(a, i), type: a.type, state: "未提交" })) };
      const save = async () => { record.updatedAt = Date.now(); await writeAtomic(path, record); };
      const skip = async (reason: string) => {
        record.state = "skipped"; record.reason = reason; record.steps[0].state = "未提交";
        await save(); return false;
      };
      if (!origin || !page) return skip("轮次来源不明");
      try {
        const facts = { ...eventFields(event.agent), "turn.id": event.turnId };
        const snapshot = await this.read(session.snapshot());
        assertUsable(snapshot, config);
        if ((snapshot.workspaceId ?? null) !== event.agent.workspaceId) return skip("工作区已变更");
        if (actions.every(isFeedback)) {
          await this.executeSteps(agent, path, record, actions, facts, select, (action, delivery, current, signal) => {
            if (!isFeedback(action)) throw new Error("成功反馈规则包含模型动作");
            return deliverFeedback(action, delivery, current, signal, "completed", agent, append);
          });
          return false;
        }
        const [action] = renderActions(actions, facts, "completed");
        if (action.type !== "prompt" && action.type !== "continue") return skip("成功事件的动作无效");
        assertIdle(snapshot);
        if (this.busy(agent) || model.pending) return skip("已有执行或提交结果待确认");
        const tail = await this.read(session.page());
        if (tail.error || tail.reset || tail.gap || tail.staleCursor || tail.hasNewer || tail.epoch !== page.epoch ||
            latestInput(tail.entries)?.seqEnd !== origin.input.seqEnd) return skip("已出现新输入或时间线变化");
        model.attempts = model.attempts.filter(a => Date.now() - a.at < 3600000);
        if (model.attempts.filter(a => a.rule === rule.id).length >= config.maxHookTurnsPerHour) return skip("本规则已达到每小时模型轮次上限");
        const stillEnabled = async () => {
          const current = await this.settings();
          const latest = select(current);
          return current.enabled && !this.abort.signal.aborted && latest && hash(stable([latest, boundList(latest, current.actionLists)])) === record.configHash &&
            current.maxHookTurnsPerHour === config.maxHookTurnsPerHour;
        };
        record.deliveryId = "hook-" + id + "-" + record.steps[0].stepId;
        record.steps[0].deliveryId = record.deliveryId;
        record.state = "pending"; record.steps[0].state = "提交结果待确认"; record.reason = "提交结果待确认";
        await save();
        await writeAtomic(this.receipt(agent, record.deliveryId), { execution: id } satisfies Receipt);
        model.attempts.push({ at: Date.now(), rule: rule.id });
        model.pending = id;
        await writeAtomic(budgetPath, model);
        try {
          const live = await this.read(session.snapshot());
          assertUsable(live, config); assertIdle(live);
          if (this.busy(agent) || (live.workspaceId ?? null) !== event.agent.workspaceId || !await stillEnabled()) throw new Error("会话、预算或规则已变更");
        } catch (error) {
          model.pending = null; model.attempts.pop();
          await writeAtomic(budgetPath, model);
          return skip((error as Error).message);
        }
        record.steps[0].submission = "unknown";
        await save();
        await this.read(session.send(action.prompt, record.deliveryId));
        record.steps[0].submission = "accepted";
        record.reason = "已提交，等待轮次结果";
      } catch (e) {
        record.reason = record.state === "pending" ? "提交结果待确认" : (e as Error).message;
      }
      await save();
      return false;
    });
  }

  async dispatch(event: HookEvent, agent: PluginHookAgent, identity: string, details: Facts,
    perform: Perform) {
    if (agent.background || this.abort.signal.aborted) return;
    const lane = event === "permission" || event === "resolved" || event === "slowRequest" ? requestLane(agent.id, identity) : agent.id;
    return this.serial(lane, async () => {
      const config = await this.settings();
      if (!config.enabled || this.abort.signal.aborted) return;
      const facts = { ...eventFields(agent), ...details };
      const rule = config.hookRules.find(r => hookMatches(r, event, agent.provider, agent.workspaceId, facts, config.actionLists));
      if (!rule) return;
      const id = hash(JSON.stringify([agent.id, event, identity]));
      const path = this.path(agent.id, id);
      if (await readJson(path)) return;
      const list = boundList(rule, config.actionLists);
      const actions = hookActions(rule, config.actionLists);
      const record: Execution = { schemaVersion: 2, id, event, ruleId: rule.id, source: "event", actionListId: list?.id, revision: list?.revision,
        turnId: String(details["turn.id"] ?? "") || null, configHash: hash(stable([rule, list])), startedAt: Date.now(), updatedAt: Date.now(),
        state: "pending", reason: "准备执行", steps: [] };
      if (actions[0].type === "permission") record.permission = {
        requestId: identity, decision: actions[0].decision, option: actions[0].option, submission: "not_sent",
      };
      await this.executeSteps(agent.id, path, record, actions, facts, current =>
        current.hookRules.find(r => hookMatches(r, event, agent.provider, agent.workspaceId, facts, current.actionLists)), perform);
    });
  }

  private async executeSteps(agent: string, path: string, record: Execution, actions: HookAction[], facts: Facts,
    winner: (settings: RecoverySettings) => HookRuleIdentity | undefined, perform: Perform) {
    record.steps = actions.map((action, i) => {
      const stepId = stepIdentity(action, i);
      return { type: action.type, stepId, deliveryId: "hook-" + record.id + "-" + stepId, state: "未提交" };
    });
    record.deliveryId = record.steps[0].deliveryId;
    const save = async () => { record.updatedAt = Date.now(); await writeAtomic(path, record); };
    let activeStep: Execution["steps"][number] | undefined;
    try {
      const rendered = renderActions(actions, facts, record.event);
      for (const [index, action] of rendered.entries()) {
        const step = record.steps[index];
        const current = await this.settings();
        const rule = winner(current);
        if (!current.enabled || this.abort.signal.aborted || !rule || hash(stable([rule, boundList(rule, current.actionLists)])) !== record.configHash) {
          record.reason = "规则已变更"; record.state = "skipped"; break;
        }
        if (action.type === "notify" && action.maxPerHour !== undefined && !await this.reserveNotification(agent, rule.id, action.maxPerHour)) {
          record.reason = step.state = "通知已达到此规则每小时上限"; record.state = "skipped"; break;
        }
        activeStep = step;
        record.state = "pending"; record.reason = step.state = "提交结果待确认";
        await save();
        const result = await perform(action, step.deliveryId!, current, this.abort.signal, async attempt => {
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
        if (record.state !== "confirmed") break;
        activeStep = undefined;
        if (index + 1 < actions.length) {
          record.state = "pending"; record.reason = "等待下一步"; await save();
        }
      }
    } catch (error) {
      record.state = error instanceof DeliveryUncertain ? "pending" : "failed";
      record.reason = error instanceof Error ? error.message : "动作执行失败";
      if (activeStep) activeStep.state = record.reason;
    }
    await save();
  }

  private reserveNotification(agent: string, rule: string, limit: number) {
    const path = join(this.dir(agent), "notify-" + hash(rule) + ".json");
    return this.serial(JSON.stringify(["notify-budget", agent, rule]), async () => {
      const times = ((await readJson(path) ?? []) as number[]).filter(at => Date.now() - at < 3600000);
      if (times.length >= limit) return false;
      await writeAtomic(path, [...times, Date.now()]);
      return true;
    });
  }

  async hasFailureFeedback(agent: string, incident: string) { return !!await readJson(this.path(agent, incident)); }

  async failed(agent: string, id: string, turnId: string | null, rule: RecoveryRule, config: RecoverySettings, facts: Facts,
    winner: (settings: RecoverySettings) => RecoveryRule | undefined, append: (id: string, text: string) => Promise<void>) {
    const path = this.path(agent, id);
    const list = boundList(rule, config.actionLists);
    const record: Execution = { schemaVersion: 2, id, event: "failed", source: "event", turnId, ruleId: rule.id, actionListId: list?.id,
      revision: list?.revision, configHash: hash(stable([rule, list])), startedAt: Date.now(), updatedAt: Date.now(),
      state: "pending", reason: "", steps: [] };
    // The controller holds the failure journal lock across the duplicate check and dispatch.
    await this.executeSteps(agent, path, record, list?.actions ?? rule.actions, facts, winner, (action, delivery, latest, signal) => {
      if (!isFeedback(action)) throw new Error("失败反馈规则包含恢复动作");
      return deliverFeedback(action, delivery, latest, signal, "failed", agent, append);
    });
  }

  async resolved(agent: string, requestId: string, final: PermissionResult) {
    return this.serial(requestLane(agent, requestId), async () => {
      const path = this.path(agent, hash(JSON.stringify([agent, "permission", requestId])));
      const row = await readJson(path);
      if (!row) return;
      const record = executionSchema.parse(row);
      if (record.steps[0]?.type !== "permission" || record.permission?.final) return;
      const evidence = record.permission ?? { requestId, submission: "unknown" as const };
      record.permission = { ...evidence, final };
      // The after hook identifies the request, not the client that answered.
      if (record.state === "pending") record.state = "settled";
      record.reason = record.steps[0].state = `${record.reason} · 请求最终 ${final.behavior}`;
      record.updatedAt = Date.now();
      await writeAtomic(path, record);
    });
  }

  async open(request: PluginSessionOpenRequest) {
    if (request.background || request.reason === "import" || request.purpose !== "interactive" || this.abort.signal.aborted) return;
    const event = request.reason;
    const config = await this.settings();
    const facts = eventFields(request);
    const rule = config.enabled && config.hookRules.find(r => hookMatches(r, event, request.provider, request.workspaceId, facts));
    if (!rule) return;
    const list = boundList(rule, config.actionLists);
    const id = event === "create" ? hash(JSON.stringify([event, request.agentId])) : randomUUID();
    const record: Execution = { schemaVersion: 2, id, event, ruleId: rule.id, source: "creation", turnId: null, configHash: hash(stable([rule, list])),
      updatedAt: Date.now(), startedAt: Date.now(), actionListId: list?.id, revision: list?.revision,
      state: "confirmed", reason: "已加入本次启动请求", steps: [] };
    let result = request;
    try {
      const actions = renderActions(hookActions(rule, config.actionLists), facts, event);
      for (const [i, action] of actions.entries()) {
        switch (action.type) {
          case "instruction": result = { ...result, appendSystemPrompt: [...new Set([...(result.appendSystemPrompt ?? []), action.text])] }; break;
          case "env": result = { ...result, env: { ...result.env, [action.key]: action.value } }; break;
          case "tool": result = { ...result, tools: [...result.tools.filter(t => t.name !== sessionContextTool.name), sessionContextTool] }; break;
          case "mcp": {
            const target = config.targets.find(t => t.id === action.target && t.kind === "mcp");
            if (!target) throw new Error("MCP 目标不存在");
            result = { ...result, mcpServers: { ...result.mcpServers, [target.id]: { type: "http", url: target.url } } };
            break;
          }
          default: throw new Error("启动事件的动作无效");
        }
        record.steps.push({ stepId: stepIdentity(action, i), type: action.type, state: "已加入请求" });
      }
    } catch (e) {
      record.state = "skipped"; record.reason = (e as Error).message;
      record.steps = hookActions(rule, config.actionLists).map((a, i) => ({ stepId: stepIdentity(a, i), type: a.type, state: "未应用" }));
      result = request;
    }
    await writeAtomic(this.path(request.agentId, id), record);
    return result;
  }
}

const sessionContextTool = defineAgentTool({
  name: "session_context", title: "当前会话信息", description: "读取当前 Agent、工作区和 provider 标识。",
  input: z.object({}), execute: (_input, { agent }) => ({ structuredContent: { id: agent.id, workspaceId: agent.workspaceId, provider: agent.provider } }),
});
