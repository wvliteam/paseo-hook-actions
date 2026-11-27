// Open the H5 settings preview, then run this file with playwright-cli run-code.
async page => {
  const key = "paseo-recovery-h5-preview-v1";
  const original = await page.evaluate(k => localStorage.getItem(k), key);
  try {
    const next = { id: "future-rule", definitionVersion: 12, nextCondition: { raw: [1,2] } };
    await page.evaluate(({key, next}) => { localStorage.setItem(key, JSON.stringify({rules: [next, {
      id: "ordinary", enabled: true, providers: ["*"], trigger: { errorCodes: ["limit"], messageContains: [] },
      actions: [{type:"continue",prompt:"continue"}] }]})) }, {key,next});
    await page.reload();
    await page.getByText(/已保留以下不兼容配置.*future-rule.*v12/).waitFor();
    await page.getByRole("button", {name:"编辑规则列表",exact:true}).click();
    await page.getByRole("checkbox", {name:"启用规则 ordinary",exact:true}).click();
    await page.getByRole("button", {name:"保存更改",exact:true}).click();
    await page.getByRole("button", {name:"编辑规则列表",exact:true}).waitFor();
    const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)),key);
    if (JSON.stringify(saved.rules[0]) !== JSON.stringify(next) || saved.rules[1].enabled) throw new Error("future entry changed or ordinary rule was not saved");
    await page.evaluate(key => localStorage.setItem(key,JSON.stringify({definitionVersion:22,rules:"future document"})),key);
    await page.reload();
    await page.getByRole("alert").filter({hasText:/目录版本 v22/}).waitFor();
    if (await page.getByRole("button", {name:"编辑规则列表",exact:true}).count()) throw new Error("future document is editable");
    return [{name:"混合目录保存保留原始项目",status:"passed"},{name:"未知文档版本只读显示",status:"passed"}];
  } finally {
    await page.evaluate(([k, raw]) => { if (raw === null) localStorage.removeItem(k); else localStorage.setItem(k, raw); }, [key, original]);
    await page.reload();
  }
}
