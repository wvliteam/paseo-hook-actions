import { randomUUID } from "node:crypto";
import { DEFAULT_RECOVERY_RULES, matchesRuleError } from "../shared/rules";
import { readField, requestFieldKeys, requestKinds, type Facts } from "../shared/event-catalog";
import type { ObservationEntry, ObservationSample, ObservationState } from "../shared/rule-observation";
import type { TurnEvent } from "./types";

const OFF = { state: "off", startedAt: null, expiresAt: null, entries: [] } as const;
type Group = { entries: ObservationEntry[] };
type Window = { id: string; startedAt: number; expiresAt: number; groups: Map<number, Group>; samples: Map<number, ObservationEntry>; timer?: ReturnType<typeof setTimeout> };
type Details = Pick<ObservationEntry, "ruleId" | "revision" | "reasonCode" | "reason" | "result" | "sample">;

export type ObservationTicket = { agentId: string; event: string; windowId: string; correlation: number };

type ObservedAgent = TurnEvent["agent"];

function sampleScope(agent: ObservedAgent) {
  const token = (value: unknown, max: number) => typeof value === "string" &&
    value.length <= max && /^[a-zA-Z0-9_.:-]+$/.test(value) ? value : undefined;
  return {
    provider: token(agent.provider, 64),
    workspaceId: token(agent.workspaceId, 128),
  };
}

function requestSample(agent: ObservedAgent, event: "permission" | "slowRequest", facts: Facts): ObservationSample | undefined {
  const requestKind = requestKinds.find(kind => kind === facts["request.kind"]);
  if (!requestKind) return;
  if (requestFieldKeys.some(key => readField(event, key, facts).status === "invalid")) return;
  return { event, ...sampleScope(agent), hasTurn: false, requestKind };
}

export class RuleObservation {
  private windows = new Map<string, Window>();
  private nextId = 0;
  private nextCorrelation = 0;
  private turns = new WeakMap<TurnEvent, ObservationTicket>();
  constructor(private now = Date.now, private ttl = 5 * 60_000,
    private maxSessions = 8, private maxEntries = 50, private maxSamples = 12) {}

  private current(agentId: string): Window | undefined {
    const now = this.now();
    for (const [id, window] of this.windows) {
      if (now >= window.expiresAt) this.remove(id);
    }
    return this.windows.get(agentId);
  }

  private remove(agentId: string) {
    const timer = this.windows.get(agentId)?.timer;
    if (timer) clearTimeout(timer);
    this.windows.delete(agentId);
  }

  update(agentId: string, operation: "read" | "start" | "stop"): ObservationState {
    let window = this.current(agentId);
    if (operation === "stop") { this.remove(agentId); return { ...OFF, entries: [] }; }
    if (operation === "start" && !window) {
      if (this.windows.size >= this.maxSessions) return { ...OFF, state: "capacity", entries: [] };
      const now = this.now();
      window = { id: randomUUID(), startedAt: now, expiresAt: now + this.ttl, groups: new Map(), samples: new Map() };
      const own = window;
      own.timer = setTimeout(() => { if (this.windows.get(agentId) === own) this.remove(agentId); }, this.ttl);
      own.timer.unref();
      this.windows.set(agentId, own);
    }
    return window ? { state: "active", windowId: window.id, startedAt: window.startedAt, expiresAt: window.expiresAt,
      entries: structuredClone([...window.groups.values()].flatMap(group => group.entries).sort((a, b) => a.id - b.id)),
      samples: structuredClone([...window.samples.values()]),
    } : { ...OFF, entries: [] };
  }

  isActive(agentId: string) { return this.windows.size > 0 && Boolean(this.current(agentId)); }

  begin(agentId: string, event: string, decision: "received" | "background" = "received", details?: Details) {
    if (this.windows.size === 0) return;
    const window = this.current(agentId);
    if (!window) return;
    const ticket: ObservationTicket = { agentId, event, windowId: window.id, correlation: ++this.nextCorrelation };
    window.groups.set(ticket.correlation, { entries: [] });
    this.recordFor(ticket, decision, details);
    return ticket;
  }

  ticket(event: TurnEvent) { return this.turns.get(event); }

  isCurrent(ticket?: ObservationTicket): ticket is ObservationTicket {
    return !!ticket && this.windows.size > 0 && this.current(ticket.agentId)?.id === ticket.windowId;
  }

  recordFor(ticket: ObservationTicket | undefined, decision: ObservationEntry["decision"], details?: Details) {
    if (!this.isCurrent(ticket)) return;
    const window = this.current(ticket.agentId);
    if (!window) return;
    if (!window.groups.has(ticket.correlation)) {
      if (decision === "terminal") this.record(ticket.agentId, ticket.event, decision, details);
      return;
    }
    this.record(ticket.agentId, ticket.event, decision, details, ticket.correlation);
  }

