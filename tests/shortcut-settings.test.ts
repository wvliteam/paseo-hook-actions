import assert from "node:assert/strict";
import test from "node:test";
import { editableShortcutSettings, validateRuleSettings, validateShortcutChange } from "../client/shortcut-settings";
import { bindShortcut, resolveShortcutSettings, type ActionTemplate } from "../shared/action-templates";
import { settingsSchema } from "../shared/contracts";
import { resolveFailure } from "../shared/hook-actions";

const note: ActionTemplate = { id: "note", name: "写备注", action: { type: "note", text: "原文" } };
const direct = (id: string) => ({ id, enabled: true, event: "started", providers: ["*"], actions: [bindShortcut(note, "keep")] });

test("saving targets checks new and edited Webhooks without blocking untouched legacy targets", () => {
  const local = { id: "local", kind: "webhook" as const, url: "http://localhost/hooks" };
  const credentials = { ...local, id: "legacy", url: "https://old:password@example.com/hooks" };
  const saved = settingsSchema.parse({ rules: [], targets: [credentials] });
  const draft = structuredClone(saved);
  draft.targets.push(local);
  assert.match(validateRuleSettings(draft, [], saved).error ?? "", /私有网络/);

  draft.targets = [credentials, { ...local, allowPrivateNetwork: true }];
  const permitted = validateRuleSettings(draft, [], saved);
  assert.ok(permitted.values, permitted.error);
  assert.deepEqual(permitted.values.targets, draft.targets);

  draft.targets = [local];
  assert.match(validateRuleSettings(draft, [], permitted.values).error ?? "", /私有网络/);
  draft.targets = [{ ...credentials, allowPrivateNetwork: true }];
  assert.match(validateRuleSettings(draft, [], saved).error ?? "", /用户名或密码/);
});

test("saving settings preserves untouched legacy stdio targets and rejects new or edited ones containing NUL", () => {
  const legacy = {
    id: "tools",
    kind: "mcp" as const,
    transport: "stdio" as const,
    command: "node",
    args: ["tools\0.mjs"],
  };
  const saved = settingsSchema.parse({ targets: [legacy] });
  const unrelatedEdit = validateRuleSettings({ ...saved, enabled: false }, [], saved);
  assert.ok(unrelatedEdit.values, unrelatedEdit.error);
  assert.deepEqual(unrelatedEdit.values.targets, [legacy]);

  const added = validateRuleSettings(saved, [], { ...saved, targets: [] });
  assert.match(added.error ?? "", /启动参数不能包含 NUL/);
  const edited = { ...legacy, command: "no\0de", args: ["tools.mjs"] };
  assert.match(validateRuleSettings({ ...saved, targets: [edited] }, [], saved).error ?? "", /命令不能包含 NUL/);
});

test("reverting optional fields on a legacy Webhook lets other targets save without accepting real changes", () => {
  const legacy = { id: "legacy", kind: "webhook" as const, url: "http://localhost/hooks" };
  const saved = settingsSchema.parse({ targets: [legacy] });
  const reverted = { ...legacy, allowPrivateNetwork: undefined, body: undefined, timeoutMs: undefined };
  const other = { id: "other", kind: "webhook" as const, url: "https://example.org/hooks" };
  const result = validateRuleSettings({ ...saved, targets: [reverted, other] }, [], saved);
  assert.ok(result.values, result.error);
  assert.ok(result.values.targets.some(target => target.id === other.id));

  for (const changed of [{ ...legacy, allowPrivateNetwork: false }, { ...legacy, body: null }]) {
    const rejected = validateRuleSettings({ ...saved, targets: [changed, other] }, [], saved);
    assert.match(rejected.error ?? "", /私有网络/);
  }
});

