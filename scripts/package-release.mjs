import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const read = name => JSON.parse(readFileSync(name, "utf8"));
const { name, version } = read("package.json");
const lock = read("package-lock.json");
assert.equal(name, "paseo-hook-actions");
assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
assert.equal(lock.version, version);
assert.equal(lock.packages[""].version, version);
const tag = "v" + version;
if (process.argv[2]) assert.equal(process.argv[2], tag, "Tag does not match package version");
const out = resolve("output/releases", tag);
const temp = mkdtempSync(join(tmpdir(), "paseo-pack-"));
try {
  const [pack] = JSON.parse(execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", temp], { encoding: "utf8" }));
  assert.equal(pack.filename, name + "-" + version + ".tgz");
  const archive = join(temp, pack.filename);
  const files = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" }).trimEnd().split("\n");
  const expected = ["package.json", "README.md", "paseo-plugin.json", "index.client.tsx", "index.server.ts",
    "RULES.md", "DESIGN.md", "OVERVIEW.md", "OVERVIEW.zh-CN.md", "HOOKS-ACTIONS.zh-CN.md"];
  const tracked = execFileSync("git", ["ls-files", "-z", "--", "client", "server", "shared", "assets"], { encoding: "utf8" });
  expected.push(...tracked.split("\0").filter(Boolean));
  assert.deepEqual(files.sort(), expected.map(file => "package/" + file).sort(), "Unexpected archive contents");
  execFileSync("tar", ["-xzf", archive, "-C", temp]);
  for (const file of expected) {
    assert.ok(readFileSync(join(temp, "package", file)).equals(readFileSync(file)), "Packed file differs: " + file);
  }
  const data = readFileSync(archive);
  const digest = createHash("sha256").update(data).digest("hex");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, pack.filename), data);
  writeFileSync(join(out, "SHA256SUMS"), digest + "  " + pack.filename + "\n");
  console.log(tag, files.length, "files verified", digest);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
