// Run with npm run test:browser:ci -- draft-targets.
async page => {
  page.setDefaultTimeout(6500);
  const settingsKey = "paseo-recovery-h5-preview-v1";
  const libraryKey = "paseo-action-templates-h5-preview-v1";
  const keys = [settingsKey, libraryKey];
  const original = await page.evaluate(keys => keys.map(key => ({ key, value: localStorage.getItem(key) })), keys);
  const baseUrl = page.url().split("?")[0];
  const results = [];
  const existingTarget = { kind: "webhook", id: "existing-notify", url: "https://example.invalid/original" };
  const existingRule = {
    id: "existing-rule",
    enabled: true,
    providers: ["codex"],
    trigger: { errorCodes: ["session_turn_limit_exceeded"], messageContains: [] },
    actions: [{ type: "note", text: "existing note", stepId: "existing-step" }],
  };
  const seedValues = {
    enabled: true,
    rules: [existingRule],
    hookRules: [],
    actionLists: [],
    targets: [existingTarget],
  };
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const button = (root, name) => root.getByRole("button", { name, exact: typeof name === "string" });
  const textbox = (root, name) => root.getByRole("textbox", { name, exact: true });
  const dialog = name => page.getByRole("dialog", { name, exact: true });
  const targetsModal = dialog("通知目标和 MCP 服务");
  const targetRows = targetsModal.getByTestId(/^target-draft-row-/);
  const bar = page.getByTestId("draft-savebar");
  const save = button(bar, /^(保存规则|正在保存…|重试保存)$/);
  const undo = button(bar, "撤销更改");
  const redo = button(bar, "重做更改");
  const targetCard = id => page.getByText(id, { exact: true });
  const stored = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), settingsKey);
  const storedText = () => page.evaluate(key => localStorage.getItem(key), settingsKey);

  const seed = async (targets = seedValues.targets) => {
    await page.evaluate(({ settingsKey, libraryKey, values }) => {
      localStorage.setItem(settingsKey, JSON.stringify(values));
      localStorage.setItem(libraryKey, JSON.stringify({ templates: [] }));
    }, { settingsKey, libraryKey, values: { ...seedValues, targets } });
    await page.goto(baseUrl + "?lang=zh-CN");
  };
  const startTargetDraft = async () => {
    await button(page, "编辑规则列表").click();
    await page.getByRole("radio", { name: /^动作与目标 / }).click();
    await button(page, "通知与 MCP").click();
    await targetsModal.waitFor();
  };
  const fillTarget = async (row, id, url) => {
    await textbox(row, "目标标识").fill(id);
    await textbox(row, "服务地址（HTTP/HTTPS）").fill(url);
  };
  const addTarget = async (id, kind = "webhook") => {
    await button(targetsModal, kind === "mcp" ? "登记 MCP 服务" : "登记目标").click();
    await fillTarget(targetRows.last(), id, "https://example.invalid/" + id);
  };
  const joinDraft = async () => {
    await button(targetsModal, "加入规则草稿").click();
    await targetsModal.waitFor({ state: "hidden" });
  };
  const discardModal = async () => {
    await button(targetsModal, "取消").click();
    await targetsModal.getByTestId("modal-discard-confirm").waitFor();
    await button(targetsModal, "放弃更改").click();
    await targetsModal.waitFor({ state: "hidden" });
  };
  const finishSave = async () => {
    await save.click();
    await bar.waitFor({ state: "hidden" });
  };
  const checkTargetIds = (targets, expected) => {
    check(targets.map(target => target.id).sort().join(",") === [...expected].sort().join(","),
      "写入目标集合不符：" + JSON.stringify(targets));
  };
  async function run(name, exercise) {
    try {
      await exercise();
      results.push({ name, status: "passed" });
    } catch (error) {
      results.push({ name, status: "failed", message: String(error?.message ?? error) });
    }
  }

  try {
    await run("编辑规则列表只暂存新增通知目标和 MCP 服务，动作库只能选择已保存目标", async () => {
      await seed();
      const before = await storedText();
      await startTargetDraft();
      check(await targetRows.count() === 0, "暂存弹窗不应提供已有目标的编辑或删除表单");
      await addTarget(existingTarget.id);
      await button(targetsModal, "加入规则草稿").click();
      await targetsModal.getByTestId("rule-editor-error-details").getByText(/目标 ID 重复/).waitFor();
      check(await storedText() === before && await save.isDisabled(),
        "同 ID 新增不得覆盖已有目标或留下草稿修改");
      await button(targetRows.first(), "移除目标").click();
      await addTarget("draft-webhook");
      await addTarget("draft-mcp", "mcp");
      check(await targetRows.count() === 2, "登记目标和登记 MCP 服务应各新增一个编辑表单");
      await joinDraft();
      await targetCard("draft-webhook").waitFor();
      await targetCard("draft-mcp").waitFor();
      await targetCard(existingTarget.id).waitFor();
      check(await storedText() === before, "加入规则草稿时不应写入设置");

      await button(page, "新建动作").click();
      const action = dialog("新建动作");
      await button(action, /^动作类型:/).click();
      await button(action.getByTestId("rule-select-options"), "发送通知").click();
      await button(action, /^通知目标:/).click();
      const options = action.getByTestId("rule-select-options");
      await button(options, existingTarget.id).waitFor();
      check(await button(options, "draft-webhook").count() === 0, "立即保存的命名动作不能选择仅暂存的目标");
      await button(options, existingTarget.id).click();
      await button(action, "取消").click();
      await button(action, "放弃更改").click();
      await action.waitFor({ state: "hidden" });

      await finishSave();
      const values = await stored();
      checkTargetIds(values.targets, [existingTarget.id, "draft-webhook", "draft-mcp"]);
      check(values.targets.find(target => target.id === existingTarget.id).url === existingTarget.url,
        "保存目标时不得改写已有目标");
      check(values.targets.find(target => target.id === "draft-mcp").kind === "mcp",
        "MCP 服务须以正确种类落盘");
    });

    await run("目标表单取消、暂存后撤销重做与放弃草稿均保持正确的目标集合", async () => {
      await seed();
      const before = await storedText();
      await startTargetDraft();
      await addTarget("cancelled-target");
      await discardModal();
      check(await targetCard("cancelled-target").count() === 0 && await save.isDisabled(),
        "取消新目标表单不应留下草稿修改");
      await button(page, "通知与 MCP").click();
      await addTarget("history-target");
      await joinDraft();
      await targetCard("history-target").waitFor();

      await button(page, "通知与 MCP").click();
      check(await targetRows.count() === 1 && await textbox(targetRows.first(), "目标标识").inputValue() === "history-target",
        "再打开时只允许修正此前暂存的目标");
      await textbox(targetRows.first(), "服务地址（HTTP/HTTPS）").fill("https://example.invalid/edited");
      await discardModal();
      await button(page, "通知与 MCP").click();
      check(await textbox(targetRows.first(), "服务地址（HTTP/HTTPS）").inputValue() === "https://example.invalid/history-target",
        "放弃目标表单修改应保留此前暂存的目标");
      await button(targetsModal, "取消").click();
      await targetsModal.waitFor({ state: "hidden" });

      await undo.click();
      await targetCard("history-target").waitFor({ state: "hidden" });
      check(await save.isDisabled(), "撤销唯一目标添加后应恢复未修改状态");
      await redo.click();
      await targetCard("history-target").waitFor();
      await button(bar, "放弃").click();
      const discard = dialog("放弃未保存的更改");
      await button(discard, "放弃更改").click();
      await bar.waitFor({ state: "hidden" });
      check(await targetCard("history-target").count() === 0 && await storedText() === before,
        "放弃规则草稿后页面及存储均不应保留暂存目标");
    });

    await run("保存规则失败后保留暂存目标及撤销重做，重试后才写入", async () => {
      await seed();
      const before = await storedText();
      await startTargetDraft();
      await addTarget("retry-target");
      await joinDraft();
      await page.evaluate(key => {
        window.originalSetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
          if (name === key) throw new DOMException("fixture quota", "QuotaExceededError");
          return window.originalSetItem.call(this, name, value);
        };
      }, settingsKey);
      try {
        await save.click();
        await bar.getByRole("alert").filter({ hasText: /草稿已保留，请重试保存/ }).waitFor();
        check(await button(bar, "重试保存").isEnabled(), "写入失败后无障碍按钮应为重试保存");
        await targetCard("retry-target").waitFor();
        check(await storedText() === before, "保存失败不能写入新目标");
        await undo.click();
        await targetCard("retry-target").waitFor({ state: "hidden" });
        await redo.click();
        await targetCard("retry-target").waitFor();
      } finally {
        await page.evaluate(() => {
          Storage.prototype.setItem = window.originalSetItem;
          delete window.originalSetItem;
        });
      }
      await finishSave();
      checkTargetIds((await stored()).targets, [existingTarget.id, "retry-target"]);
    });

    await run("未绑定规则的共享动作链引用暂存目标时，禁止修改目标标识或删除目标", async () => {
      await seed([]);
      const before = await storedText();
      await startTargetDraft();
      await addTarget("chain-target");
      await joinDraft();
      await button(page, "共享动作链（0）").click();
      const manager = dialog("共享动作链");
      await button(manager, "新建动作链").click();
      await textbox(manager, "动作链标识").fill("draft-notify-chain");
      await textbox(manager, "动作链名称").fill("草稿通知链");
      await button(manager, /^执行动作:/).click();
      await button(manager.getByTestId("rule-select-options"), "自定义 · 发送 Webhook 通知").click();
      await textbox(manager, "通知正文").fill("Chain notification");
      await button(manager, /^通知目标:/).click();
      await button(manager.getByTestId("rule-select-options"), "chain-target").click();
      await button(manager, "应用动作链").click();
      await button(manager, "完成动作链管理").click();
      await manager.waitFor({ state: "hidden" });
      check(await storedText() === before, "暂存共享链与目标不应立即写入");

      await button(page, "通知与 MCP").click();
      await textbox(targetRows.first(), "目标标识").fill("changed-target");
      await button(targetsModal, "加入规则草稿").click();
      const error = targetsModal.getByTestId("rule-editor-error-details");
      await error.getByText(/动作链「草稿通知链」正在使用此目标/).waitFor();
      await discardModal();

      await button(page, "通知与 MCP").click();
      check(await textbox(targetRows.first(), "目标标识").inputValue() === "chain-target",
        "拒绝修改标识后应保留原来的暂存目标");
      await button(targetRows.first(), "移除目标").click();
      await button(targetsModal, "加入规则草稿").click();
      await error.getByText(/动作链「草稿通知链」正在使用此目标/).waitFor();
      await discardModal();
      await targetCard("chain-target").waitFor();

      await finishSave();
      const values = await stored();
      checkTargetIds(values.targets, ["chain-target"]);
      const chain = values.actionLists.find(list => list.id === "draft-notify-chain");
      check(chain?.actions.some(action => action.type === "notify" && action.target === "chain-target") &&
        values.rules.every(rule => rule.actionListId !== "draft-notify-chain") &&
        values.hookRules.every(rule => rule.actionListId !== "draft-notify-chain"),
        "未绑定规则的共享链和其目标均应在保存后保留");
    });

    await run("在尚无通知目标的新建规则内登记目标后返回原表单，目标和规则一并保存", async () => {
      await seed([]);
      const before = await storedText();
      await button(page, "新增规则").click();
      const newRule = dialog("新增规则");
      await button(newRule, "规则标识与备注").click();
      await textbox(newRule, "规则标识").fill("new-notify-rule");
      await textbox(newRule, "规则名称").fill("New notification rule");
      await textbox(newRule, "值").fill("network");
      await button(newRule, /^执行动作:/).first().click();
      await button(newRule.getByTestId("rule-select-options"), "自定义 · 发送 Webhook 通知").click();
      await textbox(newRule, "通知正文").fill("New notification text");
      await button(newRule, "登记目标").click();
      await targetsModal.waitFor();
      check(await targetRows.count() === 1 && await textbox(targetRows.first(), "目标标识").inputValue() === "",
        "从规则内登记应直接出现一行空通知目标表单");
      await page.keyboard.press("Escape");
      await targetsModal.waitFor({ state: "hidden" });
      check(await newRule.isVisible() && await newRule.getByTestId("modal-discard-confirm").count() === 0,
        "Escape 只应关闭最上层目标弹窗，不应触发规则退出确认");
      await button(newRule, "登记目标").click();
      await fillTarget(targetRows.first(), "cancel-inline", "https://example.invalid/cancel-inline");
      await discardModal();
      await newRule.waitFor();
      check(await textbox(newRule, "通知正文").inputValue() === "New notification text", "取消登记后应保留规则表单");

      await button(newRule, "登记目标").click();
      await fillTarget(targetRows.first(), "inline-notify", "https://example.invalid/inline");
      await joinDraft();
      await newRule.waitFor();
      const details = button(newRule, "规则标识与备注");
      if (await details.getAttribute("aria-expanded") === "false") await details.click();
      check(await textbox(newRule, "规则标识").inputValue() === "new-notify-rule" &&
        await textbox(newRule, "规则名称").inputValue() === "New notification rule" &&
        await textbox(newRule, "值").inputValue() === "network" &&
        await textbox(newRule, "通知正文").inputValue() === "New notification text",
        "从登记目标返回时规则标识、名称、条件、通知正文均应保留");
      await button(newRule, "通知目标: inline-notify").waitFor();
      check(await storedText() === before, "规则内登记不应立即落盘");
      await button(newRule, "添加到草稿").click();
      await newRule.waitFor({ state: "hidden" });
      check(await storedText() === before, "添加规则到草稿也不应提前落盘");
      await finishSave();
      const values = await stored();
      checkTargetIds(values.targets, ["inline-notify"]);
      check(values.rules.some(rule => rule.id === existingRule.id), "原有规则应被保留");
      const added = values.rules.find(rule => rule.id === "new-notify-rule");
      check(added?.actions.some(action => action.type === "notify" && action.target === "inline-notify"),
        "新增规则和它引用的通知目标须在同一次保存后写入");
    });

    return results;
  } finally {
    await page.evaluate(entries => {
      for (const { key, value } of entries) {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    }, original);
    await page.goto(baseUrl + "?lang=zh-CN");
  }
}
