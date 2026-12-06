// Open the H5 preview, then run: playwright-cli run-code --filename=tests/browser/review-findings-regression.js
async page => {
  const results = [];
  const keys = ["paseo-recovery-h5-preview-v1", "paseo-action-templates-h5-preview-v1"];
  const original = await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), keys);
  const button = name => page.getByRole("button", { name, exact: true });
  const input = name => page.getByRole("textbox", { name, exact: true });
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const waitForInputValue = (name, value) => page.waitForFunction(({ name, value }) =>
    Array.from(document.querySelectorAll("input")).some(element =>
      element.getAttribute("aria-label") === name && element.value === value),
    { name, value }, { timeout: 5000 });
  const seed = async values => {
    await page.evaluate(({ key, values }) => localStorage.setItem(key, JSON.stringify(values)), { key: keys[0], values });
    await page.reload();
  };
  const saved = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), keys[0]);
  const saveGuards = async () => {
    await button("保存高级执行保护设置").click();
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).definitionVersion === 1, keys[0]);
    return saved();
  };
  const future = id => ({ id, definitionVersion: 3, enabled: true, event: "future.event", providers: ["*"], actions: [{ type: "future.action", preserve: { value: 42 } }] });
  const hook = (id, event = "started", enabled = true) => ({ id, enabled, event, providers: ["*"], actions: [{ type: "note", text: "test", stepId: "s1" }] });
  const conflict = () => page.getByText(/已在其他位置更新，当前保留你的未保存输入/);
  try {
    await seed({ rules: [], hookRules: [hook("sort-a"), hook("sort-b", "completed", false)] });
    await button("更多规则操作").click();
    await button("其他事件规则（2）").click();
    const handle = button("调整规则顺序 sort-a");
    const eventLabel = (await page.getByRole("button", { name: /^sort-a · / }).innerText()).split(" · ")[1].trim();
    await input("搜索事件规则").fill("sort-a");
    check(!(await handle.isDisabled()), "搜索不得禁用完整列表排序入口");
    await handle.press("Enter");
    check(await page.getByRole("button", { name: /^移至优先级 / }).count() === 2, "搜索排序必须包括隐藏规则");
    await button("移至优先级 2").click();
    await input("搜索事件规则").fill("");
    await page.getByRole("radio", { name: "仅启用", exact: true }).last().click();
    check(!(await handle.isDisabled()), "状态筛选不得禁用完整列表排序入口");
    await handle.click();
    check(await page.getByRole("button", { name: /^移至优先级 / }).count() === 2, "状态筛选排序必须包括隐藏规则");
    await button("移至优先级 1").click();
    await page.getByRole("radio", { name: "全部状态", exact: true }).last().click();
    await button(eventLabel).click();
    check(!(await handle.isDisabled()), "时机筛选不得禁用完整列表排序入口");
    await handle.press("Enter");
    check(await page.getByRole("button", { name: /^移至优先级 / }).count() === 2, "时机筛选排序必须包括隐藏规则");
    await button("移至优先级 2").click();
    await button("应用到草稿").click();
    await button("保存规则").click();
    check((await saved()).hookRules.map(rule => rule.id).join(",") === "sort-b,sort-a", "筛选后的排序应按完整列表位置保存");
    results.push({ name: "搜索、状态与时机筛选支持鼠标和键盘选择完整列表优先级并保存", status: "passed" });

    const futureHook = future("rule-a-copy");
    const futureFailure = { ...future("rule-a-copy-2"), trigger: { future: true } };
    await seed({ rules: [futureFailure], hookRules: [hook("rule-a"), futureHook] });
    await button("更多规则操作").click();
    await button("其他事件规则（1）").click();
    await button("复制").click();
    const copyId = await input("规则标识").last().inputValue();
    check(![futureHook.id, futureFailure.id].includes(copyId), "事件规则复制ID应避开所有保留规则ID");
    await button("应用到草稿").click();
    await button("保存规则").click();
    const copiedHooks = await saved();
    const copy = copiedHooks.hookRules.find(rule => rule.id === copyId);
    check(!!copy && !copy.enabled, "事件规则副本应成功保存且默认停用");
    check(JSON.stringify(copiedHooks.hookRules.find(rule => rule.id === futureHook.id)) === JSON.stringify(futureHook), "保留事件规则应原文保存");
    check(JSON.stringify(copiedHooks.rules.find(rule => rule.id === futureFailure.id)) === JSON.stringify(futureFailure), "保留失败规则应原文保存");
    results.push({ name: "事件规则复制避开两类高版本规则ID且保留原文", status: "passed" });

    const reservedFailureCopy = future("failure-a-copy");
    await seed({ rules: [{ id: "failure-a", enabled: true, providers: ["codex"], trigger: { errorCodes: ["session_turn_limit_exceeded"], messageContains: [] }, actions: [{ type: "continue", prompt: "resume", stepId: "s1" }] }], hookRules: [reservedFailureCopy] });
    await button("编辑规则列表").click();
    await button("复制规则 failure-a").click();
    await button("保存规则").click();
    const copiedFailures = await saved();
    const failureCopy = copiedFailures.rules.find(rule => rule.id !== "failure-a");
    check(!!failureCopy && failureCopy.id !== reservedFailureCopy.id && !failureCopy.enabled, "失败规则副本应避开保留事件ID并保存为停用");
    check(JSON.stringify(copiedFailures.hookRules[0]) === JSON.stringify(reservedFailureCopy), "失败规则复制不得改动保留事件原文");
    results.push({ name: "失败规则复制避开保留事件规则ID并可保存", status: "passed" });

    await seed({ rules: [], hookRules: [], maxConcurrentCompactions: 4 });
    await button("高级执行保护").click();
    await input("每小时单会话恢复上限").fill("7");
    await button("重置演示").click();
    await waitForInputValue("全局最大并发压缩数", "2");
    check(await input("每小时单会话恢复上限").inputValue() === "7", "外部更新应保留本地恢复上限");
    check(await input("全局最大并发压缩数").inputValue() === "2", "未修改的并发字段应接收外部更新");
    check(await conflict().count() === 0, "不相交字段的修改不得产生冲突");
    const merged = await saveGuards();
    check(merged.maxRecoveriesPerHourPerAgent === 7 && merged.maxConcurrentCompactions === 2, "保存应保留本地与外部的独立修改");
    results.push({ name: "高级参数自动合并不相交修改并保存双方结果", status: "passed" });

    await seed({ rules: [], hookRules: [], maxRecoveriesPerHourPerAgent: 5, maxConcurrentCompactions: 4 });
    await button("高级执行保护").click();
    await input("每小时单会话恢复上限").fill("7");
    await input("压缩稳定核对窗口（毫秒）").fill("1500");
    await button("重置演示").click();
    await conflict().waitFor();
    const warning = await conflict().innerText();
    check(warning.includes("每小时单会话恢复上限") && !warning.includes("全局最大并发压缩数"), "冲突提示应只列出双方修改的字段");
    await button("采用最新值").click();
    await waitForInputValue("每小时单会话恢复上限", "3");
    check(await input("每小时单会话恢复上限").inputValue() === "3", "采用最新值应解决同字段冲突");
    check(await input("压缩稳定核对窗口（毫秒）").inputValue() === "1500", "采用最新值不得丢弃其他本地输入");
    const adopted = await saveGuards();
    check(adopted.maxRecoveriesPerHourPerAgent === 3 && adopted.maxConcurrentCompactions === 2 && adopted.settleWindowMs === 1500, "解决冲突后应保留其他双方修改");
    results.push({ name: "采用冲突字段最新值时保留其他本地草稿与外部更新", status: "passed" });

    await seed({ rules: [], hookRules: [], maxRecoveriesPerHourPerAgent: 5, maxConcurrentCompactions: 4 });
    await button("高级执行保护").click();
    await input("每小时单会话恢复上限").fill("7");
    await button("重置演示").click();
    await conflict().waitFor();
    const overwritten = await saveGuards();
    check(overwritten.maxRecoveriesPerHourPerAgent === 7 && overwritten.maxConcurrentCompactions === 2, "确认保存只应覆盖冲突字段，保留其他外部更新");
    results.push({ name: "确认保存同字段本地值时保留其他外部更新", status: "passed" });

    await seed({ rules: [], hookRules: [], maxRecoveriesPerHourPerAgent: 5 });
    await button("高级执行保护").click();
    await input("每小时单会话恢复上限").fill("3");
    await button("重置演示").click();
    await page.getByRole("button", { name: "保存高级执行保护设置", exact: true, disabled: true }).waitFor({ timeout: 5000 });
    check(await conflict().count() === 0, "外部值追平本地输入后不应有冲突");
    check(await button("保存高级执行保护设置").isDisabled(), "外部值追平本地后应清除dirty状态");
    results.push({ name: "外部更新与本地输入一致时自动清除冲突及未保存状态", status: "passed" });
    return results;
  } finally {
    await page.evaluate(({ keys, original }) => keys.forEach((key, i) => {
      if (original[i] === null) localStorage.removeItem(key);
      else localStorage.setItem(key, original[i]);
    }), { keys, original });
    await page.reload();
  }
}
