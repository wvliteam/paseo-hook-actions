import test from "node:test";
import assert from "node:assert/strict";
import { createSettingsCoordinator, hasShortcutReference, type LibraryReadState, type SettingsReadState, type SettingsSource } from "../server/settings-state";
import { bindShortcut, templateCatalog, type ActionTemplate } from "../shared/action-templates";
import { preferences, type RecoverySettings } from "../shared/contracts";
import type { HookRule } from "../shared/hook-actions";
import type { RecoveryRule } from "../shared/rules";

function mockSource<State>(initialRead: () => Promise<State>): {
  source: SettingsSource<State>;
  emit: (state: State) => void;
  listenerCount: () => number;
} {
  const listeners = new Set<(state: State) => void | Promise<void>>();
  return {
    source: {
      read: initialRead,
      subscribe(listener) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    },
    emit(state) {
      for (const listener of listeners) void listener(state);
    },
    listenerCount: () => listeners.size,
  };
}

const preset: ActionTemplate = { id: "named-note", name: "命名备注", action: { type: "note", text: "from-template" } };
const hookRule = (id: string, actions: HookRule["actions"], actionListId?: string): HookRule => ({
  id,
  event: "started",
  providers: ["*"],
  enabled: true,
  actions,
  ...(actionListId ? { actionListId } : {}),
});
const failureRule = (id: string, actions: RecoveryRule["actions"]): RecoveryRule => ({
  id,
  enabled: true,
  providers: ["*"],
  trigger: { errorCodes: ["turn_limit"], messageContains: [] },
  actions,
});
const readySettings = (values: Record<string, unknown>): SettingsReadState => ({
  status: "ready",
  revision: "1",
  values: preferences.schema.parse(values),
});
const readyLibrary = (templates: ActionTemplate[]): LibraryReadState => ({
  status: "ready",
  revision: "1",
  values: templateCatalog.schema.parse({ templates }),
});
const noteText = (action: HookRule["actions"][number] | RecoveryRule["actions"][number]) =>
  action.type === "note" ? action.text : undefined;

test("normal ready settings and ready library resolve shortcuts and allow empty ready library", async () => {
  const settings = mockSource(async () => readySettings({
    rules: [],
    hookRules: [hookRule("linked", [bindShortcut(preset)]), hookRule("fallback", [{ type: "note", text: "fallback" }])],
  }));
  const library = mockSource(async () => readyLibrary([preset]));
  const coordinator = createSettingsCoordinator(settings.source, library.source);

  const loaded = await coordinator.readSettings();
  assert.deepEqual(loaded.hookRules.map(r => r.id), ["linked", "fallback"]);
  assert.equal(noteText(loaded.hookRules[0].actions[0]), "from-template");

  // Unconfigured / empty library with status === "ready" is valid and works for non-shortcut configs.
  const plainSettings = mockSource(async () => readySettings({
    rules: [failureRule("default", [{ type: "note", text: "plain" }])],
    hookRules: [],
  }));
  const emptyLibrary = mockSource(async () => readyLibrary([]));
  const emptyCoordinator = createSettingsCoordinator(plainSettings.source, emptyLibrary.source);
  const plainLoaded = await emptyCoordinator.readSettings();
  assert.equal(plainLoaded.rules.length, 1);
  assert.equal(noteText(plainLoaded.rules[0].actions[0]), "plain");
  assert.ok(emptyCoordinator.effectiveSettings());
});

