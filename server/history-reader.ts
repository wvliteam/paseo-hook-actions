import { readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { executionSchema, type Execution } from "../shared/hook-actions";
import {
  historyFacets, historyFacetsSchema, matchesHistoryFacets, matchesHistoryFilter, matchesHistoryTime,
  type HistoryFacets, type HistoryFilter,
} from "../shared/history-filter";
import { MAX_HISTORY_PAGE_SIZE, type HistoryPage } from "../shared/contracts";
import { hash, recoveryHistoryEntry, Store, terminal, writeAtomic } from "./store";
import { readJson } from "./prompt-tracker";

const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const HISTORY_INDEX_DIR = ".history-index";
const HISTORY_STAT_BATCH_SIZE = 32;
const HISTORY_READ_BATCH_SIZE = 20;
const MAX_CACHED_HISTORY_DIRS = 512;
// One maximum page plus the lookahead row. Keep fingerprints and facets for all files.
const MAX_RECORDS_PER_DIRECTORY = MAX_HISTORY_PAGE_SIZE + 1;

type FileFingerprint = {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  ino: number;
};

type HistoryIndexEntry = FileFingerprint & {
  valid: boolean;
  startedAt?: number;
  updatedAt?: number;
  facets?: HistoryFacets;
};

type CachedRecordEntry = {
  fingerprint: FileFingerprint;
  valid: boolean;
  startedAt?: number;
  updatedAt?: number;
  record: Execution | null;
  facets?: HistoryFacets;
};

type RecordCandidate = {
  file: string;
  fingerprint: FileFingerprint;
  startedAt: number;
  updatedAt: number;
};

type RecordReadOutcome =
  | { status: "valid"; record: Execution }
  | { status: "invalid" }
  | { status: "enoent" }
  | { status: "io_error" };

const historyIndexEntrySchema = z.object({
  mtimeMs: z.number().finite(),
  ctimeMs: z.number().finite(),
  size: z.number().finite().nonnegative(),
  ino: z.number().finite().nonnegative(),
  valid: z.boolean(),
  startedAt: z.number().finite().optional(),
  updatedAt: z.number().finite().optional(),
  facets: historyFacetsSchema.optional(),
});

const historyIndexFileSchema = z.object({
  version: z.literal(2),
  entries: z.record(z.string().min(1), historyIndexEntrySchema),
  checksum: z.string().regex(/^[a-f0-9]{64}$/),
});
const cursorSchema = z.object({
  version: z.literal(1), agentHash: z.string(), startedAt: z.number().finite(), key: z.string(),
  filterKey: z.string().optional(),
});
type PagePosition = { startedAt: number; key: string };
type HistoryRow = PagePosition & { record: Execution };
type PageRead = { partial: boolean };
type RecordsOptions = {
  limit?: number;
  source?: string;
  after?: PagePosition;
  rebuild?: boolean;
  page?: PageRead;
  filter?: HistoryFilter;
  exclude?: string;
};

// Only retry I/O failures. Deleted files and invalid JSON have distinct semantics.
async function retryRead<T>(read: () => Promise<T>): Promise<T> {
  try { return await read(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT" || error instanceof SyntaxError) throw error;
    return read();
  }
}
const comparePosition = (a: PagePosition, b: PagePosition) => b.startedAt - a.startedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** Only record construction is shared; candidate selection and returned rows stay local to each read phase. */
function cacheEntry(fingerprint: FileFingerprint, outcome: RecordReadOutcome): CachedRecordEntry | undefined {
  if (outcome.status === "valid") {
    const { record } = outcome;
    return { fingerprint, valid: true, startedAt: record.startedAt, updatedAt: record.updatedAt, record, facets: historyFacets(record) };
  }
  return outcome.status === "invalid" ? { fingerprint, valid: false, record: null } : undefined;
}

function sameFingerprint(a: FileFingerprint, b: FileFingerprint): boolean {
  return a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.size === b.size && a.ino === b.ino;
}


export class HistoryReader {
  private recordCache = new Map<string, Map<string, CachedRecordEntry>>();
  // Group identity fences invalidated reads without retaining idle directories.
  private activeReads = new Map<string, { readers: number }>();
  constructor(private store: Store, private lifetime: AbortSignal, private tasks: Set<Promise<unknown>>,
    private readRecordFile: (path: string) => Promise<unknown> = readJson) {}
  private clampHistoryLimit(limit = 20) {
    if (typeof limit !== "number" || !Number.isFinite(limit)) return 20;
    return Math.min(MAX_HISTORY_PAGE_SIZE, Math.max(1, Math.trunc(limit)));
  }
  historyIndexPath(directory: string) {
    return join(this.store.directory, HISTORY_INDEX_DIR, `${hash(directory)}.json`);
  }
  invalidate(directory: string) {
    this.recordCache.delete(directory);
    this.activeReads.delete(directory);
  }
  private getOrTouchRecordCache(directory: string): Map<string, CachedRecordEntry> | undefined {
    const existing = this.recordCache.get(directory);
    if (!existing) return undefined;
    this.recordCache.delete(directory);
    this.recordCache.set(directory, existing);
    return existing;
  }
  private setRecordCache(directory: string, entries: Map<string, CachedRecordEntry>) {
    if (this.recordCache.has(directory)) this.recordCache.delete(directory);
    this.recordCache.set(directory, entries);
    while (this.recordCache.size > MAX_CACHED_HISTORY_DIRS) {
      const oldest = this.recordCache.keys().next().value;
      if (oldest === undefined) break;
      this.recordCache.delete(oldest);
    }
  }
  /** Loads and validates the persistent stat-verified directory index, discarding corrupt data safely. */
  private async loadHistoryIndex(directory: string): Promise<{ entries: Map<string, HistoryIndexEntry>; corrupt: boolean }> {
    let raw: string;
    try {
      raw = await readFile(this.historyIndexPath(directory), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { entries: new Map(), corrupt: false };
      return { entries: new Map(), corrupt: true };
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      return { entries: new Map(), corrupt: true };
    }
    if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
      return { entries: new Map(), corrupt: true };
    }
    const checked = historyIndexFileSchema.safeParse(parsedJson);
    if (!checked.success) return { entries: new Map(), corrupt: true };
    // Detect accidental edits to otherwise schema-valid derived metadata. This is not an authenticity signature.
    if (hash(JSON.stringify(checked.data.entries)) !== checked.data.checksum) return { entries: new Map(), corrupt: true };
    const entries = new Map<string, HistoryIndexEntry>();
    for (const [file, entry] of Object.entries(checked.data.entries)) {
      if (RESERVED_KEYS.has(file)) continue;
      if (entry.valid && (typeof entry.startedAt !== "number" || typeof entry.updatedAt !== "number")) {
        return { entries: new Map(), corrupt: true };
      }
      entries.set(file, entry);
    }
    return { entries, corrupt: false };
  }
  private async readAndValidateRecord(filePath: string): Promise<RecordReadOutcome> {
    let raw: unknown;
    try {
      raw = await retryRead(() => this.readRecordFile(filePath));
      if (raw === null) {
        // readJson returns null both for ENOENT and for a JSON null.
        await retryRead(() => stat(filePath));
        return { status: "invalid" };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { status: "enoent" };
      if (error instanceof SyntaxError) return { status: "invalid" };
      return { status: "io_error" };
    }
    const parsed = executionSchema.safeParse(raw);
    return parsed.success ? { status: "valid", record: parsed.data } : { status: "invalid" };
  }
  private async persistHistoryIndex(directory: string, memMap: Map<string, CachedRecordEntry>) {
    const entries: Record<string, HistoryIndexEntry> = Object.create(null);
    for (const [file, entry] of memMap) {
      if (RESERVED_KEYS.has(file)) continue;
      const diskEntry: HistoryIndexEntry = {
        mtimeMs: entry.fingerprint.mtimeMs,
        ctimeMs: entry.fingerprint.ctimeMs,
        size: entry.fingerprint.size,
        ino: entry.fingerprint.ino,
        valid: entry.valid,
      };
      if (entry.valid) {
        diskEntry.startedAt = entry.startedAt;
        diskEntry.updatedAt = entry.updatedAt;
        diskEntry.facets = entry.facets;
      }
      entries[file] = diskEntry;
    }
    const persist = writeAtomic(this.historyIndexPath(directory), { version: 2, entries, checksum: hash(JSON.stringify(entries)) }).catch(() => {});
    this.tasks.add(persist);
    try {
      await persist;
    } finally {
      this.tasks.delete(persist);
    }
  }
  /** Reads up to `limit` newest valid execution records using a two-tier stat-verified cache and external disk index. */
  private async records(directory: string, options: RecordsOptions = {}): Promise<HistoryRow[]> {
    const group = this.activeReads.get(directory) ?? { readers: 0 };
    this.activeReads.set(directory, group);
    group.readers++;
    try {
      return await this.readRecords(directory, group, options);
    } finally {
      group.readers--;
      if (group.readers === 0 && this.activeReads.get(directory) === group) this.activeReads.delete(directory);
    }
  }

  private async readRecords(directory: string, readGroup: { readers: number }, {
    limit: max = 20, source = "", after, rebuild = false, page = { partial: false }, filter, exclude,
  }: RecordsOptions): Promise<HistoryRow[]> {
    let allFiles: string[];
    try {
      allFiles = await retryRead(() => readdir(directory));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
    const files = allFiles.filter(file => file.endsWith(".json"));
    // Keep the index for any excluded projection; the next incident may need it
    // again. Exclude only from candidate selection for this read.

    const stillCurrent = this.activeReads.get(directory) === readGroup;
    if (files.length === 0) {
      if (!stillCurrent) return [];
      this.recordCache.delete(directory);
      if (!this.lifetime.aborted) {
        await rm(this.historyIndexPath(directory), { force: true }).catch(() => {});
      }
      return [];
    }

    let dirty = false;
    let memMap = rebuild || !stillCurrent ? undefined : this.getOrTouchRecordCache(directory);
    if (!memMap) {
      const loaded = rebuild ? { entries: new Map<string, HistoryIndexEntry>(), corrupt: false } : await this.loadHistoryIndex(directory);
      if (loaded.corrupt) dirty = true;
      const currentGroup = this.activeReads.get(directory);
      const existing = !rebuild && currentGroup === readGroup ? this.getOrTouchRecordCache(directory) : undefined;
      if (existing) {
        memMap = existing;
      } else {
        memMap = new Map<string, CachedRecordEntry>();
        for (const [file, entry] of loaded.entries) {
          memMap.set(file, {
            fingerprint: { mtimeMs: entry.mtimeMs, ctimeMs: entry.ctimeMs, size: entry.size, ino: entry.ino },
            valid: entry.valid,
            startedAt: entry.startedAt,
            updatedAt: entry.updatedAt,
            record: null,
            facets: entry.facets,
          });
        }
        if (currentGroup === readGroup) this.setRecordCache(directory, memMap);
      }
    }

    const fileSet = new Set(files);
    for (const cachedFile of memMap.keys()) {
      if (!fileSet.has(cachedFile)) {
        memMap.delete(cachedFile);
        dirty = true;
      }
    }

    const stats = new Map<string, FileFingerprint>();
    for (let offset = 0; offset < files.length; offset += HISTORY_STAT_BATCH_SIZE) {
      const batch = files.slice(offset, offset + HISTORY_STAT_BATCH_SIZE).filter(file => file !== exclude);
      const results = await Promise.all(batch.map(async file => {
        try {
          const info = await retryRead(() => stat(join(directory, file)));
          if (!info.isFile()) return null;
          return {
            file,
            fingerprint: {
              mtimeMs: info.mtimeMs,
              ctimeMs: info.ctimeMs,
              size: info.size,
              ino: info.ino,
            } satisfies FileFingerprint,
          };
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") page.partial = true;
          return null;
        }
      }));
      for (const item of results) {
        if (item) stats.set(item.file, item.fingerprint);
      }
    }

    for (const file of files) {
      if (file !== exclude && !stats.has(file) && memMap.delete(file)) dirty = true;
    }

    const candidates: RecordCandidate[] = [];
    const consider = (file: string, fingerprint: FileFingerprint, startedAt: number, updatedAt: number, facets?: HistoryFacets) => {
      if (filter && (!matchesHistoryTime(startedAt, filter) || (facets && !matchesHistoryFacets(facets, filter)))) return;
      candidates.push({ file, fingerprint, startedAt, updatedAt });
    };
    const uncached: Array<{ file: string; fingerprint: FileFingerprint }> = [];
    for (const [file, fingerprint] of stats) {
      const cached = memMap.get(file);
      if (cached && sameFingerprint(cached.fingerprint, fingerprint)) {
        if (cached.valid && typeof cached.startedAt === "number" && typeof cached.updatedAt === "number") {
          consider(file, fingerprint, cached.startedAt, cached.updatedAt, cached.facets);
        }
      } else {
        uncached.push({ file, fingerprint });
      }
    }

    for (let offset = 0; offset < uncached.length; offset += HISTORY_READ_BATCH_SIZE) {
      const batch = uncached.slice(offset, offset + HISTORY_READ_BATCH_SIZE);
      const outcomes = await Promise.all(batch.map(async item => ({
        ...item,
        outcome: await this.readAndValidateRecord(join(directory, item.file)),
      })));
      for (const { file, fingerprint, outcome } of outcomes) {
        if (outcome.status === "io_error") page.partial = true;
        const next = cacheEntry(fingerprint, outcome);
        if (next) { memMap.set(file, next); dirty = true; }
        else if (outcome.status === "enoent" && memMap.delete(file)) dirty = true;
        if (outcome.status === "valid") {
          const { record } = outcome;
          consider(file, fingerprint, record.startedAt, record.updatedAt, next?.facets);
        }
      }
    }

    const position = (candidate: Pick<RecordCandidate, "file" | "startedAt">): PagePosition => ({ startedAt: candidate.startedAt, key: source + candidate.file });
    candidates.sort((a, b) => source ? comparePosition(position(a), position(b)) : b.startedAt - a.startedAt || b.updatedAt - a.updatedAt);

    const recent: HistoryRow[] = [];
    let index = 0;
    while (index < candidates.length && recent.length < max) {
      const toFetch: RecordCandidate[] = [];
      while (index < candidates.length && recent.length + toFetch.length < max && toFetch.length < HISTORY_READ_BATCH_SIZE) {
        const candidate = candidates[index++];
        if (after && comparePosition(position(candidate), after) <= 0) continue;
        const entry = memMap.get(candidate.file);
        if (entry?.valid && sameFingerprint(entry.fingerprint, candidate.fingerprint)) {
          // Old indexes can lack facets. Read the candidate to resolve those filters.
          if (filter && entry.facets && !matchesHistoryFacets(entry.facets, filter)) continue;
          if (entry.record) {
            recent.push({ ...position(candidate), record: entry.record });
            continue;
          }
        }
        toFetch.push(candidate);
      }
      if (!toFetch.length) continue;
      const fetched = await Promise.all(toFetch.map(async candidate => ({
        candidate,
        outcome: await this.readAndValidateRecord(join(directory, candidate.file)),
      })));
      for (const { candidate, outcome } of fetched) {
        if (outcome.status === "io_error") page.partial = true;
        const prev = memMap.get(candidate.file);
        const next = cacheEntry(candidate.fingerprint, outcome);
        if (next) {
          memMap.set(candidate.file, next);
          if (!prev || prev.valid !== next.valid || prev.startedAt !== next.startedAt || prev.updatedAt !== next.updatedAt ||
            (next.facets && !prev.facets)) dirty = true;
        } else if (outcome.status === "enoent" && memMap.delete(candidate.file)) dirty = true;
        if (outcome.status === "valid") {
          const { record } = outcome;
          const row = { ...position({ file: candidate.file, startedAt: record.startedAt }), record };
          if (filter && (!matchesHistoryTime(row.startedAt, filter) || !matchesHistoryFacets(historyFacets(record), filter))) continue;
          if (!after || comparePosition(row, after) > 0) recent.push(row);
        }
      }
    }

    if (memMap.size > MAX_RECORDS_PER_DIRECTORY) {
      // Keep the requested page hot even when it contains old or rare matches.
      const selected = new Set(recent.map(row => row.record));
      let spare = MAX_RECORDS_PER_DIRECTORY - selected.size;
      for (const entry of memMap.values()) {
        if (entry.record && !selected.has(entry.record) && spare-- <= 0) entry.record = null;
      }
    }
    recent.sort((a, b) => source ? comparePosition(a, b) : b.startedAt - a.startedAt || b.record.updatedAt - a.record.updatedAt);

    const currentGroup = this.activeReads.get(directory);
    if (dirty && !this.lifetime.aborted && currentGroup === readGroup) {
      await this.persistHistoryIndex(directory, memMap);
    }
    return recent;
  }
  private async currentRecovery(agent: string, read?: PageRead): Promise<{ file: string; row?: HistoryRow } | undefined> {
    try {
      const log = await retryRead(() => this.store.read(agent));
      // Old logs without steps were never projected into history.
      if (!log?.steps) return undefined;
      const file = hash(log.incidentId) + ".json";
      // Do not resurrect old terminal projections intentionally pruned by
      // maintenance. Uncertain is protected despite being terminal for dispatch.
      if (terminal.has(log.phase) && log.phase !== "uncertain" && Date.now() - log.updatedAt > 30 * 86400000) return { file };
      return { file, row: { key: "1/" + file, startedAt: log.startedAt, record: recoveryHistoryEntry(log) } };
    } catch {
      if (read) read.partial = true;
      return undefined;
    }
  }
  async history(agent: string, limit = 20) {
    const max = this.clampHistoryLimit(limit);
    const primary = await this.currentRecovery(agent);
    const [hooks, recovery] = await Promise.all([
      this.records(join(this.store.directory, "hooks", hash(agent), "runs"), { limit: max }),
      this.records(join(this.store.directory, "history", hash(agent)), { limit: max, exclude: primary?.file }),
    ]);
    return [...hooks, ...recovery, ...(primary?.row ? [primary.row] : [])]
      .sort((a, b) => b.startedAt - a.startedAt || b.record.updatedAt - a.record.updatedAt)
      .slice(0, max).map(row => row.record);
  }
  /** Keyset pagination: status/updatedAt changes never move a record across a page boundary. */
  async page(agent: string, options: { limit?: number; cursor?: string; rebuild?: boolean; filter?: HistoryFilter } = {}): Promise<HistoryPage> {
    const max = this.clampHistoryLimit(options.limit);
    const agentHash = hash(agent);
    const { ruleId, event, state, from, to } = options.filter ?? {};
    const filterJson = JSON.stringify({ ruleId, event, state: state === "all" ? undefined : state, from, to });
    const filterKey = filterJson === "{}" ? undefined : hash(filterJson);
    let after: PagePosition | undefined;
    if (options.cursor) {
      try {
        const parsed = cursorSchema.parse(JSON.parse(Buffer.from(options.cursor, "base64url").toString("utf8")));
        if (parsed.agentHash !== agentHash || parsed.filterKey !== filterKey) throw new Error();
        after = parsed;
      } catch { throw new Error("历史分页游标无效，请刷新记录"); }
    }
    const directories = [join(this.store.directory, "hooks", agentHash, "runs"), join(this.store.directory, "history", agentHash)];
    if (options.rebuild) {
      for (const directory of directories) {
        this.invalidate(directory);
        await rm(this.historyIndexPath(directory), { force: true });
      }
    }
    // An unreadable file may sort before any returned row. Never advance past that gap.
    const read = { partial: false };
    const primary = await this.currentRecovery(agent, read);
    const reads = directories.map((directory, i) => this.records(directory, {
      limit: max + 1,
      source: `${i}/`,
      after,
      rebuild: options.rebuild,
      page: read,
      filter: filterKey ? options.filter : undefined,
      exclude: i === 1 ? primary?.file : undefined,
    }).catch(() => { read.partial = true; return []; }));
    const rows = (await Promise.all(reads)).flat();
    const projected = primary?.row;
    if (projected && (!after || comparePosition(projected, after) > 0) && matchesHistoryFilter(projected.record, options.filter)) {
      rows.push(projected);
    }
    rows.sort(comparePosition);
    const page = rows.slice(0, max);
    if (read.partial) return { records: page.map(row => row.record), nextCursor: null, partial: true };
    const last = page[page.length - 1];
    return {
      records: page.map(row => row.record),
      nextCursor: rows.length > max && last ? Buffer.from(JSON.stringify({ version: 1, agentHash, startedAt: last.startedAt, key: last.key, filterKey })).toString("base64url") : null,
    };
  }
}
