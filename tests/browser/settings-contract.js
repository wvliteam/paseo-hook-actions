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

    const existingId = "failure-recovery";
    await seed({ rules: [{
      id: existingId, enabled: false, providers: ["*"], trigger: { errorCodes: ["test_error"], messageContains: [] },
      actions: [{ type: "note", text: "existing rule" }],
    }] }, { templates: [] });
    await button("新增规则").first().click();
    const create = page.getByRole("dialog", { name: "新增规则" });
    const details = button("规则标识与备注", create);
    const id = create.getByRole("textbox", { name: "规则标识", exact: true });
    const notes = create.getByRole("textbox", { name: "规则备注", exact: true });
    await create.getByRole("textbox", { name: "规则名称", exact: true }).waitFor();
    assert(!await id.count() && !await notes.count() && await details.getAttribute("aria-expanded") === "false",
      "新建规则应默认显示名称并折叠规则标识与备注");
    await details.click();
    const generatedId = await id.inputValue();
    assert(generatedId.includes("failure") && generatedId !== existingId,
      "自动生成的失败规则标识应包含触发时机语义并避开已有标识");
    await details.click();
    await choose(create, "触发时机", "轮次成功后");
    await details.click();
    assert((await id.inputValue()).includes("completed"), "首次切换时机后自动标识应反映新的触发时机");
    await id.fill("scoped");
    const engine = name => create.getByRole("checkbox", { name, exact: true });
    const allEngines = engine("全部引擎 (*)");
    const claude = engine("claude");
    const codex = engine("codex");
    assert(await allEngines.isChecked(), "新建事件规则应默认选择全部引擎");
    const addRule = button("添加到草稿", create);
    const footer = create.getByTestId("rule-editor-footer");
    const customProvider = create.getByRole("textbox", { name: "自定义会话引擎", exact: true });
    assert(!await addRule.isDisabled(), "默认事件草稿应可添加");
    await customProvider.fill("pending-engine");
    assert(await addRule.isDisabled(), "未添加的自定义引擎不得按全部引擎保存");
    await footer.getByText(/请先点击“添加引擎”/).waitFor();
    await choose(create, "触发时机", "轮次开始时");
    assert(!await addRule.isDisabled(), "其他时机尚未添加的引擎不应阻止当前草稿");
    await choose(create, "触发时机", "轮次成功后");
    assert(await customProvider.inputValue() === "pending-engine" && await addRule.isDisabled(),
      "切回原时机应保留尚未添加的引擎并继续阻止提交");
    await customProvider.fill("");
    assert(!await addRule.isDisabled(), "清空未添加的引擎后应恢复提交");

    await button("添加匹配条件", create).click();
    await choose(create, "比较方式", "有此字段");
    await choose(create, "字段", "自定义元数据字段…");
    await create.getByRole("textbox", { name: "自定义元数据键", exact: true }).fill("pendingField");
    assert(await addRule.isDisabled(), "未应用自定义条件字段时不得添加规则");
    await footer.getByText(/请先点击“使用此字段”/).waitFor();
    await button("删除条件", create).click();
    assert(!await addRule.isDisabled(), "删除未应用的条件后应恢复提交");

    await claude.click();
    await codex.click();
    assert(!await allEngines.isChecked() && await claude.isChecked() && await codex.isChecked(),
      "具体引擎应支持多选并与全部引擎互斥");
    await customProvider.fill("local-engine, custom-engine");
    assert(await addRule.isDisabled(), "新增自定义引擎尚未应用时应禁止提交");
    await button("添加引擎", create).click();
    assert(!await addRule.isDisabled(), "应用自定义引擎后应恢复提交");
    const customEngine = engine("local-engine");
    const secondCustomEngine = engine("custom-engine");
    assert(await customEngine.isChecked() && await secondCustomEngine.isChecked(),
      "多个以逗号分隔的自定义引擎应全部选中");
    await customEngine.click();
    assert(!await customEngine.count() || !await customEngine.isChecked(), "点击自定义引擎应移除它");
    await allEngines.click();
    assert(await allEngines.isChecked() && !await claude.isChecked() && !await codex.isChecked(),
      "选择全部引擎应清除具体引擎");
    assert(!await secondCustomEngine.count() || !await secondCustomEngine.isChecked(),
      "选择全部引擎应清除自定义引擎");
    await claude.click();
    await claude.click();
    await create.getByText("请填写会话引擎范围（填写 * 表示全部）。", { exact: true }).waitFor();
    assert(!await allEngines.isChecked() && !await claude.isChecked(),
      "移除最后一个具体引擎后应提示用户选择范围");
    assert(await button("添加到草稿", create).isDisabled(), "引擎范围为空时不得添加规则");
    await claude.click();
    await button("工作区范围", create).click();
    await create.getByRole("checkbox", { name: "预览工作区" }).click();
    await button("工作区范围", create).click();
    await choose(create, "触发时机", "轮次失败后");
    assert(!await create.getByRole("checkbox", { name: "启用规则" }).isChecked(), "首次切换失败规则后自动启用");
    if (await details.getAttribute("aria-expanded") === "false") await details.click();
    assert(await valueOf(create, "规则标识") === "scoped", "首次切换失败规则后丢失标识");
    await create.getByRole("textbox", { name: "值", exact: true }).last().fill("test_error");
    await button("添加到草稿", create).click();
    await button("保存规则").click();
    await button("编辑规则列表").waitFor();
    const scoped = await page.evaluate(key => JSON.parse(localStorage.getItem(key)).rules.find(r => r.id === "scoped"), storage);
    assert(scoped && !scoped.enabled && JSON.stringify(scoped.workspaceIds) === '["preview-workspace"]' &&
      scoped.conditions.every(group => group.some(test => test.field === "provider" && test.op === "equal" && test.value === "claude")),
      "首次切换失败规则后保存未保留工作区或引擎范围");

    await button("查看规则 " + existingId).click();
    const edit = page.getByRole("dialog", { name: "编辑规则" });
    const update = button("更新草稿", edit);
    await edit.getByRole("textbox", { name: "规则名称", exact: true }).fill("Updated rule");
    await choose(edit, "字段", "自定义元数据字段…");
    await edit.getByRole("textbox", { name: "自定义元数据键", exact: true }).fill("myField");
    assert(await update.isDisabled(), "现有规则不应在未应用自定义条件字段时提交其他修改");
    await edit.getByTestId("rule-editor-footer").getByText(/请先点击“使用此字段”/).waitFor();
    await choose(edit, "字段", "错误码");
    assert(!await update.isDisabled(), "重新选择原字段后应恢复提交");
    await update.click();
    await button("保存规则").click();
    await button("编辑规则列表").waitFor();
    const updated = await page.evaluate(key => JSON.parse(localStorage.getItem(key)).rules.find(rule => rule.id === "failure-recovery"), storage);
    assert(updated.displayName === "Updated rule" && updated.trigger.errorCodes.includes("test_error"),
      "恢复原字段后保存其他修改失败");
    results.push({ name: "规则编辑不丢弃未应用的引擎与自定义字段，切换时机或删除条件后仍可提交有效草稿", status: "passed" });
    return results;
  } finally {
    await page.evaluate(({ keys, previous }) => keys.forEach((key, i) =>
      previous[i] === null ? localStorage.removeItem(key) : localStorage.setItem(key, previous[i])), { keys, previous });
    await page.reload();
  }
}
