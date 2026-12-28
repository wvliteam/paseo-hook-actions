async page => {
  const results = [];
  const key = "paseo-recovery-h5-preview-v1";
  const original = await page.evaluate(k => localStorage.getItem(k), key);
  const libraryKey = "paseo-action-templates-h5-preview-v1";
  const library = await page.evaluate(k => localStorage.getItem(k), libraryKey);
  const url = page.url();
  const viewport = page.viewportSize();
  const button = name => page.getByRole("button", { name, exact: true });
  const input = name => page.getByRole("textbox", { name, exact: true });
  const box = name => page.getByRole("checkbox", { name, exact: true });
  const rows = page.getByRole("checkbox", { name: /^选择规则 / });
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const min44 = async locator => {
    const rect = await locator.boundingBox();
    check(!!rect && rect.width >= 43.5 && rect.height >= 43.5, `触控目标小于 44×44: ${JSON.stringify(rect)}`);
  };
  const min36 = async locator => {
    const rect = await locator.boundingBox();
    check(!!rect && rect.height === 36, `桌面紧凑控件应保持 36px 高: ${JSON.stringify(rect)}`);
  };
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
    await page.getByRole("button", { name: /^更多筛选/ }).click();
    await box("codex").click();
    check(await rows.count() === 2 && !await button("批量停用").count(), "筛选变化后旧选择应清空");
    const status = page.getByRole("radiogroup", { name: "筛选规则状态" });
    const timing = page.getByRole("radiogroup", { name: "筛选触发时机" });
    const desktopStatusHeight = (await status.getByRole("radio").first().boundingBox())?.height;
    const desktopTimingHeight = (await timing.getByRole("radio").first().boundingBox())?.height;
    check(desktopStatusHeight === 36 && desktopTimingHeight === 36,
      `桌面筛选项应维持 36px 紧凑高度: ${desktopStatusHeight}, ${desktopTimingHeight}`);
    await min36(box("启用规则 f1"));
    await timing.getByRole("radio", { name: "事件与权限 1" }).click();
    await status.getByRole("radio", { name: "全部 1" }).waitFor();
    await input("搜索规则").fill("f1");
    await status.getByRole("radio", { name: "全部 0" }).waitFor();
    await timing.getByRole("radio", { name: "失败恢复 1" }).waitFor();
    await input("搜索规则").fill("");
    await timing.getByRole("radio", { name: "全部 2" }).click();
    await box("添加时间线备注").click();
    await box("ws-1").click();
    check(await rows.count() === 1 && await box("选择规则 h1").count(), "三个筛选条件应只保留引用备注链的规则");
    await button("全选当前结果").click();
    await button("批量停用").click();
    await status.getByRole("radio", { name: "启用 0" }).click();
    await timing.getByRole("radio", { name: "事件与权限 0" }).waitFor();
    await status.getByRole("radio", { name: "停用 1" }).click();
    await timing.getByRole("radio", { name: "事件与权限 1" }).waitFor();
    await status.getByRole("radio", { name: "全部 1" }).click();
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
    await min44(box("启用规则 f1"));
    const touchStatus = page.getByRole("radiogroup", { name: "筛选规则状态" });
    const touchTiming = page.getByRole("radiogroup", { name: "筛选触发时机" });
    await min44(touchStatus.getByRole("radio").first());
    await min44(touchTiming.getByRole("radio").first());
    const filterToggle = page.getByRole("button", { name: /^(更多筛选|收起筛选)( · \d+)?$/ });
    await min44(filterToggle);
    const providerChip = page.getByRole("checkbox", { name: "codex", exact: true });
    if (!await providerChip.isVisible()) await filterToggle.click();
    await providerChip.waitFor();
    await min44(providerChip);
    await page.getByRole("button", { name: /^收起筛选/ }).click();
    await min44(box("选择规则 f1"));
    await box("选择规则 f1").click();
    await box("选择规则 h1").click();
    await button("批量删除").click();
    check(await rows.count() === 3, "确认前不得删除");
    await button("确认批量删除").click();
    check(await rows.count() === 1, "跨类别删除失败");
    await min44(button("撤销删除"));
    const dismissDelete = page.getByRole("button", { name: /^(关闭提示|保留此次删除，查看上一条)$/ }).first();
    await min44(dismissDelete);
    await page.getByRole("radio", { name: /^动作与目标 / }).click();
    await button("共享动作链（2）").click();
    check(await button("删除动作链").first().isDisabled(), "批量删除后仍可撤销的规则应保护共享链");
    await button("完成动作链管理").click();
    await page.getByRole("radio", { name: /^规则 / }).click();
    await button("撤销更改").click();
    check(await rows.count() === 3, "一次撤销应恢复两类规则");
    await button("更多规则操作").click();
    await button("导入 / 导出").click();
    const identical = await page.getByLabel("导出的 JSON").inputValue();
    await page.getByRole("radio", { name: "替换当前草稿", exact: true }).click();
    await input("导入 JSON 内容").fill(identical);
    await button("导入到草稿").click();
    check(await button("重做更改").count() && !await button("撤销导入").count(), "无变化的替换导入不应清空重做记录");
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
    await page.getByTestId("rule-editor-error-details").getByText(/actionList\/absent/).waitFor();
    const mapping = page.getByRole("button", { name: /^actionList\/absent:/ });
    await mapping.click();
    await page.getByTestId("rule-select-options").getByRole("button", { name: "notes", exact: true }).click();
    await page.getByText(/新增 1 项，更改 0 项，删除 0 项/).waitFor();
    await button("导入到草稿").click();
    await box("选择规则 missing").waitFor();
    check(!(await saved()).hookRules.some(rule => rule.id === "missing"), "映射预览不应改写已保存规则");
    await button("导入 / 导出").click();
    const mapped = JSON.parse(await page.getByLabel("导出的 JSON").inputValue());
    const imported = mapped.hookRules.find(rule => rule.id === "missing");
    check(imported?.actionListId === "notes", "导入项应引用选择的本地共享链");
    await page.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
    await button("撤销导入").click();
    check(!await box("选择规则 missing").count(), "撤销导入应移除映射后的规则");
    await button("导入 / 导出").click();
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
    await page.getByTestId("rule-editor-footer").getByRole("alert").filter({ hasText: /存在重复的规则标识/ }).waitFor();
    await page.getByTestId("rule-editor-error-details").getByText(/存在重复的规则标识「h1」/).waitFor();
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
    const editFailure = page.getByRole("dialog", { name: "编辑规则" });
    await editFailure.getByText("轮次失败后", { exact: true }).waitFor();
    check(await editFailure.getByRole("button", { name: /^触发时机:/ }).count() === 0, "已有失败规则的触发时机应只读");
    await input("规则名称").fill("自动续写");
    await button("规则标识与备注").click();
    await input("规则备注").fill("回归检索词");
    await button("规则标识与备注").click();
    check(!await input("规则备注").count(), "已编辑的备注可以收起");
    await button("规则标识与备注").click();
    check(await input("规则备注").inputValue() === "回归检索词", "再次展开时丢失备注");
    await button("更新草稿").click();
    const named = (await save()).rules[0];
    check(named.displayName === "自动续写" && named.description === "回归检索词" && named.id === "f1", "名称或备注保存失败");
    await button("查看规则 f1").click();
    await input("规则备注").waitFor();
    check(await input("规则备注").inputValue() === "回归检索词", "已有备注应自动展开");
    await button("取消").click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await input("搜索规则").fill("回归检索词");
    await page.getByText("自动续写", { exact: true }).first().waitFor();
    check(!await button("查看规则 h1").count(), "备注检索未生效");
    pass("名称和备注持久化与搜索");

    await page.goto(url.split("?")[0] + "?lang=en");
    const englishStatus = page.getByRole("radiogroup", { name: "Filter by rule state" });
    await englishStatus.getByRole("radio", { name: /^Enabled \d+$/ }).waitFor();
    await englishStatus.getByRole("radio", { name: /^Disabled \d+$/ }).waitFor();
    check(await englishStatus.getByRole("radio", { name: /^Enable \d+$/ }).count() === 0 &&
      await englishStatus.getByRole("radio", { name: /^Disable \d+$/ }).count() === 0,
      "英文状态筛选必须使用形容词 Enabled/Disabled，而不是操作动词 Enable/Disable");
    check(await page.getByTestId("rule-row-f1").getByText("Enabled", { exact: true }).count() === 1,
      "只读规则状态胶囊应使用 Enabled");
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
    await button("删除规则 f1").click();
    await button("撤销删除").waitFor();
    await button("重置演示").evaluate(el => el.click());
    await button("核对差异并覆盖…").waitFor();
    await button("撤销更改").click();
    await button("重做更改").click();
    check(await button("保存规则").isDisabled(), "回退历史不能绕过外部修订保护");
    await button("撤销更改").click();
    await button("核对差异并覆盖…").click();
    const conflictDialog = page.getByRole("dialog", { name: "核对冲突并确认覆盖" });
    await conflictDialog.waitFor();
    await button("取消").click();
    await conflictDialog.waitFor({ state: "hidden" });
    check(await button("撤销更改").isEnabled() && await button("重做更改").isEnabled(), "取消覆盖确认应保留本地草稿与撤销/重做历史");
    await button("重做更改").click();
    await button("撤销删除").waitFor();
    await button("核对差异并覆盖…").click();
    await button("确认覆盖并保存").click();
    await conflictDialog.waitFor({ state: "hidden" });
    await button("编辑规则列表").waitFor();
    check(!await button("撤销更改").count() && !await button("重做更改").count(), "不能回退到旧修订的历史");
    const afterOverwrite = await saved();
    check(afterOverwrite.rules.length === 0 && afterOverwrite.hookRules.length === 3 && !await button("撤销删除").count(), "确认覆盖后应保留当前草稿并清除单条撤销");
    pass("跨修订撤销重做保持冲突保护");
    await page.reload();
    await page.getByRole("radio", { name: /^事件与权限 / }).click();
    await button("新增规则").first().click();
    await input("规则名称").fill("切换时机");
    await button("规则标识与备注").click();
    await input("规则备注").fill("保留我的备注");
    await page.getByRole("button", { name: /^触发时机[:：]/ }).click();
    await page.getByTestId("rule-select-options").getByRole("button", { name: "轮次失败后", exact: true }).click();
    check(await input("规则名称").inputValue() === "切换时机" && await input("规则备注").inputValue() === "保留我的备注",
      "切换到失败时机后不应丢失名称和备注");
    await button("取消").click();
    await button("放弃更改").click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    pass("切换触发时机保留名称与备注");
    await page.evaluate(({ key, values, libraryKey }) => {
      values.targets = [{ id: "dest", kind: "webhook", url: "https://example.invalid/notification" }];
      values.actionLists[0].actions = [{ ...values.actionLists[0].actions[0], shortcutId: "shared-note" }];
      localStorage.setItem(key, JSON.stringify(values));
      localStorage.setItem(libraryKey, JSON.stringify({ templates: [
        { id: "shared-note", name: "动态步骤", action: { type: "note", text: "note" } },
      ] }));
    }, { key, values, libraryKey });
    await page.reload();
    await button("编辑规则列表").click();
    await button("全选当前结果").click();
    await button("批量停用").click();
    await button("调整规则顺序 h1").click();
    await button("移至列表位置 2").click();
    await button("变更详情").click();
    await page.getByText("修改并调整列表顺序 · 事件规则 · h1", { exact: true }).waitFor({ timeout: 5000 });
    check(await page.getByText(/修改并调整列表顺序 · 事件规则/).count() === 2, "更改与移动需同时显示且每条只计一次");
    pass("跨事件调整列表顺序并修改时每条只计一次");
    await page.getByRole("radio", { name: /^动作与目标 / }).click();
    await button("编辑动作 动态步骤").click({ timeout: 5000 });
    await page.getByRole("button", { name: /^动作类型[:：]/ }).first().click();
    await page.getByTestId("rule-select-options").getByRole("button", { name: "发送通知", exact: true }).click({ timeout: 5000 });
    await button("保存动作").click();
    await page.getByRole("dialog", { name: "编辑动作" }).waitFor({ state: "hidden", timeout: 5000 });
    await page.getByRole("radio", { name: /^规则 / }).click();
    await button("更多筛选").click();
    await box("发送通知").click({ timeout: 5000 });
    await box("选择规则 h1").waitFor({ timeout: 3000 });
    check(await rows.count() === 1 && await box("发送通知").isChecked(), "筛选应使用共享链引用的最新动作类型");
    pass("编辑中更新动作模板后筛选立即同步");
    const full = {
      rules: Array.from({ length: 20 }, (_, i) => ({ ...values.rules[0], id: "failure-" + i })),
      hookRules: Array.from({ length: 20 }, (_, i) => ({
        id: "event-" + i, enabled: true, providers: ["codex"], event: "started", actions: [note],
      })),
      actionLists: [], targets: [],
    };
    await page.evaluate(({ key, full }) => localStorage.setItem(key, JSON.stringify(full)), { key, full });
    await page.reload();
    await button("编辑规则列表").click();
    check(await rows.count() === 40, "满额列表加载不完整");
    for (const [query, count] of [["event-1", 11], ["failure-19", 1], ["event-19", 1], ["", 40]]) {
      await input("搜索规则").fill(query);
      await page.waitForFunction(n => document.querySelectorAll('[role="checkbox"][aria-label^="选择规则 "]').length === n, count, { timeout: 5000 });
      if (count === 1) await box("选择规则 " + query).waitFor({ timeout: 3000 });
    }
    pass("满额 40 条规则连续搜索与清空后恢复");

    const narrowRules = full.rules.map((rule, index) => ({
      ...rule,
      id: "db" + (index + 1),
      workspaceIds: ["w"],
    }));
    await page.evaluate(({ key, rules }) => {
      localStorage.setItem(key, JSON.stringify({ rules }));
    }, { key, rules: narrowRules });
    await page.setViewportSize({ width: 320, height: 820 });
    await page.goto(url.split("?")[0] + "?lang=en");
    await button("Edit rule list").click();
    for (const id of ["db1", "db2", "db10", "db11"]) {
      const row = page.getByTestId("rule-row-" + id);
      const title = row.getByText(id, { exact: true });
      const fits = await title.evaluate(element => element.clientWidth > 0 && element.scrollWidth <= element.clientWidth);
      check(fits, "320px 英文编辑列表截断了短规则标识 " + id);
      await min44(box("Enable rule " + id));
    }
    await button("More filters").click();
    await min44(box("w"));
    pass("320px 英文编辑列表中一位和两位序号不挤占短标识，启用框和单字符筛选项均可触控");
    return results;
  } finally {
    await page.evaluate(({ key, original }) => original === null ? localStorage.removeItem(key) : localStorage.setItem(key, original), { key, original });
    await page.evaluate(({ libraryKey, library }) => library === null ? localStorage.removeItem(libraryKey) : localStorage.setItem(libraryKey, library), { libraryKey, library });
    if (viewport) await page.setViewportSize(viewport);
    await page.goto(url);
  }
}
