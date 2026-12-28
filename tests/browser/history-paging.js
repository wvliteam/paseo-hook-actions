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
    await page.evaluate(() => { window.host.holdNextHistoryRead = true; });
    await button("Rule statistics").click();
    await page.waitForFunction(() => !!window.host.resumeHistoryRead);
    await button("Hide statistics").click();
    await button("Rule statistics").waitFor();
    const callsBeforeResume = await page.evaluate(() => {
      const count = window.host.historyCalls.length;
      window.host.resumeHistoryRead();
      return count;
    });
    const { totalRows, pageSize } = await page.evaluate(() => ({
      totalRows: window.host.history.length,
      pageSize: window.host.historyCalls[0].limit,
    }));
    let loadMoreClicks = 0;
    for (let loaded = pageSize; loaded < totalRows; loaded += pageSize) {
      await button("Load more records").click();
      loadMoreClicks++;
      const lastRow = Math.min(loaded + pageSize, totalRows) - 1;
      await button(new RegExp("rule-" + lastRow + " ·")).waitFor();
    }
    const callsAfterResume = await page.evaluate(() => window.host.historyCalls.length);
    check(callsAfterResume - callsBeforeResume === loadMoreClicks, "collapsed statistics continued paging");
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
    await page.evaluate(() => {
      window.host.partial = true;
      window.host.history[1].actionListId = "legacy-chain";
    });
    await button("Refresh records").click();
    await page.getByText(/Paging is paused/).waitFor({ timeout: 5000 });
    check(await button("Load more records").count() === 0, "partial history must not advance");
    check(await button(/rule-0 ·/).count() === 1, "readable records should remain visible");
    await button(/rule-1 ·/).click();
    await page.getByText("legacy-chain", { exact: true }).waitFor();
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
      configurable: true, value: { writeText: async value => { window.copiedDiagnostics = value; } },
    }));
    await button("Copy diagnostic details").click();
    await page.waitForFunction(() => window.copiedDiagnostics?.split("\n").includes("legacy-chain"));
    await button("Export diagnostics").click();
    const partialJson = await page.getByRole("textbox", { name: "Diagnostic JSON" }).inputValue();
    check(JSON.parse(partialJson).partial === true, "missing partial export warning");
    await button("Hide diagnostics").click();
    await button("Rule statistics").click();
    await page.getByText("Some records could not be read. Statistics are incomplete.").waitFor();
    await page.getByText("Failure rate unavailable").first().waitFor();
    await page.getByText("No measured step durations").first().waitFor();
    await button("Hide statistics").click();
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
        actionListId: "notification-chain", revision: 3,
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
    await button("Rule statistics").click();
    await page.getByText("Failure rate 100% (1/1)", { exact: true }).waitFor();
    await page.getByText("Average step duration 125 ms (1 measured)", { exact: true }).waitFor();
    await button("Hide statistics").click();
    await button(/rule-224 ·/).click();
    await page.getByText("notification-chain · Revision 3", { exact: true }).waitFor();
    await page.getByText("Duration 125 ms").waitFor({timeout:5000});
    await page.getByText("Notification failed", {exact:true}).waitFor({timeout:5000});
    await button("Reload original record").click();
    await page.waitForFunction(() => window.host.historyCalls.some(c => c.rebuild && c.filter?.ruleId === "rule-224"));
    await button("Export diagnostics").click();
    const json = await input("Diagnostic JSON").inputValue();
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
    await button("Hide diagnostics").click();
    await page.evaluate(() => {
      for (const record of window.host.history) record.ruleId = "batch";
      const first = window.host.history[0];
      window.host.history.at(-2).state = "skipped";
      window.host.history.at(-3).state = "canceled";
      first.state = "confirmed";
      first.steps = [{ type: "note", state: "ok", durationMs: 0 }];
      window.host.history.at(-1).steps[0].durationMs = 250;
    });
    await button("Reload original record").click();
    await button(/batch ·/).first().waitFor();
    await button("Rule statistics").click();
    await page.getByText("Records 225", { exact: true }).waitFor();
    await page.getByText("Executions 223, skipped or canceled 2", { exact: true }).waitFor();
    await page.getByText("Failure rate 50% (1/2)", { exact: true }).waitFor();
    await page.getByText("Average step duration 125 ms (2 measured)", { exact: true }).waitFor();
    const firstPageCount = loaded.records.length;
    check(await button(/batch ·/).count() === firstPageCount, "statistics expanded the visible history");
    const callsBeforeLoadingMore = await page.evaluate(() => window.host.historyCalls.length);
    await button("Load more records").click();
    const twoPageCount = firstPageCount * 2;
    await button(/batch ·/).nth(twoPageCount - 1).waitFor();
    await page.getByText("Records 225", { exact: true }).waitFor();
    check(await button(/batch ·/).count() === twoPageCount, "statistics changed paging");
    const callsAfterLoadingMore = await page.evaluate(() => window.host.historyCalls.length);
    check(callsAfterLoadingMore - callsBeforeLoadingMore === 1, "loading more restarted statistics");
    await page.evaluate(() => window.host.setLanguage("zh-CN"));
    await page.getByText("失败率 50%（1/2）", { exact: true }).waitFor();
    await page.getByText("执行 223 次，跳过或取消 2 次", { exact: true }).waitFor();
    await page.evaluate(() => window.host.setLanguage("en"));
    await button("Hide statistics").waitFor();
    await button("Export diagnostics").click();
    const afterStatistics = JSON.parse(await input("Diagnostic JSON").inputValue());
    check(afterStatistics.records.length === twoPageCount && afterStatistics.hasMore, "statistics leaked pages into diagnostics");
    await page.evaluate(() => {
      window.host.history = window.host.history.filter(record => record.id !== "history-200");
    });
    await button("Refresh records").click();
    await page.getByText("Records 224", { exact: true }).waitFor({ timeout: 5000 });
    await page.evaluate(() => {
      window.host.history = window.host.history.filter(record => record.id !== "history-201");
    });
    await button("Reload original record").click();
    await page.getByText("Records 223", { exact: true }).waitFor({ timeout: 5000 });
    results.push({name:"空结果可恢复，规则统计跨页计算，诊断只导出已加载记录",status:"passed"});

    const fullId = "workspace-production-" + "downstream-notification-".repeat(3) + "failed";
    const reason = "private-provider-text\n" + "The destination rejected this request. ".repeat(5) + "\nRequest canceled.";
    await page.evaluate(({ fullId, reason }) => {
      const failure = window.host.history.at(-1);
      window.host.history = [
        { ...failure, ruleId: fullId, reason },
        { ...failure, id: "related", ruleId: fullId + "-related" },
      ];
    }, { fullId, reason });
    await button("Hide diagnostics").click();
    await button("Tool call failed").click();
    await button(new RegExp(fullId + " ·")).waitFor();
    await button("Failed").click();
    await input("End time").fill("2025-01-01");
    await button("Apply filters").click();
    await button(new RegExp(fullId + " ·")).click();
    for (const value of [fullId, reason]) {
      const field = page.getByText(value, { exact: true });
      const readable = await field.evaluateAll((nodes, expected) => {
        const selection = window.getSelection();
        return nodes.some(node => {
          if (getComputedStyle(node).userSelect !== "text") return false;
          if (node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth) return false;
          selection.selectAllChildren(node);
          const selected = selection.toString();
          selection.removeAllRanges();
          return selected === expected;
        });
      }, value);
      check(readable, "Expanded value must wrap and support selection: " + value);
    }
    await input("Rule ID").fill("draft");
    await input("End time").fill("2024-01-01");
    await button("Export diagnostics").click();
    await button("Rule statistics").click();
    await button("View records for " + fullId).waitFor();
    await button("Filter by this rule").click();
    await page.waitForFunction(ruleId => {
      const query = window.host.historyCalls.at(-1);
      const filter = query.filter;
      return !query.cursor && filter?.ruleId === ruleId && filter.event === "toolFailed" &&
        filter.state === "failed" && filter.to === new Date(2025, 0, 2).getTime() - 1;
    }, fullId);
    check(await input("Rule ID").inputValue() === fullId, "Rule shortcut left the previous draft in the filter");
    check(await button("Back to rule statistics").count() === 0, "Filtering from record details created a statistics shortcut");
    check(await input("Diagnostic JSON").count() === 0, "The old diagnostic export remained open");
    await button("Export diagnostics").click();
    const filteredJson = await input("Diagnostic JSON").inputValue();
    const records = JSON.parse(filteredJson).records;
    check(records.length === 1 && records[0].ruleId === fullId && !filteredJson.includes("private-"),
      "Rule filtering must be exact and the diagnostic export must omit raw reasons");

    await page.evaluate(() => {
      const delivery = ({ id, ruleId, minute, state, durationMs }) => {
        const startedAt = new Date(2024, 11, 31, 12, minute).getTime();
        const failed = state === "failed";
        const reason = failed ? "Notification rejected" : "Notification delivered";
        const step = { type: "notify", state: reason, failed, durationMs };
        return {
          id,
          ruleId,
          event: "toolFailed",
          source: "event",
          startedAt,
          updatedAt: startedAt + durationMs,
          state,
          reason,
          steps: [step],
        };
      };
      window.host.history = [
        delivery({ id: "backup-timeout", ruleId: "notify-backup", minute: 40, state: "failed", durationMs: 150 }),
        delivery({ id: "primary-timeout", ruleId: "notify", minute: 30, state: "failed", durationMs: 100 }),
        delivery({ id: "audit-delivered", ruleId: "audit", minute: 20, state: "confirmed", durationMs: 250 }),
        delivery({ id: "primary-delivered", ruleId: "notify", minute: 10, state: "confirmed", durationMs: 50 }),
        delivery({ id: "primary-rejected", ruleId: "notify", minute: 0, state: "failed", durationMs: 150 }),
      ];
    });
    await input("Rule ID").fill("");
    await input("Start time").fill("2024-12-31");
    await input("End time").fill("2025-01-01");
    await button("Apply filters").click();
    await button(/^notify-backup ·/).waitFor();
    await button("All states").click();
    await button(/^audit ·/).waitFor();
    await button("Rule statistics").click();
    await page.getByText("Notification failed × 1", { exact: true }).waitFor();
    await page.getByText("Notification failed × 2", { exact: true }).waitFor();
    check(await button("View failures for audit").count() === 0, "A successful rule offered a failure shortcut");
    const checkStatisticsOrder = async expected => {
      const shortcuts = button(/^View records for /);
      check(await shortcuts.count() === expected.length, "Unexpected number of rules in statistics");
      for (const [index, ruleId] of expected.entries()) {
        const expectedButton = button("View records for " + ruleId);
        check(await shortcuts.nth(index).and(expectedButton).isVisible(), "Unexpected position for " + ruleId);
      }
    };
    const callsBeforeSort = await page.evaluate(() => window.host.historyCalls.length);
    await checkStatisticsOrder(["notify-backup", "notify", "audit"]);
    await button("Most failures").click();
    await checkStatisticsOrder(["notify", "notify-backup", "audit"]);
    await button("Slowest steps").click();
    await checkStatisticsOrder(["audit", "notify-backup", "notify"]);
    await button("Most recent").click();
    await checkStatisticsOrder(["notify-backup", "notify", "audit"]);
    check(await page.evaluate(() => window.host.historyCalls.length) === callsBeforeSort, "Sorting reloaded history");

    const verifyRuleFilter = async ({ state, count }) => {
      await button("Rule statistics").waitFor();
      await button(/^notify ·/).first().waitFor();
      const { query, from, to } = await page.evaluate(() => ({
        query: window.host.historyCalls.at(-1),
        from: new Date(2024, 11, 31).getTime(),
        to: new Date(2025, 0, 2).getTime() - 1,
      }));
      check(!query.cursor && query.filter?.ruleId === "notify", "Rule shortcut did not start at the exact rule ID");
      check(query.filter.event === "toolFailed", "Rule shortcut dropped the applied event");
      check(query.filter.state === state, "Unexpected state filter: " + query.filter.state);
      check(query.filter.from === from, "Rule shortcut used the draft start date");
      check(query.filter.to === to, "Rule shortcut dropped the applied end date");
      check(await button(/^notify ·/).count() === count, "Unexpected number of matching deliveries");
      check(await button(/^notify-backup ·/).count() === 0, "Rule shortcut also matched a longer rule ID");
      check(await input("Rule ID").inputValue() === "notify", "Rule shortcut left the draft in the filter");
      check(await button("Hide statistics").count() === 0, "Rule shortcut left statistics open");
      check(await input("Diagnostic JSON").count() === 0, "Rule shortcut left diagnostics open");
    };
    const search = input("Search rule statistics");
    const noMatch = page.getByText("No matching rules", { exact: true });
    const unapplied = page.getByText("Filter changes have not been applied.", { exact: true });
    const backToStatistics = button("Back to rule statistics");
    const matchingRules = ["notify", "notify-backup"];
    const searchTerm = "oTiFy";
    const appliedFilter = await page.evaluate(() => window.host.historyCalls.at(-1).filter);
    const callsBeforeSearch = await page.evaluate(() => window.host.historyCalls.length);
    await button("Export diagnostics").click();
    const originalDiagnostics = await input("Diagnostic JSON").inputValue();
    const originalHistory = await button(/^(notify|notify-backup|audit) ·/).allTextContents();
    await button("Most failures").click();
    await search.fill("  " + searchTerm + "  ");
    await checkStatisticsOrder(matchingRules);
    await search.fill("Notification failed");
    await noMatch.waitFor();
    await checkStatisticsOrder([]);
    check(await input("Diagnostic JSON").inputValue() === originalDiagnostics, "Search changed the diagnostic export");
    const historyWithNoMatch = await button(/^(notify|notify-backup|audit) ·/).allTextContents();
    check(JSON.stringify(historyWithNoMatch) === JSON.stringify(originalHistory), "Search changed the visible records");
    await button("Clear search").click();
    check(await search.inputValue() === "", "Clear search left text in the search field");
    await checkStatisticsOrder(["notify", "notify-backup", "audit"]);
    await search.fill(searchTerm);
    await checkStatisticsOrder(matchingRules);
    check(await page.evaluate(() => window.host.historyCalls.length) === callsBeforeSearch, "Search reloaded history");

    const draftId = "draft";
    const draftStart = "2025-01-01";
    check(await unapplied.count() === 0, "Statistics search marked the filters as unapplied");
    await input("Rule ID").fill(draftId);
    await unapplied.waitFor();
    await input("Rule ID").fill("");
    await unapplied.waitFor({ state: "hidden" });
    await input("Start time").fill(draftStart);
    await unapplied.waitFor();
    await input("Rule ID").fill(draftId);
    const verifyReturnToStatistics = async () => {
      await backToStatistics.click();
      await button("View records for notify-backup").waitFor();
      const restored = await page.evaluate(() => window.host.historyCalls.at(-1));
      check(!restored.cursor && !restored.filter.ruleId, "Return kept the shortcut rule ID");
      check(restored.filter.event === appliedFilter.event, "Return lost the applied event");
      check(restored.filter.state === appliedFilter.state, "Return kept the shortcut state");
      check(restored.filter.from === appliedFilter.from && restored.filter.to === appliedFilter.to,
        "Return did not restore the applied dates");
      check(await input("Rule ID").inputValue() === draftId, "Return lost the rule ID draft");
      check(await input("Start time").inputValue() === draftStart, "Return lost the start time draft");
      await unapplied.waitFor();
      check(await search.inputValue() === searchTerm, "Return lost the statistics search");
      await checkStatisticsOrder(matchingRules);
      check(await button(/^audit ·/).isVisible(), "Return restricted history to the statistics search");
      check(await backToStatistics.count() === 0, "Return left another back button");
    };
    await button("View records for notify").click();
    await verifyRuleFilter({ state: undefined, count: 3 });
    await backToStatistics.waitFor();
    const callsBeforeRefresh = await page.evaluate(() => window.host.historyCalls.length);
    await button("Refresh records").click();
    await page.waitForFunction(before => window.host.historyCalls.length > before, callsBeforeRefresh);
    await verifyReturnToStatistics();
    await button("Export diagnostics").click();
    await button("View failures for notify").click();
    await verifyRuleFilter({ state: "failed", count: 2 });
    await verifyReturnToStatistics();

    await button("View records for notify").click();
    await button("Rule statistics").click();
    await button("View failures for notify").click();
    await button(/^notify ·/).first().waitFor();
    await backToStatistics.click();
    await button("View records for notify").waitFor();
    await checkStatisticsOrder(["notify"]);
    check(await button(/^notify ·/).count() === 3, "Nested shortcut did not return to the most recent statistics");
    check(await backToStatistics.count() === 0, "Nested shortcut retained more than one return");

    await button("View failures for notify").click();
    await backToStatistics.waitFor();
    await input("Rule ID").fill("");
    await input("Start time").fill("2024-12-31");
    await button("Apply filters").click();
    await button(/^notify-backup ·/).waitFor();
    check(await backToStatistics.count() === 0, "Applying new filters retained the statistics shortcut");
    await button("Rule statistics").click();
    await button("View failures for notify").click();
    await backToStatistics.waitFor();
    await button("Clear filters").click();
    await button(/^audit ·/).waitFor();
    check(await backToStatistics.count() === 0, "Clearing filters retained the statistics shortcut");
    await input("Rule ID").fill(draftId);
    await button("Hide filters").click();
    await unapplied.waitFor();
    await button("Clear filters").click();
    await unapplied.waitFor({ state: "hidden" });
    await button("More filters").click();
    check(await input("Rule ID").inputValue() === "", "Clearing collapsed filters kept the pending rule ID");
    results.push({ name: "展开后可选择完整标识和原因，统计可本地搜索和排序，查看记录和失败后可返回原统计，诊断导出脱敏", status: "passed" });
    success = true;
    return results;
  } finally {
    if (viewport) await page.setViewportSize(viewport);
    await page.unroute(adapters);
    await page.unroute(harness);
    if (success) await page.goto(preview);
  }
}
