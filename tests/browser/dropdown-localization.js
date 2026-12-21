// Run with playwright-cli against the H5 preview. All mutations stay in browser storage.
async page => {
  page.setDefaultTimeout(6000);
  const results = [];
  const key = "paseo-recovery-h5-preview-v1";
  const libraryKey = "paseo-action-templates-h5-preview-v1";
  const original = await page.evaluate(keys => keys.map(k => localStorage.getItem(k)), [key, libraryKey]);
  const viewport = page.viewportSize();
  const preview = page.url();
  const button = (root, name) => root.getByRole("button", { name, exact: typeof name === "string" });
  const pick = async (root, label, option, index = 0) => {
    await button(root, new RegExp("^" + label + ":")).nth(index).click();
    await button(root.getByTestId("rule-select-options"), option).click();
  };
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const passed = name => results.push({ name, status: "passed" });
  let touch;
  try {
    await page.goto(preview);
    await button(page, "重置演示").click();
    await page.evaluate(([key, libraryKey]) => {
      const config = JSON.parse(localStorage.getItem(key));
      config.hookRules = [{ id: "localized-request", event: "permission", enabled: true, providers: ["*"],
        tests: [[{ field: "request.kind", op: "equal", value: "tool" }, { field: "request.hasOptions", op: "equal", value: false }]],
        actions: [{ type: "note", text: "原文" }] }];
      config.targets = [{ kind: "webhook", id: "Team-Webhook_EN", url: "https://example.com/hook" }];
      localStorage.setItem(key, JSON.stringify(config));
      localStorage.setItem(libraryKey, JSON.stringify({ templates: [{ id: "copy-note", name: "Team · Note 原名", action: { type: "note", text: "done" } }] }));
    }, [key, libraryKey]);
    await page.reload();
    await page.setViewportSize({ width: 1100, height: 850 });
    await button(page, "新增规则").click();
    const create = page.getByRole("dialog", { name: "新增规则" });
    await button(create, /^触发时机:/).click();
    const menu = create.getByTestId("rule-select-options");
    await menu.waitFor();
    assert(await menu.getByRole("button").count() === 17, "触发时机数量改变");
    const rows = await menu.getByRole("button").allTextContents();
    assert(rows.every(text => !/agent\.|slowTurn|contextHigh/.test(text)), "技术路径仍占据菜单主行");
    assert(await create.getByTestId("rule-select-hint").count() === 0, "菜单尚未悬停就出现说明");
    const before = await menu.boundingBox();
    await button(menu, "轮次成功后").hover({ position: { x: 36, y: 18 } });
    await create.getByTestId("rule-select-hint").getByText(/agent.turn.after/).waitFor();
    const firstHint = await create.getByTestId("rule-select-hint").boundingBox();
    await button(menu, "轮次成功后").hover({ position: { x: 86, y: 18 } });
    await page.waitForFunction(x => {
      const hint = document.querySelector('[data-testid="rule-select-hint"]');
      return hint && Math.abs(hint.getBoundingClientRect().x - x) < 2;
    }, firstHint.x);
    assert(await menu.getByTestId("rule-select-hint").count() === 0, "说明仍在菜单内部占用空间");
    // Keyboard focus must take over help even while the pointer rests on another row.
    await button(menu, "新会话启动前").focus();
    await create.getByTestId("rule-select-hint").getByText(/agent.open.before/).waitFor();
    const after = await menu.boundingBox();
    assert(Math.abs(before.height - after.height) <= 1, "不同说明长度改变了菜单高度");
    await page.screenshot({ path: "/tmp/opencode/localization-wide.png" });
    await button(menu, "新会话启动前").press("Enter");
    await button(create, "触发时机: 新会话启动前").waitFor();
    await create.getByTestId("rule-select-hint").waitFor({ state: "hidden" });
    passed("Hook 中文主行、跟随鼠标的独立悬浮说明、键盘说明和稳定菜单高度");
    const info = button(create, "触发时机说明");
    const infoBefore = await info.boundingBox();
    await info.hover();
    const help = create.getByTestId("rule-select-help");
    await help.getByText(/agent.open.before/).waitFor();
    const infoAfter = await info.boundingBox();
    const helpBox = await help.boundingBox();
    assert(Math.abs(infoBefore.y - infoAfter.y) < 1 && Math.abs(helpBox.y - (infoAfter.y + infoAfter.height)) < 20, "图标说明未贴近图标或移动了表单");
    await page.keyboard.press("Escape");
    await help.waitFor({ state: "hidden" });
    await info.focus();
    await help.waitFor();
    await button(create, "触发时机: 新会话启动前").focus();
    await help.waitFor({ state: "hidden" });
    passed("信息图标悬停与聚焦显示旁侧说明，Escape 和移焦关闭");
    await button(create, "取消").click();
    await create.waitFor({ state: "hidden" });

    await page.getByRole("radio", { name: /^动作与目标 / }).click();
    await button(page, "新建动作").click();
    const action = page.getByRole("dialog", { name: "新建动作" });
    await button(action, /^动作类型:/).click();
    const types = action.getByTestId("rule-select-options");
    await types.waitFor();
    assert(await types.getByRole("button").count() === 11, "动作类型数量改变");
    await button(types, "添加会话信息工具").hover();
    await action.getByTestId("rule-select-hint").getByText(/插件内置工具/).waitFor();
    await button(types, "发送通知").click();
    await button(action, /^通知目标:/).click();
    await button(action.getByTestId("rule-select-options"), "Team-Webhook_EN").hover();
    await action.getByTestId("rule-select-hint").getByText(/已登记的 Webhook 通知目标/).waitFor();
    await button(action.getByTestId("rule-select-options"), "Team-Webhook_EN").click();
    await button(action, "取消").click();
    await button(action, "放弃更改").click();
    await action.waitFor({ state: "hidden" });
    passed("扩展动作说明与目标说明齐全，目标原名保持不变");

    await page.getByRole("radio", { name: /^规则 / }).click();
    if (await button(page, "编辑规则列表").count()) await button(page, "编辑规则列表").click();
    await button(page, "编辑规则 localized-request").click();
    const editor = page.getByRole("dialog", { name: "编辑事件规则" });
    await button(editor, "条件值: 工具权限").waitFor();
    await button(editor, /^条件值:/).first().click();
    const values = editor.getByTestId("rule-select-options");
    await button(values, "计划确认").hover();
    await editor.getByTestId("rule-select-hint").getByText(/原始值：plan/).waitFor();
    await button(values, "其他请求").focus();
    await editor.getByTestId("rule-select-hint").getByText(/原始值：other/).waitFor();
    await button(values, "提问").click();
    await pick(editor, "比较方式", "是其中之一");
    await editor.getByRole("checkbox", { name: "工具权限", exact: true }).click();
    await editor.getByRole("checkbox", { name: "模式切换", exact: true }).hover();
    await editor.getByTestId("rule-enum-hint").getByText(/原始值：mode/).waitFor();
    await editor.getByRole("checkbox", { name: "计划确认", exact: true }).focus();
    await editor.getByTestId("rule-enum-hint").getByText(/原始值：plan/).waitFor();
    await button(editor, "条件值: 无选项").waitFor();
    await button(editor, "条件值说明").click();
    await editor.getByTestId("rule-select-help").getByText(/request.hasOptions.*false/).waitFor();
    await pick(editor, "执行动作", "Team · Note 原名");
    await button(editor, "执行动作说明").click();
    await editor.getByTestId("rule-select-help").getByText(/已保存动作.*添加时间线备注/).waitFor();
    await button(editor, "更新草稿").click();
    await button(page, "保存规则").click();
    await button(page, "编辑规则列表").waitFor();
    const saved = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
    const rule = saved.hookRules[0];
    assert(JSON.stringify(rule.tests[0][0].value) === '["question","tool"]' && rule.tests[0][1].value === false, "中文标签改变了枚举数组或布尔类型");
    assert(rule.actions[0].shortcutId === "copy-note", "用户动作引用改变");
    passed("条件单选与多选使用同一中文文案，悬停、焦点和点击说明可读");
    passed("保存仍为原始枚举数组和 boolean false，用户动作名称及引用保持不变");

    await button(page, "预览匹配").click();
    const previewDialog = page.getByRole("dialog", { name: "预览规则匹配" });
    await pick(page, "预览时机", "请求待处理时");
    await pick(page, "请求种类", "提问");
    await previewDialog.getByText("localized-request", { exact: true }).waitFor();
    await previewDialog.getByText("条件未命中", { exact: true }).waitFor();
    await button(previewDialog, /^展开更多事件字段/).click();
    await pick(page, "请求提供选项.*", "无选项");
    await previewDialog.getByText("首条命中", { exact: true }).waitFor();
    passed("预览与条件标签一致，未提供和无选项（false）的匹配结果保持区别");

    // A real touch-enabled browser context exercises help without a hover fallback.
    touch = await page.context().browser().newContext({ viewport: { width: 375, height: 820 }, hasTouch: true, isMobile: true });
    const phone = await touch.newPage();
    await phone.addInitScript(({ key, libraryKey, saved }) => {
      localStorage.setItem(key, JSON.stringify(saved));
      localStorage.setItem(libraryKey, JSON.stringify({ templates: [{ id: "copy-note", name: "Team · Note 原名", action: { type: "note", text: "done" } }] }));
    }, { key, libraryKey, saved });
    await phone.goto(preview);
    await button(phone, "编辑规则列表").tap();
    await button(phone, "编辑规则 localized-request").tap();
    const mobile = phone.getByRole("dialog", { name: "编辑事件规则" });
    await button(mobile, "条件值说明").tap();
    await mobile.getByTestId("rule-select-help").getByText(/request.hasOptions.*false/).waitFor();
    await mobile.getByTestId("rule-select-help").getByText(/request.hasOptions.*false/).scrollIntoViewIfNeeded();
    await phone.screenshot({ path: "/tmp/opencode/localization-mobile.png" });
    await button(mobile, "添加条件").tap();
    await button(mobile, /^字段:/).last().tap();
    await button(mobile.getByTestId("rule-select-options"), "自定义元数据字段…").tap();
    await button(mobile, /^自定义字段类型:/).tap();
    const typeMenu = mobile.getByTestId("rule-select-options");
    for (const label of ["文本", "数值", "是/否", "JSON 值"]) await button(typeMenu, label).waitFor();
    await button(typeMenu, "是/否").tap();
    await mobile.getByRole("textbox", { name: "自定义元数据键", exact: true }).fill("flag");
    await button(mobile, "使用此字段").tap();
    await button(mobile, /^条件值:/).last().tap();
    await button(mobile.getByTestId("rule-select-options"), "否").tap();
    await button(mobile, "更新草稿").tap();
    await button(phone, "保存规则").tap();
    await button(phone, "编辑规则列表").waitFor();
    const custom = await phone.evaluate(k => JSON.parse(localStorage.getItem(k)).hookRules[0].tests[0][2], key);
    assert(custom.field === "metadata.custom.boolean.flag" && custom.value === false, "自定义布尔类型路径或 false 被中文化");
    passed("触屏可点击读取完整说明；中文数据类型保存为原始字段路径和布尔值");
    await touch.close(); touch = undefined;

    await page.reload();
    await page.setViewportSize({ width: 375, height: 340 });
    await button(page, "切换配色").click();
    await button(page, "新增规则").click();
    await button(create, /^触发时机:/).click();
    await menu.waitFor();
    await page.screenshot({ path: "/tmp/opencode/localization-short.png" });
    const small = await menu.boundingBox();
    const hint = create.getByTestId("rule-select-hint");
    assert(await hint.count() === 0, "短视口仍显示固定说明区");
    const option = await button(menu, "轮次失败后").boundingBox();
    assert(option.height >= 44 && option.y + option.height <= small.y + small.height + 1, "短视口首个选项被挤掉");
    await button(menu, "轮次成功后").hover();
    await hint.getByText(/^轮次成功后：/).waitFor();
    const successHint = await hint.innerText();
    const hintBox = await hint.boundingBox();
    assert(hintBox.x >= 0 && hintBox.y >= 0 && hintBox.x + hintBox.width <= 375 && hintBox.y + hintBox.height <= 340, "悬浮说明超出短视口");
    const shortSuccess = button(menu, "轮次成功后");
    const successBox = await shortSuccess.boundingBox();
    // The pointer stays on the hovered row: no Escape or detour before clicking.
    await page.mouse.click(successBox.x + successBox.width / 2, successBox.y + successBox.height / 2);
    await menu.waitFor({ state: "hidden" });
    await button(create, "触发时机: 轮次成功后").waitFor();
    passed("短视口悬停后原地点击直接选中，未移开鼠标或先按 Escape");
    await button(create, /^触发时机:/).click();
    await shortSuccess.focus();
    await hint.getByText(/^轮次成功后：/).waitFor();
    const helpScroll = hint.locator(':scope > div').first();
    const helpSize = await helpScroll.evaluate(el => ({ viewport: el.clientHeight, content: el.scrollHeight }));
    await hint.hover();
    assert(await hint.innerText() === successHint, "移入说明区后切回已选项");
    if (helpSize.content > helpSize.viewport) {
      await page.mouse.wheel(0, 120);
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="rule-select-hint"] > div');
        return el && el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
      });
    }
    assert(await hint.innerText() === successHint, "滚轮阅读时说明项发生变化");
    await page.screenshot({ path: "/tmp/opencode/review-fix-hint-scrolled.png" });
    passed("深色短视口悬浮说明自动避让边界，移入后保持完整内容");

    await button(menu, "轮次失败后").focus();
    await hint.getByText(/^轮次失败后：/).waitFor();
    assert(await hint.locator(':scope > div').evaluate(el => el.scrollTop) === 0, "切换说明后未从顶部开始");
    await button(menu, "轮次成功后").focus();
    await hint.getByText(/^轮次成功后：/).waitFor();
    await hint.hover();
    assert(await hint.innerText() === successHint, "焦点说明移入阅读区后未保持");
    const stable = await menu.boundingBox();
    assert(Math.abs(small.height - stable.height) <= 1, "切换或滚动说明改变了菜单高度");
    await button(create, "触发时机: 轮次成功后").waitFor();
    passed("切换说明回到顶部，焦点可接管说明且菜单和已选值保持稳定");
    await shortSuccess.press("Enter");
    await menu.waitFor({ state: "hidden" });
    await hint.waitFor({ state: "hidden" });
    passed("短菜单键盘选择后同步关闭悬浮说明");
    return results;
  } catch (error) {
    throw new Error("已完成检查：" + results.map(result => result.name).join("；") + "\n" + String(error));
  } finally {
    if (touch) await touch.close();
    await page.evaluate(({ keys, original }) => keys.forEach((key, index) => original[index] === null ? localStorage.removeItem(key) : localStorage.setItem(key, original[index])), { keys: [key, libraryKey], original });
    if (viewport) await page.setViewportSize(viewport);
    await page.goto(preview);
  }
}
