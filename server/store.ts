import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { executionStepSchema, type Execution } from "../shared/hook-actions";
import { statusSchema } from "../shared/contracts";
import { recoveryRuleSchema } from "../shared/rules";

export const journalSchema = statusSchema.extend({
  schemaVersion: z.literal(1), provider: z.string(), failedTurnId: z.string().nullable(),
  epoch: z.string(), baselineSeq: z.number(), userSeq: z.number(), configHash: z.string(),
  compactMessageId: z.string(), resumeMessageId: z.string(),
  rule: recoveryRuleSchema.optional(),
  ruleConfigHash: z.string().optional(), actionListId: z.string().optional(), revision: z.number().optional(),
  steps: z.array(executionStepSchema).optional(),
  lastFailure: z.object({
    turnId: z.string(), inputSeq: z.number(), messageHash: z.string(), code: z.string().optional(),
  }).optional(),
  resumeTurnId: z.string().nullable().default(null), resumeUserSeq: z.number().nullable().default(null),
  compactSentAt: z.number().nullable().default(null), resumeSentAt: z.number().nullable().default(null),
  attempts: z.array(z.number()), processed: z.array(z.string()), startedAt: z.number(),
});
export type Journal = z.infer<typeof journalSchema>;
export const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export const terminal = new Set(["recovered", "paused", "uncertain", "tripped"]);

export class Store {
  constructor(readonly directory: string) {}
  private path(agentId: string) { return join(this.directory, `${hash(agentId)}.json`); }
  async acquire(agentId: string): Promise<() => Promise<void>> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const path = `${this.path(agentId)}.lock`;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const file = await open(path, "wx", 0o600);
        try { await file.writeFile(String(process.pid)); await file.sync(); } finally { await file.close(); }
        return async () => { await unlink(path).catch(() => {}); };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const pid = Number(await readFile(path, "utf8"));
        if (!Number.isInteger(pid) || pid <= 0) throw new Error("恢复锁不可读");
        try { process.kill(pid, 0); throw new Error("另一个恢复任务持有会话锁"); }
        catch (probe) {
          if ((probe as NodeJS.ErrnoException).code !== "ESRCH") throw probe;
          await unlink(path);
        }
      }
    }
    throw new Error("无法取得恢复锁");
  }
  async read(agentId: string): Promise<Journal | null> {
    try {
      const record = journalSchema.parse(JSON.parse(await readFile(this.path(agentId), "utf8")));
      if (record.agentId !== agentId) throw new Error("Journal agent mismatch");
      return record;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new Error("恢复日志不可读或版本不兼容，已停止自动恢复");
    }
  }
  async rememberRecoveryMessage(agentId: string, messageId: string) {
    await writeAtomic(join(this.directory, "hooks", hash(agentId), "messages", hash(messageId) + ".json"), { recovery: true });
  }
  async write(record: Journal): Promise<void> {
    journalSchema.parse(record);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const target = this.path(record.agentId);
    await writeAtomic(target, record);
    if (record.steps) await this.archive(record);
  }
  private async archive(record: Journal) {
    const path = join(this.directory, "history", hash(record.agentId), hash(record.incidentId) + ".json");
    const phase = record.phase;
    const state: Execution["state"] = phase === "recovered" ? "confirmed" : phase === "uncertain" ? "pending"
      : phase === "paused" || phase === "tripped" ? "failed" : "pending";
    const entry: Execution = { schemaVersion: 2, id: record.incidentId, event: "failed", source: "unknown", turnId: record.failedTurnId,
      ruleId: record.rule?.id ?? "", configHash: record.ruleConfigHash ?? record.configHash, actionListId: record.actionListId,
      revision: record.revision, steps: record.steps ?? [], state, reason: record.reason || phase,
      startedAt: record.startedAt, updatedAt: record.updatedAt };
    await writeAtomic(path, entry);
  }
  async list(): Promise<Journal[]> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const result: Journal[] = [];
    for (const name of await readdir(this.directory)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      // Never replace a damaged journal with fresh state. Keep it for inspection.
      let value: unknown;
      try { value = JSON.parse(await readFile(join(this.directory, name), "utf8")); }
      catch { console.error("Skipped unreadable recovery journal", { file: name }); continue; }
      const parsed = journalSchema.safeParse(value);
      if (!parsed.success) continue;
      const record = parsed.data;
      if (["recovered", "paused"].includes(record.phase) && Date.now() - record.updatedAt > 30 * 86400000) {
        await unlink(join(this.directory, name));
      } else result.push(record);
    }
    return result;
  }
}

export async function writeAtomic(target: string, value: unknown) {
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    const file = await open(temporary, "wx", 0o600);
    try { await file.writeFile(JSON.stringify(value)); await file.sync(); } finally { await file.close(); }
    await rename(temporary, target);
    if (process.platform !== "win32") {
      const dir = await open(dirname(target), "r");
      try { await dir.sync(); } finally { await dir.close(); }
    }
  } finally { await unlink(temporary).catch(() => {}); }
}
