import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PluginTerminalCreateRequest, PluginWorktreeCreateRequest } from "@getpaseo/plugin/server";
import { LaunchHooks } from "../server/launch-hooks";
import { settingsSchema } from "../shared/contracts";
import { templateSpec } from "../shared/value-spec";

function configuredHooks(...rules: unknown[]) {
  const settings = settingsSchema.parse({ hookRules: rules });
  return new LaunchHooks({ settings: async () => settings });
}

const scope = { enabled: true, providers: ["*"] };

test("worktree placement renders the original request and preserves checkout options", async t => {
  const hooks = configuredHooks({
    ...scope,
    id: "review-path",
    event: "worktreeCreating",
    tests: [[{ field: "request.kind", op: "equal", value: "branch-off" }]],
    actions: [
      { type: "worktreeSet", key: "branch", value: "review" },
      { type: "worktreeSet", key: "slug", value: "review" },
      { type: "worktreeSet", key: "path", params: { value: templateSpec("/reviews/{{request.slug}}") } },
    ],
  });
  const request: PluginWorktreeCreateRequest = {
    kind: "branch-off",
    baseRef: "main",
    branch: "feature/docs",
    slug: "feature-docs",
    path: "/trees/feature-docs",
    repoRoot: "/repo",
    sourceCheckout: "/repo",
  };
  assert.deepEqual(await hooks.beforeWorktree(request, t.signal), {
    ...request,
    branch: "review",
    slug: "review",
    path: "/reviews/feature-docs",
  });
  assert.equal(request.branch, "feature/docs");
});

test("worktree checks reject untrusted checkouts and require an existing path inside the tree", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-tree-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const worktree = { path: directory, branch: "review", sourceCheckout: "/repo", untrusted: false };
  const hooks = configuredHooks({
    ...scope,
    id: "reject-forks",
    event: "worktreeCreated",
    tests: [[{ field: "worktree.untrusted", op: "equal", value: true }]],
    actions: [{ type: "deny", text: "Untrusted checkout" }],
  }, {
    ...scope,
    id: "check-config",
    event: "worktreeCreated",
    actions: [{ type: "requirePath", path: "config" }],
  });
  await assert.rejects(hooks.afterWorktree({ ...worktree, untrusted: true }, t.signal), /Untrusted checkout/);
  await assert.rejects(hooks.afterWorktree(worktree, t.signal), /config/);
  const config = join(directory, "config");
  await symlink(tmpdir(), config, "dir");
  await assert.rejects(hooks.afterWorktree(worktree, t.signal), /config/);
  await rm(config);
  await mkdir(config);
  await hooks.afterWorktree(worktree, t.signal);
});

test("terminal launch preserves arguments and overrides only the selected environment keys and wrap", async t => {
  const hooks = configuredHooks({
    ...scope,
    id: "wrap-agent",
    event: "terminalCreating",
    workspaceIds: ["review"],
    tests: [[{ field: "request.source", op: "equal", value: "agent" }]],
    actions: [
      { type: "env", key: "ORIGIN", params: { value: templateSpec("from-{{request.source}}") } },
      { type: "wrap", executable: "/opt/sandbox", args: ["--profile", "read only"] },
    ],
  });
  const request: PluginTerminalCreateRequest = {
    workspaceId: "review",
    cwd: "/repo",
    source: "agent",
    command: "/bin/sh",
    args: ["-l"],
    name: null,
    input: null,
    env: { ORIGIN: "client", KEEP: "yes" },
    wrap: ["/opt/previous"],
  };
  assert.equal(await hooks.beforeLaunch("terminalCreating", { ...request, workspaceId: "other" }, t.signal), undefined);
  assert.deepEqual(await hooks.beforeLaunch("terminalCreating", request, t.signal), {
    ...request,
    env: { ORIGIN: "from-agent", KEEP: "yes" },
    wrap: ["/opt/sandbox", "--profile", "read only"],
  });
  assert.equal(request.env.ORIGIN, "client");
});

test("commands without a workspace skip scoped rules but still match global teardown rules", async t => {
  const hooks = configuredHooks({
    ...scope,
    id: "protect",
    event: "commandRunning",
    workspaceIds: ["release"],
    actions: [{ type: "deny", text: "Protected workspace" }],
  }, {
    ...scope,
    id: "cleanup",
    event: "commandRunning",
    tests: [[{ field: "request.purpose", op: "equal", value: "teardown" }]],
    actions: [{ type: "env", key: "CLEANUP", value: "yes" }],
  });
  const request = { workspaceId: null, cwd: "/repo", command: "cleanup", purpose: "teardown" as const, env: {} };
  assert.deepEqual(await hooks.beforeLaunch("commandRunning", request, t.signal), {
    ...request,
    env: { CLEANUP: "yes" },
  });
  await assert.rejects(
    hooks.beforeLaunch("commandRunning", { ...request, workspaceId: "release" }, t.signal),
    /Protected workspace/,
  );
});
