// Verify UX-10 (compact >= 44px touch targets & destructive delete isolation)
// and UX-11 (Tab 2 empty-state direct creation, demoted revision badges, uniform radii,
// structured ObservationPanel with collapsible revision details, and EN i18n).
async page => {
  page.setDefaultTimeout(8000);
  const results = [];
  const keys = ["paseo-recovery-h5-preview-v1", "paseo-action-templates-h5-preview-v1"];
  const url = page.url();
  const viewport = page.viewportSize();
  const narrowViewport = { width: 390, height: 820 };
  const desktopViewport = { width: 1200, height: 860 };
  const original = await page.evaluate(ks => ks.map(k => localStorage.getItem(k)), keys);
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const btn = (root, name) => root.getByRole("button", { name, exact: typeof name === "string" });
  const box = (root, name) => root.getByRole("textbox", { name, exact: true });
  const assertTouch = async (locator, label) => {
    const rect = await locator.boundingBox();
    check(!!rect && rect.width >= 43.5 && rect.height >= 43.5, `${label} 触控热区小于 44×44: ${JSON.stringify(rect)}`);
    return rect;
  };

  try {
    // 1. UX-10: Compact 44px touch targets & destructive delete separation
    await page.setViewportSize(narrowViewport);
    await page.evaluate(ks => {
      localStorage.setItem(ks[0], JSON.stringify({
        enabled: true,
        rules: [
          {
            id: "alpha-rule",
            enabled: true,
            providers: ["codex"],
            trigger: { errorCodes: ["session_turn_limit_exceeded"], messageContains: [] },
            actions: [{ type: "continue", stepId: "s1", prompt: "go" }],
          },
          {
            id: "beta-rule",
            enabled: false,
            providers: ["claude"],
            trigger: { errorCodes: ["rate_limit"], messageContains: [] },
            actions: [{ type: "note", stepId: "s2", text: "hi" }],
          },
        ],
        hookRules: [],
        actionLists: [],
        targets: [],
      }));
      localStorage.setItem(ks[1], JSON.stringify({ templates: [] }));
    }, keys);
    await page.reload();

    await box(page, "搜索规则").fill("alpha");
    await assertTouch(btn(page, "清空搜索"), "清空搜索 X");
    await btn(page, "清空搜索").click();

    await btn(page, "编辑规则列表").click();
    const card = page.getByTestId("rule-row-alpha-rule");
    const selectBox = await assertTouch(card.getByRole("checkbox", { name: "选择规则 alpha-rule", exact: true }), "多选框 RuleSelector");
    const dragBox = await assertTouch(btn(card, "调整规则顺序 alpha-rule"), "拖拽手柄 RuleOrderHandle");
    const editBox = await assertTouch(btn(card, "编辑规则 alpha-rule"), "编辑按钮");
    const copyBox = await assertTouch(btn(card, "复制规则 alpha-rule"), "复制按钮");
    const delBox = await assertTouch(btn(card, "删除规则 alpha-rule"), "删除按钮");

    // Drag handle sits in the card header (above footer action bar) and delete is separated from copy
    check(
      dragBox.y + dragBox.height <= editBox.y + 4
        && Math.abs(dragBox.y - selectBox.y) < 12
        && delBox.x - (copyBox.x + copyBox.width) >= 80,
      `紧凑卡片危险删除未与复制/拖拽隔离: drag=${JSON.stringify(dragBox)}, copy=${JSON.stringify(copyBox)}, del=${JSON.stringify(delBox)}`,
    );

    await btn(page, "退出编辑").click();
    await btn(page, "新增规则").click();
    const newDialog = page.getByRole("dialog", { name: "新增规则", exact: true });
    await newDialog.waitFor();
    await assertTouch(btn(newDialog, "触发时机说明"), "RuleSelect Info 说明按钮");
    await btn(newDialog, "取消").click();
    await newDialog.waitFor({ state: "hidden" });
    results.push({ name: "UX-10: 紧凑态触控热区 >= 44×44 且拖拽手柄与危险删除按钮空间隔离", status: "passed" });

    // 2. UX-11: Tab 2 empty-state direct creation, demoted revision badges, & uniform ReadOnlyField radius
    await page.setViewportSize(desktopViewport);
    await page.getByRole("radio", { name: /^动作与目标 / }).click();

    await btn(page, "＋ 登记 Webhook").click();
    const targetsDialog = page.getByRole("dialog", { name: "通知目标和 MCP 服务", exact: true });
    await targetsDialog.waitFor();
    await targetsDialog.getByTestId("target-draft-row-0").waitFor();
    check(
      await targetsDialog.getByRole("radiogroup", { name: "目标种类" }).getByRole("radio", { name: "Webhook", exact: true }).isChecked(),
      "空态直达「＋ 登记 Webhook」未直接初始化 Webhook 表单",
    );
    await btn(targetsDialog, "取消").click();
    await targetsDialog.waitFor({ state: "hidden" });

    await btn(page, "＋ 登记 MCP 服务").click();
    await targetsDialog.waitFor();
    await targetsDialog.getByTestId("target-draft-row-0").waitFor();
    check(
      await targetsDialog.getByRole("radiogroup", { name: "目标种类" }).getByRole("radio", { name: "MCP", exact: true }).isChecked(),
      "空态直达「＋ 登记 MCP 服务」未直接初始化 MCP 表单",
    );
    await btn(targetsDialog, "取消").click();
    await targetsDialog.waitFor({ state: "hidden" });

    await btn(page, "＋ 新建动作链").click();
    const chainsDialog = page.getByRole("dialog", { name: "共享动作链", exact: true });
    await chainsDialog.waitFor();
    await box(chainsDialog, "动作链标识").waitFor();
    await box(chainsDialog, "动作链标识").fill("direct-chain");
    await box(chainsDialog, "动作链名称").fill("直达新建链");
    await btn(chainsDialog, "应用动作链").click();
    await btn(chainsDialog, "完成动作链管理").click();
    await chainsDialog.waitFor({ state: "hidden" });
    await btn(page, "保存规则").click();
    await page.getByTestId("draft-savebar").waitFor({ state: "hidden" });
    await page.getByText("直达新建链", { exact: true }).waitFor();
    check(await page.getByText("直达新建链 · r1", { exact: true }).count() === 0, "动作链主标题不应再拼接 · r1");

    // Uniform radii between RuleInput and ReadOnlyField
    await btn(page, "新建动作").click();
    const actionDialog = page.getByRole("dialog", { name: "新建动作", exact: true });
    const inputRadius = await box(actionDialog, "动作名称").evaluate(el => getComputedStyle(el).borderRadius);
    await btn(actionDialog, /^动作类型[:：]/).click();
    await btn(actionDialog.getByTestId("rule-select-options"), "压缩上下文").click();
    const readOnlyRadius = await actionDialog.evaluate(() => {
      const label = Array.from(document.querySelectorAll('[role="dialog"] *')).find(el => el.textContent === "命令" && el.children.length === 0);
      return label?.parentElement ? getComputedStyle(label.parentElement).borderRadius : null;
    });
    check(inputRadius === "8px" && readOnlyRadius === "8px", `输入框与只读字段圆角不一致: input=${inputRadius}, readOnly=${readOnlyRadius}`);
    await btn(actionDialog, "取消").click();
    await btn(actionDialog, "放弃更改").click();
    await actionDialog.waitFor({ state: "hidden" });
    results.push({ name: "UX-11: Tab 2 空态直达创建表单、修订号降级为徽标、表单与只读框圆角收敛为 8px", status: "passed" });

    // 3. UX-11: Structured ObservationPanel collapsible revision + EN i18n check
    await page.setViewportSize(narrowViewport);
    await page.evaluate(() => {
      const now = Date.now();
      window.__paseoPreviewRpc = async name => {
        if (name !== "hooks.observe-rules") throw new Error("Unexpected RPC: " + name);
        return {
          state: "active",
          windowId: "obs-ux11",
          startedAt: now,
          expiresAt: now + 60_000,
          entries: [{
            id: 99,
            correlation: 7,
            at: now,
            event: "completed",
            decision: "blocked",
            ruleId: "alpha-rule",
            revision: "abcdef1234567890",
            reasonCode: "workspace-mismatch",
            sample: { event: "completed", provider: "codex", workspaceId: "preview-workspace", hasTurn: true },
          }],
          samples: [{
            id: 99,
            correlation: 7,
            at: now,
            event: "completed",
            decision: "blocked",
            ruleId: "alpha-rule",
            revision: "abcdef1234567890",
            reasonCode: "workspace-mismatch",
            sample: { event: "completed", provider: "codex", workspaceId: "preview-workspace", hasTurn: true },
          }],
        };
      };
    });
    await page.getByRole("radio", { name: /^规则 / }).click();
    await btn(page, "预览匹配").click();
    const preview = page.getByRole("dialog", { name: "预览规则匹配", exact: true });
    await preview.getByRole("radiogroup", { name: "预览模式" }).getByRole("radio", { name: "真实会话观察样本", exact: true }).click();
    await btn(preview, /^当前宿主会话[:：]/).click();
    await btn(preview.getByTestId("rule-select-options"), /Preview session/).click();
    await btn(preview, "读取观察样本").click();
    await btn(preview, /^观察样本（仅本会话）[:：]/).click();
    await btn(preview.getByTestId("rule-select-options"), /轮次成功/).click();
    const obsEntry = preview.getByTestId("observation-entry").first();
    await obsEntry.waitFor();
    check(!(await obsEntry.innerText()).includes("abcdef123456"), "12 位内部修订号默认应折叠在详情内");
    const showDetails = btn(obsEntry, "详情");
    await assertTouch(showDetails, "观察记录详情按钮");
    await showDetails.click();
    await obsEntry.getByText(/abcdef123456/).waitFor();
    const hideDetails = btn(obsEntry, "收起详情");
    await assertTouch(hideDetails, "观察记录收起详情按钮");
    await hideDetails.click();
    check(!(await obsEntry.innerText()).includes("abcdef123456"), "点击收起详情后应重新隐藏修订号");
    await page.keyboard.press("Escape");
    await preview.waitFor({ state: "hidden" });

    // EN empty-state check
    await page.setViewportSize(desktopViewport);
    await page.evaluate(ks => {
      localStorage.setItem(ks[0], JSON.stringify({ enabled: true, rules: [], hookRules: [], actionLists: [], targets: [] }));
      localStorage.setItem(ks[1], JSON.stringify({ templates: [] }));
    }, keys);
    await page.goto(url.split("?")[0] + "?lang=en");
    await page.getByRole("radio", { name: /^Actions & targets / }).click();
    const enActionsText = await page.locator("main").innerText();
    check(
      enActionsText.includes("+ New action chain")
        && enActionsText.includes("+ Register Webhook")
        && enActionsText.includes("+ Register MCP server")
        && !/[\u3400-\u9fff]/u.test(enActionsText),
      `英文 Tab 2 空态存在未翻译中文: ${enActionsText.slice(0, 500)}`,
    );
    results.push({ name: "UX-11: ObservationPanel 结构化条目默认折叠 12 位修订号，英文空态无中文泄漏", status: "passed" });
    return results;
  } finally {
    await page.evaluate(({ ks, prev }) => {
      ks.forEach((k, i) => (prev[i] === null ? localStorage.removeItem(k) : localStorage.setItem(k, prev[i])));
    }, { ks: keys, prev: original });
    if (viewport) await page.setViewportSize(viewport);
    await page.goto(url);
  }
}