test("fails closed when library fails before first load and recovery references any shortcutId", async t => {
  const errors: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { errors.push(args); });

  const configs: Record<string, unknown>[] = [
    {
      rules: [
        failureRule("high-priority-shortcut", [{ type: "note", text: "stale", shortcutId: preset.id }]),
        failureRule("lower-priority-fallback", [{ type: "note", text: "fallback" }]),
      ],
      hookRules: [],
    },
    {
      rules: [],
      hookRules: [
        hookRule("high-priority-hook", [bindShortcut(preset)]),
        hookRule("lower-priority-hook", [{ type: "note", text: "fallback" }]),
      ],
    },
    {
      rules: [],
      actionLists: [{ id: "shared", name: "共享动作链", revision: 1, actions: [bindShortcut(preset)] }],
      hookRules: [hookRule("via-list", [], "shared")],
    },
  ];

  for (const config of configs) {
    assert.equal(hasShortcutReference(preferences.schema.parse(config) as RecoverySettings), true);

    const rejectedSettings = mockSource(async () => readySettings(config));
    const rejectingLibrary = mockSource<LibraryReadState>(async () => { throw new Error("disk read failed"); });
    const c1 = createSettingsCoordinator(rejectedSettings.source, rejectingLibrary.source);
    await assert.rejects(() => c1.readSettings(), /动作模板库暂不可用/);
    assert.equal(c1.effectiveSettings(), null);

    for (const status of ["error", "invalid"] as const) {
      const settings = mockSource(async () => readySettings(config));
      const badLibrary = mockSource<LibraryReadState>(async () => ({ status, revision: "1", error: "corrupt" }));
      const c2 = createSettingsCoordinator(settings.source, badLibrary.source);
      await assert.rejects(() => c2.readSettings(), /动作模板库暂不可用/);
      assert.equal(c2.effectiveSettings(), null);
    }
  }
  assert.ok(errors.length >= 6);
});

test("retains previous valid actions snapshot when library read rejects or subscription emits non-ready state", async t => {
  const errors: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { errors.push(args); });

  let failRead = false;
  const settings = mockSource(async () => readySettings({
    rules: [],
    hookRules: [hookRule("linked", [bindShortcut(preset)]), hookRule("lower", [{ type: "note", text: "fallback" }])],
  }));
  const library = mockSource<LibraryReadState>(async () => {
    if (failRead) throw new Error("transient failure");
    return readyLibrary([preset]);
  });

  const coordinator = createSettingsCoordinator(settings.source, library.source);
  const notifications: Array<RecoverySettings | null> = [];
  const stop = coordinator.subscribe(current => notifications.push(current));
  t.after(stop);

  const initial = await coordinator.readSettings();
  assert.equal(noteText(initial.hookRules[0].actions[0]), "from-template");

  // Subsequent read rejection retains the previously loaded template snapshot.
  failRead = true;
  const afterReject = await coordinator.readSettings();
  assert.deepEqual(afterReject.hookRules.map(r => r.id), ["linked", "lower"]);
  assert.equal(noteText(afterReject.hookRules[0].actions[0]), "from-template");

  // Subscription emitting non-ready states also retains the snapshot instead of wiping to [].
  library.emit({ status: "error", error: "ipc disconnect" });
  library.emit({ status: "invalid", revision: "2", error: "bad json" });
  library.emit({ status: "loading" });

  const afterEvents = coordinator.effectiveSettings();
  assert.ok(afterEvents);
  assert.deepEqual(afterEvents.hookRules.map(r => r.id), ["linked", "lower"]);
  assert.equal(noteText(afterEvents.hookRules[0].actions[0]), "from-template");
  assert.equal(notifications.length, 3);
  assert.ok(notifications.every(entry => entry !== null && entry.hookRules[0].id === "linked"));

  // A later ready update supersedes the retained snapshot.
  const updated: ActionTemplate = { ...preset, action: { type: "note", text: "updated-template" } };
  library.emit(readyLibrary([updated]));
  assert.equal(noteText(coordinator.effectiveSettings()!.hookRules[0].actions[0]), "updated-template");
  assert.ok(errors.length >= 4);
});

test("recovery without shortcutId continues working when library is unavailable", async t => {
  t.mock.method(console, "error", () => {});

  const config = {
    enabled: true,
    rules: [failureRule("codex-turn-limit", [{ type: "note", text: "turn limit" }])],
    hookRules: [hookRule("plain-hook", [{ type: "note", text: "hello" }])],
  };
  const settings = mockSource(async () => readySettings(config));
  const library = mockSource<LibraryReadState>(async () => { throw new Error("unavailable"); });

  const coordinator = createSettingsCoordinator(settings.source, library.source);
  const changes: Array<RecoverySettings | null> = [];
  const stop = coordinator.subscribe(current => changes.push(current));
  t.after(stop);

  const loaded = await coordinator.readSettings();
  assert.equal(loaded.enabled, true);
  assert.deepEqual(loaded.rules.map(r => r.id), ["codex-turn-limit"]);
  assert.deepEqual(loaded.hookRules.map(r => r.id), ["plain-hook"]);

  // changed() callback must not receive null when settings are valid and contain no shortcuts.
  settings.emit(readySettings(config));
  library.emit({ status: "error", error: "still down" });
  assert.equal(changes.length, 2);
  assert.ok(changes[0]);
  assert.ok(changes[1]);
});

