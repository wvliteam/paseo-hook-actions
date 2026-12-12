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
  const values = {
    rules: [
      { ...failure("broken"), actions: [{ ...failure("broken").actions[0], shortcutId: "missing-template" }] },
      { ...failure("winner"), displayName: "Team A" }, failure("later"),
      { ...failure("no-match"), conditions: [[{ field: "error.code", op: "equal", value: "network" }]] },
    ],
    hookRules: [timer(5), timer(10)], actionLists: [], targets: [],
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
    check((await dialog.getByText("到期触发", { exact: true }).count()) === 2 &&
      timers.includes("reminder-5") && timers.includes("reminder-10") && !timers.includes("遮挡") && !timers.includes("优先级冲突"),
      "同轮次独立到期规则不应互相遮挡 " + timers.slice(-500));
    check(await page.evaluate(({ key, values }) => localStorage.getItem(key) === JSON.stringify(values), { key: keys[0], values }),
      "预览不应持久化设置");
    results.push({ name: "窄屏预览两条同时到期的提醒且不写入配置", status: "passed" });

    await page.goto(url.split("?")[0] + "?lang=en");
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
