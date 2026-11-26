// Run against the H5 preview with: playwright-cli run-code --filename=tests/browser/rule-undo.js
async page => {
  const storageKey = "paseo-recovery-h5-preview-v1";
  const original = await page.evaluate(key => localStorage.getItem(key), storageKey);
  const button = name => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const undo = button("撤销删除");
  const results = [];
  const addRule = async id => {
    await button("新增规则").click();
    await dialog.getByRole("textbox", { name: "规则 ID" }).fill(id);
    await dialog.getByRole("textbox", { name: "目标值" }).fill("test");
    await button("添加规则").click();
  };
  const saveAndRead = async () => {
    await button("保存更改").click();
    await button("编辑规则列表").waitFor();
    return page.evaluate(key => JSON.parse(localStorage.getItem(key)).rules, storageKey);
  };

  try {
    await button("重置演示").click();
    await page.evaluate(key => {
      const settings = JSON.parse(localStorage.getItem(key));
      settings.rules = Array.from({ length: 20 }, (_, i) => ({ ...settings.rules[0], id: "entry-" + i }));
      localStorage.setItem(key, JSON.stringify(settings));
    }, storageKey);
    await page.reload();
    await button("编辑规则列表").click();
    await button("删除规则 entry-0").click();
    await addRule("replacement");
    if (!await undo.isDisabled()) throw new Error("满 20 条时仍能撤销删除");
    await button("删除规则 replacement").click();
    await button("保留此次删除，查看上一条").click();
    await undo.click();
    const restored = await saveAndRead();
    if (restored.length !== 20 || restored.some((rule, i) => rule.id !== "entry-" + i)) {
      throw new Error("腾出位置后未恢复原规则及其优先级");
    }
    results.push({ name: "规则满额时阻止撤销，腾出位置后可恢复并保存", status: "passed" });

    await button("重置演示").click();
    await button("编辑规则列表").click();
    await button("删除规则 transient-error-prompt").click();
    await addRule("transient-error-prompt");
    if (!await undo.isDisabled()) throw new Error("同名规则仍可重复插入");
    await button("编辑规则 transient-error-prompt").click();
    await dialog.getByRole("textbox", { name: "规则 ID" }).fill("renamed");
    await button("确认修改").click();
    await undo.click();
    const rules = await saveAndRead();
    if (rules[2]?.id !== "transient-error-prompt" || rules[2].enabled || rules[3]?.id !== "renamed") {
      throw new Error("解决 ID 冲突后未保留原规则和改名的规则");
    }
    results.push({ name: "同名冲突解除后可以再次撤销并保存", status: "passed" });
    return results;
  } finally {
    await page.evaluate(({ key, value }) => {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }, { key: storageKey, value: original });
    await page.reload();
  }
}