test("reordering legacy headers preserves the target but changing their values requires a valid URL", () => {
  const local = {
    id: "legacy", kind: "webhook" as const, url: "http://localhost/hooks",
    headers: { Accept: "application/json", "X-Source": "hooks" },
  };
  const saved = settingsSchema.parse({ targets: [local] });
  const draft = structuredClone(saved);
  const headers = { "X-Source": "hooks", Accept: "application/json" };
  draft.targets = [{ ...local, headers }];
  const unchanged = validateRuleSettings(draft, [], saved);
  assert.ok(unchanged.values, unchanged.error);
  headers["X-Source"] = "changed";
  assert.match(validateRuleSettings(draft, [], saved).error ?? "", /私有网络/);
});

test("two blocked named notifications on one rule can be repaired one destination at a time", () => {
  const first = { id: "ops", kind: "webhook" as const, url: "http://ops.internal/notify" };
  const second = { id: "support", kind: "webhook" as const, url: "http://support.internal/notify" };
  const entries: ActionTemplate[] = [first, second].map(target => ({
    id: `notify-${target.id}`,
    name: target.id,
    action: { type: "notify", target: target.id, text: "started" },
  }));
  const rule = { ...direct("notify-both"), actions: entries.map(entry => bindShortcut(entry)) };
  const saved = settingsSchema.parse({ rules: [], hookRules: [rule], targets: [first, second] });
  const repairedFirst = { ...first, allowPrivateNetwork: true };
  const partial = validateRuleSettings({ ...saved, targets: [repairedFirst, second] }, entries, saved);
  assert.ok(partial.values, partial.error);
  const runtime = resolveShortcutSettings(partial.values, entries);
  assert.deepEqual(runtime.values.hookRules, []);
  assert.deepEqual(runtime.issues.map(issue => issue.targetId), [second.id]);
  const repairedSecond = { ...second, url: "https://support.example.com/notify" };
  const repaired = validateRuleSettings({ ...partial.values, targets: [repairedFirst, repairedSecond] }, entries, partial.values);
  assert.ok(repaired.values, repaired.error);
  assert.deepEqual(resolveShortcutSettings(repaired.values, entries).values.hookRules, saved.hookRules);
});

test("a blocked notification does not prevent editing a shared note, but its consumers still check compatibility", () => {
  const target = { id: "blocked", kind: "webhook", url: "http://localhost/hooks" };
  const mixed = {
    ...direct("mixed"),
    actions: [{ type: "notify", target: target.id, text: "started" }, bindShortcut(note)],
  };
  const saved = settingsSchema.parse({ rules: [], targets: [target], hookRules: [mixed, direct("independent")] });
  const edited: ActionTemplate = { ...note, action: { type: "note", text: "updated" } };
  assert.equal(validateShortcutChange(note, edited, [note], [saved]), undefined);
  const incompatible: ActionTemplate = { ...note, action: { type: "instruction", text: "startup only" } };
  assert.match(validateShortcutChange(note, incompatible, [note], [saved]) ?? "", /mixed.*不支持/);
});

test("deleting the last rule using a blocked chain retains the chain without accepting new references", () => {
  const target = { id: "blocked", kind: "webhook", url: "http://localhost/hooks" };
  const list = {
    id: "alerts", name: "Alerts", revision: 1,
    actions: [{ type: "notify", target: target.id, text: "started" }],
  };
  const rule = { ...direct("alerts-rule"), actions: [], actionListId: list.id };
  const saved = settingsSchema.parse({ rules: [], targets: [target], hookRules: [rule], actionLists: [list] });
  const removed = validateRuleSettings({ ...saved, hookRules: [] }, [], saved);
  assert.ok(removed.values, removed.error);
  assert.deepEqual(removed.values.actionLists, saved.actionLists);
  assert.match(validateRuleSettings(saved, [], removed.values).error ?? "", /私有网络/);
});

