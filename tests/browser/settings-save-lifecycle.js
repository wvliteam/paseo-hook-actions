// Exercise the real settings screen against a controlled, in-memory settings host.
async page => {
  const results = [];
  page.setDefaultTimeout(5000);
  const baseUrl = page.url().split("?")[0];
  const settingsModule = await page.evaluate(() => performance.getEntriesByType("resource")
    .find(entry => new URL(entry.name).pathname.endsWith("/client/settings.tsx"))?.name);
  const fixture = new URL("../tests/browser/fixtures/i18n-errors-host.jsx", settingsModule).href;
  const harness = new URL("/settings-save-lifecycle.html", baseUrl).href;
  const harnessRoute = harness + "*";
  const adapters = /\/(settings-store|host-ui)\.tsx(?:\?.*)?$/;
  const button = (name, root = page) => root.getByRole("button", { name, exact: true });
  const toggle = id => page.getByRole("checkbox", { name: "启用规则 " + id, exact: true });
  const bar = page.getByTestId("draft-savebar");
  const save = bar.getByRole("button", { name: /^(保存规则|正在保存…|重试保存)$/ });
  const undo = button("撤销更改", bar);
  const redo = button("重做更改", bar);
  const discard = button("放弃", bar);
  const observation = "local fixture: settings unavailable while saving";
  const rejected = "EACCES: overwrite denied at /tmp/hook-actions-fixture/overwrite.json rpc=settings.recovery.write";
  const conflictFailureGuidance = "覆盖保存失败。草稿已保留。请重试；若远端有更新，请先重新核对差异。";
  const readBlocked = "规则设置暂不可用，已保留编辑内容，恢复后才能保存。";
  const storageFailure = "EACCES: permission denied, /tmp/hook-actions-fixture/recovery.json requestType=plugin.rpc.invoke.request";
  const saveGuidance = "草稿已保留，请重试保存。";
  const pauseGuidance = "未能确认自动规则已暂停。请核对开关状态后重试。";
  const opaque = { id: "save-future", definitionVersion: 3, opaqueFields: { values: [null, false, 0, { name: "未识别" }] } };
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const checkNoConflictErrorDetails = async () => {
    const content = await page.locator("body").textContent();
    for (const marker of ["EACCES", "/tmp/hook-actions-fixture/", "rpc=settings.recovery.write", "requestType=plugin.rpc.invoke.request"]) {
      check(!content.includes(marker), "覆盖保存不可显示底层异常、路径或 RPC 细节: " + marker);
    }
  };
  const checked = rule => rule.getAttribute("aria-checked");
  const waitForCalls = count => page.waitForFunction(expected => window.saveLifecycle.calls.length === expected, count);
  const calls = () => page.evaluate(() => window.saveLifecycle.calls);
  const transition = (name, value) => page.evaluate(([name, value]) => window.saveLifecycle[name](value), [name, value]);
  const settle = (index, ok, remoteChange = false) =>
    page.evaluate(([index, ok, remoteChange]) => window.saveLifecycle.settle(index, ok, remoteChange), [index, ok, remoteChange]);
  const master = page.getByRole("switch", { name: "启用自动规则", exact: true });

  const boot = async ({ withoutClone = false, simulateNative = false } = {}) => {
    await page.goto(harness + (withoutClone ? "?without-clone=1" : ""));
    await page.waitForFunction(() => !!window.host);
    await page.evaluate(({ observation, opaque, withoutClone, simulateNative, storageFailure }) => {
      const host = window.host;
      if (simulateNative) host.simulateSettingsPlatform(simulateNative === "android" ? "android" : "ios");
      host.open("settings-save", "zh-CN", "");
      const seed = host.recovery;
      const currentRules = id => ({ id, enabled: true, providers: ["codex"],
        trigger: { errorCodes: ["trigger-" + id], messageContains: [] },
        actions: [{ type: "note", text: id, stepId: id }] });
      const calls = [];
      const pending = [];
      const refresh = () => {
        host.scene = { ...host.scene, props: { ...host.scene.props } };
        host.setLanguage("zh-CN");
      };
      function prepare(id, rules) {
        const ready = {
          ...seed, revision: id + "-r0", saving: false, saveError: null,
          values: { ...seed.values, enabled: true, rules },
          save(wire, expected) {
            calls.push({ host: id, wire, expected });
            ready.saving = true;
            refresh();
            return new Promise(resolve => pending.push({ resolve, ready, wire }));
          },
        };
        return ready;
      }
      const first = prepare("first", simulateNative
        ? Array.from({ length: 10 }, (_, n) => currentRules("native-" + (n + 1)))
        : [currentRules("save-a"), opaque, currentRules("save-b")]);
      if (withoutClone) {
        first.values.rules[0].actions[0].shortcutId = "fixture-note";
        host.library.values.templates = [
          { id: "fixture-note", name: "Fixture note", action: { type: "note", text: "resolved template note" } },
        ];
      }
      host.recovery = first;
      window.saveLifecycle = {
        calls,
        startingWire: JSON.parse(JSON.stringify(first.values)),
        outage() {
          host.recovery = { status: "error", error: observation, async reload() {} };
          refresh();
        },
        publishOutageSaveError(message) {
          host.recovery = { ...host.recovery, saveError: message };
          refresh();
        },
        recover() {
          // Recovery's new SDK snapshot may not know the old Promise is still in flight.
          host.recovery = first;
          first.saving = false;
          refresh();
        },
        remoteEditInPlace() {
          first.values.rules[1].opaqueFields.values[3].name = "远端高版本字段";
          first.revision = "first-r1";
          refresh();
        },
        bumpRevision() {
          first.revision = "first-r1";
          refresh();
        },
        libraryRevision(revision) {
          host.library.revision = revision;
          refresh();
        },
        switchHost() {
          host.recovery = prepare("second", [currentRules("save-c")]);
          host.scene = { ...host.scene, props: { ...host.scene.props,
            host: { id: "second", label: "Second fixture host" } } };
          refresh();
        },
        settle(index, ok, remoteChange = false) {
          const { ready, wire, resolve } = pending[index];
          ready.saving = false;
          if (ok) {
            ready.values = remoteChange ? { ...wire, settleWindowMs: wire.settleWindowMs === 5000 ? 500 : 5000 } : wire;
            ready.revision += "-saved";
            ready.saveError = null;
          } else ready.saveError = storageFailure;
          if (host.recovery === ready) refresh();
          resolve(ok);
        },
      };
      refresh();
    }, { observation, opaque, withoutClone, simulateNative, storageFailure });
  };

  async function run(name, exercise) {
    try { await exercise(); results.push({ name, status: "passed" }); }
    catch (error) { results.push({ name, status: "failed", message: String(error?.message ?? error) }); }
  }

  await page.route(adapters, route => route.fulfill({ contentType: "text/javascript",
    body: "export * from " + JSON.stringify(fixture) }));
  await page.route(harnessRoute, route => route.fulfill({ contentType: "text/html", body:
    '<meta charset="utf-8"><div id="root"></div>' +
    (new URL(route.request().url()).searchParams.has("without-clone")
      ? '<script>Object.defineProperty(globalThis,"structuredClone",{value:undefined,configurable:true,writable:true})</script>' : "") +
    '<script type="module">import {host} from ' + JSON.stringify(fixture) + ';window.host=host;</script>' }));

  try {
    await run("普通保存进行中读取失败和恢复均不会解锁规则编辑、撤销和放弃", async () => {
      await boot();
      await button("编辑规则列表").click();
      const enabled = toggle("save-a");
      check(await enabled.innerText() === "启用" && await enabled.isChecked(), "启用的规则应显示勾选的启用框");
      await enabled.click();
      check(await enabled.innerText() === "启用" && !await enabled.isChecked(), "停用的规则应显示未勾选的启用框");
      await save.click();
      await waitForCalls(1);
      await button("正在保存…", bar).waitFor();
      check(await toggle("save-b").isDisabled(), "SDK 报告正在保存时应锁定规则");
      await transition("outage");
      await page.getByText(new RegExp(observation)).first().waitFor();
      check(await toggle("save-b").isDisabled() && await undo.isDisabled() && await discard.isDisabled(),
        "保存进行中读取失败，不得解锁规则编辑、撤销或放弃");
      await transition("recover");
      await page.getByText(new RegExp(observation)).first().waitFor({ state: "hidden" });
      check(await toggle("save-b").isDisabled() && await undo.isDisabled() && await discard.isDisabled() && await save.isDisabled(),
        "读取恢复但原请求未落定，不得解锁或二次提交");
      await settle(0, true);
      await bar.waitFor({ state: "hidden" });
      const sent = await calls();
      check(sent.length === 1 && sent[0].expected === "first-r0" &&
        sent[0].wire.rules.map(rule => rule.id).join() === "save-a,save-future,save-b" &&
        sent[0].wire.rules[0].enabled === false && sent[0].wire.rules[2].enabled === true,
        "旧版本只提交一次，且写入启动时的已核对完整载荷");
    });

    await run("普通保存挂起期间断读、写入失败后仍保留草稿、Undo 和可重试载荷", async () => {
      await boot();
      await button("编辑规则列表").click();
      await toggle("save-a").click();
      await save.click();
      await waitForCalls(1);
      await transition("outage");
      await page.getByText(new RegExp(observation)).first().waitFor();
      check(await discard.isDisabled(), "未知保存结果时不能先放弃草稿");
      await settle(0, false);
      await button("重试保存", bar).waitFor();
      check((await save.textContent()) === "重试保存", "重试按钮的视觉文案须和无障碍名称一致");
      await bar.getByRole("alert").filter({ hasText: saveGuidance }).waitFor();
      check(!(await bar.textContent()).includes(storageFailure), "规则保存失败不得显示底层写入路径或 RPC 字段");
      check(await undo.isEnabled() && await checked(toggle("save-a")) === "false" && await save.isDisabled(),
        "失败后断读状态保留草稿、Undo，且不得连接不可用的设置");
      await transition("recover");
      await page.getByText(new RegExp(observation)).first().waitFor({ state: "hidden" });
      await undo.click();
      check(await checked(toggle("save-a")) === "true", "失败后应能撤销原本修改");
      await redo.click();
      check(await checked(toggle("save-a")) === "false", "失败后应能重做原本修改");
      await save.click();
      await waitForCalls(2);
      const sent = await calls();
      check(sent[0].expected === sent[1].expected &&
        JSON.stringify(sent[0].wire) === JSON.stringify(sent[1].wire),
        "显式重试应写原修订和相同的完整草稿载荷");
      await settle(1, true);
      await bar.waitFor({ state: "hidden" });
    });

    await run("另一宿主的新草稿会话不被仍在途的旧保存完成结果结束", async () => {
      await boot();
      await button("编辑规则列表").click();
      await toggle("save-a").click();
      await save.click();
      await waitForCalls(1);
      await transition("switchHost");
      await button("编辑规则列表").click();
      await toggle("save-c").click();
      await save.click();
      await waitForCalls(2);
      await settle(0, true);
      check(await bar.isVisible() && await discard.isDisabled() && await checked(toggle("save-c")) === "false",
        "旧会话成功不得结束第二个宿主草稿或解除其正在保存的互锁");
      await settle(1, true);
      await bar.waitFor({ state: "hidden" });
      const sent = await calls();
      check(sent.map(call => call.expected).join() === "first-r0,second-r0" &&
        sent[1].wire.rules.length === 1 && sent[1].wire.rules[0].id === "save-c" &&
        sent[1].wire.rules[0].enabled === false, "宿主会话分别只提交自身修订、规则及更改");
    });

    await run("没有 structuredClone 全局时可首次进入设置并保留高版本原始条目", async () => {
      await boot({ withoutClone: true });
      check(await page.evaluate(() => typeof globalThis.structuredClone === "undefined"), "模拟宿主仍有 structuredClone");
      await button("编辑规则列表").click();
      await button("复制规则 save-a").click();
      await button("删除规则 save-a-copy").click();
      await toggle("save-a").click();
      await save.click();
      await waitForCalls(1);
      const [sent] = await calls();
      check(sent.expected === "first-r0" && sent.wire.rules[0].enabled === false &&
        sent.wire.rules[0].actions[0].text === "resolved template note" &&
        JSON.stringify(sent.wire.rules[1]) === JSON.stringify(opaque),
        "无全局时仍解析命名动作，且普通保存保留高版本条目的位置和原始内容");
      await settle(0, true);
      await bar.waitFor({ state: "hidden" });
      await button("编辑规则列表").click();
      await toggle("save-a").click();
      await transition("remoteEditInPlace");
      await button("核对差异并覆盖…").click();
      const dialog = page.getByRole("dialog", { name: "核对冲突并确认覆盖" });
      await dialog.getByTestId("conflict-remote-changes").getByText("save-future", { exact: true }).waitFor();
      check(await dialog.getByTestId("conflict-overwrite-impact").getByText("save-future", { exact: true }).count() === 0,
        "深克隆后的旧基线应显示高版本远端改动，但待写不覆盖该保留项");
      await button("确认覆盖并保存", dialog).click();
      await waitForCalls(2);
      const [, overwrite] = await calls();
      const expected = { ...opaque, opaqueFields: { values: [null, false, 0, { name: "远端高版本字段" }] } };
      check(overwrite.expected === "first-r1" && JSON.stringify(overwrite.wire.rules[1]) === JSON.stringify(expected),
        "兼容快照保留高版本远端最新嵌套内容，覆盖仍绑定所核对修订");
      await settle(1, true);
      await bar.waitFor({ state: "hidden" });
    });

    await run("冲突覆盖保存失败只显示安全指引，恢复到同一修订后可重试", async () => {
      await boot();
      await button("编辑规则列表").click();
      await toggle("save-a").click();
      await transition("remoteEditInPlace");
      await button("核对差异并覆盖…").click();
      const dialog = page.getByRole("dialog", { name: "核对冲突并确认覆盖" });
      await dialog.waitFor({ state: "visible" });
      const confirmBtn = button("确认覆盖并保存", dialog);
      await confirmBtn.click();
      await waitForCalls(1);
      await transition("outage");
      await settle(0, false);
      check(await dialog.isVisible(), "冲突覆盖在断读中失败时不得静默关闭弹窗");
      await dialog.getByText(readBlocked, { exact: true }).waitFor({ state: "visible" });
      check(!(await page.locator("body").innerText()).includes(observation), "冲突核对期间不可显示 SDK 断读原文");
      check(await dialog.getByText(/远端配置在确认前已再次更新/).count() === 0, "断读期间不得误报远端已再次更新");
      await dialog.getByTestId("rule-editor-error-details").getByText(conflictFailureGuidance, { exact: true }).waitFor({ state: "visible" });
      check(await confirmBtn.isDisabled(), "断读期间必须禁用确认覆盖按钮");
      await page.evaluate(message => window.saveLifecycle.publishOutageSaveError(message), rejected);
      await dialog.getByTestId("rule-editor-error-details").getByText(conflictFailureGuidance, { exact: true }).waitFor();
      await checkNoConflictErrorDetails();
      await transition("recover");
      await dialog.getByText(readBlocked, { exact: true }).waitFor({ state: "hidden" });
      check(await confirmBtn.isEnabled(), "恢复到同一修订后应重新允许重试确认覆盖");
      await confirmBtn.click();
      await waitForCalls(2);
      const sent = await calls();
      check(sent[0].expected === "first-r1" && sent[1].expected === "first-r1", "恢复后重试必须继续绑定原已核对修订");
      await settle(1, true);
      await dialog.waitFor({ state: "hidden" });
      await bar.waitFor({ state: "hidden" });
    });

    await run("覆盖失败保留安全指引；恢复到 R2 后须重新核对，取消保留草稿", async () => {
      await boot();
      await button("编辑规则列表").click();
      await toggle("save-a").click();
      await transition("remoteEditInPlace");
      await button("核对差异并覆盖…").click();
      const dialog = page.getByRole("dialog", { name: "核对冲突并确认覆盖" });
      const confirmBtn = button("确认覆盖并保存", dialog);
      await confirmBtn.click();
      await waitForCalls(1);
      await transition("outage");
      await page.evaluate(message => window.saveLifecycle.publishOutageSaveError(message), rejected);
      await dialog.getByText(readBlocked, { exact: true }).waitFor();
      await settle(0, false);
      await dialog.getByTestId("rule-editor-error-details").getByText(conflictFailureGuidance, { exact: true }).waitFor();
      await checkNoConflictErrorDetails();
      await transition("recover");
      await page.evaluate(() => {
        const host = window.host;
        host.recovery.revision = "first-r2";
        host.recovery.saveError = null;
        host.scene = { ...host.scene, props: { ...host.scene.props } };
        host.setLanguage("zh-CN");
      });
      await dialog.getByText(/远端修订 first-r2/).waitFor();
      await dialog.getByTestId("rule-editor-error-details").getByText(conflictFailureGuidance, { exact: true }).waitFor();
      await checkNoConflictErrorDetails();
      check(await confirmBtn.isDisabled() && (await calls()).length === 1, "R2 须重新核对，不能自动写入");
      await page.evaluate(() => window.host.setLanguage("en"));
      const enDialog = page.getByRole("dialog", { name: "Review conflicts and confirm overwrite" });
      await enDialog.getByTestId("rule-editor-error-details").getByText("Could not save the overwrite. Your draft is kept. Try again, or review the differences first if the remote settings changed.", { exact: true }).waitFor();
      await page.evaluate(() => window.host.setLanguage("zh-CN"));
      await button("已核对最新差异", dialog).click();
      check(await confirmBtn.isEnabled() && (await calls()).length === 1, "明确重新核对后可重试，但不得自动保存");
      await button("取消", dialog).click();
      check(await undo.isEnabled() && await checked(toggle("save-a")) === "false", "保存失败后取消保留 Undo 和草稿");
    });
    await run("规则编辑时可立即暂停，失败可重试，成功只写总开关并保留草稿与 Undo/Redo", async () => {
      await boot();
      await button("编辑规则列表").click();
      const enabled = toggle("save-a");
      await enabled.click();
      check(await master.isEnabled() && await checked(enabled) === "false", "有未保存草稿时必须能暂停已开启的自动规则");
      await master.click();
      await waitForCalls(1);
      check(await master.isDisabled() && await save.isDisabled() && await undo.isDisabled(),
        "暂停写入进行时同一设置源不可再次写入或改变草稿历史");
      await settle(0, false);
      const pauseAlert = page.getByRole("alert").filter({ hasText: pauseGuidance });
      await pauseAlert.waitFor();
      check(!(await pauseAlert.textContent()).includes(storageFailure), "暂停失败不得显示底层写入路径或 RPC 字段");
      await page.evaluate(() => window.host.setLanguage("en"));
      await page.getByRole("alert").filter({ hasText: "Could not confirm that automatic rules are paused. Check the switch and try again." }).waitFor();
      await page.evaluate(() => window.host.setLanguage("zh-CN"));
      check(await checked(master) === "true" && await checked(enabled) === "false" && await undo.isEnabled(),
        "暂停失败不能显示成已停用，也不能丢失草稿或撤销历史");
      await master.click();
      await waitForCalls(2);
      const startingWire = await page.evaluate(() => window.saveLifecycle.startingWire);
      const sent = await calls();
      check(sent.every(call => call.expected === "first-r0" && JSON.stringify(call.wire) === JSON.stringify({ ...startingWire, enabled: false })),
        "暂停必须按当前修订提交，只改总开关，不提交草稿或改写未知版本条目");
      await settle(1, true);
      await page.waitForFunction(() => document.querySelector('[role="switch"][aria-checked="false"]') !== null);
      check(await master.isDisabled() && await checked(enabled) === "false" && await undo.isEnabled() && await save.isEnabled(),
        "暂停确认后仅禁止重新启用；草稿与撤销应保留且可继续保存");
      await undo.click();
      check(await checked(enabled) === "true" && await redo.isEnabled(), "应可撤销之前的草稿修改");
      await redo.click();
      await save.click();
      await waitForCalls(3);
      const ruleWrite = (await calls())[2];
      check(ruleWrite.expected === "first-r0-saved" && ruleWrite.wire.enabled === false && ruleWrite.wire.rules[0].enabled === false,
        "后续草稿保存应绑定已确认的暂停修订，并保持暂停状态");
      await settle(2, true);
      await bar.waitFor({ state: "hidden" });
    });

    await run("暂停后的读取若含其他远端修改，不自动采用该修订或丢本地草稿", async () => {
      await boot();
      await button("编辑规则列表").click();
      await toggle("save-a").click();
      await master.click();
      await waitForCalls(1);
      await settle(0, true, true);
      await button("核对差异并覆盖…", bar).waitFor();
      check(await checked(master) === "false" && await checked(toggle("save-a")) === "false" &&
        await save.isDisabled() && await undo.isEnabled() && (await calls()).length === 1,
        "不能把含额外远端改动的修订认作自己的暂停写入");
      await button("核对差异并覆盖…", bar).click();
      await page.getByRole("dialog", { name: "核对冲突并确认覆盖" }).waitFor();
      await button("取消", page.getByRole("dialog", { name: "核对冲突并确认覆盖" })).click();
      check(await undo.isEnabled() && (await calls()).length === 1, "取消核对应保留本地编辑且不写入");
    });
    await run("宿主弹窗不继承插件语言时规则字段和按钮仍跟随设置页，不翻译用户输入", async () => {
      await boot();
      await page.evaluate(() => { window.host.resetModalLocale = true; window.host.setLanguage("en"); });
      await button("Edit rule list").click();
      await button("Edit rule save-a").click();
      const dialog = page.getByRole("dialog", { name: "Edit rule", exact: true });
      const name = dialog.getByRole("textbox", { name: "Rule name", exact: true });
      await name.fill("取消");
      await button("Cancel", dialog).waitFor();
      await button("Update draft", dialog).waitFor();
      await page.evaluate(() => window.host.setLanguage("zh-CN"));
      const translatedName = page.getByRole("dialog", { name: "编辑规则", exact: true })
        .getByRole("textbox", { name: "规则名称", exact: true });
      check(await translatedName.inputValue() === "取消", "切换界面语言不得翻译或丢失用户输入");
    });

    await run("H5 模拟 Android 受控窗口：关闭请求保护规则名称与复选框草稿，窄视口保留底栏", async () => {
      const original = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 540 });
      try {
        await boot({ simulateNative: "android" });
        await page.evaluate(() => window.host.setLanguage("en"));
        await button("Edit rule list").click();
        const edit = button("Edit rule native-1");
        const dialog = page.getByRole("dialog", { name: "Edit rule", exact: true });
        await edit.click();
        await dialog.waitFor();
        const close = button("Close", dialog);
        check(await close.count() === 1, "Android 规则弹窗的英文关闭按钮必须读作 Close，而不是开关 Off");
        await page.keyboard.press("Escape"); // RN Web emits the same Modal onRequestClose callback.
        await dialog.waitFor({ state: "hidden" });
        await edit.click();
        const name = dialog.getByRole("textbox", { name: "Rule name", exact: true });
        await name.fill("Local rule title");
        const footerBefore = await button("Update draft", dialog).boundingBox();
        check(footerBefore && footerBefore.y + footerBefore.height <= 540, "窄高视口应保留可见底栏");
        await page.keyboard.press("Escape");
        await dialog.getByTestId("modal-discard-confirm").waitFor();
        await button("Keep editing", dialog).click();
        check(await name.inputValue() === "Local rule title", "继续编辑须保留本地名称");
        await close.click();
        await dialog.getByTestId("modal-discard-confirm").waitFor();
        await button("Keep editing", dialog).click();
        check(await name.inputValue() === "Local rule title", "标题栏关闭按钮也须保护未提交的规则名称");
        await name.fill("");
        const enabled = dialog.getByRole("checkbox", { name: "Enable rule", exact: true });
        await enabled.click();
        await page.keyboard.press("Escape");
        await dialog.getByTestId("modal-discard-confirm").waitFor();
        await button("Discard changes", dialog).click();
        await dialog.waitFor({ state: "hidden" });
        await edit.click();
        check(await enabled.isChecked() && (await calls()).length === 0, "已确认丢弃的弹窗改动不得写宿主");
        await page.evaluate(() => window.host.setLanguage("zh-CN"));
        const zhDialog = page.getByRole("dialog", { name: "编辑规则", exact: true });
        const zhClose = button("关闭", zhDialog);
        await zhClose.click();
        await zhDialog.waitFor({ state: "hidden" });
      } finally {
        if (original) await page.setViewportSize(original);
      }
    });

    await run("H5 模拟 Android：规则内目标登记在顶层处理关闭，回填后只更新草稿", async () => {
      await boot({ simulateNative: "android" });
      const box = (name, root) => root.getByRole("textbox", { name, exact: true });
      await button("新增规则").click();
      const rule = page.getByRole("dialog", { name: "新增规则", exact: true });
      const name = box("规则名称", rule);
      const condition = box("值", rule);
      await name.fill("Android fixture rule");
      await condition.fill("fixture-error");
      await rule.getByRole("button", { name: /^执行动作:/ }).first().click();
      await button("自定义 · 发送 Webhook 通知", rule.getByTestId("rule-select-options")).click();
      const message = box("通知正文", rule);
      await message.fill("Android fixture body");
      const register = button("登记目标", rule);
      const target = page.getByRole("dialog", { name: "通知目标和 MCP 服务", exact: true });
      const showTarget = async () => {
        await register.click();
        await target.waitFor();
        check(await target.getByTestId("android-editor-dialog").count() === 1,
          "Android 规则内登记必须用前置原生窗口，不能把目标表单留在下面的宿主弹窗");
      };
      const assertRule = async () => {
        await rule.waitFor();
        check(await name.inputValue() === "Android fixture rule"
          && await condition.inputValue() === "fixture-error"
          && await message.inputValue() === "Android fixture body"
          && await rule.getByTestId("modal-discard-confirm").count() === 0,
        "关闭或提交目标后，原规则的输入应保留且不能出现规则退出确认");
      };
      const setTarget = async id => {
        await box("目标标识", target).fill(id);
        await box("服务地址（HTTP/HTTPS）", target).fill("https://example.invalid/" + id);
      };

      await showTarget();
      await page.keyboard.press("Escape"); // RN Web maps Escape to the top native modal's close request.
      await target.waitFor({ state: "hidden" });
      await assertRule();

      await showTarget();
      await setTarget("target-discard");
      await page.keyboard.press("Escape");
      await target.getByTestId("modal-discard-confirm").waitFor();
      await button("继续编辑", target).click();
      check(await box("目标标识", target).inputValue() === "target-discard", "继续编辑须保留目标表单输入");
      await button("取消", target).click();
      await target.getByTestId("modal-discard-confirm").waitFor();
      await button("放弃更改", target).click();
      await target.waitFor({ state: "hidden" });
      await assertRule();

      await showTarget();
      await setTarget("target-inline");
      await button("加入规则草稿", target).click();
      await target.waitFor({ state: "hidden" });
      await assertRule();
      await button("通知目标: target-inline", rule).waitFor();
      check((await calls()).length === 0, "目标登记与回填不得在保存规则前写入宿主");
    });

    await run("H5 模拟原生平台分支：长列表就近保存显示计数和错误，重试提交同一草稿", async () => {
      await boot({ simulateNative: true });
      await button("编辑规则列表").click();
      const nearby = page.getByTestId("native-list-draft-save");
      check(await nearby.count() === 0, "没有待保存修改时不应插入原生快捷入口");
      await toggle("native-9").click();
      await nearby.last().waitFor();
      check(await nearby.count() === 2 && await page.getByTestId(/^rule-row-native-/).count() === 10,
        "10 条可见规则应出现两个快捷入口且不能被计入规则行");
      const position = await nearby.last().evaluate(node => [node.previousElementSibling?.getAttribute("data-testid"),
        node.nextElementSibling?.getAttribute("data-testid")]);
      check(position.join() === "rule-row-native-8,rule-row-native-9", "第二个快捷入口应位于第八与第九条之间");
      const checkpoint = nearby.last();
      await checkpoint.getByText("1 处更改未保存", { exact: true }).waitFor();
      const nearbySave = button("保存规则", checkpoint);
      check((await nearbySave.boundingBox())?.height >= 44, "就近保存入口须有至少 44pt 高的触控区");
      await nearbySave.click();
      await waitForCalls(1);
      const [sent] = await calls();
      check(sent.expected === "first-r0" && sent.wire.rules[8].id === "native-9" && sent.wire.rules[8].enabled === false,
        "就近保存应按修订提交同一草稿，且保持原规则顺序");
      await settle(0, false);
      await checkpoint.getByRole("alert").filter({ hasText: saveGuidance }).waitFor();
      check(!(await checkpoint.textContent()).includes(storageFailure), "原生就近栏不显示底层错误");
      check(await checkpoint.getByText("1 处更改未保存", { exact: true }).isVisible(), "就近保存失败后应保留草稿计数");
      await button("重试保存", checkpoint).click();
      await waitForCalls(2);
      const [, retried] = await calls();
      check(retried.expected === sent.expected && JSON.stringify(retried.wire) === JSON.stringify(sent.wire),
        "就近重试应使用同一修订和草稿载荷");
      await settle(1, true);
      await nearby.last().waitFor({ state: "hidden" });
    });
    await run("H5 模拟原生顶部草稿栏覆盖所有分区且触控入口不少于 44pt", async () => {
      await boot({ simulateNative: true });
      await button("编辑规则列表").click();
      await toggle("native-1").click();
      const top = page.getByTestId("top-draft-bar");
      await top.waitFor();
      check(await top.getByText("1 处更改未保存", { exact: true }).count() === 1, "原生顶栏应显示跨分区草稿计数");
      for (const name of ["放弃（快捷入口）", "保存规则"]) {
        const rect = await top.getByRole("button", { name, exact: true }).boundingBox();
        check(!!rect && rect.height >= 43.5, `${name} 原生顶栏触控区小于 44pt: ${JSON.stringify(rect)}`);
      }
      await page.getByRole("radio", { name: /^动作与目标/ }).click();
      check(await top.isVisible() && await top.getByText("1 处更改未保存", { exact: true }).count() === 1,
        "切换到动作与目标后顶栏必须仍展示同一规则草稿");
      await page.getByRole("radio", { name: "执行保护", exact: true }).click();
      check(await top.isVisible(), "切换到执行保护后顶栏必须仍可达");
      await page.getByRole("radio", { name: /^规则/ }).click();
      await transition("bumpRevision");
      const review = top.getByRole("button", { name: "核对覆盖", exact: true });
      await review.waitFor();
      check(await top.getByRole("button", { name: "保存规则", exact: true }).isDisabled(), "冲突时原生顶栏普通保存必须锁定");
      await review.click();
      const dialog = page.getByRole("dialog", { name: "核对冲突并确认覆盖" });
      await dialog.waitFor();
      await button("取消", dialog).click();
      check(await top.isVisible() && await undo.isEnabled(), "取消核对不得丢弃顶栏草稿或撤销历史");
    });
    await run("动作库基线变化会撤销已核对状态并要求重新核对", async () => {
      await boot();
      await button("编辑规则列表").click();
      await toggle("save-a").click();
      await transition("remoteEditInPlace");
      await button("核对差异并覆盖…").click();
      const dialog = page.getByRole("dialog", { name: "核对冲突并确认覆盖" });
      const confirm = button("确认覆盖并保存", dialog);
      check(await confirm.isEnabled(), "首次打开时应可确认基线修订");
      await transition("libraryRevision", 2);
      await dialog.getByText(/远端配置在确认前已再次更新/).waitFor();
      check(await confirm.isDisabled() && (await calls()).length === 0,
        "动作库基线变化后必须撤销确认，且不得隐式写入");
      await button("已核对最新差异", dialog).click();
      check(await confirm.isEnabled() && (await calls()).length === 0,
        "显式重新核对后才允许确认，核对本身不写入");
      await button("取消", dialog).click();
      check(await undo.isEnabled() && await checked(toggle("save-a")) === "false",
        "取消重新核对应保留本地草稿和 Undo");
    });
    return results;
  } finally {
    await page.unroute(adapters);
    await page.unroute(harnessRoute);
    await page.goto(baseUrl + "?lang=zh-CN");
  }
}
