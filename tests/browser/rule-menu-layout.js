// Open the H5 preview with Playwright CLI, then run:
// playwright-cli run-code --filename=tests/browser/rule-menu-layout.js
async page => {
  const preview = page.url();
  const results = [];
  page.setDefaultTimeout(4500);
  for (const width of [990, 375]) {
    await page.setViewportSize({ width, height: 800 });
    for (const kind of ["existing", "AND", "OR"]) {
      await page.goto(preview);
      await page.getByRole("button", { name: "编辑规则列表", exact: true }).click();
      await page.getByRole("button", { name: "编辑规则 transient-error-prompt", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "编辑规则" });
      if (kind === "existing") {
        await dialog.getByRole("textbox", { name: "目标值", exact: true }).fill("");
      } else {
        await dialog.getByRole("button", { name: kind === "AND" ? "＋ AND" : "＋ OR 条件组", exact: true }).click();
      }
      const warning = dialog.getByRole("alert").last();
      for (const [label, choice] of [["字段", "Provider"], ["运算符", "not_equal · 不等于"]]) {
        const name = width + "px · " + (kind === "existing" ? "已有条件" : kind + " 草稿") + " · " + label;
        const trigger = dialog.getByRole("button", { name: new RegExp("^" + label + ":") }).last();
        await trigger.evaluate(el => el.scrollIntoView({ block: "center" }));
        const orButton = dialog.getByRole("button", { name: "＋ OR 条件组", exact: true });
        const before = await Promise.all([warning.boundingBox(), orButton.boundingBox()]);
        await trigger.click();
        const menu = dialog.getByTestId("rule-select-options");
        await menu.waitFor();
        const after = await Promise.all([warning.boundingBox(), orButton.boundingBox()]);
        if (after.some((box, i) => !box || !before[i] || Math.abs(box.y - before[i].y) > 1)) {
          throw new Error(name + " · 展开菜单移动了校验提示或 OR 按钮");
        }
        const geometry = await menu.evaluate(el => {
          const box = el.getBoundingClientRect();
          const dialog = el.closest('[role="dialog"]');
          const alert = [...dialog.querySelectorAll('[role="alert"]')].at(-1).getBoundingClientRect();
          const toggle = dialog.querySelector('[aria-expanded="true"]').getBoundingClientRect();
          const x = (Math.max(box.left, alert.left) + Math.min(box.right, alert.right)) / 2;
          const y = (Math.max(box.top, alert.top) + Math.min(box.bottom, alert.bottom)) / 2;
          return { anchored: Math.abs(box.top - toggle.bottom) <= 8, coversWarning: y > alert.top && y < alert.bottom &&
            x > alert.left && x < alert.right && el.contains(document.elementFromPoint(x, y)) };
        });
        if (!geometry.anchored || !geometry.coversWarning) throw new Error(name + " · 菜单应浮在触发器下方，并接收与校验提示重叠处的点击");
        await dialog.getByRole("button", { name: choice, exact: true }).click();
        if (await trigger.getAttribute("aria-expanded") !== "false" || !(await trigger.getAttribute("aria-label"))?.endsWith(choice)) {
          throw new Error(name + " · 选中后应收起并显示新值");
        }
        results.push({ name, status: "passed" });
      }
    }
    await page.goto(preview);
    await page.getByRole("button", { name: "新增规则", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "新增规则" });
    const menu = editor.getByTestId("rule-select-options");
    const scroller = editor.getByTestId("rule-editor-scroll");
    const action = editor.getByRole("button", { name: /^操作类型:/ }).first();
    await action.evaluate(el => el.scrollIntoView({ block: "end" }));
    await action.click();
    await menu.waitFor();
    const [source, list] = await Promise.all([action.boundingBox(), menu.boundingBox()]);
    if (!source || !list || Math.abs(source.y - list.y - list.height) > 8) throw new Error("底部菜单应向上展开");
    await menu.getByRole("button", { name: "command · 执行命令" }).click();
    const command = editor.getByRole("button", { name: /^候选命令:/ });
    await command.click();
    await menu.getByRole("button", { name: "/compact · 压缩上下文" }).click();
    results.push({ name: width + "px · 底部向上展开、动作和命令点选", status: "passed" });

    await editor.getByRole("button", { name: "＋ 添加动作" }).click();
    const field = editor.getByRole("button", { name: /^字段:/ }).first();
    const operator = editor.getByRole("button", { name: /^运算符:/ }).first();
    await field.evaluate(el => el.scrollIntoView({ block: "center" }));
    await field.click();
    await operator.click();
    await menu.getByRole("button", { name: "equal · 等于" }).waitFor();
    if (await field.getAttribute("aria-expanded") !== "false" || await menu.count() !== 1) throw new Error("应只展开一个菜单");
    const target = editor.getByRole("textbox", { name: "目标值" }).first();
    await target.click();
    if (await menu.count() || !await target.evaluate(el => el === document.activeElement)) throw new Error("点击其他输入框应收起菜单并聚焦");
    await operator.click();
    await menu.waitFor();
    await scroller.evaluate(el => { el.scrollTop += el.scrollTop > 20 ? -20 : 20; });
    await page.waitForFunction(() => {
      const menu = document.querySelector('[data-testid="rule-select-options"]')?.getBoundingClientRect();
      const trigger = document.querySelector('[data-testid="rule-select-trigger"][aria-expanded="true"]')?.getBoundingClientRect();
      return !!menu && !!trigger && Math.min(Math.abs(menu.top - trigger.bottom), Math.abs(trigger.top - menu.bottom)) <= 6;
    });
    await scroller.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await menu.waitFor({ state: "hidden" });
    results.push({ name: width + "px · 菜单切换、点击外部和表单滚动", status: "passed" });
  }
  return results;
}
