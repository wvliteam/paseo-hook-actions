// Run against the settings preview with playwright-cli run-code --filename=tests/browser/action-templates.js
async page => {
  const button = (root, name) => root.getByRole("button", { name, exact: typeof name === "string" });
  const textbox = (root, name) => root.getByRole("textbox", { name, exact: true });
  const dialog = name => page.getByRole("dialog", { name, exact: true });
  const choose = async (root, label, option) => {
    await button(root, new RegExp("^" + label + ":")).first().click();
    await button(root.getByTestId("rule-select-options"), option).click();
  };
  const name = "失败后复盘";
  const source = "解释 {{error.message}}";
  const previewState = () => page.evaluate(() => JSON.parse(localStorage.getItem("paseo-recovery-h5-preview-v1")));
  const viewport = page.viewportSize();
  await button(page, "重置演示").click();
  try {
    await page.setViewportSize({ width: 1080, height: 900 });
    await button(page, "新建动作模板").click();
    const create = dialog("新建动作模板");
    await button(create, "内置动作类型: prompt · 发送提示").click();
    const options = create.getByTestId("rule-select-options");
    await options.waitFor();
    if (await options.getByRole("button").count() !== 10) throw new Error("内置动作类型数量不对");
    await button(options, "prompt · 发送提示").click();
    await textbox(create, "模板名称").fill(name);
    await textbox(create, "Prompt 文本").fill(source);
    await button(create, "替换事件字段").click();
    await button(create, "保存模板").click();
    await page.reload();
    await button(page, "编辑模板 " + name).waitFor();

    // Save a partially configured notification while a rule-list draft is open.
    await button(page, "编辑规则列表").click();
    await button(page, "新建动作模板").click();
    await textbox(create, "模板名称").fill("待选目标的通知");
    await choose(create, "内置动作类型", "notify · 发送 webhook 通知");
    await textbox(create, "通知正文").fill("请复查会话");
    await button(create, "保存模板").click();
    await button(page, "编辑模板 待选目标的通知").waitFor();
    await button(page, "新增规则").click();
    const rule = dialog("新增规则");
    await textbox(rule, "规则 ID").fill("preset-test");
    await textbox(rule, "目标值").fill("limit");
    await choose(rule, "套用动作模板", name);
    if (await textbox(rule, "Prompt 文本").inputValue() !== source) throw new Error("失败恢复步骤未复制模板");
    await textbox(rule, "Prompt 文本").fill("这条规则自己的处理方式");
    await choose(rule, "Hook 时机", "agent.turn.after · completed");
    await button(rule, /^套用动作模板:/).click();
    const completedOptions = rule.getByTestId("rule-select-options");
    await button(completedOptions, "待选目标的通知").waitFor();
    if (await button(completedOptions, name).count()) throw new Error("成功 Hook 不应提供使用错误字段的模板");
    await button(completedOptions, "待选目标的通知").click();
    await choose(rule, "Hook 时机", "agent.turn.before");
    await choose(rule, "套用动作模板", "待选目标的通知");
    if (await textbox(rule, "通知正文").inputValue() !== "请复查会话") throw new Error("事件动作没有套用正文");
    await button(rule, "添加规则").click();
    await rule.getByRole("alert").waitFor();
    await button(rule, "管理通知目标和 MCP 服务").click();
    await button(rule, "登记目标").click();
    await textbox(rule, "目标标识").fill("team");
    await textbox(rule, "HTTP 地址").fill("https://example.com/test");
    await choose(rule, "通知目标", "team");
    await button(rule, "添加规则").click();
    await rule.waitFor({ state: "hidden" });
    await button(page, "新增规则").click();
    await textbox(rule, "规则 ID").fill("recovery-with-template");
    await textbox(rule, "目标值").fill("limit");
    await choose(rule, "套用动作模板", name);
    await textbox(rule, "Prompt 文本").fill("独立副本");
    await button(rule, "添加规则").click();
    await button(page, "保存更改").click();
    await button(page, "编辑规则列表").waitFor();
    const saved = await previewState();
    const recovery = saved.rules.find(r => r.id === "recovery-with-template");
    if (!recovery.actions[0].stepId || recovery.actions[0].prompt !== "独立副本") throw new Error("恢复规则没有独立保存步骤");
    if (!saved.hookRules.some(r => r.actions[0]?.text === "请复查会话" && r.actions[0]?.target === "team")) throw new Error("事件规则没有保存补全参数");

    await page.setViewportSize({ width: 375, height: 820 });
    await button(page, "编辑模板 " + name).click();
    const edit = dialog("编辑动作模板");
    if (await textbox(edit, "Prompt 文本").inputValue() !== source) throw new Error("规则内修改影响了模板");
    await textbox(edit, "模板名称").fill("待选目标的通知");
    await button(edit, "保存模板").click();
    await edit.getByRole("alert").filter({ hasText: "模板名称已存在" }).waitFor();
    await textbox(edit, "模板名称").fill("复盘模板 v2");
    await textbox(edit, "Prompt 文本").fill("新参数");
    await button(edit, "保存模板").click();
    await button(page, "编辑模板 复盘模板 v2").click();
    await textbox(edit, "Prompt 文本").fill("取消修改");
    await button(edit, "取消").click();
    await button(page, "编辑模板 复盘模板 v2").click();
    if (await textbox(edit, "Prompt 文本").inputValue() !== "新参数") throw new Error("取消没有还原模板");
    await button(edit, "取消").click();
    await button(page, "删除模板 复盘模板 v2").click();
    await button(dialog("删除动作模板"), "确认删除").click();
    await dialog("删除动作模板").waitFor({ state: "hidden" });
    await page.reload();
    if (await button(page, "编辑模板 复盘模板 v2").count()) throw new Error("删除模板未持久化");
    if (JSON.stringify(await previewState()) !== JSON.stringify(saved)) throw new Error("编辑或删除模板改变已保存规则");
    return [
      { name: "十种内置类型、模板创建与重载", status: "passed" },
      { name: "恢复规则、事件规则按 Hook 套用并独立补全参数", status: "passed" },
      { name: "窄屏编辑、取消、重名校验、删除与已保存规则隔离", status: "passed" },
    ];
  } finally {
    if (viewport) await page.setViewportSize(viewport);
    await page.reload();
    await button(page, "重置演示").click();
  }
}
