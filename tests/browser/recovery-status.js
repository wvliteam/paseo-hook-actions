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
    if (!await page.getByText("latest event", { exact: true }).count()) throw new Error("相同时间戳的旧响应覆盖了实时状态");
    await button("取消自动续执行").click();
    await waitForRequest(3);
    await publish(snapshot("resume_waiting", 50, "before cancellation"));
    await page.getByText("before cancellation", { exact: true }).waitFor();
    await resolve(2, snapshot("paused", 60, "cancelled"));
    await page.getByText("cancelled", { exact: true }).waitFor();
    if (!await cancel.isEnabled()) throw new Error("取消完成后仍无法重新取消将来的后台动作");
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
    await page.evaluate(() => window.host.open("D"));
    await waitForRequest(8);
    await resolve(7, { ...snapshot("idle", 1, "hook running", "D"), hookActive: true });
    await page.getByText("自动动作执行中", { exact: true }).waitFor();
    await cancel.click();
    await waitForRequest(9);
    await resolve(8, snapshot("idle", 2, "hook stopped", "D"));
    await page.getByText("hook stopped", { exact: true }).waitFor();
    if (await page.getByText("自动动作执行中", { exact: true }).count()) throw new Error("动作停止后仍显示正在执行");
    results.push({ name: "没有恢复任务时仍可检查并取消正在执行的 Hook 动作链", status: "passed" });
    await page.evaluate(() => window.host.open("E"));
    await waitForRequest(10);
    await resolve(9, snapshot("idle", 6, "初次检查", "E"));
    await page.getByText("初次检查", { exact: true }).waitFor();
    await button("检查状态").click();
    await waitForRequest(11);
    await resolve(10, { ...snapshot("uncertain", 4, "等待核对", "E"), workflowId: "prompt-run" });
    const release = button("核对并解除占用");
    await release.click();
    await waitForRequest(12);
    const selected = await page.evaluate(() => window.host.requests[11].input);
    if (selected.agentId !== "E" || selected.executionId !== "prompt-run") throw new Error("解除请求未绑定所选执行");
    await page.evaluate(() => window.host.requests[11].reject(new Error("缺少轮次证据")));
    await page.getByText("缺少轮次证据", { exact: true }).waitFor();
    await release.click();
    await waitForRequest(13);
    await resolve(12, snapshot("paused", 7, "已核对并解除", "E"));
    await page.getByText("已核对并解除", { exact: true }).waitFor();
    if (await release.count()) throw new Error("解除后仍显示旧执行入口");
    results.push({ name: "按所选执行解除占用，证据不足时保留入口和原因", status: "passed" });
    await page.evaluate(() => window.host.open("F"));
    await waitForRequest(14);
    await resolve(13, { ...snapshot("recovered", 10, "old recovery", "F"), incidentId: "recovery-A" });
    await page.getByText("old recovery", { exact: true }).waitFor();
    await button("检查状态").click();
    await waitForRequest(15);
    await resolve(14, { ...snapshot("resume_waiting", 20, "waiting for prompt", "F"), incidentId: "prompt-B" });
    await page.getByText("waiting for prompt", { exact: true }).waitFor();
    await button("检查状态").click();
    await waitForRequest(16);
    await resolve(15, { ...snapshot("recovered", 10, "old recovery", "F"), incidentId: "recovery-A" });
    await page.getByText("old recovery", { exact: true }).waitFor({ timeout: 3000 });
    if (await page.getByText("waiting for prompt", { exact: true }).count()) throw new Error("已经完成的提示仍显示为当前状态");
    results.push({ name: "提示结束后接受另一任务的较旧权威历史", status: "passed" });
    const count = await page.evaluate(() => window.host.requests.length);
    await page.evaluate(() => {
      window.host.hookActivity.set("G", false);
      window.host.open("G");
    });
    await waitForRequest(count + 1);
    await resolve(count, snapshot("idle", 1, "fresh idle state", "G"));
    await page.getByText("fresh idle state", { exact: true }).waitFor();
    if (!await cancel.isEnabled()) throw new Error("空闲快照阻止了随时可用的取消命令");
    await page.evaluate(() => window.host.hookActivity.set("G", true));
    await page.getByText("自动动作执行中", { exact: true }).waitFor();
    await waitForRequest(count + 2);
    await resolve(count + 1, { ...snapshot("idle", 2, "active", "G"), hookActive: true });
    await page.evaluate(() => window.host.hookActivity.set("G", false));
    await page.getByText("自动动作执行中", { exact: true }).waitFor({ state: "hidden" });
    await waitForRequest(count + 3);
    await resolve(count + 2, snapshot("idle", 3, "inactive again", "G"));
    results.push({ name: "挂载面板期间普通 Hook 开始和结束自动更新，空闲缓存不阻止取消", status: "passed" });
    await page.getByText("inactive again", { exact: true }).waitFor();
    const historyCount = await page.evaluate(() => window.host.historyCalls.length);
    await cancel.click();
    await waitForRequest(count + 4);
    await publish(snapshot("resume_waiting", 4, "newer event beats the cancellation response", "G"));
    await page.getByText("newer event beats the cancellation response", { exact: true }).waitFor();
    await resolve(count + 3, snapshot("idle", 5, "older cancellation journal", "G"));
    await page.waitForFunction(n => window.host.historyCalls.length > n, historyCount);
    if (await page.getByText("older cancellation journal", { exact: true }).count()) throw new Error("迟到的取消结果覆盖了状态");
    results.push({ name: "取消 RPC 的状态丢弃时，历史仍自动刷新", status: "passed" });
    return results;
  } finally {
    await page.unroute(adapters);
    await page.unroute(harness);
    await page.goto(preview);
  }
}
