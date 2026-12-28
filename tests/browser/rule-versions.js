async page => {
  const results = [];
  const recoveryKey = "paseo-recovery-h5-preview-v1";
  const versionKey = "paseo-rule-versions-h5-preview-v1";
  const original = await page.evaluate(keys => keys.map(key => ({ key, value: localStorage.getItem(key) })), [recoveryKey, versionKey]);
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const button = name => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const savedRules = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), recoveryKey);
  const archive = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), versionKey);
  const openVersions = async () => {
    await button("导入 / 导出").click();
    await button("规则版本").click();
  };
  const rule = {
    id: "deployment-complete",
    event: "completed",
    providers: ["*"],
    enabled: true,
    actions: [{ type: "note", text: "Deployment complete" }],
  };
  const active = {
    rules: [],
    hookRules: [rule],
    actionLists: [],
    targets: [{ id: "alerts", kind: "webhook", url: "https://example.com/private-endpoint" }],
  };
  const versionName = "Before rollout";
  try {
    await page.evaluate(({ recoveryKey, versionKey, active }) => {
      localStorage.removeItem(versionKey);
      localStorage.setItem(recoveryKey, JSON.stringify(active));
    }, { recoveryKey, versionKey, active });
    await page.reload();
    await openVersions();
    const name = dialog.getByRole("textbox", { name: "版本名称" });
    await name.fill(versionName);
    const save = button("保存当前规则为版本");
    await save.click();
    await dialog.getByText("此版本与当前草稿相同。").waitFor();
    const { versions } = await archive();
    check(versions.length === 1 && versions[0].name === versionName, "Named version was not saved");
    check(!versions[0].json.includes("private-endpoint"), "Version included connection settings");
    await name.fill(versionName);
    check(await save.isDisabled(), "Duplicate version names must not overwrite a saved version");
    check(JSON.stringify(await savedRules()) === JSON.stringify(active), "Saving a version changed the active rules");
    results.push({ name: "命名版本独立保存，排除连接配置并防止同名覆盖", status: "passed" });

    await page.evaluate(key => {
      const settings = JSON.parse(localStorage.getItem(key));
      settings.hookRules = [];
      localStorage.setItem(key, JSON.stringify(settings));
    }, recoveryKey);
    await page.reload();
    await openVersions();
    await dialog.getByRole("button", { name: /^选择历史版本/ }).click();
    await page.getByTestId("rule-select-options").getByRole("button", { name: /Before rollout/ }).click();
    await dialog.getByText("新增 · 事件规则 · deployment-complete", { exact: true }).waitFor();
    await button("预览恢复到草稿").click();
    await dialog.getByText(/新增 1 项/).waitFor();
    await button("导入到草稿").click();
    await button("撤销导入").waitFor();
    check((await savedRules()).hookRules.length === 0, "Previewing or importing a version changed the host");
    await button("保存规则").click();
    await button("编辑规则列表").waitFor();
    const restored = await savedRules();
    check(restored.hookRules.some(entry => entry.id === rule.id), "Restored rule is missing");
    check(restored.targets.some(target => target.url === active.targets[0].url), "Restore changed the local connection");
    await openVersions();
    await dialog.getByRole("button", { name: /^选择历史版本/ }).click();
    await page.getByTestId("rule-select-options").getByRole("button", { name: /Before rollout/ }).click();
    await button("删除版本").click();
    check((await archive()).versions.length === 1, "Version was deleted before confirmation");
    await button("确认删除").click();
    check((await archive()).versions.length === 0, "Confirmed deletion failed");
    check(JSON.stringify(await savedRules()) === JSON.stringify(restored), "Deleting a version changed active rules");
    results.push({ name: "跨重载比较、恢复草稿、确认保存及删除版本", status: "passed" });
    return results;
  } finally {
    await page.evaluate(entries => {
      for (const { key, value } of entries) {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    }, original);
    await page.reload();
  }
}
