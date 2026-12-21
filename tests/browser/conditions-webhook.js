async page => {
  const preview = new URL("/?lang=en", page.url()).href;
  const keys=["paseo-recovery-h5-preview-v1","paseo-action-templates-h5-preview-v1"];
  const original=await page.evaluate(keys=>keys.map(key=>localStorage.getItem(key)),keys);
  const button=(root,name)=>root.getByRole("button",{name,exact:typeof name==="string"});
  const input=(root,name)=>root.getByRole("textbox",{name,exact:true});
  const check=(value,message)=>{if(!value)throw new Error(message);};
  const results=[];
  const pick=async(root,label,choice)=>{
    await button(root,new RegExp("^"+label+"[:：]")).click();
    await button(root.getByTestId("rule-select-options"),choice).click();
  };
  try{
    await page.goto(preview);
    await page.evaluate(keys=>{
      localStorage.setItem(keys[0],JSON.stringify({rules:[{id:"operators",enabled:true,providers:["*"],conditions:[[{field:"provider",op:"in",value:["codex","claude"]},{field:"error.code",op:"exists",value:""}]],trigger:{errorCodes:[],messageContains:[]},actions:[{type:"note",text:"保存规则",stepId:"note"}]}],hookRules:[],targets:[],actionLists:[]}));
      localStorage.setItem(keys[1],JSON.stringify({templates:[]}));
    },keys);
    await page.reload();
    await button(page,"Edit rule list").click();
    await button(page,"Edit rule operators").click();
    const edit=page.getByRole("dialog",{name:"Edit rule",exact:true});
    check(await input(edit,"Candidate values 1").inputValue()==="codex","in candidates not editable");
    check(await input(edit,"Candidate values 2").inputValue()==="claude","second candidate lost");
    check(await edit.getByRole("button",{name:/^Comparison: Exists$/}).count()===1,"presence operator missing");
    await input(edit,"Candidate values 2").fill("用户引擎");
    await button(edit,"Update draft").click();
    await button(page,"Save rules").click();
    await button(page,"Edit rule list").waitFor();
    const rule=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)).rules[0],keys[0]);
    check(rule.definitionVersion===2 && rule.conditions[0][0].value[1]==="用户引擎" && rule.conditions[0][1].op==="exists","new operators did not round-trip with version marker");
    results.push({name:"失败字段in候选列表与exists在英文编辑器显示、修改、版本化保存",status:"passed"});
    await page.getByRole("radio", { name: /^Actions & targets / }).click();
    await button(page,"Notifications & MCP").click();
    const targets=page.getByRole("dialog",{name:"Notification targets and MCP servers",exact:true});
    await button(targets,"Register target").click();
    const privateNetwork = targets.getByRole("checkbox", {
      name: "Allow access to local and private network addresses",
      exact: true,
    });
    await privateNetwork.waitFor();
    check(!await privateNetwork.isChecked(), "private-network opt-in should start disabled");
    await targets.getByText(/Validation does not resolve DNS names/).waitFor();
    const targetId = "formats";
    await input(targets, "Target ID").fill(targetId);
    await input(targets,"Server URL (HTTP/HTTPS)").fill("https://example.invalid/hooks");
    await button(targets,/^Request method[:：]/).click();
    await targets.getByTestId("rule-select-options").waitFor();
    for(const method of ["POST","PUT","PATCH","GET","HEAD","DELETE","OPTIONS"]) check(await button(targets.getByTestId("rule-select-options"),method).count()===1,"method missing: "+method);
    await button(targets.getByTestId("rule-select-options"),"DELETE").click();
    await pick(targets,"Body format","Plain text");
    await input(targets,"Body (text, optional)").fill("保存规则 {{text}}");
    const sendTest = button(targets, "Send test notification");
    const testSuccess = targets.getByText(/Preview test succeeded/);
    await sendTest.click();
    await testSuccess.waitFor();
    await privateNetwork.press("Space");
    check(await privateNetwork.isChecked(), "Space should enable the private-network opt-in");
    await testSuccess.waitFor({ state: "hidden" });
    await sendTest.click();
    await testSuccess.waitFor();
    await pick(targets,"Body format","URL-encoded form");
    await input(targets,"Body (form JSON, optional)").waitFor();
    await targets.getByText(/Preview test succeeded/).waitFor({state:"hidden"});
    check(await targets.getByText(/Preview test succeeded/).count()===0,"format change left old test result valid");
    await input(targets,"Body (form JSON, optional)").fill('{"user":"取消","tags":["a","b"]}');
    await pick(targets,"Request method","GET");
    check(await input(targets,"Body (form JSON, optional)").count()===0,"GET still offered a request body");
    await pick(targets,"Request method","DELETE");
    await pick(targets,"Body format","URL-encoded form");
    await input(targets,"Body (form JSON, optional)").fill('{"user":"取消","tags":["a","b"]}');
    await button(targets,"Save target").click();
    await targets.waitFor({state:"hidden"});
    const readSettings = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), keys[0]);
    const findTarget = settings => {
      const target = settings.targets.find(candidate => candidate.id === targetId);
      check(target, "the formats target is missing from saved settings");
      return target;
    };
    const saved = await readSettings();
    const savedTarget = findTarget(saved);
    check(saved.definitionVersion === 3, "private-network opt-in should mark the settings document v3");
    check(savedTarget.allowPrivateNetwork === true, "private-network opt-in was not saved");
    check(savedTarget.method === "DELETE", "request method changed on save");
    check(savedTarget.bodyFormat === "form", "body format changed on save");
    check(savedTarget.body.user === "取消", "user body changed on save");

    await button(page, "Notifications & MCP").click();
    await privateNetwork.waitFor();
    check(await privateNetwork.isChecked(), "private-network opt-in was not restored");
    await privateNetwork.click();
    check(!await privateNetwork.isChecked(), "click should disable the private-network opt-in");
    const address = input(targets, "Server URL (HTTP/HTTPS)");
    await address.fill("http://localhost/hooks");
    await button(targets, "Save target").click();
    await targets.getByTestId("rule-editor-error-details").getByText(/To use a local or private hostname/).waitFor();
    const unchanged = await readSettings();
    const unchangedTarget = findTarget(unchanged);
    check(unchanged.definitionVersion === saved.definitionVersion, "a rejected edit changed the document version");
    check(unchangedTarget.url === savedTarget.url, "a rejected URL was saved");
    check(unchangedTarget.allowPrivateNetwork === true, "a rejected edit changed consent");
    await address.fill(savedTarget.url);
    await button(targets, "Save target").click();
    await targets.waitFor({ state: "hidden" });
    const savedWithoutPrivateNetwork = await readSettings();
    const publicTarget = findTarget(savedWithoutPrivateNetwork);
    check(!Object.hasOwn(publicTarget, "allowPrivateNetwork"), "the disabled opt-in should be omitted on save");
    check(savedWithoutPrivateNetwork.definitionVersion === 2, "the remaining Webhook options should require v2 after disabling private access");
    results.push({name:"Webhook 方法、请求体和私有网络访问可编辑，测试结果随配置失效，保存按需使用 v2 或 v3",status:"passed"});
    return results;
  }finally{
    await page.evaluate(({keys,original})=>keys.forEach((key,i)=>original[i]===null?localStorage.removeItem(key):localStorage.setItem(key,original[i])),{keys,original});
    await page.goto(preview);
  }
}
