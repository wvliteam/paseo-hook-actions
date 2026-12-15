import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { hash, writeAtomic } from "./store";

const dedupEntrySchema = z.strictObject({
  ruleId: z.string().min(1).max(128),
  event: z.string().min(1).max(64),
  at: z.number().finite().nonnegative(),
});
const dedupLedgerSchema = z.record(z.string().min(1).max(256), dedupEntrySchema);
const compactLedgerSchema = z.strictObject({ version: z.literal(2), executions: z.record(z.string().min(1).max(256), z.string().min(1).max(128)) });
type DedupLedger = Record<string, { ruleId: string; event?: string; at?: number }>;
const automaticLedgerSchema = z.strictObject({ version: z.literal(1), turns: z.array(z.string().regex(/^[a-f0-9]{64}$/)) });
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
export class DedupLedgerError extends Error {
  constructor(message = "去重账本不可读或已损坏，已停止依赖该账本的自动执行与历史清理；原文件已保留供排查。") {
    super(message);
    this.name = "DedupLedgerError";
  }
}

export class HistoryLedger {
  private automaticCache = new Map<string, { fingerprint: string; turns: Set<string> }>();
  constructor(private readDedupRawFile: (path: string) => Promise<string> = path => readFile(path, "utf8")) {}
  private dedupPath(agentDir: string) { return join(agentDir, "dedup.json"); }
  async readDedup(agentDir: string): Promise<DedupLedger> {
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
    const compact = (raw as { version?: unknown }).version === 2;
    const checkedCompact = compact ? compactLedgerSchema.safeParse(raw) : undefined;
    if (compact && !checkedCompact?.success) throw new DedupLedgerError();
    // Inspect raw keys too: schema normalization must never hide a reserved legacy/compact ID.
    const entries = compact ? (raw as { executions: Record<string, unknown> }).executions : raw as Record<string, unknown>;
    for (const key of Object.keys(entries)) {
      if (RESERVED_KEYS.has(key)) throw new DedupLedgerError();
    }
    if (checkedCompact?.success) {
      return Object.assign(Object.create(null), Object.fromEntries(Object.entries(checkedCompact.data.executions).map(([id, ruleId]) => [id, { ruleId }]))) as DedupLedger;
    }
    const parsed = dedupLedgerSchema.safeParse(raw);
    if (!parsed.success) throw new DedupLedgerError();
    return Object.assign(Object.create(null), parsed.data) as DedupLedger;
  }
  async recordDedup(agentDir: string, entries: Array<{ id: string; ruleId: string; event: string; at: number }>) {
    if (!entries.length) return;
    const ledger = await this.readDedup(agentDir);
    let changed = false;
    for (const entry of entries) {
      if (!entry.id.length || entry.id.length > 256 || RESERVED_KEYS.has(entry.id) ||
          !entry.ruleId.length || entry.ruleId.length > 128) throw new DedupLedgerError();
      if (!Object.hasOwn(ledger, entry.id)) {
        ledger[entry.id] = { ruleId: entry.ruleId };
        changed = true;
      }
    }
    if (changed || Object.values(ledger).some(entry => Object.hasOwn(entry, "event"))) await this.writeDedup(agentDir, ledger);
  }
  private writeDedup(agentDir: string, ledger: DedupLedger) {
    // Only membership and the winning rule are used after detailed logs are retired. Never expire these facts.
    const executions = Object.fromEntries(Object.entries(ledger).map(([id, entry]) => [id, entry.ruleId]));
    const next = { version: 2, executions };
    if (!compactLedgerSchema.safeParse(next).success) throw new DedupLedgerError();
    return writeAtomic(this.dedupPath(agentDir), next);
  }
  /** Maintenance also compacts existing legacy ledgers when no additional execution is retired. */
  async compactDedup(agentDir: string) {
    const ledger = await this.readDedup(agentDir);
    if (Object.values(ledger).some(entry => Object.hasOwn(entry, "event"))) await this.writeDedup(agentDir, ledger);
    return ledger;
  }
  /** Restores the v1 reader's shape without inventing retired execution details. */
  async legacyDedup(agentDir: string) {
    const ledger = await this.readDedup(agentDir);
    return Object.fromEntries(Object.entries(ledger).map(([id, entry]) => [id, {
      ruleId: entry.ruleId, event: entry.event ?? "compat.compacted", at: entry.at ?? 0,
    }]));
  }
  private automaticPath(agentDir: string) { return join(agentDir, "automatic-turns-index.json"); }
  async readAutomatic(agentDir: string): Promise<Set<string>> {
    const path = this.automaticPath(agentDir);
    let fingerprint: string;
    try {
      const info = await stat(path);
      fingerprint = [info.mtimeMs, info.ctimeMs, info.size, info.ino].join(":");
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") { this.automaticCache.delete(agentDir); return new Set(); }
      throw new DedupLedgerError("自动轮次归属索引不可读，已停止自动执行与历史清理");
    }
    const cached = this.automaticCache.get(agentDir);
    if (cached?.fingerprint === fingerprint) return cached.turns;
    try {
      const parsed = automaticLedgerSchema.parse(JSON.parse(await readFile(path, "utf8")));
      const turns = new Set(parsed.turns);
      this.automaticCache.set(agentDir, { fingerprint, turns });
      while (this.automaticCache.size > 512) this.automaticCache.delete(this.automaticCache.keys().next().value!);
      return turns;
    } catch { throw new DedupLedgerError("自动轮次归属索引损坏，已停止自动执行与历史清理；原文件已保留"); }
  }
  async isAutomatic(agentDir: string, turn: string) { return (await this.readAutomatic(agentDir)).has(hash(turn)); }
  /** Called under the agent's maintenance lock; persistence precedes deleting any individual marker. */
  async recordAutomatic(agentDir: string, turnHashes: string[]) {
    if (!turnHashes.length) return;
    const turns = new Set(await this.readAutomatic(agentDir));
    for (const turn of turnHashes) turns.add(turn);
    await writeAtomic(this.automaticPath(agentDir), { version: 1, turns: [...turns].sort() });
    this.automaticCache.delete(agentDir);
  }
}
