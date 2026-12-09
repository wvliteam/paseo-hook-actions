async page => {
  const preview = new URL("/?lang=en", page.url()).href;
  const keys = ["paseo-recovery-h5-preview-v1", "paseo-action-templates-h5-preview-v1"];
  const original = await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), keys);
  const results = [];
  const button = (root, name) => root.getByRole("button", { name, exact: typeof name === "string" });
  const input = (root, name) => root.getByRole("textbox", { name, exact: true });
  const check = (value, message) => { if (!value) throw new Error(message); };
  const switchHostLanguage = async () => {
    await page.getByRole("button", { name: /^(Switch language|切换语言)$/ }).evaluate(element => element.click());
  };
  try {
    await page.goto(preview);
    await page.evaluate(keys => {
      localStorage.setItem(keys[0], JSON.stringify({ rules: [], hookRules: [], actionLists: [], targets: [] }));
      localStorage.setItem(keys[1], JSON.stringify({ templates: [] }));
    }, keys);
    await page.reload();
    await page.getByRole("heading", { name: "Plugin settings", exact: true }).waitFor();
    await page.getByRole("radio", { name: "All 0", exact: true }).first().waitFor();
    check((await page.locator("main").innerText()).match(/[㐀-鿿]/gu) === null, "English empty settings still contain untranslated built-in copy");
    await page.getByRole("radio", { name: "Execution guards", exact: true }).click();
    await button(page, "Compaction timeout").click();
    await input(page, "Compaction timeout (seconds)").fill("345");
    await switchHostLanguage();
    check(await input(page, "压缩等待时长（秒）").inputValue() === "345", "language change discarded independent form draft");
    await switchHostLanguage();
    check(await input(page, "Compaction timeout (seconds)").inputValue() === "345", "switch back discarded independent form draft");
    results.push({ name: "英文设置与筛选完整显示；切换语言保留独立表单草稿", status: "passed" });
    await button(page, "Advanced execution guards").click();
    check(await input(page, "Follow-up prompt limit (per hour)").count() === 1, "advanced guard budget must have one input");
    await page.evaluate(key => {
      const current = JSON.parse(localStorage.getItem(key) || "{}");
      current.hookRules = [{ id: "probe-hook", enabled: true, event: "completed", providers: ["*"], actions: [{ type: "note", text: "ok", stepId: "s1" }] }];
      localStorage.setItem(key, JSON.stringify(current));
    }, keys[0]);
    await page.reload();
    await button(page, "Inspect rule probe-hook").click();
    const events = page.getByRole("dialog", { name: "Edit event rule", exact: true });
    check(await input(events, "Follow-up prompt limit (per hour)").count() === 0, "event modal duplicated guard budget input");
    await events.getByText(/Advanced execution guards/).waitFor();
    await button(events, "Cancel").click();
    check(await page.getByTestId("draft-savebar").count() === 0, "canceling inspected event rule must not enter edit mode");
    results.push({name:"执行保护仅一个可编辑入口；事件规则弹窗只读引导",status:"passed"});

    await page.getByRole("radio", { name: /^Actions & targets / }).click();
    await button(page, /^Shared action chains/).click();
    let manager = page.getByRole("dialog", { name: "Shared action chains", exact: true });
    await button(manager, "New action chain").click();
    await input(manager, "Chain ID").fill("language-chain");
    await input(manager, "Chain name").fill("取消");
    await button(manager, "Edit parameters").click();
    await input(manager, "Note text").fill("保存规则 {{text}} 中文正文");
    await switchHostLanguage();
    manager = page.getByRole("dialog", { name: "共享动作链", exact: true });
    check(await input(manager, "动作链名称").inputValue() === "取消", "user chain name was translated");
    check(await input(manager, "备注文本").inputValue() === "保存规则 {{text}} 中文正文", "user body changed with locale");
    await switchHostLanguage();
    manager = page.getByRole("dialog", { name: "Shared action chains", exact: true });
    check(await input(manager, "Chain ID").inputValue() === "language-chain", "chain ID draft lost");
    await button(manager, "Apply action chain").click();
    await button(manager, "Finish managing chains").click();
    await button(page, "Save rules").click();
    await page.getByTestId("draft-savebar").waitFor({ state: "hidden" });
    const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), keys[0]);
    check(saved.actionLists[0].name === "取消" && saved.actionLists[0].actions[0].text === "保存规则 {{text}} 中文正文", "saving localized UI rewrote user data");
    results.push({ name: "英文创建共享链；双向语言切换与保存均保留中文名称、正文和占位符", status: "passed" });

    await button(page, "Notifications & MCP").click();
    await page.getByRole("dialog").waitFor();

    return results;
  } finally {
    await page.evaluate(({keys, original}) => keys.forEach((key, index) => original[index] === null ? localStorage.removeItem(key) : localStorage.setItem(key, original[index])), {keys, original});
    await page.goto(preview);
  }
}
