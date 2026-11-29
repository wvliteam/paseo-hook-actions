// Run with playwright-cli against the H5 preview. No settings are saved.
async page => {
  const preview = page.url();
  const viewport = page.viewportSize();
  const results = [];
  page.setDefaultTimeout(5000);
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const check = async (name, run) => {
    try { await run(); results.push({ name, status: "passed" }); }
    catch (error) { results.push({ name, status: "failed", message: String(error) }); }
  };
  const open = async (width, height) => {
    await page.setViewportSize({ width, height });
    await page.goto(preview);
    await page.getByRole("button", { name: "新增规则", exact: true }).click();
    return page.getByRole("dialog", { name: "新增规则", exact: true });
  };
  try {
    for (const move of [false, true]) await check("P2 · 页面已滚动 · " + (move ? "移动鼠标后" : "首次悬停后") + "原地点击选中", async () => {
      const editor = await open(375, 340);
      const scrollY = await page.evaluate(() => window.scrollY);
      assert(scrollY > 0, "前提未满足：底层页面必须已滚动");
      await editor.getByRole("button", { name: /^触发时机:/ }).click();
      const menu = editor.getByTestId("rule-select-options");
      const row = menu.getByRole("button", { name: "轮次成功后", exact: true });
      const box = await row.boundingBox();
      const point = { x: box.x + 40, y: box.y + 14 };
      await page.mouse.move(point.x, point.y);
      const hint = editor.getByTestId("rule-select-hint");
      await hint.waitFor();
      if (move) { point.x += 20; point.y += 8; await page.mouse.move(point.x, point.y); }
      // Wait beyond the hide delay so transient visibility cannot pass the check.
      await page.waitForTimeout(200);
      assert(await hint.isVisible(), "原地点击前悬浮说明必须持续可见");
      const hit = await page.evaluate(({ x, y }) => {
        const el = document.elementFromPoint(x, y);
        return { option: el?.closest('button')?.getAttribute('aria-label'), tooltip: !!el?.closest('[role="tooltip"]') };
      }, point);
      await page.screenshot({ path: "/tmp/opencode-tooltip-regression-" + (move ? "move" : "show") + ".png" });
      // Deliberately no pointer detour, Escape, force-click, or page scroll reset.
      await page.mouse.click(point.x, point.y);
      const selected = await editor.getByTestId("rule-select-trigger").first().getAttribute("aria-label");
      const count = await menu.count();
      assert(!hit.tooltip && hit.option === "轮次成功后" && selected === "触发时机: 轮次成功后" && count === 0,
        JSON.stringify({ scrollY, point, hit, selected, menuCount: count }));
    });

    for (const kind of ["info", "option"]) await check("P3 · " + kind + " · hover-out 保留焦点说明，Escape 与 blur 可关闭", async () => {
      const editor = await open(990, 800);
      const trigger = editor.getByRole("button", { name: /^触发时机:/ });
      if (kind === "option") await trigger.click();
      const source = kind === "info" ? editor.getByRole("button", { name: "触发时机说明", exact: true }) :
        editor.getByTestId("rule-select-options").getByRole("button", { name: "轮次成功后", exact: true });
      const hint = editor.getByTestId(kind === "info" ? "rule-select-help" : "rule-select-hint");
      await source.focus();
      await source.hover();
      await hint.waitFor();
      await page.mouse.move(1, 1);
      await page.waitForTimeout(250);
      assert(await source.evaluate(el => el === document.activeElement), "测试过程中焦点已丢失");
      assert(await hint.count() === 1 && await hint.isVisible(), "焦点仍在原控件，说明却因 hover-out 消失");
      await hint.hover();
      await page.mouse.move(1, 1);
      await page.waitForTimeout(250);
      assert(await hint.isVisible(), "离开说明区域不应隐藏仍有焦点的说明");
      await page.keyboard.press("Escape");
      await hint.waitFor({ state: "hidden" });
      await trigger.focus();
      await source.focus();
      await hint.waitFor();
      await trigger.focus();
      await hint.waitFor({ state: "hidden" });
      await source.hover();
      await source.focus();
      await trigger.focus();
      await page.waitForTimeout(250);
      assert(await hint.isVisible(), "焦点移走但仍悬停时不应隐藏说明");
      await page.mouse.move(1, 1);
      await hint.waitFor({ state: "hidden" });
    });

    for (const kind of ["info", "option"]) await check("P3 · " + kind + " · 跨控件 hover 与 focus 结束后恢复仍活动的说明", async () => {
      const editor = await open(990, 800);
      const trigger = editor.getByRole("button", { name: /^触发时机:/ });
      await trigger.click();
      const menu = editor.getByTestId("rule-select-options");
      const source = kind === "info" ? editor.getByRole("button", { name: "触发时机说明", exact: true }) :
        menu.getByRole("button", { name: "新会话启动前", exact: true });
      const other = menu.getByRole("button", { name: "轮次失败后", exact: true });
      const hint = editor.getByTestId(kind === "info" ? "rule-select-help" : "rule-select-hint");
      const otherHint = editor.getByTestId("rule-select-hint");
      await source.focus();
      await hint.waitFor();
      const sourceText = await hint.innerText();
      await other.hover({ position: { x: 24, y: 18 } });
      await otherHint.getByText(/^轮次失败后：/).waitFor();
      await page.mouse.move(1, 1);
      await page.waitForTimeout(250);
      assert(await source.evaluate(el => el === document.activeElement), "跨控件悬停不应移走原控件焦点");
      assert(await hint.isVisible() && await hint.innerText() === sourceText, "其他控件 hover-out 后未恢复原焦点说明");

      await other.hover({ position: { x: 24, y: 18 } });
      await otherHint.getByText(/^轮次失败后：/).waitFor();
      await other.focus();
      await source.focus();
      await hint.getByText(sourceText, { exact: true }).waitFor();
      await trigger.focus();
      await page.waitForTimeout(250);
      assert(await otherHint.isVisible() && (await otherHint.innerText()).startsWith("轮次失败后："), "其他控件 blur 后未恢复仍悬停的说明");
      await page.mouse.move(1, 1);
      await otherHint.waitFor({ state: "hidden" });
    });

    await check("P3 · 关闭菜单清理焦点来源，后续 hover-out 不恢复已卸载菜单项", async () => {
      const editor = await open(990, 800);
      await editor.getByRole("button", { name: /^触发时机:/ }).click();
      const menu = editor.getByTestId("rule-select-options");
      const row = menu.getByRole("button", { name: "新会话启动前", exact: true });
      await row.focus();
      await editor.getByTestId("rule-select-hint").waitFor();
      await row.press("Enter");
      await menu.waitFor({ state: "hidden" });
      await editor.getByRole("button", { name: "触发时机说明", exact: true }).hover();
      await editor.getByTestId("rule-select-help").waitFor();
      await page.mouse.move(1, 1);
      await page.waitForTimeout(250);
      assert(await editor.getByRole("tooltip").count() === 0, "关闭菜单后恢复了已卸载菜单项的说明");
    });
    return results;
  } finally {
    await page.goto(preview);
    if (viewport) await page.setViewportSize(viewport);
  }
}
