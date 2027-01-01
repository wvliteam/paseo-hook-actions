// Run against the H5 preview using playwright-cli run-code --filename.
async page => {
  const originalViewport = page.viewportSize();
  try {
    return await checkHookCoverage(page);
  } finally {
    if (originalViewport) await page.setViewportSize(originalViewport);
  }

  async function checkHookCoverage(page) {
    const results = [];
    const btn = (scope, name) => scope.getByRole("button", { name, exact: typeof name === "string" });
    const openTab = name => page.getByRole("radio", { name }).click();
    const box = (scope, name) => scope.getByRole("textbox", { name, exact: true });
    const pick = async (scope, label, option) => {
      await btn(scope, new RegExp("^" + label + ":")).click();
      await btn(scope.getByTestId("rule-select-options"), option).click();
    };
    const key = "paseo-recovery-h5-preview-v1";
    await btn(page, "重置演示").click();
    await page.evaluate(() => localStorage.setItem("paseo-action-templates-h5-preview-v1", JSON.stringify({ templates: [{ id: "coverage-note", name: "覆盖备注", action: { type: "note", text: "done" } }] })));
    await page.reload();
    await page.setViewportSize({ width: 1100, height: 950 });
    await openTab(/^动作与目标 /);
    await btn(page, "通知与 MCP").click();
    const targets = page.getByRole("dialog", { name: "通知目标和 MCP 服务" });
    await btn(targets, "登记目标").click();
    await box(targets, "目标标识").fill("hook");
    await box(targets, "服务地址（HTTP/HTTPS）").fill("https://example.com/hook");
    await btn(targets, "请求头：JSON 源码").click();
    await box(targets, "请求头（JSON）").fill("{");
    await btn(targets, "保存目标").click();
    if (!await targets.isVisible()) throw new Error("invalid target JSON was silently saved");
    await box(targets, "请求头（JSON）").fill('{"Authorization":{"env":"HOOK_TOKEN"}}');
    await btn(targets, "请求头：可视化表单").click();
    if (await box(targets, "请求头名称 1").inputValue() !== "Authorization" || await box(targets, "请求头环境变量名 1").inputValue() !== "HOOK_TOKEN") {
      throw new Error("headers did not sync into visual key-value form");
    }
    await pick(targets, "请求方法", "PUT");
    await box(targets, "请求超时（毫秒）").fill("1500");
    await box(targets, "请求体（JSON，可选）").fill('{"content":"{{text}}"}');
    await btn(targets, "保存目标").click();
    await targets.waitFor({ state: "hidden" });
    await page.reload();
    let saved = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
    if (saved.targets[0].method !== "PUT" || saved.targets[0].headers.Authorization.env !== "HOOK_TOKEN" || saved.targets[0].timeoutMs !== 1500 || saved.targets[0].body.content !== "{{text}}") throw new Error("webhook settings did not round-trip");
    results.push({ name: "Webhook 参数保存、重载与无效 JSON 拒绝", status: "passed" });
    await openTab(/^动作与目标 /);
    await btn(page, "通知与 MCP").click();
    await btn(targets, "登记目标").click();
    const radios = targets.getByRole("radiogroup", { name: "目标种类" });
    await radios.nth(1).getByRole("radio", { name: "MCP", exact: true }).click();
    await box(targets, "目标标识").nth(1).fill("local");
    await pick(targets, "MCP 传输方式", "进程通信");
    await box(targets, "MCP 启动命令").fill("node");
    await btn(targets, "添加启动参数").click();
    await box(targets, "启动参数 1").fill("server.mjs");
    await btn(targets, "添加环境变量").click();
    await box(targets, "环境变量名 1").fill("TOKEN");
    await targets.getByRole("radiogroup", { name: "进程环境变量 1：值模式" }).getByRole("radio", { name: "环境变量", exact: true }).click();
    await box(targets, "引用环境变量名 1").fill("MCP_TOKEN");
    const alwaysLoad = targets.getByRole("radiogroup", { name: "始终加载" });
    const alwaysLoadOption = name => alwaysLoad.getByRole("radio", { name, exact: true });
    const hostDefault = alwaysLoadOption("使用宿主默认");
    await hostDefault.waitFor();
    if (!await hostDefault.isChecked()) throw new Error("alwaysLoad 应默认使用宿主配置");
    await alwaysLoadOption("开启").waitFor();
    await alwaysLoadOption("关闭").waitFor();
    await hostDefault.press("ArrowRight");
    if (!await alwaysLoadOption("开启").isChecked()) throw new Error("方向键未切换 alwaysLoad");
    await btn(targets, "保存目标").click();
    await targets.waitFor({ state: "hidden" });
    saved = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
    if (saved.targets[1].url !== undefined || saved.targets[1].transport !== "stdio" || saved.targets[1].env.TOKEN.env !== "MCP_TOKEN" || saved.targets[1].alwaysLoad !== true) throw new Error("stdio configuration did not round-trip");
    for (const [option, expected] of [["关闭", false], ["使用宿主默认", undefined]]) {
      await openTab(/^动作与目标 /);
      await btn(page, "通知与 MCP").click();
      await alwaysLoadOption(option).click();
      await btn(targets, "保存目标").click();
      await targets.waitFor({ state: "hidden" });
      await page.reload();
      const mcp = await page.evaluate(k => JSON.parse(localStorage.getItem(k)).targets[1], key);
      if (mcp.alwaysLoad !== expected || (expected === undefined && Object.hasOwn(mcp, "alwaysLoad"))) throw new Error("alwaysLoad 三态未正确保存");
    }
    results.push({ name: "alwaysLoad 宿主默认、开启和关闭保存并重开后保持独立", status: "passed" });
    results.push({ name: "stdio MCP 无 URL，保留启动参数和环境引用", status: "passed" });
    await page.setViewportSize({ width: 375, height: 880 });
    await btn(page, "新增规则").click();
    const rule = page.getByRole("dialog", { name: "新增规则" });
    await pick(rule, "触发时机", "轮次开始时");
    await btn(rule, "规则标识与备注").click();
    await box(rule, "规则标识").fill("typed-custom");
    await btn(rule, "添加匹配条件").click();
    await pick(rule, "字段", "自定义元数据字段…");
    await pick(rule, "自定义字段类型", "数值");
    await box(rule, "自定义元数据键").fill("retryCount");
    await btn(rule, "使用此字段").click();
    await box(rule, "条件值").fill("2");
    await pick(rule, "执行动作", "覆盖备注");
    await page.screenshot({ path: "test-results/hook-settings-mobile.png", fullPage: true });
    await btn(rule, "添加到草稿").click();
    await rule.waitFor({ state: "hidden" });
    await btn(page, "保存规则").click();
    await page.reload();
    saved = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
    const condition = saved.hookRules.find(r => r.id === "typed-custom").tests[0][0];
    if (condition.field !== "metadata.custom.number.retryCount" || condition.value !== 2) throw new Error("typed custom field was not preserved");
    results.push({ name: "窄屏配置自定义数字元数据，保存后保持类型", status: "passed" });
    if ((await btn(page, "切换配色").innerText()).includes("深色模式")) await btn(page, "切换配色").click();
    await openTab(/^动作与目标 /);
    await btn(page, "通知与 MCP").click();
    await page.screenshot({ path: "test-results/hook-targets-mobile-dark.png", fullPage: true });
    const overflowing = await targets.evaluate(el => el.scrollWidth > el.clientWidth + 2);
    if (overflowing) throw new Error("target editor overflows on mobile");
    results.push({ name: "窄屏深色目标编辑器没有横向溢出", status: "passed" });
    await btn(targets, "取消").click();
    return results;
  }
}
