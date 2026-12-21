// Verify UX-09: structured target KV/args editors with JSON toggle, typed metadata literals,
// and desktop wide two-column sticky preview matching with mode switcher.
async page => {
  page.setDefaultTimeout(8000);
  const results = [];
  const keys = ["paseo-recovery-h5-preview-v1", "paseo-action-templates-h5-preview-v1"];
  const url = page.url();
  const viewport = page.viewportSize();
  const original = await page.evaluate(ks => ks.map(k => localStorage.getItem(k)), keys);
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const btn = (root, name) => root.getByRole("button", { name, exact: typeof name === "string" });
  const box = (root, name) => root.getByRole("textbox", { name, exact: true });
  const pick = async (root, label, option) => {
    await btn(root, new RegExp("^" + label + "[:：]")).click();
    await btn(page.getByTestId("rule-select-options"), option).click();
  };

  try {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.evaluate(ks => {
      localStorage.setItem(ks[0], JSON.stringify({ enabled: true, rules: [], hookRules: [], actionLists: [], targets: [] }));
      localStorage.setItem(ks[1], JSON.stringify({ templates: [] }));
    }, keys);
    await page.reload();

    // 1. TargetConnectionEditor: KV headers, case-insensitive duplicate guard, JSON source toggle,
    // plus stdio MCP startup args list and env KV editor (and mobile overflow check).
    await page.getByRole("radio", { name: /^动作与目标 / }).click();
    await btn(page, "通知与 MCP").click();
    const targets = page.getByRole("dialog", { name: "通知目标和 MCP 服务", exact: true });
    await targets.waitFor();

    await btn(targets, "登记目标").click();
    await box(targets, "目标标识").fill("alerts");
    await box(targets, "服务地址（HTTP/HTTPS）").fill("https://example.com/alerts");
    await btn(targets, "添加请求头").click();
    await box(targets, "请求头名称 1").fill("Authorization");
    await targets.getByRole("radiogroup", { name: "请求头 1：值模式" }).getByRole("radio", { name: "环境变量", exact: true }).click();
    await box(targets, "请求头环境变量名 1").fill("ALERT_TOKEN");
    await btn(targets, "添加请求头").click();
    await box(targets, "请求头名称 2").fill("authorization");
    await box(targets, "请求头值 2").fill("dup");
    await targets.getByText("请求头名称重复，请只保留一项。").first().waitFor();
    check(await btn(targets, "请求头：JSON 源码").isDisabled(), "大小写不同的重复请求头不应允许切换到 JSON");

    await box(targets, "请求头名称 2").fill("Authorization");
    await targets.getByText("请先修正表单中的错误，再切换到 JSON 源码。").waitFor();
    check(await btn(targets, "请求头：JSON 源码").isDisabled(), "同名请求头不应允许切换到 JSON 并覆盖前一项");
    check(await box(targets, "请求头环境变量名 1").inputValue() === "ALERT_TOKEN", "重复请求头导致首项输入丢失");
    check(await box(targets, "请求头值 2").inputValue() === "dup", "重复请求头导致第二项输入丢失");
    await btn(targets, "保存目标").click();
    check(await targets.isVisible(), "重复请求头不应允许保存");
    await box(targets, "请求头名称 2").fill("__proto__");
    await targets.getByText("请求头和环境变量不能使用 __proto__ 作为名称。").waitFor();
    check(await btn(targets, "请求头：JSON 源码").isDisabled(), "__proto__ 请求头会在保存时丢失，不应允许切换到 JSON");
    await btn(targets, "移除请求头 2").click();

    await btn(targets, "请求头：JSON 源码").click();
    const headersJson = await box(targets, "请求头（JSON）").inputValue();
    check(JSON.parse(headersJson).Authorization?.env === "ALERT_TOKEN", `JSON 源码未同步请求头: ${headersJson}`);
    await box(targets, "请求头（JSON）").fill("{");
    check(await btn(targets, "请求头：可视化表单").isDisabled(), "非法 JSON 时不得切回表单视图");
    const unsupportedHeaderJson = '{"Authorization":{"env":"ALERT_TOKEN"},"__proto__":"configured"}';
    await box(targets, "请求头（JSON）").fill(unsupportedHeaderJson);
    await targets.getByText("请求头和环境变量不能使用 __proto__ 作为名称。").waitFor();
    await btn(targets, "保存目标").click();
    check(await targets.isVisible(), "JSON 源码使用 __proto__ 请求头时不得保存");
    check(await box(targets, "请求头（JSON）").inputValue() === unsupportedHeaderJson, "拒绝保存时应保留原始 JSON 输入");
    await box(targets, "请求头（JSON）").fill('{"Authorization":{"env":"ALERT_TOKEN"},"X-Team":"ops"}');
    await btn(targets, "请求头：可视化表单").click();
    check(await box(targets, "请求头名称 2").inputValue() === "X-Team", "从 JSON 切回表单未同步新增行");

    await btn(targets, "登记 MCP 服务").click();
    const mcpRow = targets.getByTestId("target-draft-row-1");
    await box(mcpRow, "目标标识").fill("runner");
    await pick(mcpRow, "MCP 传输方式", "进程通信");
    await box(mcpRow, "MCP 启动命令").fill("npx");
    await btn(mcpRow, "添加启动参数").click();
    await box(mcpRow, "启动参数 1").fill("-y");
    await btn(mcpRow, "添加启动参数").click();
    await box(mcpRow, "启动参数 2").fill("@example/mcp");
    await btn(mcpRow, "添加环境变量").click();
    await box(mcpRow, "环境变量名 1").fill("API_KEY");
    await mcpRow.getByRole("radiogroup", { name: "进程环境变量 1：值模式" }).getByRole("radio", { name: "环境变量", exact: true }).click();
    await box(mcpRow, "引用环境变量名 1").fill("HOST_API_KEY");
    await btn(mcpRow, "添加环境变量").click();
    await box(mcpRow, "环境变量名 2").fill("API_KEY");
    await box(mcpRow, "环境变量值 2").fill("dup");
    await mcpRow.getByText("环境变量名重复，请只保留一项。").first().waitFor();
    check(await btn(mcpRow, "进程环境变量：JSON 源码").isDisabled(), "同名环境变量不应允许切换到 JSON 并覆盖前一项");
    check(await box(mcpRow, "引用环境变量名 1").inputValue() === "HOST_API_KEY", "重复环境变量导致首项输入丢失");
    check(await box(mcpRow, "环境变量值 2").inputValue() === "dup", "重复环境变量导致第二项输入丢失");
    await box(mcpRow, "环境变量名 2").fill("__proto__");
    await mcpRow.getByText("请求头和环境变量不能使用 __proto__ 作为名称。").waitFor();
    check(await btn(mcpRow, "进程环境变量：JSON 源码").isDisabled(), "__proto__ 环境变量不应允许切换到 JSON");
    await box(mcpRow, "环境变量名 2").fill("LOG_LEVEL");
    await box(mcpRow, "环境变量值 2").fill("info");
    await btn(mcpRow, "进程环境变量：JSON 源码").click();
    const envJson = JSON.parse(await box(mcpRow, "进程环境变量（JSON）").inputValue());
    check(envJson.API_KEY?.env === "HOST_API_KEY" && envJson.LOG_LEVEL === "info", "修正重复环境变量后，JSON 视图未保留两项");
    const unsupportedEnvJson = '{"API_KEY":{"env":"HOST_API_KEY"},"LOG_LEVEL":"info","__proto__":"configured"}';
    await box(mcpRow, "进程环境变量（JSON）").fill(unsupportedEnvJson);
    await mcpRow.getByText("请求头和环境变量不能使用 __proto__ 作为名称。").waitFor();
    await btn(targets, "保存目标").click();
    check(await targets.isVisible(), "JSON 源码使用 __proto__ 环境变量时不得保存");
    check(await box(mcpRow, "进程环境变量（JSON）").inputValue() === unsupportedEnvJson, "拒绝保存时应保留原始环境变量 JSON 输入");
    await box(mcpRow, "进程环境变量（JSON）").fill(JSON.stringify(envJson));
    await btn(mcpRow, "进程环境变量：可视化表单").click();

    await page.setViewportSize({ width: 375, height: 820 });
    const mobileOverflow = await targets.evaluate(el => el.scrollWidth > el.clientWidth + 2);
    check(!mobileOverflow, "375px 下结构化目标编辑器出现横向溢出");
    const jsonToggleBox = await btn(mcpRow, "进程环境变量：JSON 源码").boundingBox();
    const removeKvBox = await btn(mcpRow, "移除环境变量 2").boundingBox();
    check(jsonToggleBox.height >= 44 && jsonToggleBox.width >= 44, "JSON 切换按钮触控热区不足");
    check(removeKvBox.height >= 44 && removeKvBox.width >= 44, "KV 删除按钮触控热区不足");
    await page.setViewportSize({ width: 1280, height: 860 });

    await btn(targets, "保存目标").click();
    await targets.waitFor({ state: "hidden" });
    const savedTargets = await page.evaluate(k => JSON.parse(localStorage.getItem(k)).targets, keys[0]);
    check(
      savedTargets[0]?.headers?.Authorization?.env === "ALERT_TOKEN"
        && savedTargets[0]?.headers?.["X-Team"] === "ops"
        && JSON.stringify(savedTargets[1]?.args) === JSON.stringify(["-y", "@example/mcp"])
        && savedTargets[1]?.env?.API_KEY?.env === "HOST_API_KEY"
        && savedTargets[1]?.env?.LOG_LEVEL === "info",
      `结构化目标配置保存不一致: ${JSON.stringify(savedTargets)}`,
    );
    results.push({ name: "TargetConnectionEditor 支持可视化 KV 请求头/环境变量、逐行启动参数与 JSON 源码双向切换", status: "passed" });

    // 2. MetadataEditor: typed literal selector (文本 | 数字 | 布尔 | JSON)
    await btn(page, "新建动作").click();
    const actionModal = page.getByRole("dialog", { name: "新建动作", exact: true });
    await actionModal.waitFor();
    await box(actionModal, "动作名称").fill("结构化元数据");
    await pick(actionModal, "动作类型", /更新元数据/);

    // status -> 文本 (default, no quotes required)
    await btn(actionModal, "添加元数据键").click();
    await box(actionModal, "文本值").fill("done");

    // retries -> 数字
    await box(actionModal, "新元数据键名").fill("retries");
    await btn(actionModal, "添加元数据键").click();
    const typeGroups = actionModal.getByRole("radiogroup", { name: "值类型" });
    await typeGroups.nth(1).getByRole("radio", { name: "数字", exact: true }).click();
    await typeGroups.nth(1).getByRole("radio", { name: "文本", exact: true }).click();
    await box(actionModal, "文本值").nth(1).fill("hello");
    await typeGroups.nth(1).getByRole("radio", { name: "布尔", exact: true }).click();
    await actionModal.getByRole("alert").filter({ hasText: "请选择真或假。" }).waitFor();
    const emptyBoolean = actionModal.getByRole("radiogroup", { name: "布尔值" });
    check(!await emptyBoolean.getByRole("radio", { name: "真 (true)", exact: true }).isChecked()
      && !await emptyBoolean.getByRole("radio", { name: "假 (false)", exact: true }).isChecked(),
      "非布尔文本切到布尔时不应预选任何值");
    await btn(actionModal, "保存动作").click();
    check(await actionModal.isVisible() &&
      await page.evaluate(k => JSON.parse(localStorage.getItem(k)).templates.length === 0, keys[1]),
      "布尔未选时不得把动作保存为 false");
    await typeGroups.nth(1).getByRole("radio", { name: "文本", exact: true }).click();
    await typeGroups.nth(1).getByRole("radio", { name: "数字", exact: true }).click();
    check(await box(actionModal, "数字值").inputValue() === "", "不兼容的未编辑数字留空");
    await typeGroups.nth(1).getByRole("radio", { name: "文本", exact: true }).click();
    await box(actionModal, "文本值").nth(1).fill("42");
    await typeGroups.nth(1).getByRole("radio", { name: "数字", exact: true }).click();
    check(await box(actionModal, "数字值").inputValue() === "42", "未编辑的无效转换不应盖过后续可转换输入");
    await box(actionModal, "数字值").fill("bad");
    await actionModal.getByText("请输入有效数字。").waitFor();
    await typeGroups.nth(1).getByRole("radio", { name: "布尔", exact: true }).click();
    const temporaryBoolean = actionModal.getByRole("radiogroup", { name: "布尔值" });
    await actionModal.getByRole("alert").filter({ hasText: "请选择真或假。" }).waitFor();
    check(!await temporaryBoolean.getByRole("radio", { name: "假 (false)", exact: true }).isChecked(), "无法转换时不能自动选中 false");
    await typeGroups.nth(1).getByRole("radio", { name: "文本", exact: true }).click();
    await box(actionModal, "文本值").nth(1).fill("保留原始文本");
    await typeGroups.nth(1).getByRole("radio", { name: "数字", exact: true }).click();
    check(await box(actionModal, "数字值").inputValue() === "bad", "切回数字模式时应保留尚未完成的原始输入");
    await box(actionModal, "数字值").fill("3");

    // urgent -> 布尔
    await box(actionModal, "新元数据键名").fill("urgent");
    await btn(actionModal, "添加元数据键").click();
    await typeGroups.nth(2).getByRole("radio", { name: "布尔", exact: true }).click();
    await actionModal.getByRole("radiogroup", { name: "布尔值" }).getByRole("radio", { name: "真 (true)", exact: true }).click();

    // detail -> JSON
    await box(actionModal, "新元数据键名").fill("detail");
    await btn(actionModal, "添加元数据键").click();
    await typeGroups.nth(3).getByRole("radio", { name: "JSON", exact: true }).click();
    await box(actionModal, "JSON 值").fill('{"ok":true}');
    await typeGroups.nth(3).getByRole("radio", { name: "数字", exact: true }).click();
    check(await box(actionModal, "数字值").last().inputValue() === "", "对象不能静默转换为 0");
    await typeGroups.nth(3).getByRole("radio", { name: "JSON", exact: true }).click();
    check(await box(actionModal, "JSON 值").inputValue() === '{"ok":true}', "切回 JSON 应恢复原始输入");

    await btn(actionModal, "保存动作").click();
    await actionModal.waitFor({ state: "hidden" });

    const savedTemplate = await page.evaluate(k => JSON.parse(localStorage.getItem(k)).templates[0], keys[1]);
    const prefix = "paseo-turn-limit-recovery.custom.";
    const patch = savedTemplate?.action?.patch;
    check(
      patch?.[prefix + "status"]?.value === "done"
        && patch?.[prefix + "retries"]?.value === 3
        && patch?.[prefix + "urgent"]?.value === true
        && patch?.[prefix + "detail"]?.value?.ok === true,
      `元数据多类型固定值保存异常: ${JSON.stringify(patch)}`,
    );

    // Reopen and verify inferred types match saved values
    await btn(page, "编辑动作 结构化元数据").click();
    const editModal = page.getByRole("dialog", { name: "编辑动作", exact: true });
    await editModal.waitFor();
    const reopenedTypes = editModal.getByRole("radiogroup", { name: "值类型" });
    check(
      await reopenedTypes.nth(0).getByRole("radio", { name: "文本", exact: true }).isChecked()
        && await reopenedTypes.nth(1).getByRole("radio", { name: "数字", exact: true }).isChecked()
        && await reopenedTypes.nth(2).getByRole("radio", { name: "布尔", exact: true }).isChecked()
        && await reopenedTypes.nth(3).getByRole("radio", { name: "JSON", exact: true }).isChecked(),
      "重开编辑动作后未还原对应的固定值类型",
    );
    await reopenedTypes.nth(3).getByRole("radio", { name: "文本", exact: true }).click();
    await editModal.getByRole("alert").filter({ hasText: "请输入文本，或选择使用空文本。" }).waitFor();
    await btn(editModal, "使用空文本").click();
    await btn(editModal, "保存动作").click();
    await editModal.waitFor({ state: "hidden" });
    const savedEmpty = await page.evaluate(({ key, field }) => JSON.parse(localStorage.getItem(key)).templates[0].action.patch[field].value,
      { key: keys[1], field: prefix + "detail" });
    check(savedEmpty === "", "显式使用空文本应写入空字符串而非删除键");
    results.push({ name: "MetadataEditor 支持文本/数字/布尔/JSON 类型化输入，文本无需手敲引号", status: "passed" });

    // 3. DraftPreviewModal: wide two-column sticky layout, mode switcher, empty/null quick chips, and EN i18n
    await page.getByRole("radio", { name: /^规则 / }).click();
    await btn(page, "重置演示").click();
    await btn(page, "预览匹配").click();
    const preview = page.getByRole("dialog", { name: "预览规则匹配", exact: true });
    await preview.waitFor();
    await preview.getByTestId("dry-run-split").waitFor();

    const dialogBox = await preview.boundingBox();
    const inputsBox = await preview.getByTestId("dry-run-inputs").boundingBox();
    const resultsBox = await preview.getByTestId("dry-run-results").boundingBox();
    const resultsPosition = await preview.getByTestId("dry-run-results").evaluate(el => getComputedStyle(el).position);
    check(
      !!dialogBox && dialogBox.width >= 780
        && !!inputsBox && !!resultsBox
        && resultsBox.x >= inputsBox.x + inputsBox.width - 2
        && resultsPosition === "sticky",
      `桌面端预览应为宽屏双栏且右侧粘性: dialog=${JSON.stringify(dialogBox)}, inputs=${JSON.stringify(inputsBox)}, results=${JSON.stringify(resultsBox)}, pos=${resultsPosition}`,
    );

    // Quick 空文本 / null chips on 工作区 ID
    await btn(preview, "工作区 ID：空文本").click();
    check(await box(preview, "工作区 ID").inputValue() === '""', "空文本快捷按钮未设为空字符串");
    await btn(preview, "工作区 ID：null").click();
    check(await box(preview, "工作区 ID").inputValue() === "null", "null 快捷按钮未设为 null");
    await btn(preview, "工作区 ID：null").click();
    check(await box(preview, "工作区 ID").inputValue() === "", "再次点击 null 快捷按钮应清除为未提供");

    // Keep manual timing, additional fields and expansion state across mode changes.
    await pick(preview, "预览时机", "轮次耗时达阈值");
    const waitMinutes = preview.getByRole("textbox", { name: /等待时长/ });
    await waitMinutes.fill("12");
    await btn(preview, /展开更多事件字段/).click();
    await box(preview, "轮次 ID").fill("preview-turn");
    const modeGroup = preview.getByRole("radiogroup", { name: "预览模式" });
    await modeGroup.getByRole("radio", { name: "真实会话观察样本", exact: true }).click();
    await preview.getByText("用真实观察样本比较").waitFor();
    check(await preview.getByTestId("dry-run-split").count() === 0, "切换到观察样本模式后应隐藏手动样例表单");
    await modeGroup.getByRole("radio", { name: "手动构造样例", exact: true }).click();
    await preview.getByTestId("dry-run-split").waitFor();
    check(await btn(preview, /^预览时机[:：].*轮次耗时达阈值/).isVisible() &&
      await waitMinutes.inputValue() === "12" && await box(preview, "轮次 ID").inputValue() === "preview-turn",
      "切换预览模式后应保留手动样例的时机、等待时长和展开的更多字段");

    // A wide screen can still have a narrow native modal. Simulate the available content width.
    await preview.evaluate(el => { el.style.width = "600px"; });
    await preview.getByTestId("dry-run-stack").waitFor();
    await preview.evaluate(el => { el.style.removeProperty("width"); });
    await preview.getByTestId("dry-run-split").waitFor();

    // Compact mobile fallback stacks vertically with no overflow
    await page.setViewportSize({ width: 390, height: 820 });
    await preview.getByTestId("dry-run-stack").waitFor();
    const compactOverflow = await preview.evaluate(el => el.scrollWidth > el.clientWidth + 2);
    check(!compactOverflow, "390px 预览弹窗出现横向溢出");
    await btn(preview, "关闭").click();
    await preview.waitFor({ state: "hidden" });

    // English localization check (zero CJK leakage across UX-09 modals with English-only data)
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.evaluate(ks => {
      localStorage.setItem(ks[0], JSON.stringify({
        enabled: false,
        rules: [{
          id: "en-rule",
          enabled: true,
          providers: ["codex"],
          trigger: { errorCodes: ["session_turn_limit_exceeded"], messageContains: [] },
          actions: [{ type: "continue", stepId: "step-1", prompt: "Continue task." }],
        }],
        hookRules: [],
        actionLists: [],
        targets: [],
      }));
      localStorage.setItem(ks[1], JSON.stringify({ templates: [] }));
    }, keys);
    await page.goto(url.split("?")[0] + "?lang=en");
    await btn(page, "Edit rule list").click();
    await btn(page, "Duplicate rule en-rule").click();
    await btn(page, "Preview matches").click();
    const enPreview = page.getByRole("dialog", { name: "Preview draft matches", exact: true });
    await enPreview.waitFor();
    const enPreviewText = await enPreview.innerText();
    check(
      enPreviewText.includes("Manual sample")
        && enPreviewText.includes("Observed session sample")
        && enPreviewText.includes("Empty text")
        && !/[\u3400-\u9fff]/u.test(enPreviewText),
      `英文预览弹窗存在未翻译中文: ${enPreviewText}`,
    );
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 820 });
      await enPreview.getByTestId("dry-run-stack").waitFor();
      for (const label of ["Automatic rules are paused", "Global switch off · won't run"]) {
        const badge = enPreview.getByText(label, { exact: true });
        const bounds = await enPreview.boundingBox();
        const badgeBounds = await badge.boundingBox();
        check(!!bounds && !!badgeBounds && badgeBounds.x >= bounds.x &&
          badgeBounds.x + badgeBounds.width <= bounds.x + bounds.width + 1 &&
          await badge.evaluate(el => el.scrollWidth <= el.clientWidth + 1),
          `${width}px 英文预览状态文字截断: ${label}`);
      }
    }
    await page.keyboard.press("Escape");
    await enPreview.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1280, height: 860 });
    await btn(page, "Discard").click();
    await btn(page, "Discard changes").click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });

    await page.getByRole("radio", { name: /^Actions & targets / }).click();
    await btn(page, "Notifications & MCP").click();
    const enTargets = page.getByRole("dialog", { name: "Notification targets and MCP servers", exact: true });
    await btn(enTargets, "Register target").click();
    await btn(enTargets, "Add header").click();
    const enTargetsText = await enTargets.innerText();
    check(
      enTargetsText.includes("Headers") && enTargetsText.includes("JSON source") && !/[\u3400-\u9fff]/u.test(enTargetsText),
      `英文目标编辑器存在未翻译中文: ${enTargetsText}`,
    );
    await btn(enTargets, "Cancel").click();
    await btn(enTargets, "Discard changes").click();
    await enTargets.waitFor({ state: "hidden" });

    await btn(page, "New action").click();
    const enAction = page.getByRole("dialog", { name: "New action", exact: true });
    await pick(enAction, "Action type", /Update metadata/);
    await btn(enAction, "Add metadata key").click();
    const enActionText = await enAction.innerText();
    check(
      enActionText.includes("Value type") && enActionText.includes("Text") && enActionText.includes("Number") && !/[\u3400-\u9fff]/u.test(enActionText),
      `英文元数据编辑器存在未翻译中文: ${enActionText}`,
    );
    await box(enAction, "Action name").fill("Metadata hints");
    await box(enAction, "Text value").fill("hello");
    const enValueType = enAction.getByRole("radiogroup", { name: "Value type" });
    await enValueType.getByRole("radio", { name: "Boolean", exact: true }).click();
    const enBoolAlert = enAction.getByRole("alert").filter({ hasText: "Select true or false." });
    await enBoolAlert.waitFor();
    check(!/[\u3400-\u9fff]/u.test(await enBoolAlert.innerText()), "英文布尔待输入提示有中文漏出");
    await enValueType.getByRole("radio", { name: "JSON", exact: true }).click();
    await box(enAction, "JSON value").fill('{"ok":true}');
    await btn(enAction, "Save action").click();
    await enAction.waitFor({ state: "hidden" });
    await btn(page, "Edit action Metadata hints").click();
    const enEdit = page.getByRole("dialog", { name: "Edit action", exact: true });
    await enEdit.getByRole("radiogroup", { name: "Value type" }).getByRole("radio", { name: "Text", exact: true }).click();
    const enTextAlert = enEdit.getByRole("alert").filter({ hasText: "Enter text or choose Use empty text." });
    await enTextAlert.waitFor();
    check(await btn(enEdit, "Use empty text").isVisible()
      && !/[\u3400-\u9fff]/u.test(await enTextAlert.innerText()), "英文文本待输入提示或快捷键未正确本地化");
    await btn(enEdit, "Cancel").click();
    await btn(enEdit, "Discard changes").click();
    await enEdit.waitFor({ state: "hidden" });

    results.push({ name: "DraftPreviewModal 支持桌面宽屏双栏粘性联动、模式分段切换、空文本/null 快捷按钮与英文无泄漏", status: "passed" });
    return results;
  } finally {
    await page.evaluate(({ ks, prev }) => {
      ks.forEach((k, i) => (prev[i] === null ? localStorage.removeItem(k) : localStorage.setItem(k, prev[i])));
    }, { ks: keys, prev: original });
    if (viewport) await page.setViewportSize(viewport);
    await page.goto(url);
  }
}
