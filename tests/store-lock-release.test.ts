import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hash, Store } from "../server/store";

async function readOptional(path: string) {
  try { return await readFile(path, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
const transient = () => Object.assign(new Error("synthetic filesystem error"), { code: "EIO" });

for (const operation of ["read", "unlink"] as const) {
  test(`Store releases its token after a temporary ${operation} failure`, async t => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-lock-release-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    let remaining = 1;
    const fault = (candidate: typeof operation) => {
      if (candidate === operation && remaining > 0) { remaining--; throw transient(); }
    };
    const store = new Store(dir, {
      async read(path) { fault("read"); return readOptional(path); },
      async unlink(path) { fault("unlink"); await unlink(path); },
    });
    const release = await store.acquire("agent");
    await assert.rejects(store.acquire("agent"), /持有会话锁/);
    await release();
    assert.equal(remaining, 0);
    assert.equal(await readOptional(join(dir, hash("agent") + ".json.lock")), null);
    await (await new Store(dir).acquire("agent"))();
  });
}

test("Store retries a released token on a later acquire without removing a replacement token", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-lock-release-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, hash("agent") + ".json.lock");
  let fail = true;
  const store = new Store(dir, {
    read: readOptional,
    async unlink(target) { if (fail) throw transient(); await unlink(target); },
  });
  const first = await store.acquire("agent");
  await assert.rejects(first(), /synthetic filesystem error/);
  assert.ok(await readOptional(path));
  fail = false;
  const second = await store.acquire("agent");
  await first();
  assert.ok(await readOptional(path), "a repeated release must not delete the next owner's lock");
  fail = true;
  await assert.rejects(second(), /synthetic filesystem error/);
  const replacement = JSON.stringify({ ...JSON.parse((await readOptional(path))!), token: "replacement" });
  await writeFile(path, replacement);
  fail = false;
  await assert.rejects(store.acquire("agent"), /持有会话锁/);
  assert.equal(await readOptional(path), replacement);
});

test("stale legacy lock reaping does not lose the acquired lock if claim cleanup needs a retry", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-lock-release-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, hash("agent") + ".json.lock");
  await writeFile(path, "2147483647");
  let failed = false;
  const store = new Store(dir, {
    read: readOptional,
    async unlink(target) {
      if (String(target).includes(".reap.") && !failed) { failed = true; throw transient(); }
      await unlink(target);
    },
  });
  const release = await store.acquire("agent");
  assert.ok(failed);
  assert.equal(JSON.parse((await readOptional(path))!).pid, process.pid);
  await assert.rejects(store.acquire("agent"), /持有会话锁/);
  await release();
  assert.equal(await readOptional(path), null);
});
