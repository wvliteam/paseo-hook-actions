import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HistoryLedger } from "./history-ledger";
import { hash, writeAtomic } from "./store";

const AGENT_DIRECTORY = /^[a-f0-9]{64}$/;
const AUTOMATIC_MARKER = "compat.automatic-turn";

async function optionalRead(path: string): Promise<string | undefined> {
  try { return await readFile(path, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

/**
 * Run only with the daemon stopped. Dry-run validates every agent before an apply
 * can replace any ledger. No run, receipt, suppression fact or index is deleted.
 */
export async function prepareLegacyRollback(directory: string, options: { apply?: boolean; daemonStopped?: boolean } = {}) {
  if (options.apply && !options.daemonStopped) throw new Error("停机导出前必须停止 Paseo daemon，并显式确认 daemonStopped");
  const root = resolve(directory);
  const hooks = join(root, "hooks");
  const directories = (await readdir(hooks).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [] as string[];
    throw error;
  })).filter(name => AGENT_DIRECTORY.test(name)).sort();
  const ledger = new HistoryLedger();
  const plans: Array<{ agentHash: string; agentDir: string; compact?: unknown; legacy: Record<string, { ruleId: string; event: string; at: number }>;
    backup?: string; missingMarkers: string[]; executions: number; automaticTurns: number }> = [];
  for (const agentHash of directories) {
    const agentDir = join(hooks, agentHash);
    const original = await optionalRead(join(agentDir, "dedup.json"));
    const legacy = await ledger.legacyDedup(agentDir);
    const compact = original === undefined ? undefined : JSON.parse(original);
    const backup = compact?.version === 2 ? join(agentDir, "rollback-backups", "dedup-v2-" + hash(original!) + ".json") : undefined;
    const turns = await ledger.readAutomatic(agentDir);
    const missingMarkers: string[] = [];
    for (const turnHash of turns) {
      const path = join(agentDir, "automatic-turns", turnHash + ".json");
      const raw = await optionalRead(path);
      if (raw === undefined) missingMarkers.push(path);
      else {
        const marker = JSON.parse(raw);
        if (typeof marker !== "string" || !marker) throw new Error("已有自动轮次标记无效，未修改任何文件：" + path);
      }
    }
    plans.push({ agentHash, agentDir, compact, legacy, backup, missingMarkers, executions: Object.keys(legacy).length, automaticTurns: turns.size });
  }
  // All sources are valid. Persist compatibility markers and original backups
  // before changing dedup.json; interruption can only leave additional facts.
  if (options.apply) for (const plan of plans) {
    for (const path of plan.missingMarkers) await writeAtomic(path, AUTOMATIC_MARKER);
    if (plan.backup) {
      await writeAtomic(plan.backup, plan.compact);
      await writeAtomic(join(plan.agentDir, "dedup.json"), plan.legacy);
    }
  }
  return {
    directory: root, applied: Boolean(options.apply),
    agents: plans.map(plan => ({ agentHash: plan.agentHash, executions: plan.executions, automaticTurns: plan.automaticTurns,
      restoreMarkers: plan.missingMarkers.length, convertDedup: Boolean(plan.backup), ...(plan.backup && { backup: plan.backup }) })),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--data-dir");
  const directory = at >= 0 ? args[at + 1] : undefined;
  if (!directory || directory.startsWith("--") || args.some((arg, index) =>
      !["--data-dir", "--apply", "--daemon-stopped"].includes(arg) && index !== at + 1)) {
    console.error("Usage: npx tsx server/rollback-compat.ts --data-dir <plugin-data-directory> [--apply --daemon-stopped]");
    process.exitCode = 1;
  } else {
    prepareLegacyRollback(directory, { apply: args.includes("--apply"), daemonStopped: args.includes("--daemon-stopped") })
      .then(result => console.log(JSON.stringify(result, null, 2)))
      .catch(error => { console.error(error instanceof Error ? error.message : "兼容导出失败"); process.exitCode = 1; });
  }
}
