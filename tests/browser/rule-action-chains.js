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
    await page.evaluate(() => {
      const key = "paseo-recovery-h5-preview-v1";
      const settings = JSON.parse(localStorage.getItem(key));
      settings.targets = [{ id: "alerts", kind: "webhook", url: "https://example.test/alerts" }];
      localStorage.setItem(key, JSON.stringify(settings));
      localStorage.setItem("paseo-action-templates-h5-preview-v1", JSON.stringify({ templates: [
        { id: "instructions", name: "项目约定", action: { type: "instruction", text: "遵循项目约定" } },
        { id: "region", name: "本地区域", action: { type: "env", key: "REGION", value: "local" } },
        { id: "note", name: "记录失败", action: { type: "note", text: "请核查失败原因" } },
        { id: "alerts", name: "通知团队", action: { type: "notify", target: "alerts", text: "请核对会话" } },
      ] }));
    });
    await page.reload();
    const step = async (index, name) => {
      if (await button(dialog, /^执行动作:/).count() > index) {
        await choose(dialog, "执行动作", name, index);
      } else {
        await button(dialog, "＋ 添加动作").click();
        await button(dialog.getByTestId("rule-select-options"), name).click();
      }
    };
    await page.setViewportSize({ width: 1024, height: 850 });
    await add();
    await button(dialog, "规则标识与备注").click();
    await box(dialog, "规则标识").fill("startup-combo");
    await choose(dialog, "触发时机", "新会话启动前");
    await button(dialog, "工作区范围").click();
    await dialog.getByRole("checkbox", { name: "预览工作区" }).click();
    await button(dialog, "工作区范围").click();
    await step(0, "项目约定");
    await step(1, "本地区域");
    await step(2, "本地区域");
    await button(dialog, "添加到草稿").click();
    await dialog.getByRole("alert").filter({ hasText: "env.REGION" }).waitFor();
    await button(dialog, "删除").last().click();
    await button(dialog, "上移").nth(1).click();
    await button(dialog, "添加到草稿").click();
    await dialog.waitFor({state:"hidden"});
    await page.setViewportSize({ width: 390, height: 800 });
    await add();
    await button(dialog, "规则标识与备注").click();
    await box(dialog, "规则标识").fill("error-alerts");
    await box(dialog, "值").fill("network");
    await step(0, "记录失败");
    await step(1, "通知团队");
    if (await box(dialog, "通知正文").count() || await button(dialog, "管理通知目标和 MCP 服务").count()) throw new Error("规则步骤中仍能修改动作或目标");
    await button(dialog, "添加到草稿").click();
    await dialog.waitFor({state:"hidden"});
    await add();
    await button(dialog, "规则标识与备注").click();
    await box(dialog, "规则标识").fill("uncertain-note");
    await choose(dialog, "触发时机", "恢复结果待确认");
    await step(0, "记录失败");
    await button(dialog, "添加到草稿").click();
    await button(page, "保存规则").click();
    await button(page, "编辑规则列表").waitFor();
    await page.reload();
    const config = await page.evaluate(() => JSON.parse(localStorage.getItem("paseo-recovery-h5-preview-v1")));
    const startup = config.hookRules.find(r => r.id === "startup-combo");
    if (startup.actions.map(a => a.shortcutId).join() !== "region,instructions") throw new Error("启动动作保存顺序不正确");
    if (new Set(startup.actions.map(a => a.stepId)).size !== 2) throw new Error("启动步骤身份不唯一");
    const feedback = config.rules.find(r => r.id === "error-alerts");
    if (feedback.actions.map(a => a.shortcutId).join() !== "note,alerts" ||
      !config.hookRules.some(r => r.event === "uncertain")) throw new Error("反馈链或待确认规则丢失");
    return [{ name: "绑定启动配置并调整步骤排序", status: "passed" },
      { name: "移动端绑定失败反馈链和恢复待确认规则", status: "passed" }];
  } finally {
    if (viewport) await page.setViewportSize(viewport);
    await page.reload();
    await button(page, "重置演示").click();
  }
}
