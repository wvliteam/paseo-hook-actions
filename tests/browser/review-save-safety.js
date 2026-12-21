async page => {
  const preview = page.url();
  const settingsModule = await page.evaluate(() => performance.getEntriesByType("resource")
    .find(entry => new URL(entry.name).pathname.endsWith("/client/settings.tsx"))?.name);
  const fixture = new URL("../tests/browser/fixtures/i18n-errors-host.jsx", settingsModule).href;
  const harness = new URL("/save-safety-test.html", preview).href;
  const adapters = /(settings-store|host-ui)[.]tsx/;
  const button = name => page.getByRole("button", { name, exact: true });
  const results = [];
  const observe = async (name, fn) => {
    try { await fn(); results.push({ name, status: "passed" }); }
    catch (error) { results.push({ name, status: "failed", message: String(error.message || error) }); }
  };
  try {
    await observe("规则导出明确提示检查内联值和动作快照", async () => {
      await button("编辑规则列表").click();
      await button("导入 / 导出").click();
      await page.getByText(/分享前请检查内联提示、环境变量和已保存动作的参数快照/).waitFor({ timeout: 2000 });
    });
    await page.goto(preview);
    await observe("预览写入失败不报告已保存，规则草稿仍可重试", async () => {
      await page.evaluate(() => {
        window.originalSetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (...args) {
          if (args[0] === "paseo-recovery-h5-preview-v1") throw new DOMException("fixture quota", "QuotaExceededError");
          return window.originalSetItem.apply(this, args);
        };
      });
      await button("编辑规则列表").click();
      await page.getByRole("checkbox", { name: /^启用规则 / }).first().click({ timeout: 2500 });
      await button("保存规则").click({ timeout: 2500 });
      try {
        await page.getByRole("alert").filter({ hasText: /草稿已保留，请重试保存/ }).waitFor({ timeout: 2000 });
        if (await page.getByText("已保存预览数据", { exact: true }).count() || !await button("重试保存").isEnabled()) {
          throw new Error("失败后错误报告成功或关闭了草稿");
        }
      } finally {
        await page.evaluate(() => { Storage.prototype.setItem = window.originalSetItem; delete window.originalSetItem; });
      }
    });
    await page.route(adapters, route => route.fulfill({ contentType: "text/javascript", body: "export * from "+JSON.stringify(fixture) }));
    await page.route(harness, route => route.fulfill({ contentType: "text/html", body:
      '<meta charset="utf-8"><div id="root"></div><script type="module">import {host} from '+JSON.stringify(fixture)+';window.host=host;</script>' }));
    await page.goto(harness);
    await page.waitForFunction(() => !!window.host);
    await observe("保存压缩设置失败会原位提示并保留输入", async () => {
      await page.evaluate(() => window.host.open("guard-save", "zh-CN", "fixture save conflict"));
      await page.getByRole("radio", { name: "执行保护", exact: true }).click();
      await button("压缩等待时长").click();
      const input = page.getByRole("textbox", { name: "压缩等待时长（秒）" });
      await input.fill("450");
      await button("保存压缩等待时长").click();
      await page.getByRole("alert").filter({ hasText: /fixture save conflict/ }).waitFor({ timeout: 2000 });
      if (await input.inputValue() !== "450" || !await button("保存压缩等待时长").isEnabled()) throw new Error("没有保留可重试的输入");
    });
    await observe("动作页切换总开关失败时保留原值并提示核对重试", async () => {
      await page.evaluate(() => window.host.open("guard-save", "zh-CN", "fixture toggle rejected"));
      await page.getByRole("radio", { name: /^动作与目标 / }).click();
      const toggle = page.getByRole("switch", { name: "启用自动规则" });
      const before = await toggle.getAttribute("aria-checked");
      await toggle.click();
      const alert = page.getByRole("alert").filter({ hasText: /请核对开关状态后重试/ });
      await alert.waitFor({ timeout: 2000 });
      if ((await alert.textContent()).includes("fixture toggle rejected")) throw new Error("显示了底层写入错误");
      if (await toggle.getAttribute("aria-checked") !== before) throw new Error("保存失败但开关变更了");
    });
    await observe("目标保存期间不能关闭或更改快照，失败后还可编辑", async () => {
      await page.evaluate(() => window.host.open("target-save", "zh-CN", ""));
      await page.getByRole("radio", { name: /^动作与目标 / }).click();
      await button("通知与 MCP").click();
      await button("登记目标").click();
      await page.getByLabel("目标标识").fill("safe-fixture");
      await page.getByLabel("服务地址（HTTP/HTTPS）").fill("https://example.invalid/hook");
      await button("保存目标").click();
      await page.waitForFunction(() => typeof window.host.resolveTargetSave === "function");
      try {
        if (!await button("取消").isDisabled()) throw new Error("保存期间可以关闭弹窗");
        const input = page.getByLabel("目标标识");
        if (await input.count() && await input.isEditable()) throw new Error("保存期间目标仍可编辑");
      } finally { await page.evaluate(() => window.host.resolveTargetSave(false)); }
      await page.getByRole("alert").filter({ hasText: /目标保存失败/ }).waitFor();
      if (await page.getByLabel("目标标识").inputValue() !== "safe-fixture" || !await button("取消").isEnabled()) throw new Error("目标保存失败后修改丢失");
      await button("取消").click();
      await button("放弃更改").click();
      await page.getByRole("radio", { name: /^规则 / }).click();
      await button("编辑规则列表").waitFor();
      if (await page.getByRole("alert").filter({ hasText: /fixture target write rejected/ }).count()) {
        throw new Error("目标保存错误被显示为规则保存错误");
      }
      await page.evaluate(() => { window.host.recovery.save = async () => {
        window.host.recovery.saveError = "fixture rule write rejected";
        return false;
      }; });
      await button("编辑规则列表").click();
      await page.getByRole("checkbox", { name: "启用规则 fixture-rule" }).click();
      await button("保存规则").click();
      const alert = page.getByRole("alert").filter({ hasText: /规则保存失败.*草稿已保留，请重试保存/ });
      await alert.waitFor();
      if ((await alert.textContent()).includes("fixture rule write rejected") || await alert.count() !== 1 ||
          await page.getByTestId("draft-savebar").getByRole("alert").filter({ hasText: /草稿已保留，请重试保存/ }).count() !== 1) {
        throw new Error("Web 应只在保存栏显示一份完整规则写入错误");
      }
    });
    return results;
  } finally {
    await page.unroute(adapters);
    await page.unroute(harness);
    await page.goto(preview);
  }
}
