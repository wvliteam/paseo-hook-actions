async page => {
  const results = [];
  const key = "paseo-recovery-h5-preview-v1";
  const original = await page.evaluate(k => localStorage.getItem(k), key);
  const url = page.url();
  const viewport = page.viewportSize();
  const button = name => page.getByRole("button", { name, exact: true });
  const input = name => page.getByRole("textbox", { name, exact: true });
  const box = name => page.getByRole("checkbox", { name, exact: true });
  const rows = page.getByRole("checkbox", { name: /^选择规则 / });
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const pass = name => results.push({ name, status: "passed" });
  const saved = () => page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
  const save = async () => {
    await button("保存规则").click();
    await button("编辑规则列表").waitFor();
    return saved();
  };
  const note = { type: "note", stepId: "s", text: "ok" };
  const hook = { id: "h1", enabled: true, providers: ["codex"], workspaceIds: ["ws-1"], event: "completed", actionListId: "notes", actions: [] };
  const values = {
    rules: [{ id: "f1", enabled: true, providers: ["codex"], trigger: { errorCodes: ["session_turn_limit_exceeded"], messageContains: [] },
      actions: [{ type: "continue", prompt: "resume", stepId: "f1" }] }],
    hookRules: [hook, { id: "other", enabled: true, providers: ["claude"], event: "started", actions: [note] }],
    actionLists: ["notes", "unused"].map(id => ({ id, name: id, revision: 1, actions: [note] })), targets: [],
  };
  try {
    await page.evaluate(({ key, values }) => localStorage.setItem(key, JSON.stringify(values)), { key, values });
    await page.reload();
    await button("编辑规则列表").click();
    await button("全选当前结果").click();
    await button("更多筛选").click();
    await box("codex").click();
    check(await rows.count() === 2 && !await button("批量停用").count(), "筛选变化后旧选择应清空");
    await box("添加时间线备注").click();
    await box("ws-1").click();
    check(await rows.count() === 1 && await box("选择规则 h1").count(), "三个筛选条件应只保留引用备注链的规则");
    await button("全选当前结果").click();
    await button("批量停用").click();
    await button("变更详情").click();
    await page.getByText("修改 · 事件规则 · h1", { exact: true }).waitFor();
    check((await saved()).hookRules[0].enabled, "批量更改不应直接保存");
    await button("撤销更改").click();
    check(await button("保存规则").isDisabled(), "撤销后应恢复初始值");
    await button("重做更改").click();
    await button("重置筛选").click();
    const first = await save();
    check(first.rules[0].enabled && !first.hookRules[0].enabled && first.hookRules[1].enabled, "隐藏规则被改动");
    pass("组合筛选、可见范围、变更详情与撤销重做");

    await page.setViewportSize({ width: 380, height: 820 });
    await button("编辑规则列表").click();
    await box("选择规则 f1").click();
    await box("选择规则 h1").click();
    await button("批量删除").click();
    check(await rows.count() === 3, "确认前不得删除");
    await button("确认批量删除").click();
    check(await rows.count() === 1, "跨类别删除失败");
    await button("撤销更改").click();
    check(await rows.count() === 3, "一次撤销应恢复两类规则");
    await box("选择规则 f1").click();
    await button("批量启用").click();
    check(await button("重做更改").count(), "没有实际变化的操作不应清空重做记录");
    await box("选择规则 h1").click();
    await button("批量启用").click();
    check(!await button("重做更改").count(), "新操作应清除重做记录");
    check((await save()).hookRules[0].enabled, "批量启用未保存");
    pass("窄屏跨类别删除确认、撤销和新编辑清除重做记录");

    if (viewport) await page.setViewportSize(viewport);
    await button("编辑规则列表").click();
    await box("选择规则 h1").click();
    await button("导出所选").click();
    const exported = JSON.parse(await page.getByLabel("导出的 JSON").inputValue());
    check(!exported.rules.length && exported.hookRules.length === 1 && exported.hookRules[0].id === "h1" &&
      exported.actionLists.length === 1 && exported.actionLists[0].id === "notes" && !("targets" in exported), "选中导出范围错误");
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 5000 }), button("下载 JSON").click()]);
    check(download.suggestedFilename().endsWith(".json") && !await download.failure(), "下载 JSON 失败");
    await button("完成").click();
    pass("单条导出只包含被引用的共享链并可下载");

    await button("导入 / 导出").click();
    await input("导入 JSON 内容").fill(JSON.stringify({ hookRules: [{ ...hook, id: "missing", actionListId: "absent" }] }));
    await button("导入到草稿").click();
    await page.getByText(/actionList\/absent/).waitFor();
    // playwright-cli stops run-code at a native chooser. Supply a real File at that boundary.
    await page.evaluate(bundle => {
      const click = HTMLInputElement.prototype.click;
      HTMLInputElement.prototype.click = function () {
        if (this.type !== "file") return click.call(this);
        HTMLInputElement.prototype.click = click;
        const transfer = new DataTransfer();
        transfer.items.add(new File([JSON.stringify(bundle)], "rules.json", { type: "application/json" }));
        this.files = transfer.files;
        this.dispatchEvent(new Event("change"));
      };
    }, exported);
    await button("选择 JSON 文件").click();
    await page.getByText(/存在重复的规则标识/).waitFor();
    await page.getByRole("checkbox", { name: /自动重命名/ }).click();
    await page.getByText(/h1 → h1-2/).waitFor();
    await button("导入到草稿").click();
    await button("撤销导入").click();
    check(await rows.count() === 3, "撤销导入未恢复");
    await button("重做更改").click();
    const merged = await save();
    const copy = merged.hookRules.find(h => h.id === "h1-2");
    check(copy && !copy.enabled && copy.actionListId === "notes-2" && merged.hookRules[0].actionListId === "notes", "重命名或引用迁移错误");
    pass("依赖提示、文件选择、冲突保护与重命名引用迁移");

    await button("编辑规则列表").click();
    await button("编辑规则 f1").click();
    await input("规则名称").fill("自动续写");
    await input("规则备注").fill("回归检索词");
    await button("更新草稿").click();
    const named = (await save()).rules[0];
    check(named.displayName === "自动续写" && named.description === "回归检索词" && named.id === "f1", "名称或备注保存失败");
    await input("搜索规则").fill("回归检索词");
    await page.getByText("自动续写", { exact: true }).first().waitFor();
    check(!await button("查看规则 h1").count(), "备注检索未生效");
    pass("名称和备注持久化与搜索");

    await page.goto(url.split("?")[0] + "?lang=en");
    await button("Edit rule list").click();
    await button("More filters").click();
    await box("Select rule h1").click();
    await button("Disable selected").click();
    await button("Review changes").click();
    await page.getByText("Changed · Event rules · h1", { exact: true }).waitFor();
    await button("Undo change").click();
    check(await button("Save rules").isDisabled(), "英文界面撤销失败");
    pass("英文筛选、选择与草稿详情");
    await page.goto(url);
    await button("编辑规则列表").click();
    await button("全选当前结果").click();
    await button("批量停用").click();
    await button("重置演示").evaluate(el => el.click());
    await button("切换到最新修订").waitFor();
    await button("撤销更改").click();
    await button("重做更改").click();
    check(await button("保存规则").isDisabled(), "回退历史不能绕过外部修订保护");
    await button("切换到最新修订").click();
    check(!await button("撤销更改").count() && !await button("重做更改").count(), "不能回退到旧修订的历史");
    check(await rows.count() === 4, "切换修订应保留当前草稿");
    pass("跨修订撤销重做保持冲突保护");
    return results;
  } finally {
    await page.evaluate(({ key, original }) => original === null ? localStorage.removeItem(key) : localStorage.setItem(key, original), { key, original });
    if (viewport) await page.setViewportSize(viewport);
    await page.goto(url);
  }
}
