import type { ObservationTicket, RuleObservation } from "./rule-observation";
import { HistoryReader } from "./history-reader";
import { HistoryMaintenance, notificationLane, NOTIFY_WINDOW_MS, type PruneOptions } from "./history-maintenance";
import { HistoryLedger } from "./history-ledger";
export { DedupLedgerError } from "./history-ledger";
import { snapshotContract } from "../shared/execution-contract";
import { completionFor, chainIssue, isModelAction } from "../shared/action-bindings";
import { REGEX_BUDGET_REASON } from "../shared/safe-regex";
import { runSuccessChain, type OwnedCompact } from "./success-chain";
import { NOTIFY_QUOTA_EXCEEDED, NotificationNotSent, performSessionUpdate, prepareNotification, refundNotificationQuota, type NotificationQuota } from "./feedback";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { opendir } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import type { PluginAgentMessageBeforeRequest, PluginHookAgent, PluginHookRequests, PluginHookResult, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { createBuiltinTools } from "./builtin-tools";
import { isCompactAction, ruleInScope, stepIdentity, type RecoveryRule } from "../shared/rules";
import { eventSpecificKeys, fieldKeys, projectFields, hasIndependentThresholds, isRequestLaneEvent, type HookEvent, type Facts } from "../shared/event-catalog";
import type { HookAction } from "../shared/hook-actions";
import { executionSchema, isOrdinaryDeliveryExecution, eventFields, boundList, hookActions, selectHookRule, renderActions, type Execution, type PermissionResult } from "../shared/hook-actions";
import type { RecoverySettings } from "../shared/contracts";
import { hash, Store, writeAtomic } from "./store";
import { assertIdle, assertUsable, bounded, latestInput, ruleVersion, sessionConfigHash } from "./recovery";
import { hookExecutionStatusForRecord, publishHookExecutionSafely } from "./paseo-session";
import type { Entry, Page, Session, TurnEvent } from "./types";

import { isCompletePage, PromptTracker, messageIds, readJson, rememberAutomaticTurn } from "./prompt-tracker";
import { ActionFailed, DeliveryUncertain } from "./types";
import { applyInitialMetadata } from "./metadata";
import { mcpConnection } from "./targets";
import { startStepTimer } from "./step-duration";

function withMcpTarget(servers: PluginSessionOpenRequest["mcpServers"] | undefined, settings: RecoverySettings, targetId: string) {
  const target = settings.targets.find(entry => entry.id === targetId && entry.kind === "mcp");
  if (!target) throw new Error("MCP 目标不存在");
  return { ...servers, [target.id]: mcpConnection(target) };
}

type HookRuleIdentity = { id: string; actionListId?: string };
type Perform = (action: HookAction, id: string, config: RecoverySettings, signal: AbortSignal,
      beforePermission: (attempt: PermissionResult) => Promise<void>, startSubmissionTimer: () => () => void) => Promise<string | {
        state: Execution["state"];
        reason: string;
        permissionDecision?: true;
      }>;

type Receipt = { user: true; turn?: string; issuedAt?: number } | { execution: string } | { recovery: true };
const modelLane = (agent: string) => JSON.stringify(["success", agent]);
export const requestLane = (agent: string, request: string) => JSON.stringify(["permission", agent, request]);
// A replacement runner can receive an event while its predecessor is finishing a journal write.
const journalQueues = new Map<string, Promise<unknown>>();
export class HookRunner {
  private tasks = new Set<Promise<unknown>>();
  private abort = new AbortController();
  private read<T>(promise: Promise<T>) { return bounded(promise, this.abort.signal); }
  private locks: Store;
  private builtinTool: ReturnType<typeof createBuiltinTools>;
  private historyReader: HistoryReader;
  private historyMaintenance: HistoryMaintenance;
  private historyLedger: HistoryLedger;
  readonly prompts: PromptTracker;
  private observation?: RuleObservation;
  private observedExecutions = new WeakMap<Execution, ObservationTicket | null>();
  constructor(
    private store: Store,
    private settings: () => Promise<RecoverySettings>,
    private busy: (agentId: string) => boolean,
    private compact?: OwnedCompact,
    options?: {
      observation?: RuleObservation;
      readRecordFile?: (path: string) => Promise<unknown>;
      readDedupRawFile?: (path: string) => Promise<string>;
      onMaintenanceLockRetry?: (agentHash: string) => void;
      onMaintenance?: () => Promise<unknown>;
    },
  ) {
    this.observation = options?.observation;
    this.locks = new Store(join(store.directory, "hooks", "locks"));
    this.historyReader = new HistoryReader(store, this.abort.signal, this.tasks, options?.readRecordFile);
    this.historyLedger = new HistoryLedger(options?.readDedupRawFile);
    this.historyMaintenance = new HistoryMaintenance(store, this.abort.signal, this.tasks, this.historyLedger, this.historyReader,
      (lane, work) => this.serial(lane, work), options?.onMaintenanceLockRetry, options?.onMaintenance);
    this.prompts = new PromptTracker(store.directory, settings, (agent, work) => this.serial(modelLane(agent), work), this.abort.signal);
    this.builtinTool = createBuiltinTools({
      store,
      settings,
      history: agentId => this.history(agentId),
      historyPage: agentId => this.historyPage(agentId, { limit: 10 }),
      reserveNotification: (agentId, ruleId, limit) => this.reserveNotification(agentId, ruleId, limit),
      reserveNotificationAttempt: (agentId, ruleId, limit) => this.reserveNotificationAttempt(agentId, ruleId, limit),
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
    this.historyMaintenance.stop();
    this.abort.abort(); this.prompts.stop(); this.cancelAll(); await Promise.allSettled(this.tasks);
  }
  private async executionRecord(agent: string, id: string): Promise<{ ruleId?: string } | null> {
    const live = await readJson(this.path(agent, id));
    if (live && typeof live === "object" && !Array.isArray(live)) return live as { ruleId?: string };
    const ledger = await this.historyLedger.readDedup(this.dir(agent));
    return Object.hasOwn(ledger, id) ? ledger[id] : null;
  }
  pruneHistory(agent: string, options: PruneOptions = {}) { return this.historyMaintenance.pruneHistory(agent, options); }
  pruneAllAgents(options: PruneOptions = {}) { return this.historyMaintenance.pruneAllAgents(options); }
  startMaintenance(intervalMs?: number, initialDelayMs?: number, onMaintenance?: () => Promise<unknown>) {
    this.historyMaintenance.startMaintenance(intervalMs, initialDelayMs, onMaintenance);
  }
  history(agent: string, limit = 20) { return this.historyReader.history(agent, limit); }
  historyPage(agent: string, options?: Parameters<HistoryReader["page"]>[1]) {
    return this.historyReader.page(agent, options);
  }
  private turnInput(turn: string | null, page?: Page) {
    if (!turn || !isCompletePage(page)) return;
    const inputs = page.entries.filter(e => e.turnId === turn && latestInput([e]));
    if (inputs.length === 1) return inputs[0];
  }
  // Accepted-only and recovery messages need not have a pending model pointer.
  // Only probe receipts for an ambiguous turn. Bound the work and fail closed
  // when a large directory prevents us from ruling out an automatic submission.
  private async possibleAutomatic(agent: string) {
    const dir = join(this.dir(agent), "messages");
    const files = await opendir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!files) return false;
    let checked = 0;
    for await (const file of files) {
      if (++checked > 16) return true;
      if (!file.name.endsWith(".json")) continue;
      const receipt = await readJson(join(dir, file.name)) as Receipt | null;
      if (receipt && !("user" in receipt)) return true;
    }
    return false;
  }
  private async origin(agent: string, turn: string, input: Entry) {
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
    const ticket = this.observation?.ticket(event);
    const terminal = event.turnId ? { turnId: event.turnId, kind: event.outcome.kind, observedAt: Date.now() } : undefined;
    return this.runForAgent(agent, signal => this.serial(modelLane(agent), async () => {
      const config = await this.settings().catch(() => undefined);
      const decide = (s: RecoverySettings, trace = false) => selectHookRule(s.hookRules, "completed", event.agent.provider, event.agent.workspaceId,
        { ...eventFields(event.agent), "turn.id": event.turnId, "outcome.kind": event.outcome.kind }, s.actionLists,
        undefined, undefined, trace ? this.observation?.evaluation(ticket) : undefined);
      const select = (s: RecoverySettings) => {
        const selection = decide(s);
        return selection.status === "matched" ? selection.rule : undefined;
      };
      const selection = config?.enabled && event.outcome.kind === "completed" ? decide(config, true) : undefined;
      const rule = selection?.status === "matched" ? selection.rule : undefined;
      if (rule && config && this.observation?.isCurrent(ticket)) this.observation.lowerPriority(ticket, config.hookRules.filter(r => r.event === "completed"), rule);
      const observedRule = rule && this.observation?.isCurrent(ticket) ? { ruleId: rule.id, revision: ruleVersion(rule, config!.actionLists) } : undefined;
      if (config?.enabled === false) this.observation?.recordFor(ticket, "disabled");
      else if (selection?.status === "budget-exhausted") this.observation?.recordFor(ticket, "budget-exhausted");
      else if (selection) this.observation?.recordFor(ticket, rule ? "selected" : "no-match", observedRule);
      // Settle earlier submissions even when their rule was subsequently removed.
      const model = await this.prompts.model(agent);
      if (event.turnId && (await readJson(this.prompts.terminalPath(agent, event.turnId)) ||
        await this.historyLedger.isAutomatic(this.dir(agent), event.turnId))) {
        this.observation?.recordFor(ticket, "deduplicated", observedRule);
        return true;
      }
      // A disabled rule can still receive the first terminal for a recovery message.
      let candidate = !!model.pending || this.busy(agent);
      if (!candidate && !rule && event.outcome.kind === "completed") {
        candidate = await this.possibleAutomatic(agent);
        if (!candidate) {
          if (selection?.status === "budget-exhausted") this.reportRuleBudget(session, "completed", agent, event.turnId);
          return false;
        }
      }
      let page = await this.read(session.page()).catch(() => undefined);
      let input = this.turnInput(event.turnId, page);
      const incomplete = () => !input || (!!model.pending && !messageIds(input).length);
      let deferred = !!terminal && incomplete() && (candidate || await this.possibleAutomatic(agent));
      for (const delay of [15, 45]) {
        if (!deferred) break;
        // Give the canonical projection a short bounded chance to acquire its turn
        // ID. Old automatic receipts alone must not discard a newly identifiable turn.
        await wait(delay, undefined, { signal }).catch(() => {});
        if (signal.aborted) return true;
        page = await bounded(session.page(), signal, 250).catch(() => undefined);
        if (signal.aborted) return true;
        input = this.turnInput(event.turnId, page);
        deferred = incomplete();
      }
      const origin = input && terminal && await this.origin(agent, terminal.turnId, input);
      const pending = await this.prompts.reconcile(session, model, page, terminal,
        origin && "user" in origin.receipt ? { seq: origin.input.seqEnd, issuedAt: origin.receipt.issuedAt } : undefined);
      if (pending?.prompt?.observedTurnId && pending.prompt.observedTurnId === event.turnId) return true;
      // Suppress fall-through without claiming a permanent turn or writing a
      // feedback dedup record. A later, identified user callback is still eligible.
      if (deferred) return true;
      if (origin && "recovery" in origin.receipt && terminal) {
        await rememberAutomaticTurn(this.store.directory, agent, terminal.turnId, "recovery");
        return true;
      }
      if (origin && "execution" in origin.receipt && terminal) {
        const raw = await readJson(this.path(agent, origin.receipt.execution));
        const parsed = raw ? executionSchema.safeParse(raw) : null;
        if (parsed?.success) {
          const record = parsed.data;
          if ((record.state === "pending" || record.state === "uncertain" || record.state === "settled") &&
              record.deliveryId && messageIds(origin.input).includes(record.deliveryId)) {
            // The current owner is reconciled above with epoch and cursor checks.
            // A late callback may only finish the corresponding older delivery.
            if (model.pending !== record.id) await this.prompts.finish(session, agent, model, record, terminal);
            return true;
          }
        }
        // An SDK-accepted or retired execution is not pending, but its turn is automatic.
        await rememberAutomaticTurn(this.store.directory, agent, terminal.turnId, origin.receipt.execution);
        return true;
      }
      if (selection?.status === "budget-exhausted") {
        this.reportRuleBudget(session, "completed", agent, event.turnId);
        return false;
      }
      if (!config || !rule || event.outcome.kind !== "completed") return false;
      const id = hash(JSON.stringify(["completed", agent, event.turnId ?? ["unidentified", page?.epoch, page?.window.maxSeq]]));
      const path = this.path(agent, id);
      if (await this.executionRecord(agent, id)) { this.observation?.recordFor(ticket, "deduplicated", observedRule); return false; }
      const list = boundList(rule, config.actionLists);
      const actions = hookActions(rule, config.actionLists);
      const record: Execution = { schemaVersion: 3, contract: snapshotContract("completed", agent, event.turnId, rule, actions, event.agent),
        cursor: page && { epoch: page.epoch, baselineSeq: page.window.maxSeq, inputSeq: origin?.input.seqEnd }, id, ruleId: rule.id, event: "completed", source: origin ? "user" : "unknown",
        turnId: event.turnId, configHash: ruleVersion(rule, config.actionLists), actionListId: list?.id, revision: list?.revision,
        state: "skipped", reason: "", updatedAt: Date.now(), startedAt: Date.now(), steps: actions.map((a, i) => ({ stepId: stepIdentity(a, i), type: a.type, completion: completionFor(a), state: "未提交" })) };
      this.observedExecutions.set(record, ticket ?? null);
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
          this.observation?.recordFor(ticket, "started", observedRule);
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
        this.observation?.recordFor(ticket, "started", observedRule);
        await runSuccessChain({
          session, store: this.store, tracker: this.prompts, actions: renderActions(actions, facts, "completed"),
          workspace: event.agent.workspaceId, sessionConfig: sessionConfigHash(snapshot), origin: { epoch: page.epoch, seq: origin.input.seqEnd },
          current, compact: this.compact, append,
          save: async row => { row.updatedAt = Date.now(); await writeAtomic(path, row); this.publishExecutionStatus(session, row); },
          receipt: delivery => writeAtomic(this.receipt(agent, delivery), { execution: id } satisfies Receipt),
          reserveNotify: limit => this.reserveNotificationAttempt(agent, rule.id, limit),
          runForAgent: work => this.runForAgent(agent, work),
          serial: work => this.serial(modelLane(agent), work),
          background: task => {
            this.tasks.add(task);
            void task.finally(() => this.tasks.delete(task)).catch(() => {});
          },
        }, model, record, 0, signal);
      } catch (error) {
        // A cleanup error after delivery must not overwrite a submitted journal.
        if (record.steps.some(step => step.submission)) throw error;
        return skip(error instanceof Error ? error.message : "无法执行成功规则");
      }
      return false;
    }));
  }

  async dispatch(event: HookEvent, agent: PluginHookAgent, identity: string, details: Facts,
    perform: Perform, ruleId?: string, session?: Session, origin?: { ticket?: ObservationTicket }) {
    if (agent.background || this.abort.signal.aborted) {
      if (agent.background && !origin) this.observation?.begin(agent.id, event, "background");
      return;
    }
    const ticket = origin ? origin.ticket : this.observation?.begin(agent.id, event);
    const lane = isRequestLaneEvent(event) ? requestLane(agent.id, identity) : agent.id;
    return this.runForAgent(agent.id, signal => this.serial(lane, async () => {
      let config: RecoverySettings;
      try {
        config = await this.settings();
      } catch (error) {
        if (!hasIndependentThresholds(event)) throw error;
        this.observation?.recordFor(ticket, "deferred", { reasonCode: "settings-unavailable" });
        return "settings-unavailable" as const;
      }
      if (!config.enabled || signal.aborted) {
        if (!config.enabled) this.observation?.recordFor(ticket, "disabled");
        return;
      }
      const facts = { ...eventFields(agent), ...details };
      const decide = (s: RecoverySettings, trace = false) => selectHookRule(s.hookRules, event, agent.provider, agent.workspaceId,
        facts, s.actionLists, ruleId, undefined, trace ? this.observation?.evaluation(ticket) : undefined);
      const selection = decide(config, true);
      if (selection.status === "budget-exhausted") this.reportRuleBudget(session, event, agent.id, identity);
      if (selection.status !== "matched") {
        this.observation?.recordFor(ticket, selection.status === "budget-exhausted" ? "budget-exhausted" : "no-match");
        return;
      }
      const rule = selection.rule;
      if (!ruleId && this.observation?.isCurrent(ticket)) this.observation.lowerPriority(ticket, config.hookRules.filter(r => r.event === event), rule);
      const observedRule = this.observation?.isCurrent(ticket) ? { ruleId: rule.id, revision: ruleVersion(rule, config.actionLists) } : undefined;
      this.observation?.recordFor(ticket, "selected", observedRule);
      // Earlier releases keyed one timeout delivery by the original turn/request ID.
      // Honor that receipt when upgrading to per-rule escalation identities.
      const previousIdentity = event === "slowTurn" ? details["turn.id"] : event === "slowRequest" ? details["request.id"] : undefined;
      if (ruleId && typeof previousIdentity === "string") {
        const previous = await this.executionRecord(agent.id, hash(JSON.stringify([agent.id, event, previousIdentity])));
        if (previous && previous.ruleId === rule.id) { this.observation?.recordFor(ticket, "deduplicated", observedRule); return; }
      }
      const id = hash(JSON.stringify([agent.id, event, identity]));
      const path = this.path(agent.id, id);
      if (await this.executionRecord(agent.id, id)) { this.observation?.recordFor(ticket, "deduplicated", observedRule); return; }
      const list = boundList(rule, config.actionLists);
      const actions = hookActions(rule, config.actionLists);
      const record: Execution = { schemaVersion: 3, contract: snapshotContract(event, agent.id, identity, rule, actions, agent), id, event, ruleId: rule.id, source: "event", actionListId: list?.id, revision: list?.revision,
        turnId: String(details["turn.id"] ?? "") || null, configHash: ruleVersion(rule, config.actionLists), startedAt: Date.now(), updatedAt: Date.now(),
        state: "pending", reason: "准备执行", steps: [] };
      this.observedExecutions.set(record, ticket ?? null);
      const response = actions.find(a => a.type === "permission");
      if (response) record.permission = {
        requestId: identity, decision: response.decision, option: response.option, submission: "not_sent",
      };
      this.observation?.recordFor(ticket, "started", observedRule);
      await this.executeSteps(agent.id, path, record, actions, facts, current => {
        const latest = decide(current);
        return latest.status === "matched" ? latest.rule : undefined;
      }, perform, signal, session);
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
    let finishStep: ReturnType<typeof startStepTimer> | undefined;
    let quota: NotificationQuota | undefined;
    let notificationInvoked = false;
    try {
      const invalidChain = chainIssue(record.event, actions);
      if (invalidChain) throw new Error(invalidChain);
      const rendered = renderActions(actions, facts, record.event);
      for (const [index, action] of rendered.entries()) {
        const step = record.steps[index];
        finishStep = undefined;
        notificationInvoked = false;
        const current = await this.settings();
        if (signal.aborted) throw new Error("已停止尚未提交的自动动作");
        const rule = winner(current);
        if (!current.enabled || !rule || ruleVersion(rule, current.actionLists) !== record.configHash) {
          record.reason = "规则已变更"; record.state = "skipped"; break;
        }
        if (action.type === "notify") {
          activeStep = step;
          prepareNotification(action, step.deliveryId!, current, record.event, agent);
          activeStep = undefined;
          if (action.maxPerHour !== undefined) {
            quota = await this.reserveNotificationAttempt(agent, rule.id, action.maxPerHour);
            if (!quota) {
              record.reason = step.state = NOTIFY_QUOTA_EXCEEDED; record.state = "skipped"; break;
            }
          }
        }
        record.state = "pending"; record.reason = step.state = "提交结果待确认";
        await save();
        const latest = await this.settings();
        if (signal.aborted) {
          step.state = "未提交";
          throw new Error("已停止尚未提交的自动动作");
        }
        const latestRule = winner(latest);
        if (!latest.enabled || !latestRule || ruleVersion(latestRule, latest.actionLists) !== record.configHash) {
          step.state = "未提交"; record.reason = "规则已变更"; record.state = "skipped"; break;
        }
        activeStep = step;
        if (action.type === "notify") prepareNotification(action, step.deliveryId!, latest, record.event, agent);
        notificationInvoked = action.type === "notify";
        finishStep = action.type === "permission" || isCompactAction(action) ? undefined : startStepTimer(step);
        const result = await perform(action, step.deliveryId!, latest, signal, async attempt => {
          if (!record.permission) throw new Error("缺少权限请求");
          record.permission.attempted = attempt;
          record.permission.submission = "unknown";
          await save();
        }, () => startStepTimer(step));
        quota = undefined;
        finishStep?.();
        const permissionDecision = typeof result !== "string" && result.permissionDecision;
        if (record.permission?.attempted && typeof result !== "string" && !permissionDecision) {
          record.permission.submission = result.state === "pending" ? "accepted" : "not_sent";
        }
        record.reason = step.state = typeof result === "string" ? result : result.reason;
        record.state = typeof result === "string" ? "confirmed" : result.state;
        if (record.state === "failed") step.failed = true;
        if (!permissionDecision && (record.state === "confirmed" || record.permission?.submission === "accepted")) step.submission = "accepted";
        if (record.state !== "confirmed") break;
        activeStep = undefined;
        if (index + 1 < actions.length) {
          record.state = "pending"; record.reason = "等待下一步"; await save();
        }
      }
    } catch (error) {
      if (notificationInvoked && !(error instanceof NotificationNotSent)) quota = undefined;
      finishStep?.();
      const unknown = error instanceof DeliveryUncertain;
      const finishedUnknown = unknown && activeStep !== undefined && isOrdinaryDeliveryExecution(record);
      record.state = finishedUnknown ? "uncertain" : unknown ? "pending" : signal.aborted ? "canceled" : "failed";
      if (finishedUnknown) record.deliveryFinishedUnconfirmed = true;
      record.reason = error instanceof Error ? error.message : "动作执行失败";
      if (activeStep) {
        activeStep.state = record.reason;
        if (error instanceof DeliveryUncertain) activeStep.submission = "unknown";
        if (record.state === "failed" && error instanceof ActionFailed) activeStep.failed = true;
      }
    } finally { await refundNotificationQuota(quota); }
    await save();
  }

  private reportRuleBudget(session: Session | undefined, event: string, agentId: string, identity: string | null) {
    if (!session?.publishHookExecution) { console.warn(REGEX_BUDGET_REASON, { event }); return; }
    publishHookExecutionSafely(session, {
      executionId: hash(JSON.stringify(["regex-budget", event, agentId, identity])),
      state: "skipped", updatedAt: Date.now(), summary: REGEX_BUDGET_REASON,
    });
  }

  private publishExecutionStatus(session: Session | undefined, record: Execution, stateOverride?: import("../shared/contracts").HookExecutionStatus["state"]) {
    if (session && this.observation?.isActive(session.id) && record.state !== "pending") {
      const state = hookExecutionStatusForRecord(record, stateOverride).state;
      const details = { ruleId: record.ruleId, revision: record.configHash, result: state };
      const ticket = this.observedExecutions.get(record);
      if (ticket) this.observation.recordFor(ticket, "terminal", details);
      else if (ticket === undefined) this.observation.record(session.id, record.event, "terminal", details);
    }
    if (!session?.publishHookExecution) return;
    publishHookExecutionSafely(session, hookExecutionStatusForRecord(record, stateOverride));
  }

  async reserveNotification(agent: string, rule: string, limit: number) {
    return !!await this.reserveNotificationAttempt(agent, rule, limit);
  }

  reserveNotificationAttempt(scope: string | { workspaceId: string }, rule: string, limit: number): Promise<NotificationQuota | undefined> {
    const file = "notify-" + hash(rule) + ".json";
    const scopeKey = typeof scope === "string" ? scope : JSON.stringify(["workspace", scope.workspaceId]);
    const path = join(this.dir(scopeKey), file);
    const lane = notificationLane(hash(scopeKey), file);
    return this.serial(lane, async () => {
      const now = Date.now();
      const times = ((await readJson(path) ?? []) as number[]).filter(at => now - at < NOTIFY_WINDOW_MS);
      if (times.length >= limit) return;
      // Keep the rollback-compatible number[] format while distinguishing
      // simultaneous reservations so a refund cannot remove another attempt.
      let at = now;
      while (times.includes(at)) at++;
      await writeAtomic(path, [...times, at]);
      let refunded = false;
      return { refund: () => this.serial(lane, async () => {
        if (refunded) return;
        const latest = (await readJson(path) ?? []) as number[];
        const index = latest.indexOf(at);
        if (index !== -1) await writeAtomic(path, latest.filter((_, i) => i !== index));
        refunded = true;
      }) };
    });
  }

  async hasFailureFeedback(agent: string, incident: string) { return !!(await this.executionRecord(agent, incident)); }

  async failed(agent: string, id: string, turnId: string | null, rule: RecoveryRule, config: RecoverySettings, facts: Facts,
    winner: (settings: RecoverySettings) => RecoveryRule | undefined, append: (id: string, text: string) => Promise<void>, signal: AbortSignal, session?: Session, ticket?: ObservationTicket) {
    const path = this.path(agent, id);
    const list = boundList(rule, config.actionLists);
    const record: Execution = { schemaVersion: 3, contract: snapshotContract("failed", agent, turnId ?? id, rule, list?.actions ?? rule.actions, {
      provider: typeof facts.provider === "string" ? facts.provider : undefined,
      workspaceId: typeof facts["workspace.id"] === "string" ? facts["workspace.id"] : null }), id, event: "failed", source: "event", turnId, ruleId: rule.id, actionListId: list?.id,
      revision: list?.revision, configHash: ruleVersion(rule, config.actionLists), startedAt: Date.now(), updatedAt: Date.now(),
      state: "pending", reason: "", steps: [] };
    this.observedExecutions.set(record, ticket ?? null);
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

  async beforeCreate(request: PluginHookRequests["agent.create.before"]) {
    if (request.config.internal || !request.workspaceId) return;
    const settings = await this.settings();
    if (!settings.enabled || this.abort.signal.aborted) return;
    const facts = {
      ...eventFields({ ...request.config, workspaceId: request.workspaceId, metadata: request.metadata }),
      ...projectFields(request, eventSpecificKeys("creating"), "creating"),
    };
    const selection = selectHookRule(settings.hookRules, "creating", request.config.provider,
      request.workspaceId, facts, settings.actionLists);
    if (selection.status === "budget-exhausted") throw new Error(REGEX_BUDGET_REASON);
    if (selection.status !== "matched") return;

    const actions = hookActions(selection.rule, settings.actionLists);
    const result = { ...request, config: { ...request.config } };
    for (const action of renderActions(actions, facts, "creating")) {
      switch (action.type) {
        case "config":
          result.config[action.key] = action.value;
          break;
        case "env":
          result.env = { ...result.env, [action.key]: action.value };
          break;
        case "mcp":
          result.config.mcpServers = withMcpTarget(result.config.mcpServers, settings, action.target);
          break;
        case "metadata.set":
          result.metadata = applyInitialMetadata(result.metadata, action);
          break;
        default:
          throw new Error("创建前的动作无效");
      }
    }
    return result;
  }

  async beforeMessage(request: PluginAgentMessageBeforeRequest): Promise<PluginHookResult<"agent.message.before">> {
    const settings = await this.settings();
    if (!settings.enabled || this.abort.signal.aborted) return;
    const facts = projectFields({ request }, fieldKeys("message"), "message");
    const selection = selectHookRule(settings.hookRules, "message", request.agent.provider,
      request.agent.workspaceId, facts, settings.actionLists);
    if (selection.status === "budget-exhausted") throw new Error(REGEX_BUDGET_REASON);
    if (selection.status !== "matched") return;

    const actions = hookActions(selection.rule, settings.actionLists);
    const [decision] = renderActions(actions, facts, "message");
    if (decision.type !== "message") throw new Error("消息发送前需要放行或拒绝决策");
    if (decision.decision === "allow") return { type: "allow" };
    return { type: "deny", message: decision.reason || undefined };
  }

  async open(request: PluginSessionOpenRequest, session?: Session) {
    if (request.background || request.reason === "import" || request.purpose !== "interactive" || this.abort.signal.aborted) return;
    const event = request.reason;
    const config = await this.settings();
    const facts = eventFields(request);
    if (!config.enabled) return;
    const selection = selectHookRule(config.hookRules, event, request.provider, request.workspaceId, facts, config.actionLists);
    if (selection.status === "budget-exhausted") {
      this.reportRuleBudget(session, event, request.agentId, null);
      const stoppedAt = config.hookRules.findIndex(rule => rule.id === selection.ruleId);
      const wrapPending = config.hookRules.slice(stoppedAt).some(rule => {
        if (!rule.enabled || rule.event !== event) return false;
        if (!ruleInScope(rule, request.provider, request.workspaceId)) return false;
        return hookActions(rule, config.actionLists).some(action => action.type === "wrap");
      });
      if (wrapPending) throw new Error(REGEX_BUDGET_REASON);
      return;
    }
    if (selection.status !== "matched") return;
    const rule = selection.rule;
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
    let finishStep: ReturnType<typeof startStepTimer> | undefined;
    try {
      await save();
      const rendered = renderActions(actions, facts, event);
      const invalidChain = chainIssue(event, rendered);
      if (invalidChain) throw new Error(invalidChain);
      for (const [i, action] of rendered.entries()) {
        finishStep = startStepTimer(record.steps[i]);
        switch (action.type) {
          case "instruction": result = { ...result, appendSystemPrompt: [...new Set([...(result.appendSystemPrompt ?? []), action.text])] }; break;
          case "env": result = { ...result, env: { ...result.env, [action.key]: action.value } }; break;
          case "wrap":
            result = { ...result, wrap: [action.executable, ...action.args] };
            break;
          case "tool": {
            const tool = this.builtinTool(action.name);
            result = { ...result, tools: [...result.tools.filter(t => t.name !== tool.name), tool] };
            break;
          }
          case "mcp": {
            result = { ...result, mcpServers: withMcpTarget(result.mcpServers, config, action.target) };
            break;
          }
          default: throw new Error("启动事件的动作无效");
        }
        finishStep();
        record.steps[i].state = "已加入请求";
        if (i + 1 < rendered.length) record.reason = "等待下一步";
        await save();
      }
      record.state = "confirmed"; record.reason = "已加入本次启动请求";
    } catch (e) {
      finishStep?.();
      record.state = "skipped"; record.reason = (e as Error).message;
      for (const step of record.steps) {
        step.state = "未应用";
        delete step.durationMs;
      }
      result = request;
    }
    await save();
    if (record.state === "skipped" && actions.some(action => action.type === "wrap")) {
      throw new Error("无法应用启动包装程序：" + record.reason);
    }
    return result;
  }
}
