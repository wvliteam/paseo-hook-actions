async page => {
  const results = [];
  const key = "paseo-recovery-h5-preview-v1";
  const initial = await page.evaluate(key => localStorage.getItem(key), key);
  const button = name => page.getByRole("button", { name, exact: true });
  const check = (value, message) => { if (!value) throw new Error(message); };
  const prefs = { enabled: false, rules: [], hookRules: [], targets: [], actionLists: [] };
  const read = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
  try {
    await page.evaluate(({ key, prefs }) => localStorage.setItem(key, JSON.stringify(prefs)), { key, prefs });
    await page.reload();
    await button("打开安装体检").click();
    await page.getByText("Paseo 中的连接：H5 预览", { exact: true }).waitFor();
    await button("检查当前 daemon").click();
    await page.getByText("daemon 可用，但自动规则已关闭", { exact: true }).waitFor();
    await button("收起安装体检").click();
    await page.getByText("Paseo 中的连接：H5 预览", { exact: true }).waitFor();
    await page.getByText("daemon 可用，但自动规则已关闭", { exact: true }).waitFor();
    await button("打开安装体检").click();
    results.push({ name: "连接名称及 daemon 检查结果在折叠时仍可见", status: "passed" });

    await button("选择一个工作区").click();
    await page.getByRole("button", { name: /preview-workspace$/ }).click();
    await page.getByText(/^合成示例/).waitFor();
    await page.getByText(/^此合成示例未发现遮挡/).waitFor();
    await button("添加停用草稿").click();
    await page.getByTestId("draft-savebar").waitFor();
    await page.getByTestId("setup-rule-highlight").waitFor();
    check((await read()).hookRules.length === 0, "添加草稿不应写入设置");
    results.push({ name: "一个工作区的合成示例和不落盘草稿", status: "passed" });

    await button("保存规则").click();
    await page.getByTestId("draft-savebar").waitFor({ state: "hidden" });
    await button("定位首条规则：first-workspace-note").click();
    await page.getByTestId("setup-rule-highlight").waitFor();
    const saved = await read();
    const rule = saved.hookRules[0];
    check(saved.enabled === false && saved.hookRules.length === 1 && rule.enabled === false, "未保留停用边界");
    check(rule.event === "completed" && rule.workspaceIds.join() === "preview-workspace" &&
      rule.actions.length === 1 && rule.actions[0].type === "note", "保存了不正确的规则");
    results.push({ name: "保存后仍停用且只有时间线备注", status: "passed" });
  } finally {
    await page.evaluate(({ key, initial }) => initial === null ? localStorage.removeItem(key) : localStorage.setItem(key, initial), { key, initial });
    await page.reload();
  }
  return results;
}
