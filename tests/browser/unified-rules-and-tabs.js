// Open the H5 preview, then run: playwright-cli run-code --filename=tests/browser/unified-rules-and-tabs.js
async page => {
  page.setDefaultTimeout(8000);
  const results = [];
  const keys = ["paseo-recovery-h5-preview-v1", "paseo-action-templates-h5-preview-v1"];
  const original = await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), keys);
  const baseUrl = page.url().split("?")[0];
  const button = name => page.getByRole("button", { name, exact: true });
  const draftSave = page.getByTestId("draft-savebar").getByRole("button", { name: /^(保存规则|正在保存…|重试保存)$/ });
  const input = name => page.getByRole("textbox", { name, exact: true });
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const seed = async (values, lang = "zh-CN") => {
    await page.evaluate(({ key, values }) => localStorage.setItem(key, JSON.stringify(values)), { key: keys[0], values });
    await page.goto(`${baseUrl}?lang=${lang}`);
  };
  const saved = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), keys[0]);
  const openTab = name => page.getByRole("radio", { name }).click();
  const sampleFailure = id => ({
    id,
    enabled: true,
    providers: ["codex"],
    trigger: { errorCodes: ["session_turn_limit_exceeded"], messageContains: [] },
    actions: [{ type: "continue", prompt: "resume", stepId: "f1" }],
  });
  const sampleHook = (id, event = "completed") => ({
    id,
    enabled: true,
    event,
    providers: ["*"],
    actions: [{ type: "note", text: "note-body", stepId: "h1" }],
  });

  try {
    // 1. 3-tab switching & timing category filtering in unified rules view
    await seed({
      rules: [sampleFailure("fail-rule-1")],
      hookRules: [
        sampleHook("evt-rule-1", "completed"),
        { id: "start-rule-1", enabled: true, event: "create", providers: ["*"], workspaceIds: ["ws-1"], actions: [{ type: "env", key: "DEMO", value: "1", stepId: "e1" }] },
        sampleHook("evt-rule-2", "completed"),
        {
          ...sampleHook("timeout-reminder", "slowTurn"),
          tests: [[{ field: "wait.minutes", op: "gte", value: 5 }]],
        },
      ],
      targets: [],
    });
    await page.getByText("fail-rule-1").waitFor({ timeout: 5000 });
    check(await page.getByText("fail-rule-1").count() > 0, "全部视图应显示失败规则");
    check(await page.getByText("evt-rule-1").count() > 0, "全部视图应显示事件规则");
    check(await page.getByText("start-rule-1").count() > 0, "全部视图应显示启动规则");
    await page.getByTestId("rule-row-evt-rule-2").getByText("轮次成功后 · #2").waitFor();
    await page.getByTestId("rule-row-timeout-reminder").getByText(/独立阈值/).waitFor();
    await input("搜索规则").fill("evt-rule-2");
    await page.getByTestId("rule-row-evt-rule-2").getByText("轮次成功后 · #2").waitFor();
    await input("搜索规则").fill("");

    await page.getByRole("radio", { name: /^失败恢复 / }).click();
    check(await page.getByText("fail-rule-1").count() > 0, "失败恢复筛选应保留失败规则");
    check(await page.getByText("evt-rule-1").count() === 0, "失败恢复筛选应隐藏事件规则");

    await page.getByRole("radio", { name: /^事件与权限 / }).click();
    check(await page.getByText("evt-rule-1").count() > 0, "事件与权限筛选应保留事件规则");
    check(await page.getByText("fail-rule-1").count() === 0 && await page.getByText("start-rule-1").count() === 0, "事件与权限筛选应隐藏失败和启动规则");

    await page.getByRole("radio", { name: /^会话启动 / }).click();
    check(await page.getByText("start-rule-1").count() > 0, "会话启动筛选应保留启动规则");
    check(await page.getByText("evt-rule-1").count() === 0, "会话启动筛选应隐藏事件规则");

    await openTab(/^动作与目标 /);
    await button("通知与 MCP").waitFor({ timeout: 5000 });
    check(await page.getByText("通知与 MCP").count() > 0, "切换到动作与目标 Tab 应展示目标区域");
    await openTab("执行保护");
    check(await button("高级执行保护").count() > 0, "切换到执行保护 Tab 应展示高级执行保护");
    await openTab(/^规则 /);
    results.push({ name: "三 Tab 切换与统一规则时机分类筛选正常", status: "passed" });

    // 2. Event rule read-only open does NOT enter edit mode; external update shows conflict warning
    await seed({ rules: [], hookRules: [sampleHook("evt-view-1", "started")], targets: [] });
    await button("查看规则 evt-view-1").click();
    await page.getByText("编辑事件规则").waitFor();
    await button("取消").click();
    check(await page.locator('[data-testid="draft-savebar"]').count() === 0, "浏览态打开事件规则未修改直接取消不应残留编辑态 savebar");
    await openTab(/^动作与目标 /);
    await button("通知与 MCP").waitFor({ timeout: 5000 });
    check(!(await button("通知与 MCP").isDisabled()), "浏览态关闭事件规则后管理目标不应被草稿锁禁用");

    await openTab(/^规则 /);
    await button("查看规则 evt-view-1").click();
    await page.getByText("编辑事件规则").waitFor();
    await button("重置演示").evaluate(el => el.click());
    await page.getByText(/配置已在其他位置更新/).waitFor({ timeout: 5000 });
    await button("取消").click();
    check(await page.locator('[data-testid="draft-savebar"]').count() === 0, "检测到冲突后取消编辑也不应残留编辑态");
    results.push({ name: "事件规则只读打开不进入编辑态且支持外部修订冲突提示", status: "passed" });

    // 3. New rule modal cancel does NOT trigger draft lock on TargetsSection
    await seed({ rules: [], hookRules: [], targets: [] });
    await button("新增规则").first().click();
    await page.getByText("可先从常见场景预设一键填充").waitFor();
    await button("取消").click();
    check(await page.locator('[data-testid="draft-savebar"]').count() === 0, "取消新增规则不应进入编辑态");
    await openTab(/^动作与目标 /);
    await button("通知与 MCP").waitFor({ timeout: 5000 });
    check(!(await button("通知与 MCP").isDisabled()), "取消新增规则后应可直接管理目标，无草稿锁死循环");
    results.push({ name: "取消新增规则不残留编辑态且不锁死目标管理", status: "passed" });

    // 4. JSON import pre-validates business rules, clears stale undo stack, and saves cleanly
    await seed({ rules: [sampleFailure("old-fail")], hookRules: [sampleHook("old-hook", "started")], targets: [] });
    await button("编辑规则列表").click();
    await button("删除规则 old-fail").click();
    await button("撤销删除").waitFor();

    await button("导入 / 导出").click();
    await page.getByText("导入 / 导出规则 JSON").waitFor();
    // Invalid completed model action without workspaceIds should be blocked inside modal
    const invalidJson = JSON.stringify({
      format: "paseo-hook-actions-rules",
      version: 1,
      rules: [],
      hookRules: [{ id: "bad-completed", enabled: true, event: "completed", providers: ["*"], actions: [{ type: "continue", prompt: "go", stepId: "c1" }] }],
      actionLists: [],
    });
    await input("导入 JSON 内容").fill(invalidJson);
    await button("导入到草稿").click();
    await page.getByRole("alert").first().waitFor();
    check(await page.getByText("导入 / 导出规则 JSON").count() > 0, "业务校验失败应拦截在导入弹窗内");

    // Valid replace import clears stale undo banner and applies new rules
    await page.getByRole("radio", { name: "替换当前草稿", exact: true }).click();
    const validJson = JSON.stringify({
      format: "paseo-hook-actions-rules",
      version: 1,
      rules: [sampleFailure("imported-fail")],
      hookRules: [sampleHook("imported-hook", "completed")],
      actionLists: [],
    });
    await input("导入 JSON 内容").fill(validJson);
    await button("导入到草稿").click();
    await page.getByText("imported-fail").waitFor();
    check(await button("撤销删除").count() === 0, "导入替换后应清空旧撤销栈");
    await button("保存规则").click();
    await page.waitForFunction(key => {
      const data = JSON.parse(localStorage.getItem(key) || "{}");
      return Array.isArray(data.rules) && data.rules.some(r => r.id === "imported-fail");
    }, keys[0]);
    const persisted = await saved();
    check(persisted.rules.map(r => r.id).join(",") === "imported-fail", "导入后的失败规则应正确保存");
    check(persisted.hookRules.map(r => r.id).join(",") === "imported-hook", "导入后的事件规则应正确保存");
    results.push({ name: "规则 JSON 导入业务预检、清空撤销栈并保存生效", status: "passed" });

    // 5. English UI translates JSON import error messages completely
    await seed({ rules: [sampleFailure("en-rule")], hookRules: [], targets: [] }, "en");
    await button("Import / Export").click();
    await input("Import JSON content").fill("{bad");
    await button("Import to draft").click();
    const alertText = await page.getByRole("alert").last().innerText();
    check(alertText.includes("Invalid JSON syntax") && !/[\u3400-\u9fff]/u.test(alertText), `英文导入错误不应包含中文：${alertText}`);
    await button("Cancel").click();
    await button("Discard changes").click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    results.push({ name: "英文模式下规则 JSON 导入错误完整本地化", status: "passed" });

    const externalUpdate = () => button("重置演示").evaluate(el => el.click());
    const openPreset = async title => {
      await button("新增规则").first().click();
      const presetPicker = button("从场景预设填充");
      check(await presetPicker.getAttribute("aria-expanded") === "true", "新建规则未默认展开场景预设");
      await button("套用预设 " + title).click();
      check(await presetPicker.getAttribute("aria-expanded") === "false", "套用场景预设后未收起预设列表");
    };
    for (const [title, collection, id] of [
      ["临时网络或限流错误续跑", "rules", "transient-error-retry"],
      ["工具权限等待 5 分钟提醒", "hookRules", "slow-tool-request-note"],
    ]) {
      await seed({ rules: [], hookRules: [sampleHook("removed-externally")] });
      await openPreset(title);
      await externalUpdate();
      const remote = await saved();
      await button("添加到草稿").click();
      await button("保存规则").click({ timeout: 5000 });
      const updated = await saved();
      check(updated[collection].at(-1)?.id === id, "新增项缺失");
      check(updated.rules.slice(0, 3).map(r => r.id).join() === remote.rules.map(r => r.id).join(), "外部新增被覆盖");
      check(!updated.hookRules.some(r => r.id === "removed-externally"), "外部删除被还原");
    }
    results.push({ name: "从浏览态新增两类规则均保留外部新增和删除", status: "passed" });

    await seed({ rules: [], hookRules: [] });
    await openPreset("Codex 轮次上限压缩续跑");
    await externalUpdate();
    await button("添加到草稿").click();
    await page.getByText("规则标识必须唯一", { exact: false }).first().waitFor({ timeout: 5000 });
    await page.getByRole("dialog").getByRole("textbox", { name: "规则标识", exact: true }).waitFor();
    check(await button("规则标识与备注").getAttribute("aria-expanded") === "true", "标识冲突后应自动展开标识编辑");
    check((await saved()).rules.length === 3, "与外部同名项冲突时误写入");
    await button("取消").click();
    await button("放弃更改").click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    results.push({ name: "外部同名冲突阻止新增并保留弹窗", status: "passed" });

    await seed({ rules: [sampleFailure("original")], hookRules: [] });
    await button("编辑规则列表").click();
    const toggle = page.getByRole("checkbox", { name: "启用规则 original" });
    await toggle.click();
    await toggle.click();
    check(await draftSave.isDisabled(), "还原开关后不应提示未保存");
    await toggle.click();
    await openPreset("临时网络或限流错误续跑");
    await externalUpdate();
    await button("添加到草稿").click();
    await button("核对差异并覆盖…").waitFor({ timeout: 5000 });
    check(await draftSave.isDisabled(), "已有草稿不得自动采纳新修订");
    check(await toggle.isChecked() === false, "不得丢弃本地修改");
    await openTab(/^动作与目标 /);
    await button("核对差异并覆盖…").waitFor({ timeout: 5000 });
    check(await draftSave.isDisabled(), "切换分区后修订冲突必须仍可见");
    check(await page.getByTestId("top-draft-bar").count() === 0 &&
      await page.getByTestId("draft-savebar").getByRole("button", { name: "核对差异并覆盖…", exact: true }).count() === 1 &&
      await button("核对差异并覆盖…").count() === 1, "跨分区只保留一个核对入口，普通保存仍锁定");
    results.push({ name: "已有草稿保持修订保护，恢复原值不计入更改", status: "passed" });

    await seed({ rules: [sampleFailure("before")], hookRules: [] });
    await button("编辑规则列表").click();
    await button("复制规则 before").click();
    await button("导入 / 导出").click();
    await page.getByRole("radio", { name: "替换当前草稿", exact: true }).click();
    const empty = JSON.stringify({ format: "paseo-hook-actions-rules", version: 1, rules: [], hookRules: [], actionLists: [] });
    await input("导入 JSON 内容").fill(empty);
    await page.getByText(/删除 2 项/).waitFor({ timeout: 5000 });
    await button("导入到草稿").click();
    await button("撤销导入").click();
    await page.getByText("before-copy", { exact: true }).waitFor({ timeout: 5000 });
    check((await saved()).rules.length === 1, "撤销导入只应恢复未保存的草稿");
    await button("保存规则").click();
    check((await saved()).rules.length === 2, "未恢复导入前的修改");
    results.push({ name: "替换前显示删除范围，撤销导入恢复原草稿", status: "passed" });

    await seed({ rules: [sampleFailure("old")], hookRules: [] });
    await button("导入 / 导出").click();
    await page.getByRole("radio", { name: "替换当前草稿", exact: true }).click();
    await input("导入 JSON 内容").fill(empty);
    await externalUpdate();
    await button("导入到草稿").click();
    await button("核对差异并覆盖…").waitFor({ timeout: 5000 });
    check(await draftSave.isDisabled() && (await saved()).rules.length === 3, "替换导入覆盖外部修改");
    results.push({ name: "导入期间发生外部更新时阻止静默覆盖", status: "passed" });

    // 11. B1-5: Same-value edits do not mark overwrite; remote scalar switch & guard params are preserved
    const settingsModule = await page.evaluate(() => performance.getEntriesByType("resource")
      .find(entry => new URL(entry.name).pathname.endsWith("/client/settings.tsx"))?.name);
    const adapters = /\/(settings-store|host-ui)\.tsx(?:\?.*)?$/;
    const fixture = new URL("../tests/browser/fixtures/i18n-errors-host.jsx", settingsModule).href;
    const harness = new URL("/conflict-test.html", baseUrl).href;
    await page.route(adapters, route => route.fulfill({ contentType: "text/javascript", body: `export * from ${JSON.stringify(fixture)}` }));
    await page.route(harness, route => route.fulfill({ contentType: "text/html", body:
      `<meta charset="utf-8"><div id="root"></div><script type="module">import {host} from ${JSON.stringify(fixture)};window.host=host;</script>` }));
    try {
      await page.goto(harness);
      await page.waitForFunction(() => !!window.host);
      await page.evaluate(() => {
        window.host.open("target-save", "zh-CN", "");
        window.host.recovery.values.enabled = true;
        window.host.recovery.values.compactTimeoutMs = 600000;
        window.host.recovery.values.rules = [
          { id: "r-a", enabled: true, providers: ["codex"], trigger: { errorCodes: ["session_turn_limit_exceeded"], messageContains: [] }, actions: [{ type: "continue", prompt: "a", stepId: "sa" }] },
          { id: "r-b", enabled: true, providers: ["codex"], trigger: { errorCodes: ["other"], messageContains: [] }, actions: [{ type: "note", text: "b", stepId: "sb" }] },
        ];
        window.host.recovery.revision = "r0";
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
      });
      // Case A: Same-value concurrent edit + remote switch/guard update
      await button("编辑规则列表").click();
      await page.getByRole("checkbox", { name: "启用规则 r-a" }).click();
      await page.evaluate(() => {
        const next = structuredClone(window.host.recovery.values);
        next.enabled = false;
        next.compactTimeoutMs = 180000;
        next.rules[0].enabled = false;
        window.host.recovery.values = next;
        window.host.recovery.revision = "r1";
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
      });
      await button("核对差异并覆盖…").click();
      const conflictDialog = page.getByRole("dialog");
      await conflictDialog.getByText(/当前草稿与远端最新规则及动作链结果一致/).waitFor();
      await conflictDialog.getByText(/远端总开关（已停用）、执行保护参数及通知与 MCP 目标将被保留/).waitFor();
      let savedPayload = null;
      await page.evaluate(() => {
        window.savedCalls = [];
        window.host.recovery.save = async (values, rev) => {
          window.savedCalls.push({ values, rev });
          window.host.recovery.values = values;
          window.host.recovery.revision = "r2-saved";
          return true;
        };
      });
      await button("确认覆盖并保存").click();
      await conflictDialog.waitFor({ state: "hidden" });
      savedPayload = await page.evaluate(() => window.savedCalls[0]);
      check(savedPayload.rev === "r1" && savedPayload.values.enabled === false && savedPayload.values.compactTimeoutMs === 180000, "同值冲突确认应保留远端总开关与执行保护参数并绑定 r1");

      // Case B: Different-value + reorder + remote target + R1->R2 intercept + save failure/cancel preserves Undo
      await page.evaluate(() => {
        window.host.recovery.values = {
          enabled: true,
          compactTimeoutMs: 600000,
          settleWindowMs: 1000,
          resumeObservationTimeoutMs: 600000,
          maxRecoveriesPerHourPerAgent: 3,
          maxConcurrentCompactions: 2,
          maxHookTurnsPerHour: 3,
          rules: [
            { id: "r-a", enabled: true, providers: ["codex"], trigger: { errorCodes: ["session_turn_limit_exceeded"], messageContains: [] }, actions: [{ type: "continue", prompt: "a", stepId: "sa" }] },
            { id: "r-b", enabled: true, providers: ["codex"], trigger: { errorCodes: ["other"], messageContains: [] }, actions: [{ type: "note", text: "b", stepId: "sb" }] },
          ],
          hookRules: [],
          actionLists: [],
          targets: [],
        };
        window.host.recovery.revision = "r0";
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
      });
      await button("编辑规则列表").click();
      await page.getByRole("checkbox", { name: "启用规则 r-a" }).click();
      await button("调整规则顺序 r-b").click();
      await button("移至优先级 1").click();
      await page.evaluate(() => {
        const r1 = structuredClone(window.host.recovery.values);
        r1.enabled = false;
        r1.rules[1].enabled = false;
        r1.targets = [{ kind: "webhook", id: "remote-wh", url: "https://example.invalid/wh-v2" }];
        window.host.recovery.values = r1;
        window.host.recovery.revision = "r1";
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
      });
      await button("核对差异并覆盖…").click();
      await conflictDialog.getByText(/通知与 MCP 目标将被保留/).waitFor();
      const remoteChanges = conflictDialog.getByTestId("conflict-remote-changes");
      const overwriteImpact = conflictDialog.getByTestId("conflict-overwrite-impact");
      await remoteChanges.getByText("remote-wh", { exact: true }).waitFor();
      check(await overwriteImpact.getByText("remote-wh", { exact: true }).count() === 0, "远端期间新增的目标应展示，但未修改的目标不列为覆盖");
      check(await conflictDialog.getByText("覆盖修改并调整优先级", { exact: true }).count() === 2, "重排并修改的两条规则应各标记一次");
      await overwriteImpact.getByText("r-a", { exact: true }).waitFor();
      // Cancel preserves draft and Undo history
      await button("取消").click();
      await conflictDialog.waitFor({ state: "hidden" });
      check(await button("撤销更改").isEnabled(), "取消覆盖确认必须保留撤销历史");

      // External change has already arrived before the user attempts the original confirmation.
      await button("核对差异并覆盖…").click();
      await conflictDialog.getByText(/远端修订 r1/).waitFor();
      await page.evaluate(() => {
        window.r1 = structuredClone(window.host.recovery.values);
        window.preClickSaves = [];
        window.host.recovery.save = async (_, rev) => { window.preClickSaves.push(rev); return false; };
        window.host.recovery.values = {
          ...window.r1,
          hookRules: [{ id: "before-confirm", event: "completed", enabled: false, providers: ["*"], actions: [{ type: "note", text: "new remote", stepId: "pre" }] }],
        };
        window.host.recovery.revision = "r2-before-click";
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
      });
      await overwriteImpact.getByText("before-confirm", { exact: true }).waitFor();
      const confirm = button("确认覆盖并保存");
      check(await confirm.isDisabled(), "R1 的确认按钮不得自动成为 R2 的确认");
      check(await page.evaluate(() => window.preClickSaves.length) === 0, "显示 R2 本身不得触发保存");
      await button("已核对最新差异").click();
      check(await confirm.isEnabled(), "核对最新差异后才可确认");
      check(await page.evaluate(() => window.preClickSaves.length) === 0, "核对最新差异不得发出写入");
      await button("取消").click();
      check(await button("撤销更改").isEnabled(), "远端在确认前更新后取消不得改变 Undo");
      await page.evaluate(() => {
        window.host.recovery.values = window.r1;
        window.host.recovery.revision = "r1";
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
      });

      // Reopen at r1, start an in-flight save(r1), advance remote to r2 while save is pending, reject stale r1 write -> refreshes to r2 without auto-retrying r2
      await button("核对差异并覆盖…").click();
      await conflictDialog.getByText(/远端修订 r1/).waitFor();
      await page.evaluate(() => {
        window.saveRevs = [];
        window.host.recovery.save = (values, rev) => new Promise(resolve => {
          window.saveRevs.push(rev);
          window.finishInFlightSave = ok => {
            if (!ok) {
              window.host.recovery.saveError = "stale revision " + rev;
              resolve(false);
              return;
            }
            window.host.recovery.values = values;
            window.host.recovery.revision = "r3";
            resolve(true);
          };
        });
      });
      await button("确认覆盖并保存").click();
      await page.waitForFunction(() => typeof window.finishInFlightSave === "function");
      await page.evaluate(() => {
        const r2 = structuredClone(window.host.recovery.values);
        r2.targets.push({ kind: "mcp", id: "remote-mcp", transport: "http", url: "https://example.invalid/mcp" });
        r2.rules.push({
          id: "r-remote-only",
          enabled: true,
          providers: ["*"],
          conditions: [[{ field: "error.code", op: "equal", value: "session_turn_limit_exceeded" }]],
          trigger: { errorCodes: [], messageContains: [] },
          actions: [{ type: "note", text: "remote-r2", stepId: "r2s" }],
        });
        window.host.recovery.values = r2;
        window.host.recovery.revision = "r2";
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
        window.finishInFlightSave(false);
      });
      await conflictDialog.getByText(/远端配置在确认前已再次更新/).waitFor();
      await overwriteImpact.getByText("r-remote-only", { exact: true }).waitFor();
      await remoteChanges.getByText("remote-mcp", { exact: true }).waitFor();
      check(await overwriteImpact.getByText("remote-mcp", { exact: true }).count() === 0, "远端新增 MCP 应被保留而非列为删除");
      check(await page.evaluate(() => window.saveRevs.join(",") === "r1"), "过期 r1 写入被拒绝后不得自动以 r2 重试");

      check(await button("确认覆盖并保存").isDisabled(), "写入中的竞态刷新也应要求重新核对");
      await button("已核对最新差异").click();
      // A fresh r2 review starts without the r1 error. Closing it must not
      // discard the draft, and opening that new review still must not write.
      await button("取消").click();
      await conflictDialog.waitFor({ state: "hidden" });
      await button("核对差异并覆盖…").click();
      await conflictDialog.getByText(/远端修订 r2/).waitFor();
      check(await page.evaluate(() => window.saveRevs.join(",") === "r1"), "重新打开核对弹窗不得写入");
      // Save failure at r2 preserves draft and Undo history, then retry succeeds preserving remote targets
      await page.evaluate(() => {
        window.shouldFail = true;
        window.host.recovery.save = async (values, rev) => {
          window.saveRevs.push(rev);
          if (window.shouldFail) {
            if (window.writeFailureText.includes("\n")) throw new Error(window.writeFailureText);
            window.host.recovery.saveError = window.writeFailureText;
            return false;
          }
          window.host.recovery.values = values;
          window.host.recovery.revision = "r3";
          return true;
        };
      });
      const failureViewport = page.viewportSize();
      await page.setViewportSize({ width: 375, height: 420 });
      const longSingleLine = "EACCES /tmp/hook-actions-fixture/overwrite.json rpc=settings.recovery.write " + "long-detail-".repeat(30) + "single-line-end";
      const overwriteGuidance = "覆盖保存失败。草稿已保留。请重试；若远端有更新，请先重新核对差异。";
      for (const failureText of [longSingleLine, "simulated write error\nCancel\n" + longSingleLine + "\nlast-multiline-detail"]) {
        await page.evaluate(value => { window.writeFailureText = value; }, failureText);
        const conflictScroll = conflictDialog.getByTestId("rule-editor-scroll");
        const beforeErrorScroll = await conflictScroll.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
        check(beforeErrorScroll > 0, "回归需从实际滚动位置提交");
        await button("确认覆盖并保存").click();
        const errorDetails = conflictDialog.getByTestId("rule-editor-error-details");
        await errorDetails.waitFor({ state: "visible" });
        check((await errorDetails.textContent()).trim() === overwriteGuidance, "SDK 返回失败或 Promise 抛错时，滚动区均应只显示覆盖重试指引");
        if (failureText === longSingleLine) {
          await page.waitForFunction(el => el.scrollTop <= 1, await conflictScroll.elementHandle());
        }
        const conflictText = await conflictDialog.textContent();
        for (const marker of ["EACCES", "/tmp/hook-actions-fixture/", "rpc=settings.recovery.write", "last-multiline-detail"]) {
          check(!conflictText.includes(marker), "覆盖核对弹窗不得显示原始失败详情: " + marker);
        }
        await conflictScroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
        await button("查看完整错误").click();
        check(await conflictScroll.evaluate(el => el.scrollTop) <= 1, "底栏入口必须定位到完整错误");
        const footer = conflictDialog.getByTestId("rule-editor-footer");
        for (const name of ["取消", "确认覆盖并保存"]) {
          const box = await footer.getByRole("button", { name, exact: true }).boundingBox();
          check(box && box.y >= 0 && box.y + box.height <= 420, "长错误不可将底栏按钮推出短视口: " + name);
        }
      }
      if (failureViewport) await page.setViewportSize(failureViewport);
      await button("取消").click();
      check(await button("撤销更改").isEnabled(), "保存失败后取消仍必须保留完整撤销历史");
      await button("核对差异并覆盖…").click();
      await page.evaluate(() => { window.shouldFail = false; });
      await button("确认覆盖并保存").click();
      await conflictDialog.waitFor({ state: "hidden" });
      const finalCheck = await page.evaluate(() => ({
        revs: window.saveRevs,
        enabled: window.host.recovery.values.enabled,
        order: window.host.recovery.values.rules.map(r => r.id),
        targets: window.host.recovery.values.targets.map(t => `${t.kind}:${t.id}:${t.url}`),
      }));
      check(
        finalCheck.revs.join(",") === "r1,r2,r2,r2"
          && finalCheck.enabled === false
          && finalCheck.order.join(",") === "r-b,r-a"
          && finalCheck.targets.includes("webhook:remote-wh:https://example.invalid/wh-v2")
          && finalCheck.targets.includes("mcp:remote-mcp:https://example.invalid/mcp"),
        `确认重试应绑定 r2 并保留总开关、远端目标与新顺序: ${JSON.stringify(finalCheck)}`,
      );
      // The host may temporarily stop serving the document; the editor session is still active.
      await page.getByRole("button", { name: "查看规则 r-a", exact: true }).click();
      const guardDialog = page.getByRole("dialog");
      await guardDialog.getByRole("button", { name: "规则标识与备注", exact: true }).click();
      const idField = guardDialog.getByRole("textbox", { name: "规则标识", exact: true });
      await idField.fill("kept-through-reload");
      await page.evaluate(() => {
        window.recoveryReady = window.host.recovery;
        window.host.recovery = { status: "error", error: "temporarily offline", async reload() {} };
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
      });
      await page.getByText(/temporarily offline/).waitFor();
      await page.evaluate(() => {
        window.host.recovery = window.recoveryReady;
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
      });
      check(await idField.inputValue() === "kept-through-reload", "恢复设置后必须保留编辑输入");
      await guardDialog.getByRole("button", { name: "取消", exact: true }).click();
      check(await guardDialog.getByTestId("modal-discard-confirm").isVisible(), "恢复后的草稿不能被当成干净表单");
      await guardDialog.getByRole("button", { name: "放弃更改", exact: true }).click();
      results.push({ name: "设置暂不可读再恢复，原编辑输入和关闭保护均保留", status: "passed" });

      // An import text area owns its bytes inside the editor; it must survive too.
      await button("编辑规则列表").click();
      await page.getByRole("checkbox", { name: "启用规则 r-a" }).click();
      check(await draftSave.isEnabled(), "带未保存更改时规则保存应可用");
      await button("导入 / 导出").click();
      const importDialog = page.getByRole("dialog");
      const pendingImport = importDialog.getByRole("textbox", { name: "导入 JSON 内容", exact: true });
      await pendingImport.fill('{"localPending":');
      await page.evaluate(() => {
        window.host.recovery = { status: "error", error: "import temporarily offline", async reload() {} };
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
      });
      await page.getByText(/import temporarily offline/).waitFor();
      check(await draftSave.isDisabled(), "设置不可读时不得从缓存配置发起保存");
      await page.evaluate(() => {
        window.host.recovery = window.recoveryReady;
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
      });
      check(await pendingImport.inputValue() === '{"localPending":', "临时读取失败不能清空导入原文");
      check(await draftSave.isEnabled(), "恢复后保留草稿并恢复保存入口");
      await importDialog.getByRole("button", { name: "取消", exact: true }).click();
      await importDialog.getByTestId("modal-discard-confirm").waitFor();
      await importDialog.getByRole("button", { name: "放弃更改", exact: true }).click();

      await button("预览匹配").click();
      const offlinePreview = page.getByRole("dialog");
      await offlinePreview.getByText(/当前总开关已关闭，实际不会执行/).waitFor();
      await page.evaluate(() => {
        window.host.recovery = { status: "error", error: "preview temporarily offline", async reload() {} };
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
      });
      await page.getByText(/preview temporarily offline/).waitFor();
      check(await offlinePreview.getByText(/当前总开关状态无法确认/).isVisible(), "掉线时必须明确当前的总开关状态未知");
      check(!await offlinePreview.getByText(/实际不会执行|总开关已关闭|自动规则已暂停/).count(), "不得把缓存暂停状态当作宿主当前状态");
      check(await offlinePreview.getByText(/当前草稿.*未保存更改/).count() > 0, "应继续基于本地草稿试算");
      await page.evaluate(() => {
        window.host.recovery = window.recoveryReady;
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
      });
      await offlinePreview.getByText(/当前总开关已关闭，实际不会执行/).waitFor();
      await offlinePreview.getByRole("button", { name: "Close mock dialog", exact: true }).click();
      await offlinePreview.waitFor({ state: "hidden" });
      results.push({ name: "预览读取失败时不把缓存总开关当作宿主当前状态", status: "passed" });

      await openTab(/^动作与目标 /);
      await button("共享动作链（0）").click();
      const listDialog = page.getByRole("dialog");
      await listDialog.getByRole("button", { name: "新建动作链", exact: true }).click();
      await listDialog.getByRole("textbox", { name: "动作链名称", exact: true }).fill("保留输入");
      await page.evaluate(() => {
        window.libraryReady = window.host.library;
        window.host.library = { status: "error", error: "fixture library unavailable", async reload() {} };
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
      });
      await page.getByText("fixture library unavailable", { exact: true }).waitFor();
      const apply = listDialog.getByRole("button", { name: "应用动作链", exact: true });
      await apply.waitFor();
      check(await apply.isDisabled(), "动作库不可用时不可提交动作链");
      await listDialog.getByRole("button", { name: "取消", exact: true }).click();
      await listDialog.getByTestId("modal-discard-confirm").waitFor();
      await listDialog.getByRole("button", { name: "放弃更改", exact: true }).click();
      await listDialog.getByRole("button", { name: "完成动作链管理", exact: true }).click();
      await listDialog.waitFor({ state: "hidden" });
      results.push({ name: "动作库故障时共享动作链不可提交但可按脏表单流程退出", status: "passed" });

      await page.evaluate(() => {
        window.host.library = window.libraryReady;
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
      });
      await button("新建动作").click();
      const namedAction = page.getByRole("dialog", { name: "新建动作" });
      await namedAction.getByRole("button", { name: /^动作类型:/ }).click();
      await namedAction.getByRole("button", { name: "更新元数据", exact: true }).click();
      await namedAction.getByRole("button", { name: "添加元数据键", exact: true }).click();
      await namedAction.getByRole("radiogroup", { name: "值类型" }).getByRole("radio", { name: "JSON", exact: true }).click();
      const json = namedAction.getByRole("textbox", { name: "JSON 值", exact: true });
      await json.fill('{"draft":');
      await page.evaluate(() => {
        window.host.library = { status: "error", error: "metadata library offline", async reload() {} };
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
      });
      await page.getByText("metadata library offline", { exact: true }).waitFor();
      check(await namedAction.isVisible(), "动作库故障不得卸载编辑器子树");
      check(await namedAction.getByRole("button", { name: "保存动作", exact: true }).isDisabled(), "动作库不可用期间禁止保存");
      await page.evaluate(() => {
        window.host.library = window.libraryReady;
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
      });
      check(await json.inputValue() === '{"draft":', "恢复动作库后必须保留未输入完成的 JSON");
      await namedAction.getByRole("button", { name: "取消", exact: true }).click();
      await namedAction.getByTestId("modal-discard-confirm").waitFor();
      await namedAction.getByRole("button", { name: "放弃更改", exact: true }).click();
      results.push({ name: "动作库中断仍保留命名动作编辑器的未完成 JSON", status: "passed" });

      await page.evaluate(() => {
        window.host.library = { ...window.libraryReady, revision: "pending-key-test", values: { templates: [{
          id: "metadata-pending", name: "Metadata pending", action: { type: "metadata.set", patch: {
            "paseo-turn-limit-recovery.custom.done": { kind: "literal", value: "saved" },
          } },
        }] } };
        window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
        window.host.setLanguage("zh-CN");
      });
      await button("编辑动作 Metadata pending").click();
      const editMetadata = page.getByRole("dialog", { name: "编辑动作" });
      const pendingKey = editMetadata.getByRole("textbox", { name: "新元数据键名", exact: true });
      await pendingKey.fill("not-yet-added");
      check(await editMetadata.getByRole("button", { name: "保存动作", exact: true }).isDisabled(), "未添加的元数据键名应阻止保存命名动作");
      await editMetadata.getByTestId("rule-editor-footer").getByText(/请先点击“添加元数据键”/).waitFor();
      await editMetadata.getByRole("button", { name: "取消", exact: true }).click();
      await editMetadata.getByTestId("modal-discard-confirm").waitFor();
      await editMetadata.getByRole("button", { name: "继续编辑", exact: true }).click();
      check(await pendingKey.inputValue() === "not-yet-added", "继续编辑必须保留尚未添加的元数据键名");
      await editMetadata.getByRole("button", { name: "Close mock dialog", exact: true }).click();
      await editMetadata.getByTestId("modal-discard-confirm").waitFor();
      await editMetadata.getByRole("button", { name: "继续编辑", exact: true }).click();
      await pendingKey.fill("");
      check(!await editMetadata.getByRole("button", { name: "保存动作", exact: true }).isDisabled(), "清空未添加键名后应恢复命名动作保存");
      await editMetadata.getByRole("button", { name: "取消", exact: true }).click();
      await editMetadata.waitFor({ state: "hidden" });
      results.push({ name: "未添加的命名动作元数据键名也受取消和关闭保护，恢复原值可直接关闭", status: "passed" });
      results.push({ name: "B1-5: 修订冲突保留未编辑远端目标、挂起 R1->R2 竞态拒绝不自动重试且保留 Undo", status: "passed" });

      const publishWire = async (revision, values, reset = false) => {
        await page.evaluate(({ revision, values, reset }) => {
          if (reset) {
            window.host.open("target-save", "zh-CN", "");
            window.completeWrites = [];
          }
          window.host.recovery.values = values;
          window.host.recovery.revision = revision;
          window.host.recovery.save = async (wire, expected) => {
            window.completeWrites.push({ wire, expected });
            window.host.recovery.values = wire;
            window.host.recovery.revision = "saved-" + expected;
            return true;
          };
          window.host.scene = { ...window.host.scene, props: { ...window.host.scene.props } };
          window.host.setLanguage("zh-CN");
        }, { revision, values, reset });
      };
      const replaceDraft = async (rules, actionLists) => {
        await button("导入 / 导出").click();
        await page.getByRole("radio", { name: "替换当前草稿", exact: true }).click();
        await input("导入 JSON 内容").fill(JSON.stringify({ format: "paseo-hook-actions-rules", version: 1, rules, hookRules: [], actionLists }));
        await button("导入到草稿").click();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
      };
      const storedA = sampleFailure("keep-a");
      const storedB = sampleFailure("keep-b");
      const futureRule = { id: "future-ui", definitionVersion: 3, opaqueFields: { data: [2, "future"] } };
      const current = { enabled: false, rules: [storedA, storedB], hookRules: [], actionLists: [], targets: [] };
      await publishWire("future-r0", current, true);
      await replaceDraft([{ ...sampleFailure("prepended"), enabled: false }, storedA, storedB], []);
      await publishWire("future-r1", { ...current, rules: [storedA, futureRule, storedB] });
      await button("核对差异并覆盖…").click();
      await conflictDialog.getByText("实际保存顺序（含高版本保留规则）", { exact: true }).waitFor();
      check(await conflictDialog.getByText("失败恢复: prepended → keep-a → future-ui（高版本保留） → keep-b", { exact: true }).isVisible(),
        "完整覆盖摘要应披露实际顺序而且不跨越保留项的旧锚点");
      await button("确认覆盖并保存").evaluate(el => { el.click(); el.click(); });
      await conflictDialog.waitFor({ state: "hidden" });
      const completeWrites = await page.evaluate(() => window.completeWrites);
      check(completeWrites.length === 1 && completeWrites[0].expected === "future-r1", "双击只能提交核对过的版本一次");
      check(completeWrites[0].wire.rules.map(rule => rule.id).join() === "prepended,keep-a,future-ui,keep-b",
        "实际提交规则排序必须和覆盖摘要一致");
      check(JSON.stringify(completeWrites[0].wire.rules[2]) === JSON.stringify(futureRule), "高版本原始条目不得改写");
      results.push({ name: "覆盖确认显示含高版本保留项的最终顺序，单次实际载荷与摘要相同", status: "passed" });

      await publishWire("chain-r0", current, true);
      const localChain = { id: "future-chain-ui", name: "Local chain", revision: 1, actions: [{ type: "note", text: "local", stepId: "lc" }] };
      await replaceDraft([storedA, storedB], [localChain]);
      await publishWire("chain-r1", { ...current, actionLists: [{ id: "future-chain-ui", definitionVersion: 3, opaque: true }] });
      await button("核对差异并覆盖…").click();
      await conflictDialog.getByTestId("rule-editor-error-details").getByText(/future-chain-ui.*配置标识重复/).waitFor();
      check(await button("确认覆盖并保存").isDisabled(), "同 ID 的高版本链必须在确认前禁写");
      check(await page.evaluate(() => !window.completeWrites.length), "载荷校验失败时不应发请求");
      await publishWire("chain-r2", current);
      await conflictDialog.getByText(/远端配置在确认前已再次更新/).waitFor();
      check(await button("确认覆盖并保存").isDisabled(), "远端碰撞消失不能跳过新修订核对");
      await button("已核对最新差异").click();
      check(await button("确认覆盖并保存").isEnabled(), "核对无冲突的新载荷后才允许确认");
      await button("取消").click();
      check(await page.evaluate(() => !window.completeWrites.length), "取消保留草稿，不写任何版本");
      check(await button("撤销导入").isEnabled(), "完整载荷校验和重新核对不得清空撤销历史");
      results.push({ name: "高版本共享链同 ID 先在确认挡下，更新后仍需核对并可取消", status: "passed" });

      const withFuture = { ...current, rules: [storedA, futureRule, storedB] };
      await publishWire("ordinary-r0", withFuture, true);
      await replaceDraft([{ ...sampleFailure("normal-prepended"), enabled: false }, storedA, storedB], []);
      check(await button("核对差异并覆盖…").count() === 0, "必须通过无冲突的普通保存入口");
      await button("保存规则").click();
      await page.waitForFunction(() => window.completeWrites.length > 0);
      const ordinaryWrites = await page.evaluate(() => window.completeWrites);
      check(ordinaryWrites.length === 1 && ordinaryWrites[0].expected === "ordinary-r0", "普通保存必须绑定原修订并且只写一次");
      const ordinaryRules = ordinaryWrites[0].wire.rules;
      check(ordinaryRules.map(rule => rule.id).join() === "normal-prepended,keep-a,future-ui,keep-b",
        "普通保存置顶停用规则时不应让保留条目跨过现有规则");
      check(JSON.stringify(ordinaryRules[2]) === JSON.stringify(futureRule), "普通保存不可改写高版本条目");
      results.push({ name: "普通保存置顶停用规则时保持高版本条目优先级", status: "passed" });

      await publishWire("ordinary-block-r0", withFuture, true);
      await replaceDraft([storedB, storedA], []);
      await button("保存规则").click();
      await page.getByText(/future-ui.*无法保留高版本规则的原有优先关系/).first().waitFor();
      check(await page.evaluate(() => window.completeWrites.length === 0), "无法保序时不调用保存");
      await page.evaluate(() => window.host.setLanguage("en"));
      await page.getByText(/future-ui.*Cannot keep the original priority/).first().waitFor();
      await page.evaluate(() => window.host.setLanguage("zh-CN"));
      check(await button("撤销导入").isEnabled(), "普通保存拒绝后必须保留 Undo");
      const rowA = await page.getByTestId("rule-row-keep-a").boundingBox();
      const rowB = await page.getByTestId("rule-row-keep-b").boundingBox();
      check(rowA && rowB && rowB.y < rowA.y, "拒绝后必须保留用户原有草稿顺序");
      await button("撤销导入").click();
      check(await draftSave.isDisabled(), "撤销后回到原始状态");
      results.push({ name: "普通保存无法保序时先拒写并保留原草稿与撤销", status: "passed" });

      const existingTarget = { kind: "webhook", id: "existing-notify", url: "https://example.invalid/original" };
      const localTarget = { kind: "webhook", id: "local-target", url: "https://example.invalid/local" };
      const remoteTarget = { kind: "mcp", id: "remote-target", transport: "http", url: "https://example.invalid/remote" };
      const withTarget = { ...current, rules: [...current.rules, futureRule], targets: [existingTarget] };
      await publishWire("target-r0", withTarget, true);
      await button("编辑规则列表").click();
      await openTab(/^动作与目标 /);
      await button("通知与 MCP").click();
      const targetEditor = page.getByRole("dialog", { name: "通知目标和 MCP 服务" });
      await targetEditor.getByRole("button", { name: "登记目标", exact: true }).click();
      await targetEditor.getByRole("textbox", { name: "目标标识", exact: true }).fill(localTarget.id);
      await targetEditor.getByRole("textbox", { name: "服务地址（HTTP/HTTPS）", exact: true }).fill(localTarget.url);
      await targetEditor.getByRole("button", { name: "加入规则草稿", exact: true }).click();
      await targetEditor.waitFor({ state: "hidden" });
      check(await page.evaluate(() => window.completeWrites.length === 0), "暂存不应调用设置保存接口");

      await button("通知与 MCP").click();
      await targetEditor.getByRole("button", { name: "移除目标", exact: true }).click();
      await targetEditor.getByRole("button", { name: "加入规则草稿", exact: true }).click();
      await targetEditor.waitFor({ state: "hidden" });
      check(await draftSave.isDisabled(), "高版本规则不应阻止移除无引用的暂存目标");
      await button("撤销更改").click();
      await page.getByText(localTarget.id, { exact: true }).waitFor();

      await publishWire("target-r1", { ...withTarget, targets: [existingTarget, remoteTarget] });
      await button("核对差异并覆盖…").click();
      await remoteChanges.getByText(remoteTarget.id, { exact: true }).waitFor();
      await overwriteImpact.getByText(localTarget.id, { exact: true }).waitFor();
      check(await overwriteImpact.getByText(remoteTarget.id, { exact: true }).count() === 0,
        "远端新增目标不能被列为待覆盖或删除");
      await button("确认覆盖并保存").click();
      await conflictDialog.waitFor({ state: "hidden" });
      const targetWrites = await page.evaluate(() => window.completeWrites);
      check(targetWrites.length === 1 && targetWrites[0].expected === "target-r1",
        "覆盖应仅提交一次并绑定核对过的最新修订");
      const submittedTargets = targetWrites[0].wire.targets;
      check(submittedTargets.length === 3, "保存须包含原有、本地暂存与远端新增的三个目标");
      for (const expectedTarget of [existingTarget, localTarget, remoteTarget]) {
        const submitted = submittedTargets.find(target => target.id === expectedTarget.id);
        check(submitted?.kind === expectedTarget.kind && submitted.url === expectedTarget.url,
          "保存必须保留目标种类及连接地址：" + expectedTarget.id);
      }
      results.push({ name: "草稿暂存目标与远端新增目标并存，核对冲突后完整保存", status: "passed" });

      const metadataStep = { type: "metadata.set", stepId: "metadata-inline", patch: {
        "paseo-turn-limit-recovery.custom.done": { kind: "literal", value: "saved" },
      } };
      await publishWire("pending-metadata-r0", { ...current,
        hookRules: [{ ...sampleHook("pending-hook"), actions: [metadataStep] }],
        actionLists: [{id: "meta-chain", name: "Metadata chain", revision: 1, actions: [metadataStep]}],
      }, true);
      await button("查看规则 pending-hook").click();
      const inlineRule = page.getByRole("dialog", { name: "编辑事件规则" });
      await inlineRule.getByRole("button", { name: "编辑参数", exact: true }).click();
      const pendingInline = inlineRule.getByRole("textbox", { name: "新元数据键名", exact: true });
      await pendingInline.fill("event-local-key");
      check(await inlineRule.getByRole("button", { name: "更新草稿", exact: true }).isDisabled(), "未添加的内联元数据键名应阻止更新规则");
      await inlineRule.getByRole("button", { name: "收起参数", exact: true }).click();
      check(await inlineRule.getByRole("button", { name: "更新草稿", exact: true }).isDisabled(), "收起参数仍应阻止提交未添加的内联元数据键名");
      await inlineRule.getByRole("button", { name: "取消", exact: true }).click();
      await inlineRule.getByTestId("modal-discard-confirm").waitFor();
      await inlineRule.getByRole("button", { name: "继续编辑", exact: true }).click();
      await inlineRule.getByRole("button", { name: "编辑参数", exact: true }).click();
      check(await pendingInline.inputValue() === "event-local-key", "收起后继续编辑也必须保留未添加的内联键名");
      await pendingInline.fill("");

      const literalTypes = inlineRule.getByRole("radiogroup", { name: "值类型", exact: true });
      await literalTypes.getByRole("radio", { name: "数字", exact: true }).click();
      const numberValue = inlineRule.getByRole("textbox", { name: "数字值", exact: true });
      await numberValue.fill("-");
      await inlineRule.getByText("请输入有效数字。").waitFor();
      await inlineRule.getByRole("button", { name: "收起参数", exact: true }).click();
      check(await numberValue.count() === 0, "收起参数后数字输入仍可见");
      await inlineRule.getByRole("alert").filter({ hasText: "动作参数不完整" }).waitFor();
      check(await inlineRule.getByText("paseo-turn-limit-recovery.custom.done · null", { exact: true }).count() === 0,
        "无效数字被错误地摘要为删除元数据键");
      await inlineRule.getByRole("button", { name: "编辑参数", exact: true }).click();
      check(await literalTypes.getByRole("radio", { name: "数字", exact: true }).isChecked(), "重新展开后数字类型发生改变");
      check(await numberValue.inputValue() === "-", "重新展开后未完成的数字输入丢失");

      await literalTypes.getByRole("radio", { name: "JSON", exact: true }).click();
      const jsonValue = inlineRule.getByRole("textbox", { name: "JSON 值", exact: true });
      await jsonValue.fill("{");
      await inlineRule.getByText("请输入有效的 JSON 值。").waitFor();
      await inlineRule.getByRole("button", { name: "收起参数", exact: true }).click();
      await inlineRule.getByRole("alert").filter({ hasText: "动作参数不完整" }).waitFor();
      await inlineRule.getByRole("button", { name: "编辑参数", exact: true }).click();
      check(await literalTypes.getByRole("radio", { name: "JSON", exact: true }).isChecked(), "重新展开后 JSON 类型发生改变");
      check(await jsonValue.inputValue() === "{", "重新展开后未完成的 JSON 输入丢失");
      await jsonValue.fill("true");
      await inlineRule.getByRole("button", { name: "收起参数", exact: true }).click();
      await inlineRule.getByRole("button", { name: "编辑参数", exact: true }).click();
      check(await literalTypes.getByRole("radio", { name: "JSON", exact: true }).isChecked(), "合法 JSON 标量展开后应保留所选类型");
      check(await jsonValue.inputValue() === "true", "合法 JSON 标量展开后应保留输入");

      await literalTypes.getByRole("radio", { name: "文本", exact: true }).click();
      await inlineRule.getByRole("textbox", { name: "文本值", exact: true }).fill("saved");
      await inlineRule.getByRole("button", { name: "取消", exact: true }).click();
      await inlineRule.waitFor({ state: "hidden" });
      results.push({ name: "事件规则内联元数据键名和数字/JSON 输入收起后仍保留，恢复原值可关闭", status: "passed" });

      await openTab(/^动作与目标 /);
      await button("共享动作链（1）").click();
      const chainEditor = page.getByRole("dialog", { name: "共享动作链" });
      await chainEditor.getByRole("button", { name: "编辑动作链", exact: true }).click();
      await chainEditor.getByRole("button", { name: "编辑参数", exact: true }).click();
      const chainPending = chainEditor.getByRole("textbox", { name: "新元数据键名", exact: true });
      await chainPending.fill("chain-local-key");
      check(await chainEditor.getByRole("button", { name: "应用动作链", exact: true }).isDisabled(), "未添加的元数据键名应阻止应用共享链");
      await chainEditor.getByRole("button", { name: "Close mock dialog", exact: true }).click();
      await chainEditor.getByTestId("modal-discard-confirm").waitFor();
      await chainEditor.getByRole("button", { name: "继续编辑", exact: true }).click();
      check(await chainPending.inputValue() === "chain-local-key", "共享链继续编辑须保留未添加键名");
      await chainEditor.getByRole("button", { name: "Close mock dialog", exact: true }).click();
      await chainEditor.getByRole("button", { name: "放弃更改", exact: true }).click();
      await chainEditor.waitFor({ state: "hidden" });
      results.push({ name: "共享动作链内联元数据键名受关闭确认保护", status: "passed" });

      const timing = async (dialog, option) => {
        await dialog.getByRole("button", { name: /^触发时机:/ }).click();
        await dialog.getByTestId("rule-select-options").getByRole("button", { name: option }).click();
      };
      const metadataKey = async dialog => {
        const field = dialog.getByRole("textbox", { name: "新元数据键名", exact: true });
        if (!await field.isVisible()) await dialog.getByRole("button", { name: "编辑参数", exact: true }).last().click();
        return field;
      };
      await openTab(/^规则 /);
      await page.getByRole("button", { name: /^(查看|编辑)规则 pending-hook$/ }).click();
      await (await metadataKey(inlineRule)).fill("alpha");
      await timing(inlineRule, /轮次开始时/);
      const startedKey = await metadataKey(inlineRule);
      check(await startedKey.inputValue() === "", "同一动作 ID 在另一时机不应继承当前时机的临时键名");
      await startedKey.fill("beta");
      await timing(inlineRule, /轮次成功后/);
      check(await (await metadataKey(inlineRule)).inputValue() === "alpha", "切回原时机应恢复它自己的临时键名");
      await (await metadataKey(inlineRule)).fill("");
      await inlineRule.getByRole("button", { name: "取消", exact: true }).click();
      await inlineRule.getByTestId("modal-discard-confirm").waitFor();
      await inlineRule.getByRole("button", { name: "继续编辑", exact: true }).click();
      await timing(inlineRule, /轮次开始时/);
      check(await (await metadataKey(inlineRule)).inputValue() === "beta", "隐藏的时机输入也应保留到继续编辑");
      await (await metadataKey(inlineRule)).fill("");
      await timing(inlineRule, /轮次成功后/);
      await inlineRule.getByRole("button", { name: "取消", exact: true }).click();
      await inlineRule.waitFor({ state: "hidden" });
      results.push({ name: "编辑规则的临时键名按时机隔离，未显示时仍参与关闭保护", status: "passed" });

      await button("新增规则").first().click();
      const newRule = page.getByRole("dialog", { name: "新增规则" });
      await timing(newRule, /轮次成功后/);
      await newRule.getByRole("button", { name: "＋ 添加动作", exact: true }).click();
      await newRule.getByTestId("rule-select-options").getByRole("button", { name: /自定义 · 更新元数据/ }).click();
      await (await metadataKey(newRule)).fill("new-event-alpha");
      await timing(newRule, /轮次失败后/);
      check(await newRule.getByRole("textbox", { name: "新元数据键名", exact: true }).count() === 0,
        "失败时机不应显示事件时机的内联编辑器");
      await timing(newRule, /轮次成功后/);
      check(await (await metadataKey(newRule)).inputValue() === "new-event-alpha", "事件编辑器卸载并恢复后，要保留该时机的临时键名");
      await newRule.getByRole("button", { name: "取消", exact: true }).click();
      await newRule.getByRole("button", { name: "放弃更改", exact: true }).click();
      await newRule.waitFor({ state: "hidden" });
      results.push({ name: "新建规则跨事件/失败编辑器卸载后仍恢复未添加键名", status: "passed" });
    } finally {
      await page.unroute(adapters);
      await page.unroute(harness);
      await page.goto(`${baseUrl}?lang=zh-CN`);
    }

    return results;
  } finally {
    await page.evaluate(({ keys, original }) => keys.forEach((key, i) => {
      if (original[i] === null) localStorage.removeItem(key);
      else localStorage.setItem(key, original[i]);
    }), { keys, original });
    await page.goto(`${baseUrl}?lang=zh-CN`);
  }
}
