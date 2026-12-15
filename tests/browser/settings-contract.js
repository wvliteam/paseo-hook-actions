// Offline H5 preview only, with the preview settings store.
async page => {
  const storage = "paseo-recovery-h5-preview-v1";
  const library = "paseo-action-templates-h5-preview-v1";
  const keys = [storage, library];
  const previous = await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), keys);
  const results = [];
  const button = (name, where = page) => where.getByRole("button", { name, exact: true });
  const choose = async (where, label, option) => {
    await where.getByRole("button", { name: new RegExp("^" + label + ":") }).click();
    await button(option, where.getByTestId("rule-select-options")).click();
  };
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const valueOf = (where, name) => where.getByRole("textbox", { name, exact: true }).inputValue();
  const seed = async (settings, templates) => {
    await page.evaluate(({ keys, values }) => keys.forEach((key, i) => localStorage.setItem(key, JSON.stringify(values[i]))),
      { keys, values: [settings, templates] });
    await page.reload();
  };
  try {
    const target = { id: "alerts", kind: "webhook", url: "https://example.invalid" };
    const action = { type: "notify", text: "sample", target: target.id };
    const settings = { targets: [target], rules: [] };
    const openTargets = async () => {
      await page.getByRole("radio", { name: /^动作与目标 / }).click();
      return button("通知与 MCP");
    };
    await seed(settings, { definitionVersion: 999, templates: [{ id: "notify", name: "Notify", action }] });
    const locked = await openTargets();
    results.push({ name: "高版本动作库不可读时禁用目标管理", status: (await locked.isDisabled()) ? "passed" : "failed" });

    await seed({ ...settings, actionLists: [{ id: "shared", name: "Shared", revision: 1, actions: [action] }] }, { templates: [] });
    await (await openTargets()).click();
    const targets = page.getByRole("dialog", { name: "通知目标和 MCP 服务" });
    await button("移除目标", targets).click();
    await button("保存目标", targets).click();
    await page.waitForFunction(key => !document.querySelector('[role="dialog"]') || document.querySelector('[role="dialog"] [role="alert"]') ||
      !JSON.parse(localStorage.getItem(key)).targets.length, storage, { timeout: 3000 });
    const preserved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)).targets[0]?.id, storage);
    results.push({ name: "未被规则使用的共享链仍可阻止删除引用目标",
      status: preserved === target.id && await targets.getByRole("alert").count() > 0 ? "passed" : "failed" });

    await seed({}, { templates: [] });
    await button("新增规则").first().click();
    const create = page.getByRole("dialog", { name: "新增规则" });
    await choose(create, "触发时机", "轮次成功后");
    await create.getByRole("textbox", { name: "规则标识", exact: true }).fill("scoped");
    await create.getByRole("textbox", { name: "会话引擎范围" }).fill("claude");
    await button("工作区范围", create).click();
    await create.getByRole("checkbox", { name: "预览工作区" }).click();
    await button("工作区范围", create).click();
    await choose(create, "触发时机", "轮次失败后");
    assert(!await create.getByRole("checkbox", { name: "启用规则" }).isChecked(), "首次切换失败规则后自动启用");
    assert(await valueOf(create, "规则标识") === "scoped", "首次切换失败规则后丢失标识");
    await create.getByRole("textbox", { name: "值", exact: true }).last().fill("test_error");
    await button("添加到草稿", create).click();
    await button("保存规则").click();
    await button("编辑规则列表").waitFor();
    const scoped = await page.evaluate(key => JSON.parse(localStorage.getItem(key)).rules.find(r => r.id === "scoped"), storage);
    assert(scoped && !scoped.enabled && JSON.stringify(scoped.workspaceIds) === '["preview-workspace"]' &&
      scoped.conditions.every(group => group.some(test => test.field === "provider" && test.op === "equal" && test.value === "claude")),
      "首次切换失败规则后保存未保留工作区或引擎范围");
    results.push({ name: "仅修改范围时切换失败规则保留启用状态、标识、工作区和引擎", status: "passed" });
    return results;
  } finally {
    await page.evaluate(({ keys, previous }) => keys.forEach((key, i) =>
      previous[i] === null ? localStorage.removeItem(key) : localStorage.setItem(key, previous[i])), { keys, previous });
    await page.reload();
  }
}
