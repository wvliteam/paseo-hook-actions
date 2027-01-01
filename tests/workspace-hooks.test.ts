import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { PluginHookWorkspace } from "@getpaseo/plugin/server";
import { Controller } from "../server/controller";
import type { PaseoApi } from "../server/sdk-types";
import { Store, journalSchema } from "../server/store";
import { WorkspaceHooks } from "../server/workspace-hooks";
import { settingsSchema } from "../shared/contracts";
import { CUSTOM_STATUS_KEY } from "../shared/plugin-id";
import { templateSpec } from "../shared/value-spec";

const workspace: PluginHookWorkspace = {
  id: "release", name: "Release", cwd: "/project", projectId: "project",
  archivedAt: null, untrusted: false, metadata: {},
};
const scope = { enabled: true, providers: ["*"] };
const archiveRule = {
  ...scope, event: "workspaceArchiving", id: "unfinished",
  actions: [{ type: "workspaceWarning", text: "Please finish the review." }],
};

async function fixture(t: TestContext, settings: unknown) {
  const config = settingsSchema.parse(settings);
  const directory = await mkdtemp(join(tmpdir(), "paseo-workspace-hooks-"));
  const store = new Store(directory);
  const controller = new Controller(store, async () => config);
  t.after(async () => {
    await controller.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  return { hooks: new WorkspaceHooks(controller), store };
}

test("workspace creation preserves worktree inputs and edits only the requested metadata", async t => {
  const { hooks } = await fixture(t, { hookRules: [{
    ...scope, id: "project-title", event: "workspaceCreating",
    tests: [[{ field: "workspace.cwd", op: "equal", value: "/project" }]],
    actions: [
      { type: "workspaceTitle", params: { text: templateSpec("Review {{workspace.projectId}}") } },
      { type: "metadata.set", patch: { [CUSTOM_STATUS_KEY]: { kind: "literal", value: null } } },
    ],
  }] });
  const request = {
    source: { kind: "worktree" as const, cwd: "/project", projectId: "checkout", branchName: "review" },
    metadata: { owner: "dev", [CUSTOM_STATUS_KEY]: "previous" },
  };
  const result = await hooks.beforeCreate(request, t.signal);
  assert.deepEqual(result, { source: request.source, title: "Review checkout", metadata: { owner: "dev" } });
  assert.equal(request.metadata[CUSTOM_STATUS_KEY], "previous");
  assert.equal(await hooks.beforeCreate({ source: { kind: "managed_directory" } }, t.signal), undefined);
});

test("archive checks stop at the first match without loading unrelated agent state", async t => {
  const later = { ...archiveRule, id: "later", tests: [[{ field: "workspace.hasActiveRecovery", op: "equal", value: true }]] };
  const { hooks } = await fixture(t, { hookRules: [archiveRule, later] });
  const paseo = { agents: { list: async () => assert.fail("Unexpected agent list request") } } as unknown as PaseoApi;
  const result = await hooks.beforeArchive(workspace, paseo, t.signal);
  assert.deepEqual(result?.warnings, [{ code: "unfinished", message: "Please finish the review." }]);
});

test("archive checks combine background sessions and recovery facts across pages", async t => {
  const { hooks, store } = await fixture(t, { hookRules: [{
    ...archiveRule, workspaceIds: [workspace.id],
    tests: [[
      { field: "workspace.hasRunningAgents", op: "equal", value: true },
      { field: "workspace.hasPendingPermissions", op: "equal", value: true },
      { field: "workspace.hasActiveRecovery", op: "equal", value: true },
    ]],
    actions: [{ type: "workspaceWarning", params: { text: templateSpec("Uncertain: {{workspace.hasUncertainRecovery}}") } }],
  }] });
  await store.write(journalSchema.parse({
    schemaVersion: 1, agentId: "recovering", provider: "codex", incidentId: "turn-limit", phase: "checking",
    failedTurnId: "failed", epoch: "first", baselineSeq: 2, userSeq: 1, configHash: "config",
    compactMessageId: "compact", resumeMessageId: "resume", attempts: [], processed: [],
    startedAt: Date.now(), updatedAt: Date.now(), reason: "Checking turn limit",
  }));
  await store.writeThreshold("reviewer", { messageId: "compact-review", epoch: "review", baselineSeq: 1, startedAt: Date.now() });
  const paseo = { agents: {
    list: async ({ filter, page }: { filter: { workspaceId: string; includeBackground: boolean }; page: { cursor?: string } }) => {
      assert.equal(filter.workspaceId, workspace.id);
      if (!page.cursor) return {
        entries: [{ agent: { id: "reviewer", status: "idle", pendingPermissions: [{ id: "review" }] } }],
        pageInfo: { nextCursor: "background" },
      };
      assert.equal(page.cursor, "background");
      const agent = { id: "recovering", status: "running", background: true, pendingPermissions: [] };
      return { entries: filter.includeBackground ? [{ agent }] : [], pageInfo: { nextCursor: null } };
    },
  } } as unknown as PaseoApi;
  const result = await hooks.beforeArchive(workspace, paseo, t.signal);
  assert.deepEqual(result?.warnings, [{ code: "unfinished", message: "Uncertain: true" }]);
  assert.equal(await hooks.beforeArchive({ ...workspace, id: "other" }, paseo, t.signal), undefined);
});

test("hourly notification limits are shared by steps but independent across workspaces", async t => {
  const delivered: string[] = [];
  const webhook = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    delivered.push(JSON.parse(Buffer.concat(chunks).toString()).workspaceId);
    response.writeHead(204).end();
  });
  await new Promise<void>(resolve => webhook.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => webhook.close(() => resolve())));
  const { port } = webhook.address() as AddressInfo;
  const notify = { type: "notify", text: "Created", target: "local", maxPerHour: 1 };
  const { hooks } = await fixture(t, {
    targets: [{ id: "local", kind: "webhook", url: `http://127.0.0.1:${port}/`, allowPrivateNetwork: true }],
    hookRules: [{ ...scope, event: "workspaceCreated", id: "report", actions: [notify, notify] }],
  });
  await hooks.notify("workspaceCreated", workspace, t.signal);
  await hooks.notify("workspaceCreated", { ...workspace, id: "staging" }, t.signal);
  assert.deepEqual(delivered, ["release", "staging"]);
});
