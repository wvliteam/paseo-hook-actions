// Run against the H5 preview using playwright-cli run-code --filename.
async page => {
  const button = (root, name) => root.getByRole("button", { name, exact: typeof name === "string" });
  const openTab = name => page.getByRole("radio", { name }).click();
  const box = (root, name) => root.getByRole("textbox", { name, exact: true });
  const dialog = name => page.getByRole("dialog", { name, exact: true });
  const libraryKey = "paseo-action-templates-h5-preview-v1";
  const settingsKey = "paseo-recovery-h5-preview-v1";
  const read = key => page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
  const table = page.getByRole("table", { name: "已保存动作列表" });
  const pick = async (root, label, name) => {
    const trigger = button(root, new RegExp("^" + label + "[:：]"));
    await trigger.first().click();
    await button(root.getByTestId("rule-select-options"), name).click();
  };
  const saveAction = async edit => {
    await button(edit, "保存动作").click();
    await edit.waitFor({ state: "hidden" });
  };
  const saveRules = async () => {
    await button(page, "保存规则").click();
    await button(page, "编辑规则列表").waitFor();
  };
  const bind = async (rule, name) => {
    if (await button(rule, /^执行动作[:：]/).count()) await pick(rule, "执行动作", name);
    else {
      await button(rule, "＋ 添加动作").click();
      await button(rule.getByTestId("rule-select-options"), name).click();
    }
    if (await box(rule, "提示内容").count() || await button(rule, /^完成条件[:：]/).count()) throw new Error("绑定步骤仍提供内置动作参数编辑");
  };
  const name = "失败后复盘";
  const renamed = "失败复盘（团队）";
  const id = "shortcut-rule";
  const viewport = page.viewportSize();
  await button(page, "重置演示").click();
  try {
    await page.setViewportSize({ width: 1080, height: 900 });
    await openTab(/^动作与目标 /);
    await button(page, "新建动作").click();
    const create = dialog("新建动作");
    await button(create, /^动作类型:/).click();
    const kinds = create.getByTestId("rule-select-options");
    for (const kind of ["压缩上下文", "发送提示", "发送接续提示", "添加时间线备注", "发送通知", "应答工具权限", "追加启动说明", "设置环境变量", "添加 MCP 服务", "添加会话信息工具", "更新元数据"]) {
      await button(kinds, kind).waitFor();
    }
    await button(kinds, "发送提示").click();
    await box(create, "动作名称").fill("未填写参数");
    await box(create, "提示内容").fill("");
    if (await button(create, "保存动作").isEnabled()) await button(create, "保存动作").click();
    if (!await create.isVisible() || (await read(libraryKey)).templates.some(t => t.name === "未填写参数")) throw new Error("缺参数的动作被保存");
    await box(create, "动作名称").fill(name);
    await box(create, "提示内容").fill("核查当前失败原因");
    const promptSource = create.getByRole("radiogroup", { name: "提示内容：值来源" });
    await promptSource.getByRole("radio", { name: "文本模板", exact: true }).click();
    const appendField = button(create, "追加字段");
    for (let index = 0; index < 2; index++) {
      await appendField.click();
      const fieldMenu = create.getByTestId("rule-select-options");
      await fieldMenu.waitFor();
      if (await fieldMenu.locator('[aria-selected="true"]').count()) throw new Error("追加字段菜单不应有已选项");
      await button(fieldMenu, "会话引擎").click();
      await fieldMenu.waitFor({ state: "hidden" });
    }
    if (await box(create, "提示内容").inputValue() !== "核查当前失败原因{{provider}}{{provider}}") {
      throw new Error("连续追加字段未保留文本或字段");
    }
    await promptSource.getByRole("radio", { name: "固定值", exact: true }).click();
    await box(create, "提示内容").fill("核查当前失败原因");
    await saveAction(create);
    await page.reload();
    await openTab(/^动作与目标 /);
    const initial = (await read(libraryKey)).templates.find(t => t.name === name);
    if (!initial?.id) throw new Error("新动作缺少稳定标识");
    const row = table.getByRole("row").filter({ has: button(page, "编辑动作 " + name) });
    const headers = table.getByRole("columnheader");
    const cells = row.getByRole("cell");
    if (await headers.count() !== 4 || await cells.count() !== 4) throw new Error("桌面动作表列数错误");
    for (let i = 0; i < 4; i++) {
      const a = await headers.nth(i).boundingBox(), b = await cells.nth(i).boundingBox();
      if (!a || !b || Math.abs(a.x - b.x) > 1 || Math.abs(a.width - b.width) > 1) throw new Error("动作表头与正文未对齐");
    }
    await openTab(/^规则 /);
    await button(page, "新增规则").click();
    const add = dialog("新增规则");
    await button(add, "规则标识与备注").click();
    await box(add, "规则标识").fill(id);
    await box(add, "值").fill("network");
    await bind(add, name);
    await button(add, "添加到草稿").click();
    await add.waitFor({ state: "hidden" });
    await saveRules();
    const binding = (await read(settingsKey)).rules.find(r => r.id === id)?.actions[0];
    if (!binding?.stepId || binding.shortcutId !== initial.id) throw new Error("规则未持久化动作引用");
    await openTab(/^动作与目标 /);
    await button(row, "编辑动作 " + name).click();
    const edit = dialog("编辑动作");
    await pick(edit, "动作类型", "追加启动说明");
    await box(edit, "启动说明").fill("仅用于启动");
    await button(edit, "保存动作").click();
    await edit.getByRole("alert").waitFor();
    const protectedAction = (await read(libraryKey)).templates.find(t => t.id === initial.id);
    if (protectedAction?.action.type !== "prompt") throw new Error("不兼容的编辑改坏了已绑定规则");
    await button(edit, "取消").click();
    await button(edit, "放弃更改").click();
    await edit.waitFor({ state: "hidden" });
    await button(row, "编辑动作 " + name).click();
    await box(edit, "动作名称").fill(renamed);
    await box(edit, "提示内容").fill("核查网络后重试");
    await saveAction(edit);
    await page.reload();
    const updated = (await read(libraryKey)).templates.find(t => t.name === renamed);
    if (updated?.id !== initial.id || updated.action.prompt !== "核查网络后重试") throw new Error("动作编辑丢失了固定参数或绑定标识");
    await button(page, "编辑规则列表").click();
    await button(page, "编辑规则 " + id).click();
    const reopen = dialog("编辑规则");
    await button(reopen, "执行动作: " + renamed).waitFor();
    await reopen.getByText(/核查网络后重试/).first().waitFor();
    if (await box(reopen, "提示内容").count()) throw new Error("规则仍能覆盖固定动作的 Prompt");
    await button(reopen, "取消").click();
    await button(page, "退出编辑").click();
    await openTab(/^动作与目标 /);
    await button(page, "删除动作 " + renamed).click();
    const remove = dialog("删除动作");
    if (await button(remove, "确认删除").isEnabled()) await button(remove, "确认删除").click();
    await remove.getByText(/引用|正在使用|仍在使用/).first().waitFor();
    if (!(await read(libraryKey)).templates.some(t => t.id === initial.id)) throw new Error("无法保护正在被规则引用的动作");
    await button(remove, "取消").click();
    await page.setViewportSize({ width: 375, height: 820 });
    const narrow = table.getByRole("row").filter({ has: button(page, "编辑动作 " + renamed) });
    const info = narrow.getByRole("cell").first();
    await info.getByText(renamed, { exact: true }).waitFor();
    await info.getByText(/核查网络后重试/).first().waitFor();
    const actionsBox = await button(narrow, "编辑动作 " + renamed).boundingBox(), tableBox = await table.boundingBox();
    if (!actionsBox || !tableBox || actionsBox.x + actionsBox.width > tableBox.x + tableBox.width || tableBox.x + tableBox.width > 375) throw new Error("窄屏快捷动作表超出视口");
    await openTab(/^规则 /);
    await button(page, "编辑规则列表").click();
    await button(page, "删除规则 " + id).click();
    await saveRules();
    await openTab(/^动作与目标 /);
    await button(page, "删除动作 " + renamed).click();
    await button(remove, "确认删除").click();
    await remove.waitFor({ state: "hidden" });
    if ((await read(libraryKey)).templates.some(t => t.id === initial.id)) throw new Error("解除引用后仍无法删除动作");

    // Historical parameter presets may have omitted required fields. Repair one in the real editor.
    await button(page, "通知与 MCP").click();
    const targetDialog = dialog("通知目标和 MCP 服务");
    await button(targetDialog, "登记目标").click();
    await box(targetDialog, "目标标识").fill("team");
    await box(targetDialog, "服务地址（HTTP/HTTPS）").fill("https://example.test/team");
    await button(targetDialog, "保存目标").click();
    await targetDialog.waitFor({ state: "hidden" });
    if (!(await read(settingsKey)).targets.some(t => t.id === "team" && t.kind === "webhook")) throw new Error("首个通知目标未保存");
    await page.evaluate(key => {
      localStorage.setItem(key, JSON.stringify({ templates: [{ name: "旧通知", action: { type: "notify", text: "请检查", target: "" } }] }));
    }, libraryKey);
    await page.reload();
    await openTab(/^动作与目标 /);
    await table.getByText(/待补全/).first().waitFor();
    await button(table, "编辑动作 旧通知").click();
    await pick(edit, "通知目标", "team");
    await saveAction(edit);
    await page.reload();
    await openTab(/^动作与目标 /);
    const repaired = (await read(libraryKey)).templates.find(t => t.name === "旧通知");
    if (repaired?.action.target !== "team" || await table.getByText(/待补全/).count()) throw new Error("旧动作未完成修复");
    await page.evaluate(key => {
      localStorage.setItem(key, JSON.stringify({ templates: [{
        id: "field-draft", name: "字段草稿", action: { type: "prompt", prompt: "", params: { prompt: { kind: "field", fieldId: "provider" } } },
      }] }));
    }, libraryKey);
    await page.reload();
    await openTab(/^动作与目标 /);
    await button(table, "编辑动作 字段草稿").click();
    await pick(edit, "选择字段", "自定义元数据字段…");
    const custom = box(edit, "自定义元数据键");
    await custom.fill("customField");
    if (!await button(edit, "保存动作").isDisabled()) throw new Error("动作未采用的自定义字段应阻止保存");
    await edit.getByTestId("rule-editor-footer").getByText(/请先点击“使用此字段”/).waitFor();
    await page.keyboard.press("Escape");
    await edit.getByTestId("modal-discard-confirm").waitFor();
    await button(edit, "继续编辑").click();
    if (await custom.inputValue() !== "customField") throw new Error("命名动作未采用的字段名被丢弃");
    await pick(edit, "选择字段", "会话引擎");
    if (await button(edit, "保存动作").isDisabled()) throw new Error("重新选择原字段后应恢复保存");
    await button(edit, "取消").click();
    await edit.waitFor({ state: "hidden" });
    await button(table, "编辑动作 字段草稿").click();
    await pick(edit, "选择字段", "自定义元数据字段…");
    if (await custom.inputValue() !== "") throw new Error("撤回自定义字段后，同一命名动作重开应无旧输入");
    await custom.fill("adoptedField");
    await button(edit, "使用此字段").click();
    await button(edit, /^选择字段:.*adoptedField/).waitFor();
    if (await button(edit, "保存动作").isDisabled()) throw new Error("应用自定义字段后应恢复保存");
    await pick(edit, "选择字段", "会话引擎");
    await button(edit, "取消").click();
    await edit.waitFor({ state: "hidden" });
    return [
      { name: "命名动作未采用的自定义字段拦截退出，继续编辑后保留，撤回时恢复干净", status: "passed" },
      { name: "动作管理校验固定参数，保存后生成稳定标识", status: "passed" },
      { name: "规则按标识绑定，改名和参数更新后继续生效，规则内无法覆盖参数", status: "passed" },
      { name: "已引用动作阻止删除，删除引用规则后允许删除", status: "passed" },
      { name: "旧模板缺失参数可修复，桌面和窄屏动作表可操作", status: "passed" },
    ];
  } finally {
    if (viewport) await page.setViewportSize(viewport);
    await page.reload();
    await button(page, "重置演示").click();
  }
}