test("a missing shortcut can be repaired one rule at a time without erasing other unresolved rules", () => {
  const saved = settingsSchema.parse({ rules: [], hookRules: [direct("A"), direct("B")] });
  const config = editableShortcutSettings(saved, []);
  assert.deepEqual(config, saved);
  config.hookRules[0] = { ...config.hookRules[0], actions: [{ type: "note", text: "修复" }] };
  const repaired = validateRuleSettings(config, [], saved);
  assert.ok(repaired.values);
  assert.deepEqual(repaired.values.hookRules[1], saved.hookRules[1]);
  const extra = settingsSchema.parse({ ...config, hookRules: [...config.hookRules, direct("C")] });
  assert.match(validateRuleSettings(extra, [], saved).error ?? "", /C/);
});

test("an incompatible shared shortcut stays editable from the original failure rule", () => {
  const original = settingsSchema.parse({ actionLists: [{ id: "L", name: "共享", revision: 1, actions: [bindShortcut(note, "keep")] }],
    rules: [{ id: "F", enabled: true, actionListId: "L", actions: [], providers: ["*"], trigger: { errorCodes: [], messageContains: [] },
      conditions: [[{ field: "provider", op: "equal", value: "codex" }]] }] });
  const updated: ActionTemplate = { ...note, action: { type: "instruction", text: "配置已变更" } };
  const draft = editableShortcutSettings(original, [updated]);
  assert.deepEqual(resolveFailure(draft.rules[0], draft.actionLists).actions, original.actionLists[0].actions);
  assert.match(validateShortcutChange(note, updated, [note], [original]) ?? "", /F/);
  assert.match(validateShortcutChange(note, undefined, [note], [original]) ?? "", /F.*共享/);
  const changed = { ...note, name: "新名称", action: { type: "note" as const, text: "新参数" } };
  assert.equal(validateShortcutChange(note, changed, [note], [original]), undefined);
  assert.deepEqual(validateRuleSettings(original, [changed], original).values?.actionLists[0].actions, [bindShortcut(changed, "keep")]);
});

test("unknown target dependencies forbid deleting or changing identities but not connection repairs", () => {
  const target = { id: "ops", kind: "webhook" as const, url: "https://example.org/alert" };
  const saved = settingsSchema.parse({ rules: [], targets: [target] });
  const validate = (targets: typeof saved.targets) =>
    validateRuleSettings({ ...saved, targets }, [], saved, [], [], false);
  assert.match(validate([]).error ?? "", /目标/);
  assert.match(validate([{ ...target, id: "other" }]).error ?? "", /目标/);
  assert.match(validate([{ ...target, kind: "mcp", transport: "http" }]).error ?? "", /目标/);
  assert.ok(validate([{ ...target, url: "https://example.org/repaired" }]).values);
  assert.ok(validate([target, { ...target, id: "extra" }]).values);
  assert.ok(validateRuleSettings({ ...saved, targets: [] }, [], saved).values);
});

test("named actions and unused inline chains guard target IDs and kinds, not stale shortcut copies", () => {
  const webhook = { id: "ops", kind: "webhook" as const, url: "https://example.org/alert" };
  const mcp = { ...webhook, kind: "mcp" as const, transport: "http" as const };
  for (const target of [webhook, mcp]) {
    const otherKind = target === webhook ? mcp : webhook;
    const entry: ActionTemplate = { id: "live", name: "Live", action: target.kind === "webhook"
      ? { type: "notify", target: target.id, text: "sample" } : { type: "mcp", target: target.id } };
    const list = { id: "list", name: "Shared", revision: 1, actions: [entry.action] };
    const saved = settingsSchema.parse({ targets: [target], actionLists: [list], rules: [] });
    const plain = { ...saved, actionLists: [] };
    for (const targets of [[], [otherKind], [{ ...target, id: "changed" }]]) {
      assert.match(validateRuleSettings({ ...plain, targets }, [entry], plain).error ?? "", /Live/);
      assert.match(validateRuleSettings({ ...saved, targets }, [], saved).error ?? "", /Shared/);
    }
    const stale = { ...saved, actionLists: [{ ...list, actions: [bindShortcut(entry)] }] };
    const replaced = { ...note, id: entry.id };
    assert.ok(validateRuleSettings({ ...stale, targets: [] }, [replaced], stale).values);
  }
});