test("v9 settings keep unrelated rules active until a legacy stdio command or argument is repaired", async t => {
  const server = { id: "tools", kind: "mcp", transport: "stdio", command: "node", args: ["tools.mjs"] };
  const startup: HookRule = {
    ...hookRule("attach-tools", [{ type: "mcp", target: server.id }]),
    event: "resume",
    workspaceIds: ["project"],
  };
  const independent = hookRule("log-start", [{ type: "note", text: "started" }]);
  const config = {
    rules: [failureRule("recover", [{ type: "note", text: "turn limit" }])],
    hookRules: [startup, independent],
  };
  for (const legacy of [
    { ...server, command: "no\0de" },
    { ...server, args: ["tools\0.mjs"] },
  ]) {
    const settings = mockSource(async () => readySettings({ ...config, targets: [legacy] }));
    const library = mockSource(async () => readyLibrary([]));
    const coordinator = createSettingsCoordinator(settings.source, library.source);
    t.after(coordinator.subscribe(() => {}));
    const loaded = await coordinator.readSettings();
    assert.deepEqual(loaded.targets, [legacy]);
    assert.deepEqual(loaded.rules.map(rule => rule.id), ["recover"]);
    assert.deepEqual(loaded.hookRules.map(rule => rule.id), [independent.id]);

    settings.emit(readySettings({ ...config, targets: [server] }));
    assert.deepEqual(coordinator.effectiveSettings()?.hookRules.map(rule => rule.id), [startup.id, independent.id]);
  }
});

test("an unavailable library does not turn a blocked Webhook into a global settings failure", async t => {
  t.mock.method(console, "error", () => {});
  const target = { id: "local", kind: "webhook", url: "http://localhost/hook" };
  const notify: ActionTemplate = {
    id: "notify-local",
    name: "Notify",
    action: { type: "notify", target: target.id, text: "local" },
  };
  const settings = mockSource(async () => readySettings({
    targets: [target],
    rules: [],
    hookRules: [
      hookRule("blocked", [notify.action]),
      hookRule("blocked-named", [bindShortcut(notify)]),
      hookRule("independent", [{ type: "note", text: "hello" }]),
    ],
  }));
  const library = mockSource<LibraryReadState>(async () => readyLibrary([notify]));
  const coordinator = createSettingsCoordinator(settings.source, library.source);
  t.after(coordinator.subscribe(() => {}));
  const loaded = await coordinator.readSettings();
  assert.deepEqual(loaded.hookRules.map(rule => rule.id), ["independent"]);
  library.emit({ status: "loading" });
  assert.deepEqual(coordinator.effectiveSettings()?.hookRules, loaded.hookRules);
});

test("invalid settings fail closed, subscription wins over stale read, and cleanup unsubscribes", async t => {
  t.mock.method(console, "error", () => {});

  let holdRead = true;
  let settingsInvalid = false;
  let resolveLibraryRead!: (state: LibraryReadState) => void;
  const settings = mockSource<SettingsReadState>(async () =>
    settingsInvalid
      ? { status: "invalid", revision: "3", error: "broken" }
      : readySettings({ rules: [], hookRules: [hookRule("linked", [bindShortcut(preset)])] }));
  const library = mockSource<LibraryReadState>(() =>
    holdRead ? new Promise(resolve => { resolveLibraryRead = resolve; }) : Promise.resolve(readyLibrary([preset])));

  const coordinator = createSettingsCoordinator(settings.source, library.source);
  const stop = coordinator.subscribe(() => {});
  assert.equal(settings.listenerCount(), 1);
  assert.equal(library.listenerCount(), 1);

  const pendingRead = coordinator.readSettings();
  const newer: ActionTemplate = { ...preset, action: { type: "note", text: "from-subscribe" } };
  library.emit(readyLibrary([newer]));
  holdRead = false;
  resolveLibraryRead(readyLibrary([preset]));

  const resolved = await pendingRead;
  assert.equal(noteText(resolved.hookRules[0].actions[0]), "from-subscribe");

  settingsInvalid = true;
  settings.emit({ status: "invalid", revision: "3", error: "broken" });
  assert.equal(coordinator.effectiveSettings(), null);
  await assert.rejects(() => coordinator.readSettings(), /插件设置无效/);

  stop();
  assert.equal(settings.listenerCount(), 0);
  assert.equal(library.listenerCount(), 0);
});

