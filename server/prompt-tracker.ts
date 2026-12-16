import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { PaseoApi } from "./sdk-types";
import type { RecoverySettings } from "../shared/contracts";
import { executionSchema, type Execution } from "../shared/hook-actions";
import { assertIdle, bounded, latestInput } from "./recovery";
import { hash, writeAtomic } from "./store";
import type { Entry, Page, Session, TurnEvent } from "./types";
import { hookExecutionStatusForRecord, publishHookExecutionSafely } from "./paseo-session";
import { recordPromptDuration } from "./step-duration";

export type Model = { agentId?: string; pending: string | null; attempts: { at: number; rule: string; execution?: string; stepId?: string }[] };
type Outcome = { turnId: string; kind: TurnEvent["outcome"]["kind"]; observedAt?: number };
type Watched = { id: string; delivery?: string; close(): void; ready: Promise<unknown> };
export async function readJson(path: string): Promise<unknown> {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
export function messageIds(entry: Pick<Entry, "item">) {
  const item = entry.item;
  if (item.type === "user_message") return [item.clientMessageId, item.messageId].filter((id): id is string => !!id);
  if (item.type === "tool_call" && item.agentMessage?.event === "message" && item.callId.startsWith("paseo-agent-message:")) return [item.callId.slice("paseo-agent-message:".length)];
  return [];
}
export function isCompletePage(page?: Page, { allowNewer = false }: { allowNewer?: boolean } = {}): page is Page {
  return !!page && !page.error && !page.reset && !page.gap && !page.staleCursor && (allowNewer || !page.hasNewer);
}
const usable = (page?: Page): page is Page => isCompletePage(page);

function activeStep(row: Execution) {
  return row.steps.find(step => step.deliveryId === row.deliveryId) ?? row.steps[0];
}

function automaticTurnPath(directory: string, agent: string, turn: string) {
  return join(directory, "hooks", hash(agent), "automatic-turns", hash(turn) + ".json");
}

// Receipts expire. The turn marker survives their cleanup, including after compaction.
export function rememberAutomaticTurn(directory: string, agent: string, turn: string, owner: string) {
  return writeAtomic(automaticTurnPath(directory, agent, turn), owner);
}

type NextStep = { execution: string; delivery: string; run: (model: Model, row: Execution) => Promise<void> };
export class PromptTracker {
  private nextSteps = new Map<string, NextStep>();
  continueAfter(agent: string, execution: string, delivery: string, run: NextStep["run"]) {
    this.nextSteps.set(agent, { execution, delivery, run });
  }
  cancelFor(agent: string, row: Execution, expected = this.nextSteps.get(agent)) {
    if (!expected || expected.execution !== row.id || expected.delivery !== row.deliveryId ||
        this.nextSteps.get(agent) !== expected) return false;
    return this.nextSteps.delete(agent);
  }
  cancelNext(agent: string) { this.nextSteps.delete(agent); }
  cancelAllNext() { this.nextSteps.clear(); }
  private restoring?: Promise<void>;
  private watches = new Map<string, Watched>();
  constructor(private directory: string, private settings: () => Promise<RecoverySettings>,
    private serial: <T>(agent: string, work: () => Promise<T>) => Promise<T>, private lifetime: AbortSignal) {}

  dir(agent: string) { return join(this.directory, "hooks", hash(agent)); }
  path(agent: string, id: string) { return join(this.dir(agent), "runs", hash(id) + ".json"); }
  terminalPath(agent: string, turn: string) { return automaticTurnPath(this.directory, agent, turn); }
  async model(agent: string): Promise<Model> {
    return (await readJson(join(this.dir(agent), "model.json")) as Model | null) ?? { pending: null, attempts: [] };
  }
  async pending(agent: string) {
    const model = await this.model(agent);
    return model.pending ? executionSchema.parse(await readJson(this.path(agent, model.pending))) : undefined;
  }
  saveModel(agent: string, model: Model) { return writeAtomic(join(this.dir(agent), "model.json"), { ...model, agentId: agent }); }
  private save(agent: string, row: Execution) {
    row.updatedAt = Date.now();
    return writeAtomic(this.path(agent, row.id), row);
  }
  private publishExecutionStatus(session: Session, row: Execution) {
    if (!session.publishHookExecution) return;
    publishHookExecutionSafely(session, hookExecutionStatusForRecord(row));
  }
  close(agent: string, id: string, delivery?: string) {
    const watch = this.watches.get(agent);
    if (watch?.id !== id || (delivery && watch.delivery !== delivery)) return;
    this.watches.get(agent)!.close();
    this.watches.delete(agent);
  }
  stop() { this.cancelAllNext(); for (const watch of this.watches.values()) watch.close(); this.watches.clear(); }

  // Subscribe before send; native turn events can arrive even when the send acknowledgement is lost.
  watch(session: Session, row: Execution) {
    const agent = session.id;
    const existing = this.watches.get(agent);
    const delivery = row.deliveryId;
    if (existing?.id === row.id && existing.delivery === delivery) return existing.ready;
    if (this.lifetime.aborted || row.state !== "pending") return;
    this.watches.get(agent)?.close();
    const update = (outcome?: Outcome, expired = false) => {
      // A host can deliver a callback it captured before subscription.close().
      if (this.lifetime.aborted) return;
      void this.serial(agent, async () => {
        const model = await this.model(agent);
        if (model.pending !== row.id || this.lifetime.aborted) { this.close(agent, row.id, delivery); return; }
        if (this.watches.get(agent)?.delivery !== delivery) return;
        if (expired) await this.reconcile(session, model);
        if (!model.pending) return;
        await this.reconcile(session, model, await this.page(session), outcome);
      }).catch(() => {});
    };
    const timer = setTimeout(() => update(undefined, true), Math.max(0, row.prompt!.deadlineAt - Date.now()));
    timer.unref();
    let subscription: ReturnType<Session["observe"]> | undefined;
    try {
      subscription = session.observe(live => {
        if (live.agentId !== agent) return;
        const event = live.event;
        if (event.type === "timeline" && delivery && messageIds(event).includes(delivery)) update();
        else if ((event.type === "turn_completed" || event.type === "turn_failed" || event.type === "turn_canceled") && event.turnId) {
          update({ turnId: event.turnId, kind: event.type === "turn_completed" ? "completed" : event.type === "turn_failed" ? "failed" : "canceled", observedAt: Date.now() });
        }
      });
    } catch { /* The lifecycle hook and deadline still reconcile the record. */ }
    const ready = subscription ? bounded(subscription.ready, this.lifetime).catch(() => {}) : Promise.resolve();
    this.watches.set(agent, { id: row.id, delivery, ready, close: () => { clearTimeout(timer); subscription?.close(); } });
    return ready;
  }

  private page(session: Session) {
    return bounded(session.page(), this.lifetime).catch(() => undefined);
  }

  // All mutations of the execution and model pointer run under the same agent journal lock.
  async reconcile(session: Session, model: Model, page?: Page, outcome?: Outcome, verifiedUser?: { seq: number; issuedAt?: number }) {
    const agent = session.id;
    if (!model.pending) return;
    const row = executionSchema.parse(await readJson(this.path(agent, model.pending)));
    if (!model.agentId) {
      model.agentId = agent;
      await this.saveModel(agent, model);
    }
    const step = activeStep(row);
    const reservedOnly = row.schemaVersion !== undefined && row.schemaVersion >= 2 && !step?.submission;
    if (reservedOnly || (row.state !== "pending" && row.state !== "uncertain")) {
      if (reservedOnly) {
        model.attempts = model.attempts.filter(a => a.execution !== row.id || (a.stepId && a.stepId !== step?.stepId));
        row.state = "skipped"; row.reason = "已停止尚未提交的提示";
        if (step) step.state = "未提交";
        await this.save(agent, row);
      }
      model.pending = null;
      await this.saveModel(agent, model);
      this.close(agent, row.id, row.deliveryId);
      return;
    }
    const previous = JSON.stringify([row.prompt, row.state]);
    if (!row.prompt) {
      const timeout = await this.settings().then(s => s.resumeObservationTimeoutMs, () => 0);
      row.prompt = { deadlineAt: row.startedAt + timeout };
    }
    const evidence = row.prompt;
    if (usable(page) && (!evidence.epoch || evidence.epoch === page.epoch)) {
      // Older journals only have a unique delivery ID and the triggering turn.
      if (!evidence.epoch) {
        evidence.epoch = page.epoch;
        evidence.baselineSeq = latestInput(page.entries.filter(e => e.turnId === row.turnId))?.seqEnd;
      }
      const own = page.entries.filter(e => e.turnId && e.turnId !== row.turnId && e.seqEnd > (evidence.baselineSeq ?? -1) &&
        row.deliveryId && messageIds(e).includes(row.deliveryId));
      if (own.length === 1 && page.entries.filter(e => e.turnId === own[0].turnId && latestInput([e])).length === 1) {
        evidence.observedTurnId = own[0].turnId;
        if (step) step.observation = { epoch: page.epoch, baselineSeq: evidence.baselineSeq, inputSeq: own[0].seqEnd, turnId: own[0].turnId };
      }
    }
    if (usable(page) && outcome?.kind === "completed" && outcome.turnId !== row.turnId && verifiedUser) {
      const newerInput = page.epoch === evidence.epoch && evidence.baselineSeq !== undefined && verifiedUser.seq > evidence.baselineSeq;
      if (newerInput || (verifiedUser.issuedAt ?? 0) > row.startedAt) {
        evidence.laterUserTurnId = outcome.turnId;
        evidence.laterUserEpoch = page.epoch;
      }
    }
    // A terminal callback can arrive before the canonical input has acquired its turn ID.
    const sameTimeline = !page || (usable(page) && page.epoch === evidence.epoch);
    if (sameTimeline && outcome && outcome.turnId !== row.turnId && !verifiedUser &&
        !evidence.outcomes?.some(o => o.turnId === outcome.turnId)) {
      evidence.outcomes = [...(evidence.outcomes ?? []), outcome].slice(-8);
    }
    const terminal = evidence.outcomes?.find(entry => entry.turnId === evidence.observedTurnId);
    if (terminal && sameTimeline) {
      if (Date.now() >= evidence.deadlineAt) this.cancelFor(agent, row);
      await this.finish(session, agent, model, row, terminal);
      return row;
    }
    if (Date.now() >= evidence.deadlineAt && row.state === "pending") {
      this.cancelFor(agent, row);
      row.state = "uncertain";
      row.reason = step.state = "成功提示观察已超时，提交结果待核对";
      recordPromptDuration(row, step, evidence.deadlineAt);
    }
    if (JSON.stringify([row.prompt, row.state]) !== previous) {
      await this.save(agent, row);
      this.publishExecutionStatus(session, row);
    }
    if (row.state === "uncertain") this.close(agent, row.id, row.deliveryId);
    else this.watch(session, row);
    return row;
  }

  async finish(session: Session, agent: string, model: Model, row: Execution, terminal: Outcome) {
    this.close(agent, row.id, row.deliveryId);
    const step = activeStep(row);
    if (terminal.observedAt !== undefined && step.completion !== "accepted") {
      recordPromptDuration(row, step, terminal.observedAt);
    }
    step.observation = { ...step.observation, epoch: row.prompt?.epoch, baselineSeq: row.prompt?.baselineSeq,
      turnId: terminal.turnId, outcome: terminal.kind };
    // A terminal tied to the owned delivery proves submission even when the
    // SDK acknowledgement itself was lost.
    step.submission = "accepted";
    if (terminal.kind === "failed") step.failed = true;
    const hasNext = row.steps.indexOf(step) + 1 < row.steps.length;
    const next = this.nextSteps.get(agent);
    row.state = terminal.kind === "completed" ? "confirmed" : terminal.kind === "failed" ? "failed" : "canceled";
    if (row.prompt) { row.prompt.observedTurnId = terminal.turnId; delete row.prompt.outcomes; }
    step.state = row.reason = row.state === "confirmed" ? "自动轮次已完成" : row.state === "failed" ? "自动轮次失败" : "自动轮次已取消";
    if (hasNext && terminal.kind === "completed") {
      row.state = "settled";
      row.reason = "本步骤轮次已完成，剩余步骤已停止";
    }
    await this.save(agent, row);
    this.publishExecutionStatus(session, row);
    await rememberAutomaticTurn(this.directory, agent, terminal.turnId, row.id);
    // A late callback from an explicitly released run must not take a newer continuation.
    const claimed = next && this.cancelFor(agent, row, next);
    if (claimed && hasNext && terminal.kind === "completed" && model.pending === row.id && !this.lifetime.aborted) {
      await next.run(model, row);
      return;
    }
    if (model.pending === row.id) { model.pending = null; await this.saveModel(agent, model); }
  }

  async inspect(session: Session, action?: "cancel" | { release: string }) {
    const agent = session.id;
    if (!(await this.model(agent)).pending) return;
    return this.serial(agent, async () => {
      const model = await this.model(agent);
      if (!model.pending || (typeof action === "object" && model.pending !== action.release)) return;
      const page = await this.page(session);
      const row = await this.reconcile(session, model, page);
      if (!row || !model.pending) return;
      if (action === "cancel") {
        this.cancelFor(agent, row);
        this.close(agent, row.id, row.deliveryId);
        const step = activeStep(row);
        row.state = "uncertain";
        row.reason = step.state = "成功提示观察已取消，提交结果待核对";
        if (step.durationMs === undefined) recordPromptDuration(row, step);
        await this.save(agent, row);
        this.publishExecutionStatus(session, row);
      } else if (typeof action === "object") {
        const live = await bounded(session.snapshot(), this.lifetime);
        assertIdle(live);
        const ownTurn = usable(page) && page.epoch === row.prompt?.epoch && row.prompt?.observedTurnId;
        const laterTurn = usable(page) && page.epoch === row.prompt?.laterUserEpoch && row.prompt?.laterUserTurnId;
        if (live.id !== agent || !["idle", "error", "closed"].includes(live.status) || !(ownTurn || laterTurn)) {
          throw new Error("缺少可核对的轮次证据。请检查原会话，或完成一次带来源凭据的用户轮次后再解除占用。");
        }
        // Releasing ownership establishes neither successful completion nor retraction of the sent prompt.
        this.cancelFor(agent, row);
        this.close(agent, row.id, row.deliveryId);
        row.state = "settled"; row.reason = activeStep(row).state = "已人工核对并解除占用，原轮次结果未知";
        await this.save(agent, row);
        this.publishExecutionStatus(session, row);
        model.pending = null; await this.saveModel(agent, model);
      }
      return row;
    });
  }

  restore(sessionFor: (id: string) => Session, agents?: PaseoApi["agents"]) {
    this.restoring ??= this.restoreRecords(sessionFor, agents).catch(error => { this.restoring = undefined; throw error; });
    return this.restoring;
  }
  private async restoreRecords(sessionFor: (id: string) => Session, agents?: PaseoApi["agents"]) {
    const root = join(this.directory, "hooks");
    const dirs = await readdir(root).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return []; throw e; });
    const legacy = new Set<string>();
    for (const dir of dirs.filter(name => /^[a-f0-9]{64}$/.test(name))) {
      if (this.lifetime.aborted) return;
      try {
        const model = await readJson(join(root, dir, "model.json")) as Model | null;
        if (!model?.pending) continue;
        if (!model.agentId) legacy.add(dir);
        else if (hash(model.agentId) === dir) await this.inspect(sessionFor(model.agentId));
      } catch { console.error("Unable to reconcile hook prompt journal", { directory: dir }); }
    }
    // Old ledgers store only a hash of the agent ID. Match them to daemon IDs once;
    // if the agent is unavailable, its first inspect/turn can still recover the journal.
    let cursor: string | undefined;
    while (legacy.size && agents && !this.lifetime.aborted) {
      const page = await bounded(agents.list({ page: { cursor, limit: 100 }, signal: this.lifetime }), this.lifetime).catch(() => undefined);
      if (!page) break;
      for (const { agent } of page.entries) {
        if (legacy.delete(hash(agent.id))) await this.inspect(sessionFor(agent.id));
      }
      if (!page.pageInfo.nextCursor || page.pageInfo.nextCursor === cursor) break;
      cursor = page.pageInfo.nextCursor;
    }
  }
}
