// Exercise the real event editor, shared field catalog, preview storage and dry-run.
async page => {
  page.setDefaultTimeout(6000);
  const button = name => page.getByRole("button", { name, exact: true });
  const choose = async (label, value) => {
    await page.getByRole("button", { name: new RegExp("^" + label + ":") }).click();
    await page.getByTestId("rule-select-options").getByRole("button", { name:value, exact:true }).click();
  };
  const key = "paseo-recovery-h5-preview-v1";
  const viewport = page.viewportSize();
  await button("重置演示").click();
  try {
    await page.evaluate(key => {
      localStorage.setItem("paseo-action-templates-h5-preview-v1", JSON.stringify({ templates: [
        { name: "记录工具名", action: { type:"note", text:"", params:{ text:{kind:"field",fieldId:"tool.name"} } } },
      ] }));
      const config = JSON.parse(localStorage.getItem(key));
      config.hookRules = [{ id:"typed-event", event:"permission", enabled:true, providers:["*"], tests:[[{field:"request.hasOptions",op:"equal",value:true}]], actions:[{type:"note", text:"note"}] }];
      localStorage.setItem(key, JSON.stringify(config));
    }, key);
    await page.reload();
    await page.setViewportSize({width:1050,height:900});
    await button("编辑规则列表").click();
    await button("其他事件规则（1）").click();
    await page.getByRole("button",{name:/^typed-event · /}).click();
    await choose("条件值","无选项");
    await choose("执行动作", "记录工具名");
    if (await page.getByRole("textbox", { name:"备注文本", exact:true }).count()) throw new Error("规则中出现可编辑的备注参数");
    await button("应用到草稿").click();
    await button("保存规则").click();
    await button("编辑规则列表").waitFor();
    const cfg = await page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);
    const rule=cfg.hookRules[0];
    if(rule.tests[0][0].value !== false || !rule.actions[0].shortcutId || rule.actions[0].params?.text?.fieldId !== "tool.name") throw new Error("typed values lost during save");
    await page.setViewportSize({width:375,height:820});
    await button("预览匹配").click();
    await choose("预览时机","请求待处理时");
    await choose("请求种类","工具权限");
    await choose("请求提供选项.*","无选项");
    await page.getByRole("textbox",{name:"工具名",exact:true}).fill("fixture-tool");
    await page.getByText(/1\. .*fixture-tool/).waitFor();
    await page.reload();
    await page.evaluate(k => {
      const config = JSON.parse(localStorage.getItem(k));
      config.rules = [{ id:"typed-failure", enabled:true, providers:["*"], trigger:{}, conditions:[[
        { field:"agent.background", op:"equal", value:true }, { field:"outcome.kind", op:"in", value:["failed"] },
      ]], actions:[{ type:"note", text:"typed" }] }];
      localStorage.setItem(k, JSON.stringify(config));
    }, key);
    await page.reload();
    await button("编辑规则列表").click();
    await button("编辑规则 typed-failure").click();
    await choose("值", "普通会话");
    await page.getByRole("checkbox", { name: "已取消", exact: true }).click();
    await button("更新草稿").click();
    await button("保存规则").click();
    await button("编辑规则列表").waitFor();
    const conditions = await page.evaluate(k => JSON.parse(localStorage.getItem(k)).rules[0].conditions[0], key);
    if (conditions[0].value !== false || JSON.stringify(conditions[1].value) !== '["failed","canceled"]')
      throw new Error("失败规则的布尔值或枚举数组未按类型保存");
    await button("编辑规则列表").click();
    await button("编辑规则 typed-failure").click();
    await page.getByRole("button", {name:/^值:.*普通会话/}).waitFor();
    await page.getByRole("checkbox", { name: "已取消", exact: true }).waitFor();
    return [{name:"事件字段作为动作参数、布尔条件保存后仍保留类型",status:"passed"},
      {name:"窄屏试跑以已登记字段解析出同一备注正文",status:"passed"},
      {name:"失败规则重开后保留布尔 false 和枚举多选数组",status:"passed"}];
  } finally {
    if(viewport) await page.setViewportSize(viewport);
    await page.reload();
    await button("重置演示").click();
  }
}