test("fails closed on stale retained snapshot when recovery references new shortcutId while library is non-ready or read rejects, then recovers", async t => {
  t.mock.method(console, "error", () => {});

  const t1: ActionTemplate = { id: "t1", name: "模板一", action: { type: "note", text: "from-t1" } };
  const t2: ActionTemplate = { id: "t2", name: "模板二", action: { type: "note", text: "from-t2" } };
  const initialConfig = {
    rules: [failureRule("r1", [{ type: "note", text: "stale", shortcutId: t1.id! }])],
    hookRules: [],
  };
  const updatedConfig = {
    rules: [
      failureRule("r2-high", [{ type: "note", text: "stale", shortcutId: t2.id! }]),
      failureRule("r1-low", [{ type: "note", text: "stale", shortcutId: t1.id! }]),
      failureRule("fallback", [{ type: "note", text: "fallback" }]),
    ],
    hookRules: [],
  };

  // Case 1: subscription emits error / loading after initial ready snapshot [T1].
  let currentConfig = initialConfig;
  let currentLibrary: LibraryReadState = readyLibrary([t1]);
  const settings = mockSource(async () => readySettings(currentConfig));
  const library = mockSource(async () => currentLibrary);
  const coordinator = createSettingsCoordinator(settings.source, library.source);
  const notifications: Array<RecoverySettings | null> = [];
  const stop = coordinator.subscribe(current => notifications.push(current));
  t.after(stop);

  const initial = await coordinator.readSettings();
  assert.deepEqual(initial.rules.map(r => r.id), ["r1"]);
  assert.equal(noteText(initial.rules[0].actions[0]), "from-t1");

  currentLibrary = { status: "error", error: "ipc down" };
  library.emit(currentLibrary);
  assert.equal(noteText(coordinator.effectiveSettings()!.rules[0].actions[0]), "from-t1");

  currentConfig = updatedConfig;
  settings.emit(readySettings(updatedConfig));
  assert.equal(notifications.at(-1), null);
  assert.equal(coordinator.effectiveSettings(), null);

  currentLibrary = { status: "loading" };
  library.emit(currentLibrary);
  assert.equal(coordinator.effectiveSettings(), null);
  await assert.rejects(
    () => coordinator.readSettings(),
    err => err instanceof Error && err.message === "动作模板库暂不可用，已暂停自动规则",
  );
  assert.equal(coordinator.effectiveSettings(), null);

  // Recovers once library becomes ready with [T1, T2].
  currentLibrary = readyLibrary([t1, t2]);
  library.emit(currentLibrary);
  const recoveredEffective = coordinator.effectiveSettings();
  assert.ok(recoveredEffective);
  assert.deepEqual(recoveredEffective.rules.map(r => r.id), ["r2-high", "r1-low", "fallback"]);
  assert.deepEqual(recoveredEffective.rules.map(r => noteText(r.actions[0])), ["from-t2", "from-t1", "fallback"]);

  const recoveredRead = await coordinator.readSettings();
  assert.deepEqual(recoveredRead.rules.map(r => r.id), ["r2-high", "r1-low", "fallback"]);
  assert.deepEqual(recoveredRead.rules.map(r => noteText(r.actions[0])), ["from-t2", "from-t1", "fallback"]);

  // Case 2: library.read() rejects after initial ready snapshot [T1].
  let rejectConfig = initialConfig;
  let libraryMode: "t1" | "reject" | "both" = "t1";
  const settings2 = mockSource(async () => readySettings(rejectConfig));
  const library2 = mockSource<LibraryReadState>(async () => {
    if (libraryMode === "reject") throw new Error("disk timeout");
    return readyLibrary(libraryMode === "both" ? [t1, t2] : [t1]);
  });
  const coordinator2 = createSettingsCoordinator(settings2.source, library2.source);

  const initial2 = await coordinator2.readSettings();
  assert.equal(noteText(initial2.rules[0].actions[0]), "from-t1");

  rejectConfig = updatedConfig;
  libraryMode = "reject";
  await assert.rejects(
    () => coordinator2.readSettings(),
    err => err instanceof Error && err.message === "动作模板库暂不可用，已暂停自动规则",
  );
  assert.equal(coordinator2.effectiveSettings(), null);

  libraryMode = "both";
  const recovered2 = await coordinator2.readSettings();
  assert.deepEqual(recovered2.rules.map(r => r.id), ["r2-high", "r1-low", "fallback"]);
  assert.deepEqual(recovered2.rules.map(r => noteText(r.actions[0])), ["from-t2", "from-t1", "fallback"]);
  assert.deepEqual(coordinator2.effectiveSettings()!.rules.map(r => r.id), ["r2-high", "r1-low", "fallback"]);
});

