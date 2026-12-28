async page => {
  const url = page.url();
  const results = [];
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const button = name => page.getByRole("button", { name, exact: typeof name === "string" });
  const settingsModule = await page.evaluate(() => performance.getEntriesByType("resource")
    .find(entry => new URL(entry.name).pathname.endsWith("/client/settings.tsx"))?.name);
  if (!settingsModule) throw new Error("Open the H5 preview first");
  const fixture = new URL("../tests/browser/fixtures/status-host.jsx", settingsModule).href;
  const adapters = /\/(settings-store|host-ui)\.tsx(?:\?.*)?$/;
  const harness = new URL("/observation-panel-test.html", url).href;
  const storage = "paseo-recovery-h5-preview-v1";
  const original = await page.evaluate(key => localStorage.getItem(key), storage);
  try {
    await page.route(adapters, route => route.fulfill({ contentType: "text/javascript", body: `export * from ${JSON.stringify(fixture)}` }));
    await page.route(harness, route => route.fulfill({ contentType: "text/html", body:
      `<div id="root"></div><script type="module">import {host} from ${JSON.stringify(fixture)}; window.host=host; host.open("test-A");</script>` }));
    await page.goto(harness);
    await button("开始限时观察").click({ timeout: 5000 });
    await page.getByText("本次观察尚无记录。", { exact: true }).waitFor();
    await page.evaluate(() => window.host.observation.entries.push({
      id: 1, at: Date.now(), event: "completed", decision: "no-match",
    }));
    await button("刷新观察记录").click();
    const firstEntry = page.getByTestId("observation-entry").first();
    await firstEntry.waitFor();
    const firstEntryText = await firstEntry.innerText();
    check(firstEntryText.includes("completed") && firstEntryText.includes("无符合规则"), `Unexpected first entry text: ${firstEntryText}`);
    await page.evaluate(() => { window.host.holdObservationRead = true; });
    await page.waitForFunction(() => Boolean(window.host.resumeObservationRead));
    await button("停止观察").click();
    await page.getByText("未开启或已过期", { exact: true }).waitFor();
    await page.evaluate(() => {
      window.resumeOldWindow = window.host.resumeObservationRead;
      window.host.holdObservationRead = false;
    });
    await button("开始限时观察").click();
    await page.getByText("本次观察尚无记录。", { exact: true }).waitFor();
    await page.evaluate(() => window.resumeOldWindow());
    check(await page.getByTestId("observation-entry").count() === 0, "A late poll restored a stopped observation");
    check(await page.evaluate(() => window.host.observationCalls.every(call => call.agentId === "test-A")), "Observation RPC leaked across sessions");
    results.push({ name: "会话面板限时观察可以启动、刷新并停止，目标只限所选会话", status: "passed" });
    await page.evaluate(() => {
      window.host.failObservationReads = 1;
      window.host.observation.entries = [
        { id: 201, correlation: 42, at: Date.now(), event: "completed", decision: "selected" },
        { id: 202, correlation: 42, at: Date.now(), event: "completed", decision: "blocked", reasonCode: "workspace-mismatch" },
        { id: 203, at: Date.now(), event: "completed", decision: "terminal", result: "skipped" },
      ];
    });
    await page.getByText("无法读取或更新观察状态，请重试。", { exact: true }).waitFor();
    await page.getByText(/当前工作区与事件归属不一致/).waitFor();
    check(await page.getByText("已选中规则", { exact: true }).count() === 0, "The event should start collapsed");
    check(await page.getByTestId("observation-event").count() === 2, "Two correlated rows and an unassociated terminal should form two groups");
    await button("展开事件 #42 (2)").click();
    await page.getByText("已选中规则", { exact: true }).waitFor();
    check(await page.getByText("completed #42", { exact: true }).count() === 2, "Expanded correlated event should show both #42 entries");
    check(await page.getByText("已记录执行结果", { exact: true }).count() === 1 && await page.getByText("skipped", { exact: true }).count() === 1, "Unassociated terminal should remain visible");
    await page.evaluate(() => {
      window.host.observation.entries.push(...["recovered", "paused", "uncertain", "tripped", "failed"].map((result, index) => ({
        id: 204 + index, at: Date.now(), event: "completed", decision: "terminal", result,
      })));
    });
    await button("刷新观察记录").click();
    const terminalColor = async result => page.getByTestId("observation-entry")
      .filter({ has: page.getByText(result, { exact: true }) })
      .getByText("已记录执行结果", { exact: true })
      .evaluate(el => getComputedStyle(el).color);
    const successColor = await terminalColor("recovered");
    const warningColor = await terminalColor("paused");
    const dangerColor = await terminalColor("tripped");
    const skippedColor = await terminalColor("skipped");
    check(successColor === await page.getByText("已选中规则", { exact: true }).evaluate(el => getComputedStyle(el).color),
      "Recovered outcome should use the success status color");
    check(warningColor === await page.getByText("本次跳过", { exact: true }).evaluate(el => getComputedStyle(el).color) &&
      warningColor === await terminalColor("uncertain"), "Paused and uncertain outcomes should use the warning status color");
    check(dangerColor === await terminalColor("failed") && new Set([successColor, warningColor, dangerColor, skippedColor]).size === 4,
      "Failed/tripped, recovered, paused and skipped outcome colors should be distinct");
    results.push({ name: "短暂读取失败后自动恢复；关联事件可展开，独立终态不被归并", status: "passed" });
    await page.unroute(adapters);
    await page.unroute(harness);
    await page.goto(url);
    await page.evaluate(key => {
      const rule = (id, event, tests) => ({
        id, event, tests, enabled: true, providers: ["*"], workspaceIds: ["preview-workspace"],
        actions: [{ type: "note", text: `private ${id} text`, stepId: "note-1" }],
      });
      const reminder = (id, event, minutes) => rule(id, event, [[{ field: "wait.minutes", op: "gte", value: minutes }]]);
      const hookRules = [
        rule("saved-note", "completed"),
        rule("draft-fallback", "completed"),
        rule("tool-note", "permission", [[{ field: "tool.name", op: "equal", value: "private tool" }]]),
        reminder("turn-first", "slowTurn", 5),
        reminder("turn-second", "slowTurn", 10),
        rule("turn-private", "slowTurn", [[{ field: "wait.minutes", op: "gte", value: 5 },
          { field: "agent.title", op: "contains", value: "private title" }]]),
        reminder("request-reminder", "slowRequest", 5),
      ];
      localStorage.setItem(key, JSON.stringify({ enabled: false, hookRules }));
    }, storage);
    await page.reload();
    await page.evaluate(() => {
      const previousRecentSessionLimit = 50;
      const recent = Array.from({ length: previousRecentSessionLimit }, (_, index) => {
        const key = `recent-${index}`;
        return { key, title: "Recent session", items: [{ id: key }] };
      });
      window.__paseoPreviewAgents = [
        ...recent,
        { key: "preview-session", title: "Preview session", items: [{ id: "preview-session" }] },
      ];
      window.observationRequests = [];
      const now = Date.now();
      const observed = (correlation, event, fields) => ({
        id: correlation, correlation, at: now, event, decision: "received",
        sample: { event, provider: "codex", workspaceId: "preview-workspace", hasTurn: false, ...fields },
      });
      const samples = [
        observed(42, "completed"),
        observed(43, "permission", { requestKind: "tool" }),
        observed(44, "slowTurn", { waitMinutes: 10, hasTurn: true }),
        observed(45, "slowRequest", { waitMinutes: 5, requestKind: "question" }),
      ];
      window.observationExpiresAt = now + 60_000;
      window.__paseoPreviewRpc = async (name, argv) => {
        window.observationRequests.push({ name, ...argv });
        if (name !== "hooks.observe-rules") throw Error("Unexpected RPC: " + name);
        return {
          state: "active", windowId: "synthetic-observation", startedAt: now, expiresAt: window.observationExpiresAt,
          entries: [], samples,
        };
      };
    });
    await button("编辑规则列表").click();
    await page.getByRole("checkbox", { name: "选择规则 saved-note", exact: true }).click();
    await page.getByRole("checkbox", { name: "选择规则 turn-second", exact: true }).click();
    await button("批量停用").click();
    await button("预览匹配").click();
    const dialog = page.getByRole("dialog");
    const modeGroup = dialog.getByRole("radiogroup", { name: "预览模式" });
    const observedMode = modeGroup.getByRole("radio", { name: "真实会话观察样本", exact: true });
    const manualMode = modeGroup.getByRole("radio", { name: "手动构造样例", exact: true });
    check(await dialog.getByText("用真实观察样本比较").count() === 0 &&
      await page.evaluate(() => window.observationRequests.length === 0),
      "Manual preview must not read observation before entering observed mode");
    await observedMode.click();
    await dialog.getByText("用真实观察样本比较").waitFor();
    const sessionSearch = dialog.getByRole("textbox", { name: "按会话标题或 ID 搜索" });
    await sessionSearch.fill("PREVIEW SESSION");
    await dialog.getByRole("button", { name: /^当前宿主会话[:：]/ }).click();
    const sessionOptions = page.getByTestId("rule-select-options");
    check(await sessionOptions.getByRole("button", { name: /Recent session/ }).count() === 0,
      "Searching by title must exclude unrelated recent sessions");
    await sessionOptions.getByRole("button", { name: /Preview session/ }).click();
    await dialog.getByRole("button", { name: "读取观察样本" }).click();
    await dialog.getByRole("button", { name: /^观察样本（仅本会话）[:：]/ }).click();
    await page.getByTestId("rule-select-options").getByRole("button", { name: /轮次成功/ }).click();
    await dialog.getByText("当前已保存规则", { exact: true }).waitFor();
    await dialog.getByText(/当前总开关已关闭，实际不会执行/).waitFor();
    check(await dialog.getByText(/样本缺少稳定轮次标识/).count() === 2, "Both matches should disclose the runtime guard");
    check(await dialog.getByText(/首条匹配（不保证能执行）: saved-note/).count() === 1 &&
      await dialog.getByText(/首条匹配（不保证能执行）: draft-fallback/).count() === 1,
      "Draft disable must change the observed comparison's winner without changing saved rules");
    await dialog.getByText("草稿命中的规则已变化", { exact: true }).waitFor();
    await dialog.getByText("草稿步骤参数已变化 #1", { exact: true }).waitFor();
    await sessionSearch.fill("another session");
    await dialog.getByText("没有匹配的会话。", { exact: true }).waitFor();
    check(await dialog.getByText(/首条匹配（不保证能执行）: draft-fallback/).isVisible(),
      "A search with no results should preserve the active comparison");
    await sessionSearch.fill("PREVIEW-SESSION");
    await dialog.getByRole("button", { name: /^当前宿主会话[:：]/ }).click();
    await sessionOptions.getByRole("button", { name: /Preview session/ }).click();
    await sessionSearch.fill("");
    check(await dialog.getByText(/首条匹配（不保证能执行）: draft-fallback/).isVisible(),
      "Searching by full ID and clearing the query should retain the selected sample");
    const compareAll = dialog.getByRole("button", { name: "批量试算全部样本 (4)" });
    const summary = dialog.getByText("有变化 2 · 无变化 1 · 无法判定 1", { exact: true });
    check(!await summary.count(), "Selecting one sample must not start the batch comparison");
    await compareAll.click();
    await summary.waitFor();
    check(await dialog.getByText(/turn-first/).count() === 2 &&
      await dialog.getByText(/符合条件的提醒规则.*turn-second/s).count() === 1 &&
      await dialog.getByText(/提醒规则的匹配结果或动作已变化 · turn-second/).count() === 1,
      "Both due rules should match independently and only the disabled reminder should change");
    check(await dialog.getByText(/无法判定: turn-private/).count() === 2,
      "An unknown sibling must not mask a confirmed change to another reminder");
    check(await dialog.getByText(/request-reminder/).count() === 2 &&
      await dialog.getByText(/无法判定：样本字段/).count() === 2,
      "Request timing and redacted tool fields should produce distinct outcomes");
    const comparisonText = await dialog.innerText();
    check(!comparisonText.includes("private "), "Batch comparison must not render private parameters or predicates");
    await dialog.getByRole("button", { name: /详情.*请求等待达阈值/ }).click();
    await dialog.getByText(/请求种类 question · 等待时长（分钟） 5/).waitFor();
    await dialog.getByText(/观察时的判定/).waitFor();
    await compareAll.click();
    await summary.waitFor();
    check(await page.evaluate(key => {
      const saved = JSON.parse(localStorage.getItem(key));
      return saved.enabled === false && saved.hookRules[0].enabled;
    }, storage), "Observed comparison must not commit the draft or enable automatic rules");
    check(await page.evaluate(() => window.observationRequests.length > 0 &&
      window.observationRequests.every(r => r.operation === "read" && r.agentId === "preview-session")),
      "Comparison should only read the explicitly selected session");
    await manualMode.click();
    check(!await dialog.getByText("用真实观察样本比较").isVisible(), "Observed comparison should be hidden in manual mode");
    const requestsBeforeManual = await page.evaluate(() => window.observationRequests.length);
    // Wait beyond the five-second observation poll interval while manual mode is visible.
    await page.waitForTimeout(5_250);
    check(await page.evaluate(() => window.observationRequests.length) === requestsBeforeManual,
      "Observation must not poll in manual mode");
    await observedMode.click();
    await summary.waitFor();
    check(await dialog.getByRole("button", { name: /^当前宿主会话[:：].*Preview session/ }).isVisible() &&
      await dialog.getByText(/首条匹配（不保证能执行）: draft-fallback/).isVisible(),
      "Switching back should retain the selected session and unexpired sample");
    await page.waitForFunction(before => window.observationRequests.length > before, requestsBeforeManual);

    // Select an observation with a short remaining lease, then let it expire while hidden.
    await page.evaluate(() => { window.observationExpiresAt = Date.now() + 4_000; });
    await dialog.getByRole("button", { name: "读取观察样本" }).click();
    await compareAll.click();
    await summary.waitFor();
    await manualMode.click();
    await page.waitForFunction(() => Date.now() >= window.observationExpiresAt);
    await observedMode.click();
    await dialog.getByText(/没有可用样本。/).waitFor();
    check(!await summary.count() && !await dialog.getByText(/request-reminder/).count(),
      "Expired batch results and summary should disappear together");
    check(await dialog.getByRole("button", { name: /^当前宿主会话[:：].*Preview session/ }).isVisible() &&
      await dialog.getByRole("button", { name: /^观察样本（仅本会话）[:：]/ }).count() === 0 &&
      await dialog.getByText(/首条匹配（不保证能执行）:/).count() === 0,
      "Expired observation samples must not survive switching modes");
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await button("预览匹配").click();
    await observedMode.click();
    check(await dialog.getByRole("button", { name: /^当前宿主会话[:：].*选择会话/ }).isVisible(),
      "Closing and reopening preview should clear the previously selected observation session");
    results.push({ name: "按当前宿主选会话，真实样本只读同时比较已保存和草稿", status: "passed" });
    return results;
  } finally {
    await page.unroute(adapters);
    await page.unroute(harness);
    await page.goto(url);
    await page.evaluate(({ key, previous }) => previous === null ? localStorage.removeItem(key) : localStorage.setItem(key, previous),
      { key: storage, previous: original });
    await page.reload();
  }
}
