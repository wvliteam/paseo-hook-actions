async page => {
  const preview = page.url();
  const viewport = page.viewportSize();
  const settingsModule = await page.evaluate(() => performance.getEntriesByType("resource").find(entry => new URL(entry.name).pathname.endsWith("/client/settings.tsx"))?.name);
  if (!settingsModule) throw new Error("Open the settings preview first");
  const fixture = new URL("../tests/browser/fixtures/status-host.jsx", settingsModule).href;
  const adapters = /(settings-store|host-ui)[.]tsx/;
  const harness = new URL("/status-panel-test.html", preview).href;
  const button = name => page.getByRole("button", {name, exact: typeof name === "string"});
  const check = (value, message) => { if (!value) throw new Error(message); };
  const results = [];
  let success = false;
  try {
    await page.route(adapters, route => route.fulfill({contentType:"text/javascript", body: "export * from " + JSON.stringify(fixture)}));
    const html = '<meta charset="utf-8"><div id="root"></div><script type="module">import {host} from ' + JSON.stringify(fixture) + '; window.host=host; host.history=Array.from({length:225},(_,i)=>({id:"history-"+i,ruleId:"rule-"+i,event:i===0?"permission":"completed",source:"event",startedAt:100000-i,updatedAt:100000-i,reason:"提交结果待确认",state:"pending",steps:[]})); host.history[0].permission={requestId:"保存规则",decision:"deny",submission:"accepted",final:{behavior:"deny",selectedActionId:"取消"}}; host.open("A","en");</script>';
    await page.route(harness, route => route.fulfill({contentType:"text/html", body: html}));
    await page.goto(harness);
    await page.waitForFunction(()=>window.host?.requests.length>=1);
    await page.evaluate(()=>window.host.requests[0].resolve({agentId:"A",incidentId:"",phase:"idle",updatedAt:1,reason:"ready"}));
    await button(/rule-0 ·/).waitFor();
    for(let i=0;i<11;i++) {
      await button("Load more records").click();
      await button(new RegExp("rule-"+Math.min((i+2)*20-1,224)+" ·")).waitFor();
    }
    check(await button(/rule-224 ·/).count()===1,"records after 200 were inaccessible");
    check(await button("Load more records").count()===0,"terminal page still offers loading");
    results.push({name:"真实历史面板持续游标加载225条，突破200条累计上限",status:"passed"});
    await button(/rule-0 ·/).click();
    const detail = await page.locator("body").innerText();
    check(detail.includes("Request 保存规则"), "missing English permission detail: " + detail.slice(0,3500));
    check(detail.includes("Final request result deny · 取消 (responder unknown)"),"permission result or user option ID changed: " + detail.slice(0,3500));
    await page.evaluate(()=>window.host.setLanguage("zh-CN"));
    await page.getByRole("button", { name: "全部", exact: true, pressed: true }).waitFor();
    check(await button(/rule-224 ·/).count()===1,"language change lost loaded pages or all filter");
    await page.getByText("请求 保存规则", {exact:false}).waitFor();
    await page.evaluate(()=>window.host.setLanguage("en"));
    await page.getByRole("button", { name: "All", exact: true, pressed: true }).waitFor();
    check(await page.locator('button[aria-pressed="true"]').count() === 2,
      "selected event and state filters must expose pressed state to assistive technology");
    results.push({name:"历史语言切换保留分页和all筛选，权限结果标签翻译而用户ID保留原文",status:"passed"});
    await button("Reload original record").click();
    await button(/rule-224 ·/).waitFor({state:"hidden"});
    await button(/rule-0 ·/).waitFor();
    check(await button(/rule-224 ·/).count()===0,"rebuild did not reset to page one");
    check(await page.evaluate(()=>window.host.historyCalls.some(input=>input.rebuild===true && input.cursor===undefined)),"rebuild RPC flag was missing");

    results.push({name:"原始记录重读使用rebuild绕过缓存并重置游标",status:"passed"});
    await page.evaluate(() => { window.host.partial = true; });
    await button("Refresh records").click();
    await page.getByText(/Paging is paused/).waitFor({ timeout: 5000 });
    check(await button("Load more records").count() === 0, "partial history must not advance");
    check(await button(/rule-0 ·/).count() === 1, "readable records should remain visible");
    await button("Export diagnostics").click();
    const partialJson = await page.getByRole("textbox", { name: "Diagnostic JSON" }).inputValue();
    check(JSON.parse(partialJson).partial === true, "missing partial export warning");
    await button("Hide diagnostics").click();
    await page.evaluate(() => { window.host.partial = false; });
    await button("Refresh records").click();
    await button("Load more records").waitFor({ timeout: 5000 });
    check(await page.getByText(/Paging is paused/).count() === 0, "warning persisted after successful refresh");
    await page.evaluate(() => { window.host.rebuildError = true; });
    await button("Reload original record").click();
    await page.getByText("Could not reload the original record").waitFor({ timeout: 5000 });
    await page.evaluate(() => { window.host.rebuildError = false; });
    await button("Refresh records").click();
    await page.getByText("Could not reload the original record").waitFor({ state: "hidden", timeout: 5000 });
    await button("Export diagnostics").click();
    const refreshed = JSON.parse(await page.getByRole("textbox", { name: "Diagnostic JSON" }).inputValue());
    check(!refreshed.partial, "rebuild error persisted after successful refresh");
    await button("Hide diagnostics").click();
    results.push({name:"历史缺页保留可读记录，刷新成功后恢复翻页",status:"passed"});
    await page.setViewportSize({ width: 380, height: 820 });
    await page.evaluate(() => {
      const target = window.host.history.at(-1);
      Object.assign(target, { state: "failed", event: "toolFailed", reason: "private-provider-text",
        steps: [{ type: "notify", state: "private-provider-text", stepId: "private-step-id", failed: true, durationMs: 125 }] });
    });
    const input = name => page.getByRole("textbox", { name, exact: true });
    await button("More filters").click();
    await button("Tool call failed").click();
    await button(/rule-224 ·/).waitFor({timeout:5000});
    await button("Failed").click();
    await input("Rule ID").fill("rule-224");
    await input("Start time").fill("2025-02-30");
    await button("Apply filters").click();
    await page.getByText(/Enter a valid date/).waitFor({timeout:5000});
    await input("Start time").fill("2025-02-01");
    await input("End time").fill("2025-01-01");
    await button("Apply filters").click();
    await page.getByText(/Start time must/).waitFor({timeout:5000});
    await input("Start time").fill("");
    await button("Apply filters").click();
    await page.waitForFunction(() => window.host.historyCalls.some(c => !c.cursor && c.filter?.ruleId === "rule-224" &&
      c.filter.event === "toolFailed" && c.filter.state === "failed" && c.filter.to === new Date(2025, 0, 2).getTime() - 1));
    await button(/rule-224 ·/).click();
    await page.getByText("Duration 125 ms").waitFor({timeout:5000});
    await page.getByText("Notification failed", {exact:true}).waitFor({timeout:5000});
    await button("Reload original record").click();
    await page.waitForFunction(() => window.host.historyCalls.some(c => c.rebuild && c.filter?.ruleId === "rule-224"));
    await button("Export diagnostics").click();
    const json = await input("Diagnostic JSON").inputValue();
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
      configurable: true, value: { writeText: async value => { window.copiedDiagnostics = value; } },
    }));
    await button("Copy JSON").click();
    check(await page.evaluate(() => window.copiedDiagnostics) === json, "copy must use the visible summary");
    const [download] = await Promise.all([page.waitForEvent("download"), button("Download JSON").click()]);
    check(download.suggestedFilename() === "paseo-hook-actions-diagnostics.json", "diagnostic filename mismatch");
    const summary = JSON.parse(json);
    check(summary.records.length === 1 && summary.records[0].ruleId === "rule-224" &&
      summary.records[0].steps[0].durationMs === 125 && !json.includes("private-"), "diagnostic scope or field projection failed");
    results.push({name:"窄屏组合检索未加载的历史、日期校验、步骤耗时、失败分类和诊断导出",status:"passed"});
    await input("Rule ID").fill("rule-22");
    await button("Apply filters").click();
    await page.getByText("No execution records match the filters").waitFor({timeout:5000});
    check(!await button(/rule-224 ·/).count(), "exact ID filter showed stale records");
    await button("Clear filters").click();
    await button(/rule-0 ·/).waitFor({timeout:5000});
    await button("Load more records").waitFor({timeout:5000});
    await button("Export diagnostics").click();
    const loaded = JSON.parse(await input("Diagnostic JSON").inputValue());
    check(loaded.hasMore && loaded.records.length === 20, "loaded export must disclose remaining pages");
    results.push({name:"空结果可恢复，未加载的分页不会混入诊断摘要",status:"passed"});
    success = true;
    return results;
  } finally {
    if (viewport) await page.setViewportSize(viewport);
    await page.unroute(adapters);
    await page.unroute(harness);
    if (success) await page.goto(preview);
  }
}
