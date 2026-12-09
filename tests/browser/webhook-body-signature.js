// Open the Vite H5 preview, then run: playwright-cli run-code --filename=tests/browser/webhook-body-signature.js
async page => {
  const results = [];
  const btn = name => page.getByRole("button", { name, exact: true });

  await page.getByRole("radio", { name: /^动作与目标 / }).click();
  await btn("通知与 MCP").click();
  await btn("登记目标").click();

  const idInput = page.getByLabel("目标标识").last();
  const urlInput = page.getByLabel("服务地址（HTTP/HTTPS）").last();
  const bodyInput = page.getByLabel("请求体（JSON，可选）").last();
  const testBtn = btn("发送测试通知").last();

  await idInput.fill("wh-browser-sig");
  await urlInput.fill("https://example.com/hook");

  // 1. Run test with default (undefined) body -> completed result appears.
  await testBtn.click();
  const resultText = page.getByText(/预览模式模拟测试成功/);
  await resultText.waitFor({ timeout: 5000 });
  results.push({ name: "默认空 body 测试成功展示结果", status: "passed" });

  // 2. Switch body from undefined -> JSON null: completed result must be invalidated/cleared immediately.
  await bodyInput.fill("null");
  await page.waitForFunction(() => !document.body.innerText.includes("预览模式模拟测试成功"), null, { timeout: 5000 });
  results.push({ name: "body 从 undefined 切换为 JSON null 后旧结果失效", status: "passed" });

  // 3. Run test with JSON null body -> result appears again.
  await testBtn.click();
  await resultText.waitFor({ timeout: 5000 });
  results.push({ name: "JSON null body 测试成功展示结果", status: "passed" });

  // 4. Switch body from JSON null -> undefined (empty): completed result must be invalidated/cleared immediately.
  await bodyInput.fill("");
  await page.waitForFunction(() => !document.body.innerText.includes("预览模式模拟测试成功"), null, { timeout: 5000 });
  results.push({ name: "body 从 JSON null 切回 undefined 后旧结果失效", status: "passed" });

  // 5. In-flight race: start request A, switch body to JSON null before A resolves, start & resolve B,
  // then resolve late response A -> B's result must remain and A's late response must never overwrite it.
  await page.evaluate(() => {
    window.__prevPaseoPreviewRpc = {
      has: Object.prototype.hasOwnProperty.call(window, "__paseoPreviewRpc"),
      value: window.__paseoPreviewRpc,
    };
    window.__prevTestWebhookPending = {
      has: Object.prototype.hasOwnProperty.call(window, "__testWebhookPending"),
      value: window.__testWebhookPending,
    };
    const pending = [];
    window.__testWebhookPending = pending;
    window.__paseoPreviewRpc = (name, payload) => new Promise(resolve => {
      pending.push({ name, payload, resolve });
    });
  });

  try {
    await testBtn.click();
    await page.waitForFunction(() => window.__testWebhookPending.length === 1, null, { timeout: 5000 });

    // Edit body while request A is still in-flight -> button re-enables for config B.
    await bodyInput.fill("null");
    await btn("发送测试通知").last().click();
    await page.waitForFunction(() => window.__testWebhookPending.length === 2, null, { timeout: 5000 });

    // Resolve B first, then resolve stale A late.
    await page.evaluate(() => {
      window.__testWebhookPending[1].resolve({ ok: true, status: 200, durationMs: 12, message: "配置 B 测试成功" });
    });
    await page.getByText("配置 B 测试成功").waitFor({ timeout: 5000 });

    await page.evaluate(() => {
      window.__testWebhookPending[0].resolve({ ok: true, status: 200, durationMs: 99, message: "旧配置 A 迟到结果" });
    });
    await page.waitForTimeout(100);
    const bodyText = await page.evaluate(() => document.body.innerText);
    if (bodyText.includes("旧配置 A 迟到结果") || !bodyText.includes("配置 B 测试成功")) {
      throw new Error("在途配置切换后，旧响应 A 覆盖了新配置 B 的结果");
    }
    results.push({ name: "请求未完成时修改配置，旧响应迟到不会覆盖新测试结果", status: "passed" });
  } finally {
    await page.evaluate(() => {
      if (window.__prevPaseoPreviewRpc?.has) window.__paseoPreviewRpc = window.__prevPaseoPreviewRpc.value;
      else delete window.__paseoPreviewRpc;
      if (window.__prevTestWebhookPending?.has) window.__testWebhookPending = window.__prevTestWebhookPending.value;
      else delete window.__testWebhookPending;
      delete window.__prevPaseoPreviewRpc;
      delete window.__prevTestWebhookPending;
    });
  }

  // Test invalid JSON draft invalidation after global hook cleanup.
  await bodyInput.fill("{invalid");
  await page.waitForFunction(() => !document.body.innerText.includes("配置 B 测试成功"), null, { timeout: 5000 });
  await page.getByText(/JSON 格式有误/).waitFor({ timeout: 5000 });
  results.push({ name: "body 切换为无效 JSON 草稿后旧结果失效并提示格式错误", status: "passed" });

  return results;
}
