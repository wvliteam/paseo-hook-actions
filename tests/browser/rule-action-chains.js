// Run against the settings preview with playwright-cli run-code --filename=tests/browser/rule-action-chains.js
async page => {
  const button = (root, name) => root.getByRole("button", { name, exact: typeof name === "string" });
  const box = (root, name) => root.getByRole("textbox", { name, exact: true });
  const choose = async (root, label, value, index = 0) => {
    await button(root, new RegExp("^" + label + ":")).nth(index).click();
    await button(root.getByTestId("rule-select-options"), value).click();
  };
  const dialog = page.getByRole("dialog", { name: "新增规则" });
  const add = () => button(page, "新增规则").click();
  const viewport = page.viewportSize();
  try {
    await button(page, "重置演示").click();
    await page.setViewportSize({ width: 1024, height: 850 });
    await add();
    await box(dialog, "规则 ID").fill("startup-combo");
    await choose(dialog, "Hook 时机", "agent.open.before · create");
    await button(dialog, "工作区范围").click();
    await dialog.getByRole("checkbox", { name: "预览工作区" }).click();
    await button(dialog, "工作区范围").click();
    await box(dialog, "启动说明").fill("遵循项目约定");
    await button(dialog, "＋ 添加动作").click();
    await choose(dialog, "操作类型", "设置启动环境变量", 1);
    await box(dialog, "变量名").fill("REGION");
    await box(dialog, "变量值").fill("local");
    await button(dialog, "＋ 添加动作").click();
    await choose(dialog, "操作类型", "设置启动环境变量", 2);
    await box(dialog, "变量名").last().fill("REGION");
    await button(dialog, "添加规则").click();
    await dialog.getByRole("alert").filter({ hasText: "env.REGION" }).waitFor();
    await button(dialog, "删除").last().click();
    await button(dialog, "上移").nth(1).click();
    await button(dialog, "添加规则").click();
    await dialog.waitFor({state:"hidden"});
    await page.setViewportSize({ width: 390, height: 800 });
    await add();
    await box(dialog, "规则 ID").fill("error-alerts");
    await box(dialog, "目标值").fill("network");
    await choose(dialog, "操作类型", "写入时间线备注");
    await box(dialog, "备注文本").fill("网络失败");
    await button(dialog, "＋ 添加动作").click();
    await box(dialog, "通知正文").fill("请核对会话");
    await button(dialog, "管理通知目标和 MCP 服务").click();
    await button(dialog, "登记目标").click();
    await box(dialog, "目标标识").fill("alerts");
    await box(dialog, "HTTP 地址").fill("https://example.test/alerts");
    await choose(dialog, "通知目标", "alerts");
    await button(dialog, "添加规则").click();
    await dialog.waitFor({state:"hidden"});
    await add();
    await box(dialog, "规则 ID").fill("uncertain-note");
    await choose(dialog, "Hook 时机", "uncertain · 插件派生");
    await box(dialog, "备注文本").fill("恢复待确认");
    await button(dialog, "添加规则").click();
    await button(page, "保存更改").click();
    await button(page, "编辑规则列表").waitFor();
    await page.reload();
    const config = await page.evaluate(() => JSON.parse(localStorage.getItem("paseo-recovery-h5-preview-v1")));
    const startup = config.hookRules.find(r => r.id === "startup-combo");
    if (startup.actions.map(a => a.type).join() !== "env,instruction" || startup.actions[0].key !== "REGION") throw new Error("启动动作保存顺序不正确");
    if (new Set(startup.actions.map(a => a.stepId)).size !== 2) throw new Error("启动步骤身份不唯一");
    const feedback = config.rules.find(r => r.id === "error-alerts");
    if (feedback.actions[0].type !== "note" || feedback.actions[1].target !== "alerts" ||
      !config.hookRules.some(r => r.event === "uncertain")) throw new Error("反馈链或待确认规则丢失");
    return [{ name: "组合启动配置、重名校验及步骤排序", status: "passed" },
      { name: "移动端创建失败反馈链、登记目标和恢复待确认规则", status: "passed" }];
  } finally {
    if (viewport) await page.setViewportSize(viewport);
    await page.reload();
    await button(page, "重置演示").click();
  }
}
