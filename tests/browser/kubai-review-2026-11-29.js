// Run with playwright-cli against the H5 preview (e.g. `npm run preview:h5`).
// Captures screenshots and DOM/interaction evidence for draft/kubai-design-tips-ui-review-2026-11-29.md.
async page => {
  const preview = page.url();
  const viewport = page.viewportSize();
  const outDir = "output/playwright";
  const results = {};
  page.setDefaultTimeout(5000);

  const record = async (name, run) => {
    try {
      results[name] = { status: "ok", data: await run() };
    } catch (error) {
      results[name] = { status: "error", error: String(error) };
    }
  };

  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(preview, { waitUntil: "networkidle" });
    await page.getByTestId("rules-content").waitFor();

    await record("desktop_and_buttons", async () => {
      await page.screenshot({ path: `${outDir}/review-2026-11-29-desktop-light.png`, fullPage: true });
      const metrics = await page.evaluate(() => {
        const labels = ["导入 / 导出", "预览匹配", "编辑规则列表", "新增规则"];
        const out = {};
        for (const lbl of labels) {
          const el =
            document.querySelector(`[aria-label="${lbl}"]`) ||
            Array.from(document.querySelectorAll('[role="button"], button')).find(n => (n.textContent || "").trim().includes(lbl));
          if (el) {
            const r = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            out[lbl] = { height: Math.round(r.height), borderRadius: s.borderRadius, fontSize: s.fontSize };
          }
        }
        return out;
      });
      await page.getByRole("button", { name: "切换配色" }).click();
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${outDir}/review-2026-11-29-desktop-dark.png`, fullPage: true });
      await page.getByRole("button", { name: "切换配色" }).click();
      await page.waitForTimeout(100);
      return metrics;
    });

    await record("rule_edit_modal", async () => {
      await page.getByRole("button", { name: /^查看规则 / }).first().click();
      const dialog = page.getByRole("dialog", { name: "编辑规则" });
      await dialog.waitFor();
      const box = await dialog.boundingBox();
      const transition = await dialog.evaluate(el => getComputedStyle(el).transition);
      const ariaLabel = await dialog.getAttribute("aria-label");
      await page.screenshot({ path: `${outDir}/review-2026-11-29-rule-edit-modal.png` });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      return {
        width: box ? Math.round(box.width * 10) / 10 : null,
        height: box ? Math.round(box.height * 10) / 10 : null,
        ariaLabel,
        transition,
      };
    });

    await record("hover_and_select", async () => {
      await page.getByRole("button", { name: "新增规则", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "新增规则" });
      await dialog.waitFor();

      const infoBtn = dialog.getByRole("button", { name: "触发时机说明", exact: true });
      const t0 = Date.now();
      await infoBtn.hover();
      const helpTip = dialog.getByTestId("rule-select-help");
      await helpTip.waitFor();
      const infoOpenMs = Date.now() - t0;
      const infoDescribedBy = await infoBtn.getAttribute("aria-describedby");
      await page.mouse.move(5, 5);
      await page.waitForTimeout(240);

      await dialog.getByRole("button", { name: /^触发时机:/ }).click();
      const menu = dialog.getByTestId("rule-select-options");
      await menu.waitFor();
      const menuTransition = await menu.evaluate(el => getComputedStyle(el).transition);
      const firstOpt = menu.locator('[role="button"], button, [role="option"]').first();
      const optionRole = (await firstOpt.getAttribute("role")) || (await firstOpt.evaluate(el => el.tagName.toLowerCase()));

      const opt = menu.getByRole("button", { name: "轮次成功后", exact: true });
      const ob = await opt.boundingBox();
      const p1 = { x: ob.x + 30, y: ob.y + 16 };
      const t1 = Date.now();
      await page.mouse.move(p1.x, p1.y);
      const optTip = dialog.getByTestId("rule-select-hint");
      await optTip.waitFor();
      const optOpenMs = Date.now() - t1;
      const tb1 = await optTip.boundingBox();
      await page.screenshot({ path: `${outDir}/review-2026-11-29-select-tooltip.png` });

      await page.mouse.move(p1.x + 24, p1.y + 8);
      await page.waitForTimeout(40);
      const tb2 = await optTip.boundingBox();

      await page.mouse.move(5, 5);
      await page.waitForTimeout(240);
      const tipVisBefore = await optTip.isVisible();
      const menuVisBefore = await menu.isVisible();
      await page.keyboard.press("Escape");
      await page.waitForTimeout(120);
      const data = {
        infoOpenMs,
        infoDescribedBy,
        optOpenMs,
        tooltipShift: tb1 && tb2 ? { dx: Math.round((tb2.x - tb1.x) * 10) / 10, dy: Math.round((tb2.y - tb1.y) * 10) / 10 } : null,
        menuTransition,
        optionRole,
        escapeWithMenuOpen: {
          tooltipVisibleBeforeEsc: tipVisBefore,
          menuVisibleBeforeEsc: menuVisBefore,
          dialogVisibleAfterEsc: await dialog.isVisible(),
          menuVisibleAfterEsc: await menu.isVisible(),
        },
      };
      if (await dialog.isVisible()) {
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
      }
      const cancel = page.getByRole("button", { name: "取消", exact: true });
      if (await cancel.isVisible()) await cancel.click();
      return data;
    });

    await record("target_modal_and_toast", async () => {
      await page.getByRole("radio", { name: /^动作与目标 / }).click();
      await page.getByRole("button", { name: "通知与 MCP" }).click();
      const dialog = page.getByRole("dialog", { name: "通知目标和 MCP 服务" });
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "登记目标" }).click();
      await page.waitForTimeout(100);
      await dialog.getByRole("button", { name: "请求头：JSON 源码", exact: true }).click();
      const jsonFont = await dialog.getByLabel("请求头（JSON）").evaluate(el => getComputedStyle(el).fontFamily);
      await page.screenshot({ path: `${outDir}/review-2026-11-29-target-modal.png` });
      await dialog.getByRole("button", { name: "移除目标" }).last().click();
      await dialog.getByRole("button", { name: "保存目标" }).click();
      await dialog.waitFor({ state: "hidden" });
      await page.waitForTimeout(150);
      return {
        jsonSettingFontFamily: jsonFont,
        toastCountAfterSaveTargets: await page.locator(".preview-toast").count(),
      };
    });

    await record("action_modal_and_radii", async () => {
      await page.getByRole("button", { name: "新建动作" }).click();
      const dialog = page.getByRole("dialog", { name: "新建动作" });
      await dialog.waitFor();
      const ruleInputRadius = await dialog.getByLabel("动作名称").evaluate(el => getComputedStyle(el).borderRadius);
      await dialog.getByRole("button", { name: /^动作类型:/ }).click();
      await dialog.getByTestId("rule-select-options").getByRole("button", { name: "压缩上下文" }).click();
      await page.waitForTimeout(80);
      const readonlyFieldRadius = await dialog.evaluate(() => {
        const label = Array.from(document.querySelectorAll('[role="dialog"] *')).find(
          el => el.textContent === "命令" && el.children.length === 0
        );
        return label && label.parentElement ? getComputedStyle(label.parentElement).borderRadius : null;
      });
      await dialog.getByRole("button", { name: /^动作类型:/ }).click();
      await dialog.getByTestId("rule-select-options").getByRole("button", { name: "更新元数据" }).click();
      await page.waitForTimeout(80);
      await dialog.getByRole("button", { name: "添加元数据键" }).click();
      await page.waitForTimeout(80);
      await dialog.getByRole("radiogroup", { name: "值类型" }).getByRole("radio", { name: "JSON", exact: true }).click();
      const metadataJsonFontFamily = await dialog.getByLabel("JSON 值").evaluate(el => getComputedStyle(el).fontFamily);
      await page.keyboard.press("Escape");
      await dialog.getByRole("button", { name: "放弃更改", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });

      const delBtn = page.locator('[aria-label^="删除动作 "]').first();
      let deleteActionModal = null;
      if ((await delBtn.count()) > 0) {
        await delBtn.click();
        const dd = page.getByRole("dialog", { name: "删除动作" });
        await dd.waitFor();
        const box = await dd.boundingBox();
        deleteActionModal = box ? { width: Math.round(box.width * 10) / 10, height: Math.round(box.height * 10) / 10 } : null;
        await page.keyboard.press("Escape");
        await dd.waitFor({ state: "hidden" });
      }
      return { ruleInputRadius, readonlyFieldRadius, metadataJsonFontFamily, deleteActionModal };
    });

    await record("toast_behavior", async () => {
      await page.getByRole("radio", { name: /^规则 / }).click();
      await page.getByRole("button", { name: "编辑规则列表" }).click();
      await page.locator('[role="checkbox"][aria-label^="启用规则 "]').first().click();
      await page.getByRole("button", { name: "保存规则" }).click();
      const toast = page.locator(".preview-toast").first();
      await toast.waitFor();
      const hasCloseButton = (await toast.locator("button").count()) > 0;
      const transition = await toast.evaluate(el => getComputedStyle(el).transition);
      await toast.hover();
      await page.waitForTimeout(3100);
      return {
        hasCloseButton,
        transition,
        stillVisibleAfter3100msHover: await toast.isVisible(),
      };
    });

    await record("mobile_375x812", async () => {
      await page.setViewportSize({ width: 375, height: 812 });
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${outDir}/review-2026-11-29-mobile-light.png`, fullPage: true });
      const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      return { horizontalOverflow };
    });

    return results;
  } finally {
    await page.goto(preview);
    if (viewport) await page.setViewportSize(viewport);
  }
}
