import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// A release checkout has no development dependencies. Exercise the host's real
// bundler from outside this repository so ancestor node_modules cannot hide bugs.
const root = await mkdtemp(join(tmpdir(), "paseo-install-smoke-"));
const home = join(root, "home");
const checkout = join(root, "checkout");
await mkdir(home);
await mkdir(checkout);
const plugin = JSON.parse(await readFile("paseo-plugin.json", "utf8"));
for (const name of ["paseo-plugin.json", "package.json", "index.server.ts", "index.client.tsx", "server", "client", "shared", "assets"]) {
  await cp(resolve(name), join(checkout, name), { recursive: true });
}
await assert.rejects(readFile(join(checkout, "node_modules/@getpaseo/client/package.json")), { code: "ENOENT" });
const socket = createServer();
await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
const port = (socket.address() as { port: number }).port;
await new Promise<void>(resolve => socket.close(() => resolve()));
await writeFile(join(home, "config.json"), JSON.stringify({ pluginsEnabled: true, daemon: { listen: `127.0.0.1:${port}`, relay: { enabled: false } } }));
const env = { ...process.env, PASEO_HOME: home, PASEO_LISTEN: `127.0.0.1:${port}`, PASEO_RELAY_ENABLED: "false" };
const daemon = spawn("paseo", ["daemon", "run", "--home", home], { env, stdio: ["ignore", "pipe", "pipe"] });
let output = "";
daemon.stdout.on("data", chunk => { output = (output + chunk).slice(-20000); });
daemon.stderr.on("data", chunk => { output = (output + chunk).slice(-20000); });
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
try {
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    try { ready = (await fetch(`http://127.0.0.1:${port}/api/health`)).ok; } catch {}
    if (ready) break;
    assert.equal(daemon.exitCode, null, output);
    await pause(500);
  }
  assert.ok(ready, output);
  const run = (args: string[]) => execFileSync("paseo", [...args, "--home", home], { env, encoding: "utf8", timeout: 60000 });
  console.log(run(["plugin", "install", checkout]));
  const listing = run(["plugin", "ls", "--json"]);
  console.log(listing);
  const installed = JSON.parse(listing).find((entry: { id: string }) => entry.id === plugin.id);
  assert.equal(installed?.status, "running");
  assert.ok(!installed.error);
  console.log("PASS: clean release checkout builds and runs without node_modules");
} catch (error) {
  console.error(output);
  throw error;
} finally {
  daemon.kill("SIGTERM");
  await Promise.race([new Promise(resolve => daemon.once("exit", resolve)), pause(5000)]);
  if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill("SIGKILL");
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
