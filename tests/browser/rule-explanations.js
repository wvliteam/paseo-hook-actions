async page => {
  const results = [];
  const url = page.url();
  const viewport = page.viewportSize();
  const keys = ["paseo-recovery-h5-preview-v1", "paseo-action-templates-h5-preview-v1"];
  const original = await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), keys);
  const button = name => page.getByRole("button", { name, exact: typeof name === "string" });
  const dialog = page.getByRole("dialog");
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const failure = id => ({
    id, enabled: true, providers: ["codex"],
    trigger: { errorCodes: ["session_turn_limit_exceeded"], messageContains: [] },
    actions: [{ type: "continue", stepId: "next", prompt: "run-" + id }],
  });
  const timer = value => ({
    id: "wait-" + value, event: "slowTurn", enabled: true, providers: ["*"],
    tests: [[{ field: "wait.minutes", op: "gte", value }]],
    actions: [{ type: "note", stepId: "due", text: "reminder-" + value }],
  });
  const exactTimer = timer(10);
  const [thresholdGroup] = exactTimer.tests;
  thresholdGroup.push({ field: "wait.minutes", op: "equal", value: 10 });
  const values = {
    rules: [
      { ...failure("broken"), actions: [{ ...failure("broken").actions[0], shortcutId: "missing-template" }] },
      { ...failure("winner"), displayName: "Team A" }, failure("later"),
      { ...failure("no-match"), conditions: [[{ field: "error.code", op: "equal", value: "network" }]] },
    ],
    hookRules: [timer(5), exactTimer], actionLists: [], targets: [],
  };
  try {
    await page.evaluate(({ keys, values }) => {
      localStorage.setItem(keys[0], JSON.stringify(values));
      localStorage.setItem(keys[1], JSON.stringify({ templates: [] }));
    }, { keys, values });
    await page.reload();
    await button("预览匹配").click({ timeout: 5000 });
    await dialog.getByText(/样例优先级冲突/).waitFor({ timeout: 5000 });
    const text = await dialog.innerText();
    check(text.includes("被 winner 遮挡") && text.includes("Team A") && text.includes("第 1 组") &&
      text.includes("missing-template") && text.includes("失效引用") && text.includes("run-winner") &&
      !text.includes("run-later") && !text.includes("run-broken"), "预览没有正确区分候选、遮挡、失效和未满足条件 " + text.slice(-700));
    await dialog.getByRole("textbox", { name: "错误码", exact: true }).fill("network");
    check(!await dialog.getByText(/样例优先级冲突/).count() && (await dialog.innerText()).includes("run-no-match"), "改变样例应重新计算首条命中");
    results.push({ name: "失败规则按样例解释优先级、失效引用和未命中条件", status: "passed" });

    await page.setViewportSize({ width: 380, height: 820 });
    await button(/^预览时机[:：]/).click();
    await page.getByTestId("rule-select-options").getByRole("button", { name: "轮次耗时达阈值", exact: true }).click();
    await dialog.getByRole("textbox", { name: /等待时长/ }).fill("10", { timeout: 5000 });
    const timers = await dialog.innerText();
    check(timers.includes("只晚 1 毫秒") && timers.includes("大于等于"), "精确等待条件应提示定时偏差和推荐比较方式");
    check((await dialog.getByText("到期触发", { exact: true }).count()) === 2 &&
      timers.includes("reminder-5") && timers.includes("reminder-10") && !timers.includes("遮挡") && !timers.includes("优先级冲突"),
      "同轮次独立到期规则不应互相遮挡 " + timers.slice(-500));
    check(await page.evaluate(({ key, values }) => localStorage.getItem(key) === JSON.stringify(values), { key: keys[0], values }),
      "预览不应持久化设置");
    results.push({ name: "窄屏预览两条同时到期的提醒且不写入配置", status: "passed" });

    const presetRule = failure("existing");
    await page.setViewportSize(viewport);
    await page.evaluate(({ key, presetRule }) => {
      localStorage.setItem(key, JSON.stringify({ rules: [presetRule], hookRules: [], actionLists: [], targets: [] }));
    }, { key: keys[0], presetRule });
    await page.reload();
    await button("新增规则").first().click();
    await button("套用预设 Codex 轮次上限压缩续跑").click();
    const duplicate = /与前面的 existing 匹配条件相同/;
    await dialog.getByText(duplicate).waitFor();
    await button("添加到草稿").click();
    await page.getByText(duplicate).waitFor();
    check(await button("保存规则").isEnabled(), "草稿检查应允许继续保存");
    const toggle = page.getByRole("checkbox", { name: "启用规则 existing", exact: true });
    await toggle.click();
    check(!await page.getByText(duplicate).count(), "停用早期规则后草稿提示应消失");
    await toggle.click();
    await page.getByText(duplicate).waitFor();
    await button("保存规则").click();
    await button("编辑规则列表").waitFor();
    check(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).rules.length === 2, keys[0]),
      "相同条件的两条规则应正常保存");
    await button("编辑规则列表").click();
    await button("编辑规则 existing").click();
    await dialog.getByText(duplicate).waitFor({ timeout: 5000 });
    results.push({ name: "旧版规则与预设重复时实时提示，允许继续保存", status: "passed" });

    await page.evaluate(({ key, values }) => localStorage.setItem(key, JSON.stringify(values)), { key: keys[0], values });
    await page.goto(url.split("?")[0] + "?lang=en");
    await button("Edit rule list").click();
    await page.getByText(/later has the same matching conditions as winner/).waitFor();
    await button("Preview matches").click({ timeout: 5000 });
    await dialog.getByText(/Sample priority conflict/).waitFor({ timeout: 5000 });
    const english = await dialog.innerText();
    check(english.includes("Shadowed by winner") && english.includes("Group 1") && english.includes("Invalid reference") &&
      !/[\u3400-\u9fff]/u.test(english), "英文预览解释未完成本地化 " + english.slice(-700));
    results.push({ name: "英文预览解释翻译内置原因并保留用户标识", status: "passed" });
    await page.evaluate(key => localStorage.setItem(key, JSON.stringify({ definitionVersion: 99, templates: [] })), keys[1]);
    await page.reload();
    await button("Preview matches").click({timeout:5000});
    await dialog.getByText(/action library is unavailable/).waitFor({timeout:5000});
    const unavailable = await dialog.innerText();
    check(!unavailable.includes("First match") && !unavailable.includes("run-winner"), "动作库不可用时不应预测兜底规则接管");
    results.push({ name: "动作库不可用时阻止依赖命名动作的预览", status: "passed" });
    return results;
  } finally {
    await page.evaluate(({ keys, original }) => keys.forEach((k, i) => original[i] === null ?
      localStorage.removeItem(k) : localStorage.setItem(k, original[i])), { keys, original });
    if (viewport) await page.setViewportSize(viewport);
    await page.goto(url);
  }
}
