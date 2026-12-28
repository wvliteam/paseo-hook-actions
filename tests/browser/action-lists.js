async page => {
  const keys = ["paseo-recovery-h5-preview-v1", "paseo-action-templates-h5-preview-v1"];
  const original = await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), keys);
  const viewport = page.viewportSize();
  const results = [];
  const button = (root, name) => root.getByRole("button", { name, exact: typeof name === "string" });
  const input = (root, name) => root.getByRole("textbox", { name, exact: true });
  const dialog = name => page.getByRole("dialog", { name, exact: true });
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const saved = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), keys[0]);
  const seed = async settings => {
    await page.evaluate(({ keys, settings }) => { localStorage.setItem(keys[0], JSON.stringify(settings)); localStorage.setItem(keys[1], JSON.stringify({ templates: [] })); }, { keys, settings });
    await page.reload();
  };
  const openTab = name => page.getByRole("radio", { name, exact: typeof name === "string" }).click();
  const save = async () => { await button(page, "保存规则").click(); await page.getByTestId("draft-savebar").waitFor({ state: "hidden" }); };
  const pick = async (root, label, choice) => {
    await button(root, new RegExp("^" + label + "[:：]")).click();
    await button(root.getByTestId("rule-select-options"), choice).click();
  };
  const failure = { id: "browser-failure", enabled: true, providers: ["*"], conditions: [[{ field: "error.message", op: "contains", value: "error" }]], trigger: { errorCodes: [], messageContains: [] }, actions: [{ type: "note", text: "independent", stepId: "failure-step" }] };
  const hook = { id: "browser-hook", enabled: false, event: "started", providers: ["*"], actions: [{ type: "note", text: "independent", stepId: "hook-step" }] };
  try {
    await page.setViewportSize({ width: 1080, height: 900 });
    await seed({ rules: [failure], hookRules: [hook], actionLists: [] });
    await openTab(/^动作与目标 /);
    await button(page, "共享动作链（0）").click();
    const manager = dialog("共享动作链");
    await button(manager, "新建动作链").click();
    await input(manager, "动作链标识").fill("browser-shared");
    await input(manager, "动作链名称").fill("共享链浏览器");
    await button(manager, "编辑参数").click();
    await input(manager, "备注文本").fill("first shared");
    await button(manager, "＋ 添加动作").click();
    await button(manager.getByTestId("rule-select-options"), "内置 · 添加时间线备注").click();
    await button(manager, "应用动作链").click();
    await manager.getByText("修订 1", { exact: true }).waitFor();
    await button(manager, "完成动作链管理").click();
    await save();
    await page.getByText("修订 1", { exact: true }).waitFor();
    let stored = await saved();
    check(stored.actionLists[0].revision === 1 && stored.actionLists[0].actions.length === 2, "创建有序动作链未持久化");
    results.push({ name: "在真实表单创建两步共享动作链并通过规则保存边界持久化", status: "passed" });

    await openTab(/^规则 /);
    await button(page, "编辑规则列表").click();
    await button(page, "编辑规则 browser-failure").click();
    const editFailure = dialog("编辑规则");
    await button(editFailure, /^执行步骤来源[:：]/).click();
    const options = editFailure.getByTestId("rule-select-options");
    await options.getByText("browser-shared · 修订 1", { exact: true }).waitFor();
    await button(options, "共享链浏览器").click();
    await button(editFailure, "更新草稿").click();
    await button(page, "编辑规则 browser-hook").click();
    const events = dialog("编辑事件规则");
    await pick(events, "执行步骤来源", "共享链浏览器");
    await button(events, "更新草稿").click();
    await save();
    stored = await saved();
    for (const rule of [stored.rules[0], stored.hookRules[0]]) check(rule.actionListId === "browser-shared" && rule.actions.length === 0, "规则未以共享引用保存");
    results.push({ name: "失败规则与停用事件规则均可绑定同一链，保存不复制内联步骤", status: "passed" });

    await openTab(/^动作与目标 /);
    await button(page, "共享动作链（1）").click();
    check(await button(manager, "删除动作链").isDisabled(), "仍被引用的链可删除");
    await button(manager, "编辑动作链").click();
    check(!(await input(manager, "动作链标识").isEditable()), "已创建链的ID可重命名破坏引用");
    await input(manager, "动作链名称").fill("共享链已更新");
    await button(manager, "编辑参数").first().click();
    await input(manager, "备注文本").fill("updated shared");
    await button(manager, "应用动作链").click();
    await button(manager, "完成动作链管理").click();
    await save();
    stored = await saved();
    check(stored.actionLists[0].revision === 2 && stored.actionLists[0].actions[0].text === "updated shared", "共享步骤编辑未增加revision或保存文本");
    results.push({ name: "引用中的动作链可编辑，链ID固定，步骤变化递增revision，删除受阻", status: "passed" });

    await openTab(/^规则 /);
    await button(page, "编辑规则列表").click();
    await button(page, "编辑规则 browser-failure").click();
    await pick(editFailure, "执行步骤来源", "当前规则独立配置");
    await button(editFailure, "更新草稿").click();
    await button(page, "编辑规则 browser-hook").click();
    await pick(events, "执行步骤来源", "当前规则独立配置");
    await button(events, "更新草稿").click();
    await openTab(/^动作与目标 /);
    await button(page, "共享动作链（1）").click();
    check(await button(manager, "删除动作链").isEnabled(), "解除两类引用后无法删除链");
    await button(manager, "删除动作链").click();
    await button(manager, "完成动作链管理").click();
    await save();
    stored = await saved();
    check(stored.actionLists.length === 0, "未引用动作链删除未持久化");
    for (const rule of [stored.rules[0], stored.hookRules[0]]) check(!rule.actionListId && rule.actions[0].text === "updated shared" && rule.actions.length === 2, "解绑丢失共享链当前有序步骤");
    results.push({ name: "解绑复制最新有序步骤，解除全部引用后可删除链", status: "passed" });

    const shared = { id: "protected-chain", name: "未来规则依赖", revision: 3, actions: [{ type: "note", text: "protected" }] };
    const future = { id: "future-rule", definitionVersion: 9, actionListId: shared.id, futureData: { keep: true } };
    await seed({ rules: [future], hookRules: [], actionLists: [shared] });
    await openTab(/^动作与目标 /);
    await button(page, "共享动作链（1）").click();
    check(await button(manager, "编辑动作链").isDisabled(), "高版本规则引用的链仍可编辑");
    check(await button(manager, "删除动作链").isDisabled(), "高版本规则引用的链仍可删除");
    await button(manager, "新建动作链").click();
    await input(manager, "动作链名称").fill("窄屏独立链");
    await page.setViewportSize({ width: 375, height: 820 });

    await button(manager, "应用动作链").click();
    await button(manager, "完成动作链管理").click();
    await save();
    stored = await saved();
    check(JSON.stringify(stored.rules[0]) === JSON.stringify(future), "无关动作链创建改写高版本规则原文");
    check(stored.actionLists.find(list => list.id === shared.id).revision === 3, "被保护链revision被改动");
    results.push({ name: "未来规则引用链只读保留，窄屏创建无关链后未来条目原文不变", status: "passed" });
    return results;
  } finally {
    await page.evaluate(({ keys, original }) => keys.forEach((key, i) => original[i] === null ? localStorage.removeItem(key) : localStorage.setItem(key, original[i])), { keys, original });
    if (viewport) await page.setViewportSize(viewport);
    await page.reload();
  }
}
