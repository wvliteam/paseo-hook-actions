// Run via `npm run test:browser:ci -- batch1-ui-ux` or `playwright-cli run-code --filename=tests/browser/batch1-ui-ux.js`
async page => {
  page.setDefaultTimeout(6500);
  const keys = ["paseo-recovery-h5-preview-v1", "paseo-action-templates-h5-preview-v1"];
  const original = await page.evaluate(list => list.map(k => localStorage.getItem(k)), keys);
  const baseUrl = page.url().split("?")[0];
  const viewport = page.viewportSize();
  const results = [];
  const check = (cond, msg) => { if (!cond) throw new Error(msg); };
  const button = (root, name) => root.getByRole("button", { name, exact: typeof name === "string" });
  const labelFits = label => label.evaluate(el => {
    const labelBox = el.getBoundingClientRect();
    return labelBox.width > 0 && labelBox.left >= 0 && labelBox.right <= innerWidth + 1
      && el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1;
  });

  const seed = async (values, lang = "zh-CN") => {
    await page.evaluate(({ key, values }) => localStorage.setItem(key, JSON.stringify(values)), { key: keys[0], values });
    await page.goto(`${baseUrl}?lang=${lang}`);
  };

  const sampleData = {
    enabled: true,
    rules: [
      {
        id: "enabled-fail",
        displayName: "Enabled Failure Rule",
        enabled: true,
        providers: ["codex"],
        conditions: [[{ field: "error.code", op: "equal", value: "session_turn_limit_exceeded" }]],
        trigger: { errorCodes: [], messageContains: [] },
        actions: [{ type: "continue", prompt: "go", stepId: "s1" }],
      },
      {
        id: "disabled-fail",
        displayName: "Disabled Failure Rule",
        enabled: false,
        providers: ["claude"],
        conditions: [[{ field: "error.message", op: "contains", value: "rate_limit" }]],
        trigger: { errorCodes: [], messageContains: [] },
        actions: [{ type: "note", text: "disabled-note", stepId: "s2" }],
      },
    ],
    hookRules: [
      {
        id: "evt-hook-1",
        enabled: false,
        event: "completed",
        providers: ["*"],
        actions: [{ type: "note", text: "evt", stepId: "h1" }],
      },
      {
        id: "start-hook-1",
        enabled: true,
        event: "create",
        providers: ["*"],
        workspaceIds: ["preview-workspace"],
        actions: [{ type: "instruction", text: "inst", stepId: "h2" }],
      },
    ],
    actionLists: [
      {
        id: "chain-1",
        name: "Shared Chain One",
        revision: 1,
        actions: [{ type: "note", text: "from-chain", stepId: "c1" }],
      },
    ],
    targets: [{ kind: "webhook", id: "hook-1", url: "https://example.invalid/hook", body: null }],
  };

  try {
    // 1. B1-1: Check narrow layouts both before and after a draft has changes.
    const narrowSampleData = {
      ...sampleData,
      hookRules: sampleData.hookRules.map(rule => {
        if (rule.id !== "evt-hook-1") return rule;
        return { ...rule, event: "slowTurn", tests: [[{ field: "wait.minutes", op: "gte", value: 5 }]] };
      }),
    };
    for (const lang of ["en", "zh-CN"]) {
      await page.setViewportSize({ width: 990, height: 844 });
      await seed(narrowSampleData, lang);
      const labels = lang === "en"
        ? {
            preview: "Preview matches",
            newRule: "New rule",
            edit: "Edit rule list",
            done: "Done editing",
            copy: "Duplicate rule enabled-fail",
            save: "Save rules",
            discard: "Discard",
            discardChanges: "Discard changes",
            threshold: "Turn duration threshold · Independent threshold",
            more: "More rule actions",
            importExport: "Import / Export",
            tabs: [/^Rules \(/, /^Actions & targets \(/, "Execution guards"],
            timings: [/^All 4$/, /^Failure recovery 2$/, /^Events & permissions 1$/, /^Session startup 1$/],
          }
        : {
            preview: "预览匹配",
            newRule: "新增规则",
            edit: "编辑规则列表",
            done: "退出编辑",
            copy: "复制规则 enabled-fail",
            save: "保存规则",
            discard: "放弃",
            discardChanges: "放弃更改",
            threshold: "轮次耗时达阈值 · 独立阈值",
            more: "更多规则操作",
            importExport: "导入 / 导出",
            tabs: [/^规则 \(/, /^动作与目标 \(/, "执行保护"],
            timings: [/^全部 4$/, /^失败恢复 2$/, /^事件与权限 1$/, /^会话启动 1$/],
          };
      const timingBadge = page.getByTestId("rule-row-evt-hook-1").getByText(labels.threshold, { exact: true });
      await timingBadge.waitFor();
      check(await labelFits(timingBadge), `${lang} desktop threshold label clipped`);

      for (const width of [320, 390, 430]) {
        const height = 844;
        await page.setViewportSize({ width, height });
        const insideViewport = box => {
          if (!box || box.width <= 0 || box.height <= 0) return false;
          if (box.x < 0 || box.y < 0) return false;
          return box.x + box.width <= width + 1 && box.y + box.height <= height + 1;
        };
        await page.waitForTimeout(80);
        const overflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        check(overflow.scrollWidth <= overflow.innerWidth, `${lang} ${width}px overflowed horizontally: ${overflow.scrollWidth} > ${overflow.innerWidth}`);

        for (const key of ["preview", "newRule", "edit", "more"]) {
          const box = await button(page, labels[key]).first().boundingBox();
          check(insideViewport(box), `${lang} ${width}px ${key} button outside viewport: ${JSON.stringify(box)}`);
          if (key === "newRule" || key === "preview") {
            check(await labelFits(button(page, labels[key]).first().getByText(labels[key], { exact: true })), `${lang} ${width}px ${key} label clipped`);
          }
        }
        // Check tabs and timing filters are readable (not clipped horizontally inside their own radio box)
        for (const pattern of [...labels.tabs, ...labels.timings]) {
          const radio = page.getByRole("radio", { name: pattern }).first();
          await radio.waitFor({ state: "visible" });
          check(await labelFits(radio.getByText(pattern)), `${lang} ${width}px filter ${pattern} label clipped`);
        }
        check(await labelFits(timingBadge), `${lang} ${width}px threshold label clipped`);
        for (const key of ["newRule", "preview"]) {
          await button(page, labels[key]).first().click();
          const launch = page.getByRole("dialog");
          await launch.waitFor({ state: "visible" });
          await page.keyboard.press("Escape");
          await launch.waitFor({ state: "hidden" });
        }

        // Enter edit mode and verify Done editing remains directly visible outside
        await button(page, labels.edit).click();
        const doneBox = await button(page, labels.done).boundingBox();
        check(insideViewport(doneBox),
          `${lang} ${width}px Done editing must remain directly visible`);
        check(await labelFits(button(page, labels.done).getByText(labels.done, { exact: true })),
          `${lang} ${width}px Done editing label clipped`);

        // Open More menu, close via Esc, reopen via keyboard, select Import / Export
        const moreBtn = button(page, labels.more);
        await moreBtn.click();
        const menu = page.getByTestId("rules-more-menu");
        await menu.waitFor({ state: "visible" });
        const menuBox = await menu.boundingBox();
        check(!!menuBox && menuBox.x >= 0 && menuBox.x + menuBox.width <= width + 1, `${lang} ${width}px More menu clipped outside viewport`);
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });

        await moreBtn.focus();
        await page.keyboard.press("Enter");
        await menu.waitFor({ state: "visible" });
        await button(menu, labels.importExport).click();
        await menu.waitFor({ state: "hidden" });
        const ieDialog = page.getByRole("dialog");
        await ieDialog.waitFor({ state: "visible" });
        await page.keyboard.press("Escape");
        await ieDialog.waitFor({ state: "hidden" });

        check(await labelFits(timingBadge), `${lang} ${width}px edit-mode threshold label clipped`);
        const timingLines = await timingBadge.evaluate(el => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return new Set(Array.from(range.getClientRects(), rect => rect.top)).size;
        });
        check(timingLines <= 2, `${lang} ${width}px edit-mode threshold label occupies ${timingLines} lines`);
        await button(page, labels.copy).click();
        const saveBar = page.getByTestId("draft-savebar");
        check(await button(saveBar, labels.save).isEnabled(), `${lang} ${width}px draft should be saveable`);
        const draftOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
        check(!draftOverflow, `${lang} ${width}px draft savebar overflowed horizontally`);
        for (const control of await saveBar.getByRole("button").all()) {
          const box = await control.boundingBox();
          check(insideViewport(box), `${lang} ${width}px draft savebar button outside viewport: ${JSON.stringify(box)}`);
        }
        await button(saveBar, labels.discard).click();
        const discardDialog = page.getByRole("dialog");
        await button(discardDialog, labels.discardChanges).click();
        await saveBar.waitFor({ state: "hidden" });
        await page.evaluate(() => window.scrollTo(0, 0));
      }
    }
    results.push({ name: "B1-1: 桌面与窄屏时机可读，320/390/430px 中英文浏览态与草稿态零横向溢出、保存栏可达、More 菜单键盘/Esc 可用", status: "passed" });

    // 2. B1-2: Fixed modal footer & dirty-form exit interception (Strategy A) across modals and exit methods
    await seed(sampleData, "zh-CN");
    await page.setViewportSize({ width: 375, height: 360 }); // Simulates small viewport with soft keyboard open
    await button(page, "新增规则").click();
    const newDialog = page.getByRole("dialog", { name: "新增规则" });
    await newDialog.waitFor();
    const footerBox = await newDialog.getByTestId("rule-editor-footer").boundingBox();
    const dialogBox = await newDialog.boundingBox();
    check(!!footerBox && !!dialogBox && footerBox.y + footerBox.height <= dialogBox.y + dialogBox.height + 2 && footerBox.y + footerBox.height <= 360,
      `固定底栏在短视口下未贴底可见: footer=${JSON.stringify(footerBox)}, dialog=${JSON.stringify(dialogBox)}`);

    // Unmodified NewRuleModal closes cleanly on Esc, x, backdrop, and Cancel
    await page.keyboard.press("Escape");
    await newDialog.waitFor({ state: "hidden" });

    await page.setViewportSize({ width: 1280, height: 800 });
    for (const cleanExit of ["cancel", "close", "backdrop"]) {
      await button(page, "新增规则").click();
      await newDialog.waitFor();
      if (cleanExit === "cancel") await button(newDialog, "取消").click();
      else if (cleanExit === "close") await newDialog.getByRole("button", { name: "关闭", exact: true }).click();
      else await page.locator(".rule-select-backdrop").click({ position: { x: 8, y: 8 } });
      await newDialog.waitFor({ state: "hidden" });
    }

    // Modified NewRuleModal intercepts Cancel, x, backdrop, Esc; dropdown Esc only closes dropdown; Keep editing preserves input
    await button(page, "新增规则").click();
    await button(newDialog, "规则标识与备注").click();
    await newDialog.getByRole("textbox", { name: "规则标识", exact: true }).fill("dirty-rule-id");
    // Open dropdown then press Esc -> must ONLY close dropdown, NOT trigger modal close or discard prompt
    await newDialog.getByRole("button", { name: /^触发时机:/ }).click();
    const selectMenu = newDialog.getByTestId("rule-select-options");
    await selectMenu.waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await selectMenu.waitFor({ state: "hidden" });
    check(await newDialog.isVisible() && await newDialog.getByTestId("modal-discard-confirm").count() === 0,
      "下拉展开按 Esc 仅应关闭下拉，不得触发脏表单确认或关闭弹窗");

    for (const dirty of [true, false]) {
      const workspaceScope = newDialog.getByRole("button", { name: "工作区范围", exact: true });
      if (!dirty) {
        await button(newDialog, "取消").click();
        await button(newDialog, "放弃更改").click();
        await button(page, "新增规则").click();
      }
      await workspaceScope.click();
      check(await workspaceScope.getAttribute("aria-expanded") === "true", "工作区范围下拉展开失败");
      await page.keyboard.press("Escape");
      check(await newDialog.isVisible() && await workspaceScope.getAttribute("aria-expanded") === "false" &&
        !await newDialog.getByTestId("modal-discard-confirm").count(), "工作区下拉先消费 Escape，不触发干净或脏表单退出");
    }
    await button(newDialog, "规则标识与备注").click();
    await newDialog.getByRole("textbox", { name: "规则标识", exact: true }).fill("dirty-rule-id");

    for (const exitKind of ["cancel", "close", "backdrop", "escape"]) {
      if (exitKind === "cancel") await button(newDialog, "取消").click();
      else if (exitKind === "close") await newDialog.getByRole("button", { name: "关闭", exact: true }).click();
      else if (exitKind === "backdrop") await page.locator(".rule-select-backdrop").click({ position: { x: 8, y: 8 } });
      else await page.keyboard.press("Escape");

      const confirm = newDialog.getByTestId("modal-discard-confirm");
      await confirm.waitFor({ state: "visible" });
      if (exitKind === "escape") {
        // Second Escape dismisses the inline discard confirmation back to editing
        await page.keyboard.press("Escape");
      } else {
        await button(confirm, "继续编辑").click();
      }
      await confirm.waitFor({ state: "hidden" });
      check(await newDialog.getByRole("textbox", { name: "规则标识", exact: true }).inputValue() === "dirty-rule-id",
        `选择继续编辑后丢失输入 (after ${exitKind})`);
    }
    await button(newDialog, "取消").click();
    await button(newDialog, "放弃更改").click();
    await newDialog.waitFor({ state: "hidden" });

    // Test the immediate-save TargetsModal outside rule draft mode and ActionListsModal subform dirty guard.
    await page.getByRole("radio", { name: /^动作与目标 / }).click();
    await button(page, "通知与 MCP").click();
    const targetsModal = page.getByRole("dialog", { name: "通知目标和 MCP 服务" });
    await button(targetsModal, "取消").click();
    await targetsModal.waitFor({ state: "hidden" });
    // P0-3: Saved webhook with valid JSON `body: null` edited to invalid JSON text (`NaN`) must NOT collide with `null`
    await button(page, "通知与 MCP").click();
    const bodyInput = targetsModal.getByRole("textbox", { name: "请求体（JSON，可选）", exact: true });
    check(await bodyInput.inputValue() === "null", "测试样本应加载已保存的 body: null");
    await bodyInput.fill("{incomplete");
    for (const exitKind of ["close", "cancel", "backdrop"]) {
      if (exitKind === "close") await targetsModal.getByRole("button", { name: "关闭", exact: true }).click();
      else if (exitKind === "cancel") await button(targetsModal, "取消").click();
      else await page.locator(".rule-select-backdrop").click({ position: { x: 8, y: 8 } });
      await targetsModal.getByTestId("modal-discard-confirm").waitFor({ state: "visible" });
      await button(targetsModal, "继续编辑").click();
      await targetsModal.getByTestId("modal-discard-confirm").waitFor({ state: "hidden" });
      check(await bodyInput.inputValue() === "{incomplete", `TargetsModal ${exitKind} 后继续编辑应保留非法 JSON 原文`);
    }
    await page.keyboard.press("Escape");
    await targetsModal.getByTestId("modal-discard-confirm").waitFor({ state: "visible" });
    await button(targetsModal, "放弃更改").click();
    await targetsModal.waitFor({ state: "hidden" });

    // Deleted target rows must shed their raw JSON without clearing a surviving row.
    await button(page, "通知与 MCP").click();
    await button(targetsModal, "登记目标").click();
    const temporaryRow = targetsModal.getByTestId("target-draft-row-1");
    await temporaryRow.getByRole("textbox", { name: "请求体（JSON，可选）", exact: true }).fill("{temporary");
    await button(temporaryRow, "移除目标").click();
    await button(targetsModal, "取消").click();
    await targetsModal.waitFor({ state: "hidden" });

    await button(page, "通知与 MCP").click();
    const originalRow = targetsModal.getByTestId("target-draft-row-0");
    const originalBody = originalRow.getByRole("textbox", { name: "请求体（JSON，可选）", exact: true });
    await originalBody.fill(" null ");
    await button(targetsModal, "登记目标").click();
    await temporaryRow.getByRole("textbox", { name: "请求体（JSON，可选）", exact: true }).fill("{temporary");
    await button(targetsModal, "登记目标").click();
    const survivingRow = targetsModal.getByTestId("target-draft-row-2");
    const survivingBody = survivingRow.getByRole("textbox", { name: "请求体（JSON，可选）", exact: true });
    await survivingBody.fill("{surviving");
    await button(temporaryRow, "移除目标").click();
    await temporaryRow.waitFor({ state: "hidden" });
    check(await survivingBody.inputValue() === "{surviving", "移除前一行后，后一目标不得接收到前一目标的原始 JSON");
    await button(survivingRow, "移除目标").click();
    await button(targetsModal, "取消").click();
    await targetsModal.getByTestId("modal-discard-confirm").waitFor({ state: "visible" });
    await button(targetsModal, "继续编辑").click();
    check(await originalBody.inputValue() === " null ", "清理删除行不得丢失原有目标真实的原始输入");
    await originalBody.fill("null");
    await button(targetsModal, "取消").click();
    await targetsModal.waitFor({ state: "hidden" });

    await button(page, "新建动作").click();
    const actionModal = page.getByRole("dialog", { name: "新建动作" });
    await actionModal.getByRole("textbox", { name: "动作名称", exact: true }).fill("Dirty Action");
    await button(actionModal, "取消").click();
    await actionModal.getByTestId("modal-discard-confirm").waitFor({ state: "visible" });
    await button(actionModal, "继续编辑").click();
    await actionModal.getByTestId("modal-discard-confirm").waitFor({ state: "hidden" });
    check(await actionModal.getByRole("textbox", { name: "动作名称", exact: true }).inputValue() === "Dirty Action", "ActionTemplatePanel 继续编辑后丢失输入");
    await page.keyboard.press("Escape");
    await button(actionModal, "放弃更改").click();
    await actionModal.waitFor({ state: "hidden" });

    await button(page, /^共享动作链/).click();
    const chainModal = page.getByRole("dialog", { name: "共享动作链" });
    const chainTiming = chainModal.getByRole("button", { name: /^编辑步骤的适用时机:/ });
    const chainConfirm = chainModal.getByTestId("modal-discard-confirm");
    const selectChainTiming = async () => {
      await chainTiming.click();
      await button(chainModal.getByTestId("rule-select-options"), "轮次成功后").click();
      await button(chainModal, "编辑步骤的适用时机: 轮次成功后").waitFor();
    };

    for (const exit of ["cancel", "close", "backdrop", "escape"]) {
      await button(chainModal, "编辑动作链").click();
      await selectChainTiming();
      if (exit === "cancel") await button(chainModal, "取消").click();
      else if (exit === "close") await button(chainModal, "关闭").click();
      else if (exit === "backdrop") await page.locator(".rule-select-backdrop").click({ position: { x: 8, y: 8 } });
      else await page.keyboard.press("Escape");
      check(!await chainConfirm.count(), `仅切换共享动作链编辑时机后 ${exit} 不应触发放弃确认`);
      if (exit !== "cancel") {
        await chainModal.waitFor({ state: "hidden" });
        await button(page, /^共享动作链/).click();
      }
      await button(chainModal, "编辑动作链").waitFor({ state: "visible" });
    }

    await button(chainModal, "新建动作链").click();
    await selectChainTiming();
    await button(chainModal, "取消").click();
    check(!await chainConfirm.count(), "新建共享动作链仅切换编辑时机也应直接退出子表单");
    await button(chainModal, "新建动作链").waitFor({ state: "visible" });

    await button(chainModal, "编辑动作链").click();
    await button(chainModal, "编辑参数").click();
    const note = chainModal.getByRole("textbox", { name: "备注文本", exact: true });
    await note.fill("Edited chain note");
    await selectChainTiming();
    await button(chainModal, "取消").click();
    await chainConfirm.waitFor({ state: "visible" });
    await button(chainConfirm, "继续编辑").click();
    check(await note.inputValue() === "Edited chain note", "切换编辑时机后真实动作参数的修改仍应受保护");
    await button(chainModal, "取消").click();
    await button(chainConfirm, "放弃更改").click();

    await button(chainModal, "新建动作链").click();
    await chainModal.getByRole("textbox", { name: "动作链名称", exact: true }).fill("Dirty Chain");
    await button(chainModal, "取消").click();
    await chainModal.getByTestId("modal-discard-confirm").waitFor({ state: "visible" });
    await button(chainModal, "放弃更改").click();
    await button(chainModal, "新建动作链").waitFor({ state: "visible" });
    await button(chainModal, "新建动作链").click();
    await chainModal.getByRole("textbox", { name: "动作链名称", exact: true }).fill("Dirty Chain 2");
    await page.keyboard.press("Escape");
    await chainModal.getByTestId("modal-discard-confirm").waitFor({ state: "visible" });
    await button(chainModal, "放弃更改").click();
    await chainModal.waitFor({ state: "hidden" });

    // Switch back to Rules tab for NewRuleModal scroll check, EditRuleModal, EditHookRuleModal & RuleImportExportModal
    await page.getByRole("radio", { name: /^规则 / }).click();
    await page.setViewportSize({ width: 375, height: 420 });
    await button(page, "新增规则").click();
    await newDialog.waitFor();
    await button(newDialog, "规则标识与备注").click();
    await newDialog.getByRole("textbox", { name: "规则标识", exact: true }).fill("scroll-check-rule");
    const scrollContainer = newDialog.getByTestId("rule-editor-scroll");
    const beforeFooter = await newDialog.getByTestId("rule-editor-footer").boundingBox();
    const exprBtn = newDialog.getByRole("button", { name: "高级：规则表达式", exact: true });
    await exprBtn.scrollIntoViewIfNeeded();
    const scrolledMetrics = await scrollContainer.evaluate(el => el.scrollTop);
    const afterFooter = await newDialog.getByTestId("rule-editor-footer").boundingBox();
    const exprBox = await exprBtn.boundingBox();
    check(scrolledMetrics > 0 && Math.abs(beforeFooter.y - afterFooter.y) <= 2 && exprBox.y + exprBox.height <= afterFooter.y + 2,
      `滚动长表单时底栏应固定且内容可卷入底栏上方: scrollTop=${scrolledMetrics}, before=${JSON.stringify(beforeFooter)}, after=${JSON.stringify(afterFooter)}, expr=${JSON.stringify(exprBox)}`);
    await newDialog.getByRole("button", { name: "取消", exact: true }).click();
    await button(newDialog, "放弃更改").click();
    await newDialog.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1280, height: 800 });

    // EditRuleModal, EditHookRuleModal (including P0-2 multi-timing switch & P1-1 More+Modal Esc stack) & RuleImportExportModal
    await page.setViewportSize({ width: 390, height: 844 });
    if (await button(page, "编辑规则列表").count()) await button(page, "编辑规则列表").click();
    // P1-1: Open More menu on narrow screen, then open EditRuleModal -> More auto-closes; Esc unwinds strictly 1 layer at a time
    await button(page, "更多规则操作").click();
    await page.getByTestId("rules-more-menu").waitFor({ state: "visible" });
    await button(page, "编辑规则 enabled-fail").click();
    const editRuleDialog = page.getByRole("dialog", { name: "编辑规则" });
    await editRuleDialog.waitFor({ state: "visible" });
    await page.getByTestId("rules-more-menu").waitFor({ state: "hidden" });
    // Open dropdown inside modal -> Esc #1 closes dropdown only
    await editRuleDialog.getByRole("button", { name: /^字段:/ }).first().click();
    await editRuleDialog.getByTestId("rule-select-options").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await editRuleDialog.getByTestId("rule-select-options").waitFor({ state: "hidden" });
    check(await editRuleDialog.isVisible(), "Esc 仅应关闭弹窗内下拉菜单");
    // Dirty the rule -> Esc #2 opens discard confirm -> Esc #3 dismisses confirm back to editing
    await editRuleDialog.getByRole("textbox", { name: "规则名称", exact: true }).fill("Renamed Failure");
    await page.keyboard.press("Escape");
    await editRuleDialog.getByTestId("modal-discard-confirm").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await editRuleDialog.getByTestId("modal-discard-confirm").waitFor({ state: "hidden" });
    check(await editRuleDialog.isVisible() && await editRuleDialog.getByRole("textbox", { name: "规则名称", exact: true }).inputValue() === "Renamed Failure",
      "二次 Esc 应退出放弃确认并保留修改");
    await button(editRuleDialog, "取消").click();
    await button(editRuleDialog, "放弃更改").click();
    await editRuleDialog.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1280, height: 800 });

    // P0-2: EditHookRuleModal timing switch A -> B (no edit) -> A closes cleanly; A -> B (edit) -> A intercepts and preserves B
    await button(page, "编辑规则 evt-hook-1").click();
    const editHookDialog = page.getByRole("dialog", { name: "编辑事件规则" });
    const timingTrigger = editHookDialog.getByRole("button", { name: /^触发时机:/ });
    await timingTrigger.click();
    await editHookDialog.getByTestId("rule-select-options").getByRole("button", { name: /轮次开始时/ }).click();
    await timingTrigger.click();
    await editHookDialog.getByTestId("rule-select-options").getByRole("button", { name: /轮次成功后/ }).click();
    await button(editHookDialog, "取消").click();
    await editHookDialog.waitFor({ state: "hidden" });

    await button(page, "编辑规则 evt-hook-1").click();
    await timingTrigger.click();
    await editHookDialog.getByTestId("rule-select-options").getByRole("button", { name: /轮次开始时/ }).click();
    await editHookDialog.getByRole("textbox", { name: "规则名称", exact: true }).fill("Edited On Timing B");
    await timingTrigger.click();
    await editHookDialog.getByTestId("rule-select-options").getByRole("button", { name: /轮次成功后/ }).click();
    await button(editHookDialog, "取消").click();
    await editHookDialog.getByTestId("modal-discard-confirm").waitFor({ state: "visible" });
    await button(editHookDialog, "继续编辑").click();
    await editHookDialog.getByTestId("modal-discard-confirm").waitFor({ state: "hidden" });
    await timingTrigger.click();
    await editHookDialog.getByTestId("rule-select-options").getByRole("button", { name: /轮次开始时/ }).click();
    check(await editHookDialog.getByRole("textbox", { name: "规则名称", exact: true }).inputValue() === "Edited On Timing B",
      "A->B修改->A->拦截->继续编辑->切回B 后应保留 B 时机修改");
    await button(editHookDialog, "取消").click();
    await button(editHookDialog, "放弃更改").click();
    await editHookDialog.waitFor({ state: "hidden" });
    await button(page, "退出编辑").click();

    // NewRuleModal: switching alone is clean; an edit on the inactive timing still needs confirmation.
    const timingFilters = page.getByRole("radiogroup", { name: "筛选触发时机" });
    await timingFilters.getByRole("radio", { name: /^事件与权限 / }).click();
    const newTiming = async name => {
      await newDialog.getByRole("button", { name: /^触发时机:/ }).click();
      await newDialog.getByTestId("rule-select-options").getByRole("button", { name }).click();
    };
    await button(page, "新增规则").click();
    await newTiming(/轮次开始时/);
    await button(newDialog, "取消").click();
    await newDialog.waitFor({ state: "hidden" });

    await button(page, "新增规则").click();
    await newTiming(/轮次开始时/);
    await newTiming(/轮次成功后/);
    await button(newDialog, "取消").click();
    await newDialog.waitFor({ state: "hidden" });

    await button(page, "新增规则").click();
    await newTiming(/轮次开始时/);
    const newRuleName = newDialog.getByRole("textbox", { name: "规则名称", exact: true });
    await newRuleName.fill("New draft edited on timing B");
    await newTiming(/轮次成功后/);
    check(await newRuleName.inputValue() === "", "新建规则切回 A 应显示原未修改草稿");
    await newDialog.getByRole("button", { name: "关闭", exact: true }).click();
    await newDialog.getByTestId("modal-discard-confirm").waitFor({ state: "visible" });
    await button(newDialog, "继续编辑").click();
    await newTiming(/轮次开始时/);
    check(await newRuleName.inputValue() === "New draft edited on timing B", "继续编辑并切回 B 应保留新建时机草稿");
    await button(newDialog, "取消").click();
    await button(newDialog, "放弃更改").click();
    await newDialog.waitFor({ state: "hidden" });
    await timingFilters.getByRole("radio", { name: /^全部 / }).click();

    // Uncommitted custom metadata field in EventFieldPicker must trigger dirty-modal guard
    await button(page, "新增规则").click();
    await newDialog.waitFor();
    await newDialog.getByRole("button", { name: /^字段:/ }).first().click();
    await newDialog.getByTestId("rule-select-options").getByRole("button", { name: "自定义元数据字段…", exact: true }).click();
    const customMetaKey = newDialog.getByRole("textbox", { name: "自定义元数据键", exact: true });
    const pickerLoopErrors = [];
    const catchLoop = message => { if (/maximum update depth/i.test(message.text())) pickerLoopErrors.push(message.text()); };
    page.on("console", catchLoop);
    await customMetaKey.fill("retryCount");
    await newTiming(/轮次开始时/);
    await newTiming(/轮次失败后/);
    await customMetaKey.waitFor();
    check(await customMetaKey.inputValue() === "retryCount", "切换时机往返后须保留未采用的字段名");
    for (const exit of ["cancel", "close", "backdrop", "escape"]) {
      if (exit === "cancel") await button(newDialog, "取消").click();
      else if (exit === "close") await button(newDialog, "关闭").click();
      else if (exit === "backdrop") await page.locator(".rule-select-backdrop").click({ position: { x: 8, y: 8 } });
      else await page.keyboard.press("Escape");
      const confirm = newDialog.getByTestId("modal-discard-confirm");
      await confirm.waitFor({ state: "visible" });
      await button(confirm, "继续编辑").click();
      await confirm.waitFor({ state: "hidden" });
      check(await customMetaKey.inputValue() === "retryCount", exit + " 继续编辑后保留未采用的字段名");
    }
    page.off("console", catchLoop);
    check(pickerLoopErrors.length === 0, "未采用的自定义字段不得触发 React 最大更新深度错误");
    await button(newDialog, "取消").click();
    await button(newDialog, "放弃更改").click();
    await newDialog.waitFor({ state: "hidden" });

    // P1-2: Multi-line missing dependency error in short viewport keeps footer buttons reachable while full list stays scrollable
    await page.setViewportSize({ width: 375, height: 420 });
    await button(page, "更多规则操作").click();
    await button(page.getByTestId("rules-more-menu"), "导入 / 导出").click();
    const ieModal = page.getByRole("dialog", { name: "导入 / 导出规则 JSON" });
    await page.keyboard.press("Escape");
    await ieModal.waitFor({ state: "hidden" });
    await button(page, "更多规则操作").click();
    await button(page.getByTestId("rules-more-menu"), "导入 / 导出").click();
    const multiMissingJson = JSON.stringify({
      format: "paseo-hook-actions-rules",
      version: 1,
      rules: [],
      hookRules: Array.from({ length: 8 }, (_, i) => ({
        id: `imp-hook-${i + 1}`,
        enabled: true,
        event: "completed",
        providers: ["*"],
        actions: [{ type: "notify", target: `missing-target-${i + 1}`, text: "hi", stepId: `s-${i}` }],
      })),
      actionLists: [],
    });
    await ieModal.getByRole("textbox", { name: "导入 JSON 内容", exact: true }).fill(multiMissingJson);
    await button(ieModal, "导入到草稿").click();
    const importFooter = ieModal.getByTestId("rule-editor-footer");
    const importErrorJump = button(importFooter, "查看完整错误");
    await importErrorJump.waitFor({ state: "visible" });
    check(!(await importFooter.textContent()).includes("操作未完成"), "底栏应直接展示实际错误首行摘要而非笼统的“操作未完成”");
    await importErrorJump.click();
    const importErrorDetails = ieModal.getByTestId("rule-editor-scroll").getByTestId("rule-editor-error-details");
    await importErrorDetails.getByText(/webhook\/missing-target-8/).waitFor({ state: "visible" });
    const importDetails = await importErrorDetails.textContent();
    check(Array.from({ length: 8 }, (_, i) => `webhook/missing-target-${i + 1}`).every(id => importDetails.includes(id)),
      "完整导入错误必须保留全部缺失目标");
    const ieFooterBox = await ieModal.getByTestId("rule-editor-footer").boundingBox();
    const ieCancelBox = await button(ieModal, "取消").boundingBox();
    const ieConfirmBox = await button(ieModal, "导入到草稿").boundingBox();
    check(
      !!ieFooterBox && !!ieCancelBox && !!ieConfirmBox
        && ieCancelBox.y + ieCancelBox.height <= 420
        && ieConfirmBox.y + ieConfirmBox.height <= 420,
      `短视口下多条导入报错不得把底栏按钮推出视口: footer=${JSON.stringify(ieFooterBox)}, cancel=${JSON.stringify(ieCancelBox)}, confirm=${JSON.stringify(ieConfirmBox)}`,
    );
    await ieModal.getByRole("button", { name: "关闭", exact: true }).click();
    await ieModal.getByTestId("modal-discard-confirm").waitFor({ state: "visible" });
    await button(ieModal, "放弃更改").click();
    await ieModal.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1280, height: 800 });
    await button(page, "导入 / 导出").click();
    check(await ieModal.getByRole("textbox", { name: "导入 JSON 内容", exact: true }).inputValue() === "", "放弃导入更改后重开应重置输入");
    await button(ieModal, "取消").click();
    await ieModal.waitFor({ state: "hidden" });

    results.push({ name: "B1-2: 固定底栏常驻可达、未改秒关、已改统一拦截及下拉 Esc 优先级正确", status: "passed" });

    // 3. B1-3: Disabled rule contrast >= 4.5:1 in both Light and Dark themes on Desktop and Mobile
    await seed(sampleData, "zh-CN");
    const checkContrastForMode = async (themeLabel, width) => {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(80);
      const audit = await page.evaluate(() => {
        const parseColor = str => {
          const m = str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
          if (!m) return null;
          return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
        };
        const composite = (fg, bg) => ({
          r: fg.r * fg.a + bg.r * (1 - fg.a),
          g: fg.g * fg.a + bg.g * (1 - fg.a),
          b: fg.b * fg.a + bg.b * (1 - fg.a),
          a: 1,
        });
        const lum = c => {
          const ch = v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
          return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
        };
        const ratio = (c1, c2) => {
          const l1 = lum(c1), l2 = lum(c2);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };
        const effectiveBg = el => {
          const chain = [];
          let cur = el;
          while (cur) {
            chain.push(cur);
            cur = cur.parentElement;
          }
          let bg = { r: 255, g: 255, b: 255, a: 1 };
          for (const node of chain.reverse()) {
            const c = parseColor(getComputedStyle(node).backgroundColor);
            if (c && c.a > 0) bg = composite(c, bg);
          }
          return bg;
        };
        const disabledRow = document.querySelector('[data-testid="rule-row-disabled-fail"]');
        const enabledRow = document.querySelector('[data-testid="rule-row-enabled-fail"]');
        const disabledHookRow = document.querySelector('[data-testid="rule-row-evt-hook-1"]');
        const findIn = (root, text) => root ? [...root.querySelectorAll("*")].find(el => el.textContent === text && el.children.length === 0) : null;
        const disabledTitle = findIn(disabledRow, "Disabled Failure Rule");
        const enabledTitle = findIn(enabledRow, "Enabled Failure Rule");
        const rateLimit = findIn(disabledRow, "rate_limit");
        const disabledBadge = findIn(disabledRow, "停用");
        const ordinal2 = findIn(disabledRow, "#2");
        const caption = findIn(disabledRow, "错误信息包含");
        const providerText = disabledRow ? [...disabledRow.querySelectorAll("*")].find(el => el.textContent?.startsWith("会话引擎：") && el.children.length === 0) : null;
        const disabledId = findIn(disabledRow, "disabled-fail");
        const disabledStep = findIn(disabledRow, "添加时间线备注");
        const hookTitle = findIn(disabledHookRow, "evt-hook-1");
        const enabledColor = enabledTitle ? getComputedStyle(enabledTitle).color : "";
        const disabledColor = disabledTitle ? getComputedStyle(disabledTitle).color : "";
        const items = [
          ["title", disabledTitle],
          ["value", rateLimit],
          ["status", disabledBadge],
          ["ordinal", ordinal2],
          ["caption", caption],
          ["provider", providerText],
          ["secondaryId", disabledId],
          ["step", disabledStep],
          ["hookTitle", hookTitle],
        ].map(([name, el]) => {
          if (!el) return { name, missing: true };
          let opacity = 1;
          let cur = el;
          while (cur) {
            opacity *= parseFloat(getComputedStyle(cur).opacity || "1");
            cur = cur.parentElement;
          }
          const fg = parseColor(getComputedStyle(el).color);
          const bg = effectiveBg(el);
          return { name, opacity, contrast: fg ? ratio(composite(fg, bg), bg) : 0 };
        });
        return { distinctTitle: enabledColor !== disabledColor, items };
      });
      check(audit.distinctTitle, `${themeLabel} ${width}px disabled rule title should differ visually from enabled rule`);
      for (const item of audit.items) {
        check(!item.missing && item.opacity === 1 && item.contrast >= 4.5,
          `${themeLabel} ${width}px disabled row item failed AA contrast/opacity: ${JSON.stringify({ ...item, contrast: item.contrast?.toFixed(4) })}`);
      }
    };
    await checkContrastForMode("light", 1280);
    await checkContrastForMode("light", 390);
    await button(page, "切换配色").click();
    await checkContrastForMode("dark", 1280);
    await checkContrastForMode("dark", 390);
    await button(page, "切换配色").click();
    results.push({ name: "B1-3: 浅/深色及桌面/窄屏下停用规则无透明度叠乘、视觉可辨且对比度 >= 4.5:1", status: "passed" });

    // 4. B1-4: Preview matches paused banner & saved-vs-draft basis across session states and enabled states
    await page.setViewportSize({ width: 1280, height: 800 });
    // Enabled mode shows no paused banner; disabled mode shows single unconditional banner
    await seed({ ...sampleData, enabled: true }, "zh-CN");
    await button(page, "预览匹配").click();
    let previewDialog = page.getByRole("dialog", { name: "预览规则匹配" });
    await previewDialog.waitFor({ state: "visible" });
    await previewDialog.getByText(/试算依据：.*当前已保存规则/).waitFor();
    check(await previewDialog.getByText(/当前总开关已关闭，实际不会执行/).count() === 0, "总开关开启时不应出现暂停警告");
    await previewDialog.getByRole("button", { name: "关闭", exact: true }).click();

    await seed({ ...sampleData, enabled: false }, "zh-CN");
    // P1-3: Genuine 0-session state via __paseoPreviewAgents = [] still shows pinned paused + basis banner
    await page.evaluate(() => {
      window.__paseoPreviewAgents = [];
      window.__paseoPreviewRpc = async () => ({ state: "off", startedAt: null, expiresAt: null, entries: [] });
    });
    await button(page, "预览匹配").click();
    previewDialog = page.getByRole("dialog", { name: "预览规则匹配" });
    await previewDialog.waitFor({ state: "visible" });
    const pinnedHeader = previewDialog.getByTestId("rule-editor-header");
    await pinnedHeader.getByText(/试算依据：.*当前已保存规则/).waitFor();
    await pinnedHeader.getByText(/当前总开关已关闭，实际不会执行/).waitFor();
    check(await previewDialog.getByText(/当前总开关已关闭，实际不会执行/).count() === 1, "真正无会话时弹窗固定顶栏应显示唯一警告");
    await previewDialog.getByRole("button", { name: "关闭", exact: true }).click();

    // Restore mock session, select it, scroll to bottom on short viewport -> pinned header stays visible with no duplicate warning
    await page.setViewportSize({ width: 390, height: 480 });
    await page.evaluate(() => { delete window.__paseoPreviewAgents; });
    await button(page, "预览匹配").click();
    previewDialog = page.getByRole("dialog", { name: "预览规则匹配" });
    await previewDialog.waitFor({ state: "visible" });
    await previewDialog.getByText("总开关已关闭 · 不会执行", { exact: true }).waitFor();
    const previewScroll = previewDialog.getByTestId("rule-editor-scroll");
    const scrolledToBottom = await previewScroll.evaluate(el => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop;
    });
    const previewDialogBox = await previewDialog.boundingBox();
    const previewHeaderBox = await previewDialog.getByTestId("rule-editor-header").boundingBox();
    check(
      scrolledToBottom > 0 && !!previewDialogBox && !!previewHeaderBox
        && previewHeaderBox.y >= previewDialogBox.y
        && previewHeaderBox.y + previewHeaderBox.height <= previewDialogBox.y + previewDialogBox.height,
      `滚到预览底部时固定暂停/依据顶栏必须常驻可见: scrollTop=${scrolledToBottom}, dialog=${JSON.stringify(previewDialogBox)}, header=${JSON.stringify(previewHeaderBox)}`,
    );
    await previewDialog.getByRole("radiogroup", { name: "预览模式" }).getByRole("radio", { name: "真实会话观察样本", exact: true }).click();
    await previewDialog.getByRole("button", { name: /^当前宿主会话[:：]/ }).click();
    await page.getByTestId("rule-select-options").getByRole("button", { name: /Preview session/ }).click();
    check(await previewDialog.getByText(/当前总开关已关闭，实际不会执行/).count() === 1, "选择会话后不得重复出现两条相同警告");
    await previewDialog.getByRole("button", { name: "关闭", exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 800 });

    // Edit draft and open preview again -> switches title & basis to draft count
    await button(page, "编辑规则列表").click();
    await page.getByRole("checkbox", { name: "启用规则 disabled-fail" }).click();
    await button(page, "预览匹配").click();
    previewDialog = page.getByRole("dialog", { name: "草稿预览匹配" });
    await previewDialog.waitFor({ state: "visible" });
    await previewDialog.getByText(/当前草稿（含 1 处未保存更改）/).first().waitFor();
    await previewDialog.getByRole("button", { name: "关闭", exact: true }).click();
    const afterPreview = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), keys[0]);
    check(afterPreview.enabled === false && afterPreview.rules[1].enabled === false, "预览匹配不得修改设置或提交草稿");
    // Simulate external revision conflict alongside unsaved draft change -> basis clarifies both
    await button(page, "重置演示").evaluate(el => el.click());
    const afterReset = await page.evaluate(k => localStorage.getItem(k), keys[0]);
    await button(page, "预览匹配").click();
    previewDialog = page.getByRole("dialog", { name: "草稿预览匹配" });
    await previewDialog.waitFor({ state: "visible" });
    await previewDialog.getByText(/当前草稿（含 1 处未保存更改 · 基于旧修订）/).first().waitFor();
    await previewDialog.getByRole("button", { name: "关闭", exact: true }).click();
    check(await page.evaluate(k => localStorage.getItem(k), keys[0]) === afterReset, "修订冲突下预览匹配同样不得修改设置");
    results.push({ name: "B1-4: 预览匹配常驻全局暂停提示（无重复）、区分已保存与草稿基准且纯只读", status: "passed" });

    // 5. B1-6: One Web draft bar on every tab, including compact SetupPanel and a long list.
    await seed({ ...sampleData, enabled: false }, "zh-CN");
    await page.setViewportSize({ width: 1280, height: 800 });
    await button(page, "编辑规则列表").click();
    await page.getByRole("radio", { name: /^动作与目标 / }).click();
    const crossTabBar = page.getByTestId("draft-savebar");
    await crossTabBar.waitFor({ state: "visible" });
    check(await page.getByTestId("top-draft-bar").count() === 0, "Web 跨分区不应同时渲染第二组完整保存操作");
    check(await button(crossTabBar, "保存规则").isDisabled(), "无更改时保存应禁用");
    await button(page, /^共享动作链/).click();
    await button(chainModal, "新建动作链").click();
    await chainModal.getByRole("textbox", { name: "动作链名称", exact: true }).fill("Top Bar Chain");
    await button(chainModal, "应用动作链").click();
    await button(chainModal, "完成动作链管理").click();
    await crossTabBar.getByText("1 处更改未保存").waitFor();
    await page.getByRole("radio", { name: "执行保护", exact: true }).click();
    await crossTabBar.waitFor({ state: "visible" });
    await crossTabBar.getByText("1 处更改未保存").waitFor();
    await page.getByRole("radio", { name: /^动作与目标 / }).click();
    const actionsBarBox = await crossTabBar.boundingBox();
    check(actionsBarBox && actionsBarBox.y >= 0 && actionsBarBox.y + actionsBarBox.height <= 800, "切到动作与目标无需再滚动就能触及保存");
    await button(crossTabBar, "保存规则").click();
    await crossTabBar.waitFor({ state: "hidden" });
    check((await page.evaluate(k => JSON.parse(localStorage.getItem(k)), keys[0])).actionLists.length === 2, "在动作与目标页通过唯一保存入口直接落盘");

    // P1-5: Compact mobile long rule list -> deep inside the list (long-rule-8) without scrolling back to top, sticky draft-savebar stays in viewport and saves directly
    const longRules = Array.from({ length: 12 }, (_, i) => ({
      ...sampleData.rules[0],
      id: `long-rule-${i + 1}`,
      displayName: `Long Rule ${i + 1}`,
    }));
    await seed({ enabled: true, rules: longRules, hookRules: [], actionLists: [], targets: [] }, "zh-CN");
    await page.setViewportSize({ width: 390, height: 844 });
    await button(page, "编辑规则列表").click();
    const deepCheckbox = page.getByRole("checkbox", { name: "启用规则 long-rule-8", exact: true });
    await deepCheckbox.scrollIntoViewIfNeeded();
    await deepCheckbox.click();
    const deepScrollY = await page.evaluate(() => window.scrollY);
    const stickyBar = page.getByTestId("draft-savebar");
    await stickyBar.waitFor({ state: "visible" });
    check(await page.getByTestId("native-list-draft-save").count() === 0, "Web 长列表仍只使用粘性保存栏，不渲染原生快捷按钮");
    const stickyBarBox = await stickyBar.boundingBox();
    check(
      deepScrollY > 150 && !!stickyBarBox && stickyBarBox.y >= 0 && stickyBarBox.y + stickyBarBox.height <= 844,
      `长列表深处未回顶时 Web 粘性底栏应在当前视口内可直接保存: scrollY=${deepScrollY}, bar=${JSON.stringify(stickyBarBox)}`,
    );
    await stickyBar.getByRole("button", { name: "保存规则", exact: true }).click();
    await stickyBar.waitFor({ state: "hidden" });
    check((await page.evaluate(k => JSON.parse(localStorage.getItem(k)), keys[0])).rules[7].enabled === false, "长列表深处点击粘性保存栏应直接保存草稿");

    // Compact mobile: SetupPanel adds a trial draft; the only Web bar can save it.
    await seed({ enabled: false, rules: [], hookRules: [], actionLists: [], targets: [] }, "zh-CN");
    await page.setViewportSize({ width: 390, height: 844 });
    await button(page, "打开安装体检").click();
    await button(page, "选择一个工作区").click();
    await page.getByRole("button", { name: /preview-workspace$/ }).click();
    await button(page, "添加停用草稿").click();
    await crossTabBar.waitFor({ state: "visible" });
    const mobileSaveBox = await button(crossTabBar, "保存规则").boundingBox();
    check(await page.getByTestId("top-draft-bar").count() === 0 && mobileSaveBox && mobileSaveBox.y >= 0 &&
      mobileSaveBox.y + mobileSaveBox.height <= 844, "窄屏短列表只保留一套可见的保存操作");
    await button(crossTabBar, "保存规则").click();
    await crossTabBar.waitFor({ state: "hidden" });
    check((await page.evaluate(k => JSON.parse(localStorage.getItem(k)), keys[0])).hookRules.length === 1, "安装体检草稿可以直接从唯一保存栏保存");
    results.push({ name: "B1-6: Web 仅一套保存操作，跨分区与窄屏长短列表都可直接保存", status: "passed" });

    return results;
  } finally {
    await page.evaluate(({ keys, original }) => keys.forEach((key, i) => {
      if (original[i] === null) localStorage.removeItem(key);
      else localStorage.setItem(key, original[i]);
    }), { keys, original });
    if (viewport) await page.setViewportSize(viewport);
    await page.goto(`${baseUrl}?lang=zh-CN`);
  }
}
