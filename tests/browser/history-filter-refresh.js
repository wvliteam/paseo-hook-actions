// Open the Vite H5 preview, then run: playwright-cli run-code --filename=tests/browser/history-filter-refresh.js
async page => {
  const preview = page.url();
  const settingsModule = await page.evaluate(() => performance.getEntriesByType("resource")
    .find(entry => new URL(entry.name).pathname.endsWith("/client/settings.tsx"))?.name);
  if (!settingsModule) throw new Error("请先打开 H5 预览");
  const fixture = new URL("../tests/browser/fixtures/status-host.jsx", settingsModule).href;
  const adapters = /\/(settings-store|host-ui)\.tsx(?:\?.*)?$/;
  const harness = new URL("/status-panel-test.html", preview).href;
  const button = name => page.getByRole("button", { name, exact: true });
  const results = [];
  try {
    await page.route(adapters, route => route.fulfill({ contentType: "text/javascript", body: `export * from ${JSON.stringify(fixture)}` }));
    await page.route(harness, route => route.fulfill({ contentType: "text/html", body:
      `<div id="root"></div><script type="module">import {host} from ${JSON.stringify(fixture)}; window.host=host; host.open("A");</script>` }));
    await page.goto(harness);
    await page.waitForFunction(() => window.host?.requests.length === 1);
    await page.evaluate(() => window.host.requests[0].resolve({ agentId: "A", incidentId: "", phase: "idle", updatedAt: 1, reason: "ready" }));

    await page.evaluate(() => {
      window.host.history = [
        { id: "permission-run", ruleId: "permission-only", event: "permission", source: "event", startedAt: 1000, reason: "seed", state: "settled", steps: [] },
        { id: "completed-run", ruleId: "completed-only", event: "completed", source: "event", startedAt: 2000, reason: "seed", state: "settled", steps: [] },
      ];
    });
    await button("刷新记录").click();
    await page.getByRole("button", { name: /permission-only/ }).waitFor();
    await page.getByRole("button", { name: /completed-only/ }).waitFor();
    await page.getByRole("button", { name: /权限请求待处理/ }).click();
    await page.getByRole("button", { name: /permission-only/ }).waitFor();
    if (await page.getByRole("button", { name: /completed-only/ }).count()) throw new Error("所选事件筛选未生效");

    await page.evaluate(() => {
      window.host.history = [
        { id: "completed-run", ruleId: "completed-only", event: "completed", source: "event", startedAt: 2000, reason: "seed", state: "settled", steps: [] },
      ];
    });
    await button("刷新记录").click();
    await page.getByRole("button", { name: /completed-only/ }).waitFor();
    if (await page.getByRole("button", { name: /permission-only/ }).count()) throw new Error("刷新后已消失的事件仍被筛选");
    await page.getByRole("button", { name: /✓ 全部/ }).waitFor();
    await page.screenshot({ path: "output/playwright/history-filter-reset.png" });
    results.push({ name: "事件类型消失后刷新自动恢复全部筛选并显示剩余记录", status: "passed" });
    return results;
  } finally {
    await page.unroute(adapters);
    await page.unroute(harness);
    await page.goto(preview);
  }
}