  record(agentId: string, event: string, decision: ObservationEntry["decision"], details: Details = {}, correlation?: number) {
    if (this.windows.size === 0) return;
    const window = this.current(agentId);
    if (!window) return;
    const id = ++this.nextId;
    const row: ObservationEntry = {
      id, at: this.now(), event: event.slice(0, 80), decision, correlation, reasonCode: details.reasonCode,
      ruleId: details.ruleId?.slice(0, 256), revision: details.revision?.slice(0, 128),
      reason: details.reason?.slice(0, 160), result: details.result?.slice(0, 30), sample: details.sample,
    };
    const key = correlation ?? -id;
    const group = window.groups.get(key) ?? { entries: [] };
    window.groups.set(key, group);
    group.entries.push(row);
    if (group.entries.length > Math.min(8, this.maxEntries)) {
      // Keep the arrival anchor and most recent observations; never recreate an evicted group.
      group.entries.splice(this.maxEntries === 1 ? 0 : 1, 1);
    }
    const count = () => [...window.groups.values()].reduce((n, value) => n + value.entries.length, 0);
    while (count() > this.maxEntries) {
      const oldest = window.groups.keys().next();
      if (oldest.done) break;
      window.groups.delete(oldest.value);
    }
    if (row.sample && correlation !== undefined) {
      window.samples.set(correlation, row);
      while (window.samples.size > this.maxSamples) {
        const oldest = window.samples.keys().next();
        if (oldest.done) break;
        const evicted = window.samples.get(oldest.value);
        if (evicted) delete evicted.sample;
        window.samples.delete(oldest.value);
      }
    }
  }

  evaluation(ticket: ObservationTicket | undefined) {
    if (!this.isCurrent(ticket)) return;
    return (rule: { id: string }, result: { matches: boolean; reason?: string; budgetExhausted?: true }) => {
      if (!result.matches && !result.budgetExhausted) {
        this.recordFor(ticket, "rule-skipped", { ruleId: rule.id, reason: result.reason?.slice(0, 160) });
      }
    };
  }

  lowerPriority<T extends { id: string; enabled: boolean }>(ticket: ObservationTicket | undefined, rules: readonly T[], winner: T) {
    if (!this.isCurrent(ticket)) return;
    const index = rules.findIndex(rule => rule.id === winner.id);
    if (index < 0) return;
    for (const rule of rules.slice(index + 1)) {
      if (rule.enabled) this.recordFor(ticket, "lower-priority", { ruleId: rule.id });
    }
  }

  permission(agent: ObservedAgent, facts?: Facts) {
    if (typeof agent?.id !== "string" || !this.isActive(agent.id)) return;
    if (agent.background) return this.begin(agent.id, "permission", "background");
    const sample = facts && requestSample(agent, "permission", facts);
    return this.begin(agent.id, "permission", "received", { sample });
  }

  reminder(agent: ObservedAgent, event: "slowRequest" | "slowTurn", facts: Facts) {
    if (!this.isActive(agent.id)) return;
    const waitMinutes = facts["wait.minutes"];
    if (typeof waitMinutes !== "number" || !Number.isFinite(waitMinutes) || waitMinutes < 0) return this.begin(agent.id, event);
    const sample: ObservationSample | undefined = event === "slowTurn"
      ? { event, ...sampleScope(agent), hasTurn: Boolean(facts["turn.id"]) }
      : requestSample(agent, event, facts);
    if (sample) sample.waitMinutes = waitMinutes;
    return this.begin(agent.id, event, "received", { sample });
  }

  turn(event: TurnEvent) {
    if (this.windows.size === 0 || !this.current(event.agent.id) || this.turns.has(event)) return;
    if (event.agent.background) {
      this.begin(event.agent.id, event.outcome.kind, "background");
      return;
    }
    const kind = event.outcome.kind;
    if (kind !== "failed" && kind !== "completed") {
      this.begin(event.agent.id, "turn.after");
      return;
    }
    const code = event.outcome.kind === "failed" ? event.outcome.error.code : undefined;
    const sample: ObservationSample = {
      event: kind, hasTurn: Boolean(event.turnId), ...sampleScope(event.agent),
      // Only this documented, canonical code is admitted; never retain an
      // arbitrary provider-supplied string or derive an error from raw text.
      errorCode: code === "session_turn_limit_exceeded" ? code : undefined,
      limitCodeEvidence: kind === "failed" ? { semantics: "codex-limit-legacy-token-v1", status: "unverified" } : undefined,
    };
    const ticket = this.begin(event.agent.id, kind, "received", { sample });
    if (ticket) this.turns.set(event, ticket);
  }

  backfillLimitCode(ticket: ObservationTicket | undefined,
    candidates: readonly { code?: string; message: string }[], provider: string) {
    if (!this.isCurrent(ticket)) return;
    const row = this.current(ticket.agentId)?.samples.get(ticket.correlation);
    if (!row?.sample || row.sample.event !== "failed" || provider !== "codex") return;
    // candidates[1] exists only after the existing correlatedFailure has proven
    // that the live lastError and callback refer to the same failure.
    if (row.sample.limitCodeEvidence?.status !== "unverified") return;
    const complete = candidates.length === 2 && candidates.every(candidate =>
      candidate.message.length > 0 && candidate.message.length <= 65_536);
    if (!complete) return;
    const baseline = DEFAULT_RECOVERY_RULES[0]!;
    const matched = candidates.some(candidate => matchesRuleError(baseline, candidate));
    row.sample.limitCodeEvidence = { semantics: "codex-limit-legacy-token-v1",
      status: matched ? "matched" : "not-matched" };
  }

  clear() { for (const id of this.windows.keys()) this.remove(id); }
}
