// Open the H5 preview, then run: playwright-cli run-code --filename=tests/browser/unified-rules-and-tabs.js
async page => {
  const results = [];
  const keys = ["paseo-recovery-h5-preview-v1", "paseo-action-templates-h5-preview-v1"];
  const original = await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), keys);
  const baseUrl = page.url().split("?")[0];
  const button = name => page.getByRole("button", { name, exact: true });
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
      ],
      targets: [],
    });
    await page.getByText("fail-rule-1").waitFor({ timeout: 5000 });
    check(await page.getByText("fail-rule-1").count() > 0, "全部视图应显示失败规则");
    check(await page.getByText("evt-rule-1").count() > 0, "全部视图应显示事件规则");
    check(await page.getByText("start-rule-1").count() > 0, "全部视图应显示启动规则");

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
    results.push({ name: "英文模式下规则 JSON 导入错误完整本地化", status: "passed" });

    const externalUpdate = () => button("重置演示").evaluate(el => el.click());
    const openPreset = async title => {
      await button("新增规则").first().click();
      await button("从场景预设填充").click();
      await button("套用预设 " + title).click();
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
    check((await saved()).rules.length === 3, "与外部同名项冲突时误写入");
    await button("取消").click();
    results.push({ name: "外部同名冲突阻止新增并保留弹窗", status: "passed" });

    await seed({ rules: [sampleFailure("original")], hookRules: [] });
    await button("编辑规则列表").click();
    const toggle = page.getByRole("checkbox", { name: "启用规则 original" });
    await toggle.click();
    await toggle.click();
    check(await button("保存规则").isDisabled(), "还原开关后不应提示未保存");
    await toggle.click();
    await openPreset("临时网络或限流错误续跑");
    await externalUpdate();
    await button("添加到草稿").click();
    await button("切换到最新修订").waitFor({ timeout: 5000 });
    check(await button("保存规则").isDisabled(), "已有草稿不得自动采纳新修订");
    check(await toggle.isChecked() === false, "不得丢弃本地修改");
    await openTab(/^动作与目标 /);
    await button("切换到最新修订").waitFor({ timeout: 5000 });
    check(await button("保存规则").isDisabled(), "切换分区后修订冲突必须仍可见");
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
    await button("切换到最新修订").waitFor({ timeout: 5000 });
    check(await button("保存规则").isDisabled() && (await saved()).rules.length === 3, "替换导入覆盖外部修改");
    results.push({ name: "导入期间发生外部更新时阻止静默覆盖", status: "passed" });

    return results;
  } finally {
    await page.evaluate(({ keys, original }) => keys.forEach((key, i) => {
      if (original[i] === null) localStorage.removeItem(key);
      else localStorage.setItem(key, original[i]);
    }), { keys, original });
    await page.goto(`${baseUrl}?lang=zh-CN`);
  }
}
