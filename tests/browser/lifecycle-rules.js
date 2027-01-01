async page => {
  page.setDefaultTimeout(6500);
  const url = page.url();
  const storageKey = "paseo-recovery-h5-preview-v1";
  const original = await page.evaluate(key => localStorage.getItem(key), storageKey);
  const saved = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey);
  const results = [];
  const button = (scope, name) => scope.getByRole("button", { name, exact: typeof name === "string" });
  const textbox = (scope, name) => scope.getByRole("textbox", { name, exact: true });
  const choose = async (scope, label, value) => {
    await button(scope, new RegExp(`^${label}:`)).click();
    await button(scope.getByTestId("rule-select-options"), value).click();
  };
  const newRule = page.getByRole("dialog", { name: "新增规则" });
  const beginRule = async (timing, id) => {
    await button(page, "新增规则").first().click();
    await choose(newRule, "触发时机", timing);
    await button(newRule, "规则标识与备注").click();
    await textbox(newRule, "规则标识").fill(id);
    await newRule.getByRole("checkbox", { name: "启用规则", exact: true }).click();
  };
  const saveRule = async () => {
    await button(newRule, "添加到草稿").click();
    await newRule.waitFor({ state: "hidden" });
    await button(page, "保存规则").click();
    await button(page, "编辑规则列表").waitFor();
  };
  const openPreview = async timing => {
    await button(page, "预览匹配").click();
    const preview = page.getByRole("dialog");
    await choose(preview, "预览时机", timing);
    return preview;
  };
  try {
    await page.evaluate(key => localStorage.setItem(key, JSON.stringify({ rules: [], hookRules: [], actionLists: [], targets: [] })), storageKey);
    await page.reload();

    await beginRule("会话创建前", "configure-existing-workspace");
    await button(newRule, "编辑参数").click();
    await choose(newRule, "会话配置项", "会话模式");
    await textbox(newRule, "配置值 ID").fill("review");
    if (await button(newRule, "添加到草稿").isEnabled()) throw new Error("Creating accepted a rule without a workspace");
    await button(newRule, "工作区范围").click();
    await newRule.getByRole("checkbox", { name: "预览工作区", exact: true }).click();
    await textbox(newRule, "配置值 ID").fill("");
    if (await button(newRule, "添加到草稿").isEnabled()) throw new Error("Creating accepted an empty config value");
    await textbox(newRule, "配置值 ID").fill("review");
    await saveRule();
    const creationRule = (await saved()).hookRules.find(rule => rule.event === "creating");
    const [config] = creationRule.actions;
    if (creationRule.workspaceIds.join() !== "preview-workspace" || config.type !== "config" || config.key !== "modeId" || config.value !== "review") {
      throw new Error("Creating action or workspace did not round-trip");
    }
    const creationPreview = await openPreview("会话创建前");
    await textbox(creationPreview, "工作区 ID").fill("another-workspace");
    await creationPreview.getByText("无匹配动作", { exact: true }).waitFor();
    await choose(creationPreview, "快速选择工作区", "preview-workspace");
    await creationPreview.getByText(/"key":"modeId","value":"review"/).waitFor();
    await button(creationPreview, "关闭").click();
    results.push({ name: "会话创建前校验工作区和配置值，保存后按样例工作区预览配置动作", status: "passed" });

    await beginRule("会话创建后", "note-after-create");
    await button(newRule, "编辑参数").click();
    await textbox(newRule, "备注文本").fill("Ready for review");
    await saveRule();
    const created = (await saved()).hookRules.find(rule => rule.id === "note-after-create");
    if (created.event !== "created") throw new Error("Post-create rule did not round-trip");
    const createdPreview = await openPreview("会话创建后");
    await createdPreview.getByText("1. Ready for review", { exact: true }).waitFor();
    await button(createdPreview, "关闭").click();
    results.push({ name: "会话创建后规则可保存并预览时间线备注", status: "passed" });

    await beginRule("发送消息前", "block-user-message");
    await button(newRule, "添加匹配条件").click();
    await choose(newRule, "字段", "消息来源");
    await choose(newRule, "条件值", "用户");
    if (await button(newRule, "＋ 添加动作").count()) throw new Error("Message rule allowed additional actions");
    await button(newRule, "编辑参数").click();
    await choose(newRule, "处理方式", "拒绝");
    const reason = textbox(newRule, "拒绝理由（可选）");
    if (await reason.getAttribute("maxlength") !== "400") throw new Error("Denial reason length limit missing");
    await reason.fill("Request needs review");
    await saveRule();
    const messageRule = (await saved()).hookRules.find(rule => rule.event === "message");
    const [decision] = messageRule.actions;
    if (messageRule.actions.length !== 1 || decision.type !== "message" || decision.decision !== "deny" || decision.reason !== "Request needs review") {
      throw new Error("Message action did not round-trip");
    }
    const englishUrl = new URL(url);
    englishUrl.searchParams.set("lang", "en");
    await page.goto(englishUrl.href);
    await button(page, "Preview matches").click();
    const englishPreview = page.getByRole("dialog");
    await choose(englishPreview, "Preview event", "Before sending a message");
    await textbox(englishPreview, "Message text").waitFor();
    await textbox(englishPreview, "Active turn behavior").waitFor();
    await textbox(englishPreview, "Message ID").waitFor();
    await englishPreview.getByText("No matching actions", { exact: true }).waitFor();
    await choose(englishPreview, "Message source", "User");
    await englishPreview.getByText(/"decision":"deny","reason":"Request needs review"/).waitFor();
    results.push({ name: "消息规则保存单个拒绝动作并按英文预览样例的来源匹配", status: "passed" });
    return results;
  } finally {
    await page.evaluate(({ key, value }) => value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value), { key: storageKey, value: original });
    await page.goto(url);
  }
}
