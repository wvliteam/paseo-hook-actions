import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile, mkdir, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { createPaseoClient } from "@getpaseo/client";
import { STATUS_KEY } from "../shared/contracts";

const home = await mkdtemp(join(tmpdir(), "paseo-recovery-daemon-"));
const server = createServer();
await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
const port = (server.address() as { port: number }).port;
await new Promise<void>((r, reject) => server.close(e => e ? reject(e) : r()));
const log = join(home, "fixture-methods.jsonl");
const config = { pluginsEnabled: true, daemon: { listen: `127.0.0.1:${port}`, relay: { enabled: false } }, agents: { providers: {
  codex: { command: [process.execPath, resolve("tests/fake-codex.mjs")], env: { RECOVERY_FIXTURE_LOG: log } },
  claude: { enabled: false }, opencode: { enabled: false }, copilot: { enabled: false }, pi: { enabled: false }, antigravity: { enabled: false }, muse: { enabled: false },
} } };
await writeFile(join(home, "config.json"), JSON.stringify(config));
await mkdir(join(home, "workspace"));
const child = spawn("paseo", ["daemon", "run", "--home", home], { env: { ...process.env, PASEO_HOME: home, PASEO_LISTEN: `127.0.0.1:${port}`, PASEO_RELAY_ENABLED: "false" }, stdio: ["ignore", "pipe", "pipe"] });
let output = "";
child.stdout.on("data", b => { output = (output + b).slice(-20000); });
child.stderr.on("data", b => { output = (output + b).slice(-20000); });
const client = createPaseoClient({ url: `ws://127.0.0.1:${port}/ws`, connectTimeoutMs: 5000, reconnect: { enabled: false } });
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));
console.log("Isolated daemon home:", home);
try {
  let connected = false;
  for (let i = 0; i < 60; i++) {
    try { const res = await fetch(`http://127.0.0.1:${port}/api/health`); if (res.ok) { connected = true; break; } } catch {}
    if (child.exitCode !== null) throw new Error("Isolated daemon exited: " + output);
    await pause(500);
  }
  assert.ok(connected, "isolated daemon did not become ready: " + output);
  const install = execFileSync("paseo", ["plugin", "install", resolve("."), "--home", home], { encoding: "utf8", env: { ...process.env, PASEO_HOME: home }, timeout: 60000 });
  console.log(install.trim());
  await client.connect();
  const agent = await client.agents.create({ config: { provider: "codex/gpt-5.4" }, cwd: join(home, "workspace"), title: "Recovery isolated fixture" });
  await agent.send("Trigger local recovery fixture.");
  let phase: unknown;
  for (let i = 0; i < 100; i++) {
    await agent.refresh();
    const status = agent.metadata?.[STATUS_KEY] as { phase?: string; reason?: string } | undefined;
    if (phase !== status?.phase) { phase = status?.phase; console.log("phase:", phase, status?.reason ?? ""); }
    if (phase === "recovered") break;
    if (["paused", "uncertain", "tripped"].includes(String(phase))) throw new Error("Recovery did not complete: " + JSON.stringify(status));
    await pause(300);
  }
  assert.equal(phase, "recovered");
  const methods = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line).method);
  assert.equal(methods.filter(m => m === "thread/compact/start").length, 1);
  assert.equal(methods.filter(m => m === "turn/start").length, 2);
  const data = join(home, "plugin-data", "paseo-turn-limit-recovery");
  assert.ok((await readdir(data)).some(n => n.endsWith(".json")));
  console.log("PASS: real daemon hook -> native compact -> one continuation -> recovered; correct daemon home");
  await agent.archive();
} catch (error) {
  console.error(output.split("\n").filter(line => /error|failed|plugin.*stderr/i.test(line)).slice(-8).join("\n"));
  throw error;
} finally {
  await client.close().catch(() => {});
  child.kill("SIGTERM");
  await Promise.race([new Promise<void>(r => child.once("exit", () => r())), pause(5000)]);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  if (process.env.KEEP_RECOVERY_SMOKE !== "1") await rm(home, { recursive: true, force: true });
}
