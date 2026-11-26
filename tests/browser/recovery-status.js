// Open the Vite H5 preview, then run: playwright-cli run-code --filename=tests/browser/recovery-status.js
async page => {
  const preview = page.url();
  const settingsModule = await page.evaluate(() => performance.getEntriesByType("resource")
    .find(entry => new URL(entry.name).pathname.endsWith("/client/settings.tsx"))?.name);
  if (!settingsModule) throw new Error("请先打开 H5 预览");
  const fixture = new URL("../tests/browser/fixtures/status-host.jsx", settingsModule).href;
  const adapters = /\/(settings-store|host-ui)\.tsx(?:\?.*)?$/;
  const harness = new URL("/status-panel-test.html", preview).href;
  const button = name => page.getByRole("button", { name, exact: true });
  const cancel = button("取消自动续执行");
  const snapshot = (phase, updatedAt, reason, agentId = "A") => ({
    agentId, incidentId: phase === "idle" ? "" : "incident", phase, updatedAt, reason,
  });
  const waitForRequest = count => page.waitForFunction(n => window.host?.requests.length === n, count);
  const resolve = (index, value) => page.evaluate(([i, v]) => window.host.requests[i].resolve(v), [index, value]);
  const publish = value => page.evaluate(v => window.host.publish(v), value);
  const nextPaint = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const results = [];
  try {
    // The normal preview hosts only settings. Supply metadata and RPCs to the real panel.
    await page.route(adapters, route => route.fulfill({ contentType: "text/javascript", body: `export * from ${JSON.stringify(fixture)}` }));
    await page.route(harness, route => route.fulfill({ contentType: "text/html", body:
      `<div id="root"></div><script type="module">import {host} from ${JSON.stringify(fixture)}; window.host=host; host.open("A");</script>` }));
    await page.goto(harness);
    await waitForRequest(1);
    await publish(snapshot("compact_waiting", 20, "live"));
    await page.getByText("live", { exact: true }).waitFor();
    await resolve(0, snapshot("idle", 30, "old query"));
    await nextPaint();
    if (!await cancel.isEnabled() || !await page.getByText("live", { exact: true }).count()) throw new Error("旧查询覆盖了实时状态");
    results.push({ name: "首次查询晚于实时变更返回，取消操作仍可用", status: "passed" });

    await button("检查状态").click();
    await waitForRequest(2);
    await publish(snapshot("resume_waiting", 40, "latest event"));
    await page.getByText("latest event", { exact: true }).waitFor();
    await resolve(1, snapshot("recovered", 40, "same timestamp"));
    await nextPaint();
    if (!await cancel.isEnabled()) throw new Error("相同时间戳的旧响应覆盖了实时状态");
    await button("取消自动续执行").click();
    await waitForRequest(3);
    await publish(snapshot("resume_waiting", 50, "before cancellation"));
    await page.getByText("before cancellation", { exact: true }).waitFor();
    await resolve(2, snapshot("paused", 60, "cancelled"));
    await page.getByText("cancelled", { exact: true }).waitFor();
    if (await cancel.isEnabled()) throw new Error("较新的取消结果未生效");
    results.push({ name: "同一时间戳保留实时状态，较新的取消结果正常生效", status: "passed" });

    await button("检查状态").click();
    await waitForRequest(4);
    await page.evaluate(() => window.host.open("B"));
    await waitForRequest(5);
    await resolve(4, snapshot("compact_waiting", 10, "agent B", "B"));
    await page.getByText("agent B", { exact: true }).waitFor();
    await resolve(3, snapshot("recovered", 70, "late A"));
    await nextPaint();
    if (!await cancel.isEnabled() || !await page.getByText("agent B", { exact: true }).count()) throw new Error("切换后仍收到旧 agent 的结果");
    results.push({ name: "切换 agent 后隔离旧请求及时间戳", status: "passed" });

    await page.evaluate(() => window.host.open("C"));
    await waitForRequest(6);
    await button("检查状态").click();
    await waitForRequest(7);
    await resolve(6, snapshot("compact_waiting", 80, "manual check", "C"));
    await page.getByText("manual check", { exact: true }).waitFor();
    await page.evaluate(() => window.host.requests[5].reject(new Error("superseded")));
    await publish(snapshot("recovered", 70, "late metadata", "C"));
    await nextPaint();
    if (!await cancel.isEnabled() || await page.getByRole("alert").count()) throw new Error("过期错误或旧元数据覆盖了手动检查");
    results.push({ name: "手动检查成功后忽略较早的请求错误和元数据", status: "passed" });
    await page.evaluate(() => {
      window.host.history = [{ id: "permission-run", ruleId: "tool-reply", event: "permission", source: "event",
        startedAt: 1000, reason: "请求最终 deny", state: "settled", steps: [{ stepId: "step-1", type: "permission", state: "已处理" }],
        permission: { requestId: "fixture-request", decision: "allow", submission: "unknown", final: { behavior: "deny" } },
      }];
    });
    await button("刷新记录").click();
    await page.getByRole("button", { name: /tool-reply/ }).click();
    await page.getByText(/插件应答 allow · 接收情况未知[\s\S]*请求最终结果 deny（应答方未知）/).waitFor();
    results.push({ name: "历史分别显示插件尝试、接收证据与请求的最终结果", status: "passed" });
    return results;
  } finally {
    await page.unroute(adapters);
    await page.unroute(harness);
    await page.goto(preview);
  }
}
