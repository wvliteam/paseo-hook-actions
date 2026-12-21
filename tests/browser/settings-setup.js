async page => {
  const results = [];
  const key = "paseo-recovery-h5-preview-v1";
  const initial = await page.evaluate(key => localStorage.getItem(key), key);
  const button = name => page.getByRole("button", { name, exact: true });
  const check = (value, message) => { if (!value) throw new Error(message); };
  const prefs = { enabled: false, rules: [], hookRules: [], targets: [], actionLists: [] };
  const read = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
  const connection = page.getByText("Paseo 中的连接：H5 预览", { exact: true });
  const unchecked = page.getByText("尚未检查 daemon", { exact: true });
  const connectionStep = page.getByText("步骤 1：核对连接与 daemon 状态", { exact: true });
  const noteStep = page.getByText("步骤 2：在单个工作区试用首条备注规则", { exact: true });
  try {
    await page.evaluate(({ key, prefs }) => localStorage.setItem(key, JSON.stringify(prefs)), { key, prefs });
    await page.reload();
    await connection.waitFor();
    await unchecked.waitFor();
    check(!await button("检查当前 daemon").isVisible(), "配置可读时应折叠体检详情");
    const connectionBox = await connection.boundingBox();
    const statusBox = await unchecked.boundingBox();
    const toggleBox = await button("打开安装体检").boundingBox();
    check(connectionBox && statusBox && toggleBox, "折叠摘要缺少连接名称、检查状态或展开按钮");
    check(connectionBox.x < statusBox.x && statusBox.x < toggleBox.x, "折叠摘要应横向排列");
    check(toggleBox.y < connectionBox.y + connectionBox.height && connectionBox.y < toggleBox.y + toggleBox.height,
      "折叠摘要的连接名称与展开按钮应在同一行");
    await button("打开安装体检").click();
    await connectionStep.waitFor();
    await noteStep.waitFor();
    await page.getByText("规则设置：可读", { exact: true }).waitFor();
    await page.getByText("动作库：可读", { exact: true }).waitFor();
    await unchecked.waitFor();
    await button("检查当前 daemon").click();
    await page.getByText("daemon 可用，但自动规则已关闭", { exact: true }).waitFor();
    await button("收起安装体检").click();
    await connection.waitFor();
    await page.getByText("daemon 可用，但自动规则已关闭", { exact: true }).waitFor();
    check(!await connectionStep.isVisible() && !await noteStep.isVisible(), "收起后应隐藏两步详情");
    await button("打开安装体检").click();
    results.push({ name: "紧凑折叠态保留连接名称与检查结果，显式展开两步详情", status: "passed" });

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
