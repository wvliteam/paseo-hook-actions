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
    const before = await menu.boundingBox();
    await button(menu, "轮次成功后").hover();
    await menu.getByTestId("rule-select-hint").getByText(/agent.turn.after/).waitFor();
    // Keyboard focus must take over help even while the pointer rests on another row.
    await button(menu, "新会话启动前").focus();
    await menu.getByTestId("rule-select-hint").getByText(/agent.open.before/).waitFor();
    const after = await menu.boundingBox();
    assert(Math.abs(before.height - after.height) <= 1, "不同说明长度改变了菜单高度");
    await page.screenshot({ path: "/tmp/opencode/localization-wide.png" });
    await button(menu, "新会话启动前").press("Enter");
    await button(create, "触发时机: 新会话启动前").waitFor();
    passed("Hook 中文主行、悬停与键盘说明、稳定菜单高度");
    await button(create, "取消").click();

    await button(page, "新建动作").click();
    const action = page.getByRole("dialog", { name: "新建动作" });
    await button(action, /^动作类型:/).click();
    const types = action.getByTestId("rule-select-options");
    await types.waitFor();
    assert(await types.getByRole("button").count() === 11, "动作类型数量改变");
    await button(types, "添加会话信息工具").hover();
    await types.getByTestId("rule-select-hint").getByText(/固定的会话信息工具/).waitFor();
    await button(types, "发送通知").click();
    await button(action, /^通知目标:/).click();
    await button(action.getByTestId("rule-select-options"), "Team-Webhook_EN").hover();
    await action.getByTestId("rule-select-hint").getByText(/已登记的 Webhook 通知目标/).waitFor();
    await button(action.getByTestId("rule-select-options"), "Team-Webhook_EN").click();
    await button(action, "取消").click();
    passed("扩展动作说明与目标说明齐全，目标原名保持不变");

    if (await button(page, "编辑规则列表").count()) await button(page, "编辑规则列表").click();
    await button(page, "其他事件规则（1）").click();
    await button(page, /^localized-request · /).click();
    const editor = page.getByRole("dialog", { name: "其他事件规则" });
    await button(editor, "条件值: 工具权限").waitFor();
    await button(editor, /^条件值:/).first().click();
    const values = editor.getByTestId("rule-select-options");
    await button(values, "计划确认").hover();
    await values.getByTestId("rule-select-hint").getByText(/原始值：plan/).waitFor();
    await button(values, "其他请求").focus();
    await values.getByTestId("rule-select-hint").getByText(/原始值：other/).waitFor();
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
    await button(editor, "应用到草稿").click();
    await button(page, "保存规则").click();
    await button(page, "编辑规则列表").waitFor();
    const saved = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
    const rule = saved.hookRules[0];
    assert(JSON.stringify(rule.tests[0][0].value) === '["question","tool"]' && rule.tests[0][1].value === false, "中文标签改变了枚举数组或布尔类型");
    assert(rule.actions[0].shortcutId === "copy-note", "用户动作引用改变");
    passed("条件单选与多选使用同一中文文案，悬停、焦点和点击说明可读");
    passed("保存仍为原始枚举数组和 boolean false，用户动作名称及引用保持不变");

    await button(page, "预览匹配").click();
    await pick(page, "预览时机", "请求待处理时");
    await pick(page, "请求种类", "提问");
    await page.getByText("localized-request · 条件未命中", { exact: true }).waitFor();
    await pick(page, "请求提供选项.*", "无选项");
    await page.getByText("localized-request · 首条命中", { exact: true }).waitFor();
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
    await button(phone, "其他事件规则（1）").tap();
    await button(phone, /^localized-request · /).tap();
    const mobile = phone.getByRole("dialog", { name: "其他事件规则" });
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
    await button(mobile, "应用到草稿").tap();
    await button(phone, "保存规则").tap();
    await button(phone, "编辑规则列表").waitFor();
    const custom = await phone.evaluate(k => JSON.parse(localStorage.getItem(k)).hookRules[0].tests[0][2], key);
    assert(custom.field === "metadata.custom.boolean.flag" && custom.value === false, "自定义布尔类型路径或 false 被中文化");
    passed("触屏可点击读取完整说明；中文数据类型保存为原始字段路径和布尔值");
    await touch.close(); touch = undefined;

    await page.reload();
    await page.setViewportSize({ width: 375, height: 340 });
    await button(page, "新增规则").click();
    await button(create, /^触发时机:/).click();
    await menu.waitFor();
    await page.screenshot({ path: "/tmp/opencode/localization-short.png" });
    const small = await menu.boundingBox();
    const hint = menu.getByTestId("rule-select-hint");
    const hintBox = await hint.boundingBox();
    assert(small.height < 132 && hintBox.height >= 20, "短视口未覆盖低于 132px 的说明区");
    const option = await button(menu, "轮次失败后").boundingBox();
    assert(option.height >= 44 && option.y + option.height <= hintBox.y + 1, "说明区挤掉了首个选项");
    await button(menu, "轮次成功后").hover();
    await hint.getByText(/^轮次成功后：/).waitFor();
    const successHint = await hint.innerText();
    const helpSize = await hint.evaluate(el => ({ viewport: el.clientHeight, content: el.scrollHeight }));
    assert(helpSize.content > helpSize.viewport, "短视口未产生需要滚动的长说明");
    await hint.hover();
    assert(await hint.innerText() === successHint, "移入说明区后切回已选项");
    await page.mouse.wheel(0, 120);
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="rule-select-hint"]');
      return el && el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
    });
    assert(await hint.innerText() === successHint, "滚轮阅读时说明项发生变化");
    await page.screenshot({ path: "/tmp/opencode/review-fix-hint-scrolled.png" });
    passed("短视口移入说明区并滚轮到底仍保留未选中项的完整说明");

    await button(menu, "轮次失败后").hover();
    await hint.getByText(/^轮次失败后：/).waitFor();
    assert(await hint.evaluate(el => el.scrollTop) === 0, "切换说明后未从顶部开始");
    await button(menu, "轮次成功后").focus();
    await hint.getByText(/^轮次成功后：/).waitFor();
    await hint.hover();
    assert(await hint.innerText() === successHint, "焦点说明移入阅读区后未保持");
    const stable = await menu.boundingBox();
    assert(Math.abs(small.height - stable.height) <= 1, "切换或滚动说明改变了菜单高度");
    await button(create, "触发时机: 轮次失败后").waitFor();
    passed("切换说明回到顶部，焦点可接管说明且菜单和已选值保持稳定");
    await button(menu, "轮次失败后").click();
    await menu.waitFor({ state: "hidden" });
    passed("低于 132px 的菜单仍有说明和可点击选项");
    return results;
  } finally {
    if (touch) await touch.close();
    await page.evaluate(({ keys, original }) => keys.forEach((key, index) => original[index] === null ? localStorage.removeItem(key) : localStorage.setItem(key, original[index])), { keys: [key, libraryKey], original });
    if (viewport) await page.setViewportSize(viewport);
    await page.goto(preview);
  }
}