test("ready library preserves existing behavior when a rule references a genuinely nonexistent shortcut", async () => {
  const t1: ActionTemplate = { id: "t1", name: "模板一", action: { type: "note", text: "from-t1" } };
  const settings = mockSource(async () => readySettings({
    rules: [
      failureRule("missing-shortcut", [{ type: "note", text: "stale", shortcutId: "nonexistent-shortcut" }]),
      failureRule("valid-t1", [{ type: "note", text: "stale", shortcutId: t1.id! }]),
      failureRule("fallback", [{ type: "note", text: "fallback" }]),
    ],
    hookRules: [
      hookRule("missing-hook", [{ type: "note", text: "stale", shortcutId: "nonexistent-shortcut" }]),
      hookRule("valid-hook", [bindShortcut(t1)]),
    ],
  }));
  const library = mockSource(async () => readyLibrary([t1]));
  const coordinator = createSettingsCoordinator(settings.source, library.source);

  const loaded = await coordinator.readSettings();
  assert.deepEqual(loaded.rules.map(r => r.id), ["valid-t1", "fallback"]);
  assert.deepEqual(loaded.rules.map(r => noteText(r.actions[0])), ["from-t1", "fallback"]);
  assert.deepEqual(loaded.hookRules.map(r => r.id), ["valid-hook"]);
  assert.equal(noteText(loaded.hookRules[0].actions[0]), "from-t1");

  const effective = coordinator.effectiveSettings();
  assert.ok(effective);
  assert.deepEqual(effective.rules.map(r => r.id), ["valid-t1", "fallback"]);
  assert.deepEqual(effective.hookRules.map(r => r.id), ["valid-hook"]);
});

test("unavailable templates ignore disabled and unconsumed references, then fail closed when activated", async t => {
  t.mock.method(console, "error", () => {});
  const linked = { type: "note" as const, text: "stale", shortcutId: "unavailable-reference" };
  const cases: Record<string, unknown>[] = [
    { rules: [{ ...failureRule("disabled-failure", [linked]), enabled: false }], hookRules: [hookRule("plain", [{ type: "note", text: "plain" }])] },
    { rules: [], hookRules: [{ ...hookRule("disabled-event", [linked]), enabled: false }, hookRule("plain", [{ type: "note", text: "plain" }])] },
    { rules: [], hookRules: [hookRule("plain", [{ type: "note", text: "plain" }])], actionLists: [{ id: "orphan", name: "Orphan", revision: 1, actions: [linked] }] },
    { rules: [], hookRules: [hookRule("plain-bound", [], "plain-list")], actionLists: [{ id: "plain-list", name: "Plain", revision: 1, actions: [{ type: "note", text: "plain" }] }] },
    { enabled: false, rules: [failureRule("plugin-disabled", [linked])], hookRules: [] },
  ];
  for (const config of cases) {
    const parsed = preferences.schema.parse(config) as RecoverySettings;
    assert.equal(hasShortcutReference(parsed), false);
    let current = config;
    const settings = mockSource(async () => readySettings(current));
    let libraryMode: "unavailable" | "ready" = "unavailable";
    const library = mockSource<LibraryReadState>(async () => libraryMode === "ready" ? readyLibrary([preset]) : { status: "loading" });
    const coordinator = createSettingsCoordinator(settings.source, library.source);
    const stop = coordinator.subscribe(() => {});
    t.after(stop);
    const loaded = await coordinator.readSettings();
    assert.equal(loaded.enabled, parsed.enabled);
    assert.ok(coordinator.effectiveSettings());
    libraryMode = "ready";
    await coordinator.readSettings();
    libraryMode = "unavailable";
    library.emit({ status: "loading" });
    assert.ok(coordinator.effectiveSettings(), "cached snapshots also ignore inactive broken consumers");
    current = { rules: [failureRule("new-active", [{ ...linked, shortcutId: "not-in-snapshot" }])], hookRules: [] };
    settings.emit(readySettings(current));
    assert.equal(coordinator.effectiveSettings(), null, "activation of an unresolved dependency must pause before fallback execution");
    await assert.rejects(() => coordinator.readSettings(), /动作模板库暂不可用/);
  }
});

