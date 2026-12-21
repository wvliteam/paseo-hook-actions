// Run against the H5 settings preview with playwright-cli run-code.
async page => {
  page.setDefaultTimeout(8000);
  const btn = (scope, name) => scope.getByRole("button", { name, exact: typeof name === "string" });
  const box = (scope, name) => scope.getByRole("textbox", { name, exact: true });
  const pick = async (scope, label, option, n = 0) => {
    await btn(scope, new RegExp("^" + label + ":")).nth(n).click();
    await btn(scope.getByTestId("rule-select-options"), option).click();
  };
  const viewport = page.viewportSize();
  const results = [];
  const key = "paseo-recovery-h5-preview-v1";
  try {
    await btn(page, "重置演示").click();
    await page.setViewportSize({ width: 1000, height: 860 });
    const libraryKey = "paseo-action-templates-h5-preview-v1";
    await page.evaluate(k => localStorage.setItem(k, JSON.stringify({ templates: [
      { id: "compact", name: "压缩上下文", action: { type: "command", command: "compact" } },
      { id: "summary", name: "接收摘要提示", action: { type: "prompt", prompt: "Summarize.", completion: "accepted" } },
    ] })), libraryKey);
    await page.reload();
    await page.getByRole("radio", { name: /^动作与目标 / }).click();
    await btn(page, "新建动作").click();
    const action = page.getByRole("dialog", { name: "新建动作" });
    await box(action, "动作名称").fill("记录权限结果");
    await pick(action, "动作类型", /更新元数据/);
    await btn(action, "添加元数据键").click();
    await action.getByRole("radiogroup", { name: "元数据值：值来源" }).first().getByRole("radio", { name: "事件字段", exact: true }).click();
    await pick(action, "选择字段", "处理结果");
    await box(action, "新元数据键名").fill("details");
    await btn(action, "添加元数据键").click();
    await box(action, "文本值").fill("plain-text-without-quotes");
    await action.getByRole("radiogroup", { name: "值类型" }).getByRole("radio", { name: "JSON", exact: true }).click();
    await box(action, "JSON 值").fill("{");
    await action.getByText("请输入有效的 JSON 值。").waitFor();
    const saveAction = btn(action, "保存动作");
    if (await saveAction.isEnabled()) await saveAction.click();
    if (!await action.isVisible()) throw new Error("快捷动作保存了无效 JSON");
    await box(action, "JSON 值").fill('{"count":0,"active":false}');
    await box(action, "新元数据键名").fill("obsolete");
    await btn(action, "添加元数据键").click();
    await action.getByRole("radiogroup", { name: "键操作" }).nth(2).getByRole("radio", { name: "删除此键", exact: true }).click();
    await action.getByText("动作执行时将从会话元数据中删除此键。").waitFor();
    await saveAction.click();
    await action.waitFor({ state: "hidden" });
    const metadata = await page.evaluate(k => JSON.parse(localStorage.getItem(k)).templates.find(t => t.name === "记录权限结果"), libraryKey);
    const patch = metadata.action.patch, prefix = "paseo-turn-limit-recovery.custom.";
    if (patch[prefix + "status"].fieldId !== "resolution" || patch[prefix + "details"].value.count !== 0 ||
        patch[prefix + "details"].value.active !== false || patch[prefix + "obsolete"].value !== null) throw new Error("动作管理中的元数据参数改变");
    await page.getByRole("radio", { name: /^规则 / }).click();
    await btn(page, "新增规则").click();
    const rule = page.getByRole("dialog", { name: "新增规则" });
    const step = async (index, name) => {
      if (await btn(rule, /^执行动作:/).count() > index) {
        await pick(rule, "执行动作", name, index);
      } else {
        await btn(rule, "＋ 添加动作").click();
        await btn(rule.getByTestId("rule-select-options"), name).click();
      }
    };
    await pick(rule, "触发时机", "请求处理后");
    await btn(rule, "规则标识与备注").click();
    await box(rule, "规则标识").fill("remember-result");
    await step(0, "记录权限结果");
    if (await btn(rule, "添加元数据键").count() || await box(rule, "JSON 值").count()) throw new Error("规则能够覆盖元数据参数");
    const save = btn(rule, "添加到草稿");
    await save.click();
    await rule.waitFor({ state: "hidden" });
    await btn(page, "保存规则").click();
    await btn(page, "编辑规则列表").waitFor();
    await page.reload();
    const read = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
    if (read.hookRules.find(r => r.id === "remember-result").actions[0].shortcutId !== metadata.id) throw new Error("元数据动作引用丢失");
    results.push({ name: "动作管理预设元数据字段、JSON 与显式删除，规则绑定固定动作", status: "passed" });

    await page.setViewportSize({ width: 375, height: 830 });
    await btn(page, "新增规则").click();
    await pick(rule, "触发时机", "轮次成功后");
    await btn(rule, "规则标识与备注").click();
    await box(rule, "规则标识").fill("chain-preview");
    await btn(rule, "工作区范围").click();
    await rule.getByRole("checkbox", { name: "预览工作区" }).click();
    await btn(rule, "工作区范围").click();
    await step(0, "压缩上下文");
    await step(1, "接收摘要提示");
    if (await btn(rule, "＋ 添加动作").count() && await btn(rule, "＋ 添加动作").isEnabled()) throw new Error("仅等待接收的步骤允许添加后继");
    if (await box(rule, "提示内容").count()) throw new Error("固定提示仍可在规则内修改");
    await save.click();
    await rule.waitFor({ state: "hidden" });
    await btn(page, "保存规则").click();
    await btn(page, "编辑规则列表").waitFor();
    const chain = await page.evaluate(k => JSON.parse(localStorage.getItem(k)).hookRules.find(r => r.id === "chain-preview"), key);
    if (chain.actions.map(s => s.shortcutId).join() !== "compact,summary") throw new Error("completion policy or order was lost");
    results.push({ name: "窄屏绑定压缩与提示动作，接收终结步骤限制后继", status: "passed" });
    return results;
  } finally {
    if (viewport) await page.setViewportSize(viewport);
    await page.reload();
    await btn(page, "重置演示").click();
  }
}
