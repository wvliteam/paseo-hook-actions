// Open the H5 preview with Playwright CLI, then run:
// playwright-cli run-code --filename=tests/browser/rule-menu-layout.js
async page => {
  const preview = page.url();
  const results = [];
  page.setDefaultTimeout(4500);
  await page.getByRole("button", { name: "重置演示", exact: true }).click();
  for (const width of [990, 375]) {
    await page.setViewportSize({ width, height: 800 });
    for (const kind of ["existing", "AND", "OR"]) {
      await page.goto(preview);
      await page.getByRole("button", { name: "编辑规则列表", exact: true }).click();
      await page.getByRole("button", { name: "编辑规则 transient-error-prompt", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "编辑规则" });
      if (kind === "existing") {
        await dialog.getByRole("textbox", { name: "值", exact: true }).fill("");
      } else {
        await dialog.getByRole("button", { name: kind === "AND" ? "添加条件" : "添加另一组", exact: true }).click();
      }
      const warning = dialog.getByRole("alert").last();
      for (const [label, choice] of [["字段", "会话引擎"], ["比较方式", "不等于"]]) {
        const name = width + "px · " + (kind === "existing" ? "已有条件" : kind + " 草稿") + " · " + label;
        const trigger = dialog.getByRole("button", { name: new RegExp("^" + label + ":") }).last();
        await trigger.evaluate(el => el.scrollIntoView({ block: "center" }));
        const orButton = dialog.getByRole("button", { name: "添加另一组", exact: true });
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
    if (width === 375) await page.getByRole("button", { name: "切换配色" }).click();
    await page.getByRole("button", { name: "新增规则", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "新增规则" });
    const menu = editor.getByTestId("rule-select-options");
    const scroller = editor.getByTestId("rule-editor-scroll");
    const timing = editor.getByRole("button", { name: /^触发时机:/ });
    const enable = editor.getByRole("checkbox", { name: "启用规则" });
    await editor.getByRole("button", { name: "从场景预设填充", exact: true }).click();
    const formLayout = async valueLabel => {
      const select = label => editor.getByRole("button", { name: new RegExp("^" + label + ":") }).first();
      const hook = await timing.boundingBox();
      const toggle = await enable.boundingBox();
      const name = await editor.getByRole("textbox", { name: "规则名称", exact: true }).boundingBox();
      const details = await editor.getByRole("button", { name: "规则标识与备注", exact: true }).boundingBox();
      const field = await select("字段").boundingBox();
      const operator = await select("比较方式").boundingBox();
      const value = await editor.getByRole("textbox", { name: valueLabel, exact: true }).boundingBox();
      const remove = await editor.getByRole("button", { name: "删除条件" }).boundingBox();
      const scope = await editor.getByRole("button", { name: "工作区范围" }).boundingBox();
      const action = await select("执行动作").boundingBox();
      const cancel = await editor.getByRole("button", { name: "取消", exact: true }).boundingBox();
      const confirm = await editor.getByRole("button", { name: "添加到草稿", exact: true }).boundingBox();
      if (!(hook.y < toggle.y && toggle.y < name.y && name.y < details.y)) throw new Error("规则基本信息区段顺序不一致");
      if (!(details.y < field.y && field.y < scope.y && scope.y < action.y)) throw new Error("规则匹配条件、工作区与执行步骤顺序不一致");
      if (confirm.y <= hook.y || Math.abs(cancel.y - confirm.y) > 1 || cancel.x >= confirm.x) throw new Error("底部按钮顺序不一致");
      const centerY = box => box.y + box.height / 2;
      const valueAligned = width === 375
        ? value.y >= field.y + field.height
        : Math.abs(centerY(field) - centerY(value)) <= 1;
      if (Math.abs(centerY(field) - centerY(operator)) > 1 ||
        Math.abs(centerY(field) - centerY(remove)) > 1 ||
        remove.x <= operator.x || !valueAligned) {
        throw new Error("条件行没有按可用宽度排列");
      }
      return {
        nameOffset: name.y - toggle.y,
        detailsOffset: details.y - name.y,
        fieldX: field.x,
        fieldWidth: field.width,
        operatorX: operator.x,
        valueWidth: value.width,
        removeX: remove.x,
        confirmWidth: confirm.width,
      };
    };
    const recoveryLayout = await formLayout("值");
    const beforeTiming = await enable.boundingBox();
    await timing.click();
    await menu.waitFor();
    const [triggerBox, menuBox, afterTiming] = await Promise.all([timing.boundingBox(), menu.boundingBox(), enable.boundingBox()]);
    if (!beforeTiming || !afterTiming || !triggerBox || !menuBox || Math.abs(beforeTiming.y - afterTiming.y) > 1 ||
      Math.abs(triggerBox.y + triggerBox.height - menuBox.y) > 8 || menuBox.height > 281) throw new Error("Hook 菜单应限高并浮在原表单上方");
    const success = menu.getByRole("button", { name: "轮次成功后", exact: true });
    await success.hover();
    await editor.getByTestId("rule-select-hint").getByText(/\/hook-input 发起任务并指定工作区/).waitFor({ state: "visible" });
    await menu.getByRole("button", { name: "会话归档后", exact: true }).click();
    await editor.getByRole("button", { name: "触发时机: 会话归档后" }).waitFor();
    await timing.click();
    await menu.getByRole("button", { name: "新会话启动前", exact: true }).click();
    await editor.getByRole("button", { name: "添加匹配条件" }).click();
    const eventLayout = await formLayout("条件值");
    // Field labels can wrap to different heights. formLayout checks row alignment; compare shared widths and positions independently.
    for (const [property, value] of Object.entries(eventLayout)) {
      if (Math.abs(value - recoveryLayout[property]) > 1) throw new Error("切换 Hook 后共用控件的间距、宽度或对齐发生改变: " + property);
    }
    if (await enable.getAttribute("aria-checked") !== "false") throw new Error("新建事件规则应默认停用");
    await enable.click();
    await editor.getByRole("button", { name: "删除条件" }).click();
    await editor.getByRole("button", { name: "添加匹配条件" }).waitFor();
    results.push({ name: width + "px · 启动与失败规则共用布局、独立启用状态和可选条件", status: "passed" });
    await timing.click();
    await menu.getByRole("button", { name: "轮次失败后", exact: true }).click();
    results.push({ name: width + "px · Hook 菜单限高、悬停说明和滚动选择", status: "passed" });
    const action = editor.getByRole("button", { name: /^执行动作:/ }).first();
    await action.evaluate(el => el.scrollIntoView({ block: "end" }));
    await action.click();
    await menu.waitFor();
    const [source, list] = await Promise.all([action.boundingBox(), menu.boundingBox()]);
    if (!source || !list || Math.abs(source.y - list.y - list.height) > 8) throw new Error("底部菜单应向上展开");
    await menu.getByRole("button", { name: "内置 · 压缩上下文", exact: true }).click();
    if (await editor.getByRole("textbox", { name: "命令", exact: true }).count()) throw new Error("规则仍暴露命令参数编辑");
    results.push({ name: width + "px · 底部菜单向上展开并选择预配置命令", status: "passed" });

    const appendAction = editor.getByRole("button", { name: "＋ 添加动作", exact: true });
    await appendAction.press("ArrowDown");
    await menu.waitFor();
    await page.waitForFunction(() => {
      const options = document.querySelector('[data-testid="rule-select-options"]');
      return options?.contains(document.activeElement);
    });
    if (await menu.locator('[aria-selected="true"]').count()) throw new Error("追加动作菜单不应有已选项");
    await menu.getByRole("button", { name: "内置 · 发送接续提示", exact: true }).click();
    await menu.waitFor({ state: "hidden" });
    const field = editor.getByRole("button", { name: /^字段:/ }).first();
    const operator = editor.getByRole("button", { name: /^比较方式:/ }).first();
    await field.evaluate(el => el.scrollIntoView({ block: "center" }));
    await field.click();
    await operator.click();
    await menu.getByRole("button", { name: "等于", exact: true }).waitFor();
    if (await field.getAttribute("aria-expanded") !== "false" || await menu.count() !== 1) throw new Error("应只展开一个菜单");
    const target = editor.getByRole("textbox", { name: "值" }).first();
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
  const layoutCases = [
    { windowWidth: 990, modalWidth: 520, locale: "zh-CN" },
    { windowWidth: 375, locale: "zh-CN" },
    { windowWidth: 320, locale: "en" },
  ];
  for (const { windowWidth, modalWidth, locale } of layoutCases) {
    await page.setViewportSize({ width: windowWidth, height: 800 });
    const url = new URL(preview);
    url.searchParams.set("lang", locale);
    await page.goto(url.href);
    const english = locale === "en";
    const labels = english
      ? { view: "Inspect rule codex-turn-limit", title: "Edit rule", field: "Field", provider: "Session provider", error: "Error code", value: "Value" }
      : { view: "查看规则 codex-turn-limit", title: "编辑规则", field: "字段", provider: "会话引擎", error: "错误码", value: "值" };
    await page.getByRole("button", { name: labels.view, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: labels.title, exact: true });
    if (modalWidth) await dialog.evaluate((el, measuredWidth) => { el.style.width = measuredWidth + "px"; }, modalWidth);
    for (const label of [labels.provider, labels.error]) {
      const button = dialog.getByRole("button", { name: labels.field + ": " + label, exact: true });
      const value = button.getByTestId("rule-select-selected-value");
      await value.scrollIntoViewIfNeeded();
      const readable = await value.evaluate((el, expectedLabel) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const box = el.getBoundingClientRect();
        const trigger = el.closest('[role="button"]');
        const boundary = trigger.getBoundingClientRect();
        const glyphs = [...range.getClientRects()];
        return el.textContent === expectedLabel && trigger.getAttribute("aria-expanded") === "false" && glyphs.length > 0 &&
          glyphs.every(rect => rect.left >= Math.max(box.left, boundary.left) - 1
            && rect.right <= Math.min(box.right, boundary.right, window.innerWidth) + 1
            && rect.top >= Math.max(box.top, boundary.top) - 1
            && rect.bottom <= Math.min(box.bottom, boundary.bottom) + 1);
      }, label);
      if (!readable) throw new Error(windowWidth + "px " + locale + " · 关闭的字段选择器必须完整显示 " + label);
    }
    const errorRow = dialog.getByTestId("rule-condition-controls").filter({
      has: page.getByRole("button", { name: labels.field + ": " + labels.error, exact: true }),
    });
    const operand = errorRow.getByRole("textbox", { name: labels.value, exact: true });
    const code = "session_turn_limit_exceeded";
    const [fieldBox, inputBox, rowBox] = await Promise.all([
      errorRow.getByRole("button", { name: labels.field + ": " + labels.error, exact: true }).boundingBox(),
      operand.boundingBox(), errorRow.boundingBox(),
    ]);
    if (!fieldBox || !inputBox || !rowBox || inputBox.y + 1 < fieldBox.y + fieldBox.height || inputBox.width < rowBox.width - 2) {
      throw new Error(windowWidth + "px " + locale + " · 受限弹窗中条件值应换到完整宽度的一行");
    }
    await operand.click();
    await operand.press("ControlOrMeta+a");
    const selected = await operand.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd));
    if (selected !== code) throw new Error(windowWidth + "px " + locale + " · 必须能选中完整的错误码");
    await operand.press("ArrowRight");
    await operand.press("Backspace");
    if (await operand.inputValue() !== code.slice(0, -1)) throw new Error("错误码末尾应可在输入框内逐字编辑");
    await operand.press("d");
    if (await operand.inputValue() !== code) throw new Error("错误码编辑不得修改有效值语义");
    results.push({ name: (modalWidth ? windowWidth + "px 宿主 / " + modalWidth + "px 弹窗" : windowWidth + "px") + " · " + locale + " 条件标签可读且完整错误码可选可编辑", status: "passed" });
  }
  return results;
}