test("a frozen library pauses active consumers rather than selecting a fallback or reusing stale actions", async t => {
  t.mock.method(console, "error", () => {});
  const frozen: LibraryReadState = {
    status: "ready", revision: "2",
    values: templateCatalog.schema.parse({ definitionVersion: 999, templates: [preset] }),
  };
  const linked = failureRule("linked", [{ type: "note", text: "old", shortcutId: preset.id }]);
  const fallback = failureRule("fallback", [{ type: "note", text: "fallback" }]);
  const settings = mockSource(async () => readySettings({ rules: [linked, fallback] }));
  let catalog: LibraryReadState = frozen;
  const library = mockSource<LibraryReadState>(async () => catalog);
  const coordinator = createSettingsCoordinator(settings.source, library.source);
  const changes: Array<RecoverySettings | null> = [];
  t.after(coordinator.subscribe(settings => changes.push(settings)));

  await assert.rejects(coordinator.readSettings(), /动作模板库/);
  assert.equal(coordinator.effectiveSettings(), null);
  library.emit(readyLibrary([preset]));
  assert.equal(changes.at(-1)?.rules[0].id, "linked");
  library.emit(frozen);
  assert.equal(changes.at(-1), null);
  library.emit({ status: "loading" });
  assert.equal(changes.at(-1), null);

  settings.emit(readySettings({ rules: [fallback], hookRules: [hookRule("via-list", [], "shared")],
    actionLists: [{ id: "shared", name: "Shared", revision: 1, actions: [bindShortcut(preset)] }] }));
  library.emit(frozen);
  assert.equal(changes.at(-1), null);
  settings.emit(readySettings({ rules: [{ ...linked, enabled: false }, fallback] }));
  assert.equal(changes.at(-1)?.rules[0].id, "fallback");

  // A known empty library or a single unavailable entry still isolates only invalid references.
  for (const values of [{ templates: [] }, { templates: [{ ...preset, definitionVersion: 999 }] }]) {
    catalog = { status: "ready", revision: "3", values: templateCatalog.schema.parse(values) };
    assert.equal((await coordinator.readSettings()).rules[0].id, "fallback");
  }
  catalog = readyLibrary([preset]);
  assert.equal((await coordinator.readSettings()).rules[0].id, "linked");
});

test("an older read cannot revive stale actions after a newer read sees a frozen library", async () => {
  const settings = mockSource(async () => readySettings({
    rules: [failureRule("linked", [{ type: "note", text: "old", shortcutId: preset.id }]),
      failureRule("fallback", [{ type: "note", text: "fallback" }])],
  }));
  let release!: (value: LibraryReadState) => void;
  let current = new Promise<LibraryReadState>(resolve => { release = resolve; });
  const library = mockSource(() => current);
  const coordinator = createSettingsCoordinator(settings.source, library.source);
  const earlier = coordinator.readSettings();
  current = Promise.resolve({
    status: "ready", revision: "2", values: templateCatalog.schema.parse({ definitionVersion: 999 }),
  });
  await assert.rejects(coordinator.readSettings(), /动作模板库/);
  release(readyLibrary([preset]));
  await assert.rejects(earlier, /动作模板库/);
  assert.equal(coordinator.effectiveSettings(), null);
  current = Promise.resolve(readyLibrary([preset]));
  assert.equal((await coordinator.readSettings()).rules[0].id, "linked");
});
