async page => {
  page.setDefaultTimeout(6500);
  const url = page.url();
  const storageKey = "paseo-recovery-h5-preview-v1";
  const original = await page.evaluate(key => localStorage.getItem(key), storageKey);
  const saved = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey);
  const button = (scope, name) => scope.getByRole("button", { name, exact: typeof name === "string" });
  const textbox = (scope, name) => scope.getByRole("textbox", { name, exact: true });
  const radio = (scope, group, name) => scope.getByRole("radiogroup", { name: group, exact: true })
    .getByRole("radio", { name, exact: true });
  const options = scope => scope.getByTestId("rule-select-options");
  const choose = async (scope, label, value) => {
    await button(scope, new RegExp(`^${label}:`)).click();
    await button(options(scope), value).click();
  };
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const draft = page.getByRole("dialog", { name: "新增规则" });
  const startRule = async (timing, id) => {
    await button(page, /^新增规则/).first().click();
    await choose(draft, "触发时机", timing);
    await button(draft, "规则标识与备注").click();
    await textbox(draft, "规则标识").fill(id);
    await draft.getByRole("checkbox", { name: "启用规则", exact: true }).click();
  };
  const saveRule = async () => {
    await button(draft, "添加到草稿").click();
    await draft.waitFor({ state: "hidden" });
    await button(page, "保存规则").click();
    await button(page, "编辑规则列表").waitFor();
  };
  const target = { id: "workspace-notice", kind: "webhook", url: "https://example.com/workspaces", body: { workspace: "{{workspaceId}}" } };
  const preview = page.getByRole("dialog", { name: "预览规则匹配" });
  const results = [];
  try {
    await page.evaluate(({ key, target }) => {
      localStorage.setItem(key, JSON.stringify({ rules: [], hookRules: [], actionLists: [], targets: [target] }));
    }, { key: storageKey, target });
    await page.reload();

    await startRule("工作区创建前", "title-before-creation");
    check(!await button(draft, "工作区范围").count() &&
      !await draft.getByRole("checkbox", { name: "全部引擎 (*)", exact: true }).count(), "Creation offered a scope it cannot apply");
    await button(draft, "添加匹配条件").click();
    await choose(draft, "字段", "工作区创建来源");
    await choose(draft, "条件值", "托管目录");
    await button(draft, "编辑参数").click();
    await radio(draft, "标题文本：值来源", "文本模板").click();
    await textbox(draft, "标题文本").fill("Review {{workspace.name}}");
    await button(draft, "追加字段").click();
    await button(options(draft), "工作区目录").waitFor();
    check(!await button(options(draft), "工作区 ID").count() &&
      !await button(options(draft), "会话标题").count(), "Title binding offered fields absent before workspace creation");
    await button(options(draft), "工作区目录").click();
    await textbox(draft, "标题文本").fill("Review {{workspace.name}}");
    await button(draft, "＋ 添加动作").click();
    await button(options(draft), "自定义 · 更新元数据").click();
    await button(draft, "添加元数据键").click();
    await textbox(draft, "文本值").fill("ready");
    await saveRule();
    const title = (await saved()).hookRules.find(rule => rule.id === "title-before-creation");
    check(title.event === "workspaceCreating" && title.providers.join() === "*" && !Object.hasOwn(title, "workspaceIds") &&
      title.tests[0][0].value === "managed_directory" &&
      title.actions[0].params.text.parts.some(part => part.fieldId === "workspace.name") &&
      title.actions[1].type === "metadata.set", "Workspace creation rule did not round-trip");
    await button(page, "预览匹配").click();
    await choose(preview, "预览时机", "工作区创建前");
    check(!await textbox(preview, "工作区 ID").count() && !await textbox(preview, "会话引擎").count(),
      "Creation preview showed fields absent from the event");
    await textbox(preview, "工作区名称").fill("Release");
    await preview.getByText("无匹配动作", { exact: true }).waitFor();
    await choose(preview, "工作区创建来源", "托管目录");
    await preview.getByText(/Review Release/).waitFor();
    await button(preview, "关闭").click();
    results.push({ name: "工作区创建前可设置绑定标题和元数据并预览，按创建来源条件匹配", status: "passed" });

    await startRule("工作区归档前", "warnings-before-archive");
    await button(draft, "添加匹配条件").click();
    await choose(draft, "字段", "有进行中的自动恢复");
    await choose(draft, "条件值", "是");
    await button(draft, "编辑参数").click();
    await textbox(draft, "警告文本").fill("An automatic recovery is running");
    await button(draft, "＋ 添加动作").click();
    await button(options(draft), "自定义 · 显示归档警告").click();
    await radio(draft, "警告文本：值来源", "文本模板").click();
    await textbox(draft, "警告文本").fill("Check {{workspace.name}} before archiving");
    await saveRule();
    const warning = (await saved()).hookRules.find(rule => rule.id === "warnings-before-archive");
    check(warning.event === "workspaceArchiving" && warning.tests[0][0].value === true &&
      warning.actions.length === 2 && warning.actions.every(action => action.type === "workspaceWarning"),
    "Archive conditions or warning steps did not round-trip");
    await button(page, "预览匹配").click();
    await choose(preview, "预览时机", "工作区归档前");
    await textbox(preview, "工作区名称").fill("Release");
    await choose(preview, "有进行中的自动恢复", "否");
    await preview.getByText("无匹配动作", { exact: true }).waitFor();
    await choose(preview, "有进行中的自动恢复", "是");
    await preview.getByText(/An automatic recovery is running.*Check Release before archiving/s).waitFor();
    await button(preview, "关闭").click();
    results.push({ name: "归档前布尔条件匹配时按顺序预览多条警告", status: "passed" });

    await startRule("工作区创建后", "notify-after-creation");
    await button(draft, "工作区范围").click();
    await draft.getByRole("checkbox", { name: "预览工作区", exact: true }).click();
    await button(draft, "编辑参数").click();
    await textbox(draft, "通知正文").fill("Workspace created");
    await textbox(draft, "每小时通知上限（可选）").fill("4");
    await draft.getByText(/每条规则、每个工作区独立计数/).waitFor();
    await saveRule();
    const created = (await saved()).hookRules.find(rule => rule.id === "notify-after-creation");
    check(created.event === "workspaceCreated" && created.workspaceIds.join() === "preview-workspace" &&
      created.actions[0].target === target.id && created.actions[0].maxPerHour === 4,
    "Workspace notification scope, target, or limit did not round-trip");
    await button(page, "编辑规则列表").click();
    await button(page, "编辑规则 notify-after-creation").click();
    const edit = page.getByRole("dialog", { name: "编辑事件规则" });
    await choose(edit, "触发时机", "工作区创建前");
    check(!await button(edit, "工作区范围").count(), "Creating showed a previously selected workspace scope");
    await choose(edit, "触发时机", "工作区归档后");
    await choose(edit, "触发时机", "工作区创建后");
    await button(edit, "工作区范围").click();
    check(await edit.getByRole("checkbox", { name: "预览工作区", exact: true }).isChecked(),
      "Returning to the original timing lost its workspace scope");
    await choose(edit, "触发时机", "工作区归档后");
    await button(edit, "更新草稿").click();
    await button(page, "保存规则").click();
    await button(page, "编辑规则列表").waitFor();
    const archived = (await saved()).hookRules.find(rule => rule.id === "notify-after-creation");
    check(archived.event === "workspaceArchived" && archived.providers.join() === "*" &&
      archived.actions[0].type === "notify", "After-archive notification did not survive the timing switch");
    results.push({ name: "创建后和归档后保存 Webhook 通知与工作区额度，切回原时机恢复范围", status: "passed" });

    const englishUrl = new URL(url);
    englishUrl.searchParams.set("lang", "en");
    await page.goto(englishUrl.href);
    await button(page, "Preview matches").click();
    const englishPreview = page.getByRole("dialog", { name: "Preview rule matches" });
    await choose(englishPreview, "Preview event", "After workspace archiving");
    await textbox(englishPreview, "Workspace archive time").waitFor();
    await button(englishPreview, /^Untrusted workspace source:/).waitFor();
    await choose(englishPreview, "Preview event", "Before workspace archiving");
    await button(englishPreview, /^Has uncertain recovery:/).waitFor();
    await page.reload();
    const moreActions = button(page, "More rule actions");
    if (await moreActions.isVisible()) await moreActions.click();
    await button(page, "Import / Export").click();
    const importDialog = page.getByRole("dialog");
    const importInput = textbox(importDialog, "Import JSON content");
    await importInput.fill(JSON.stringify({ hookRules: [{ ...title, id: "imported-title", workspaceIds: ["preview-workspace"] }] }));
    await button(importDialog, "Import to draft").click();
    await importDialog.getByText(/Workspace scope is unavailable before workspace creation/).first().waitFor();
    await importInput.fill(JSON.stringify({ hookRules: [{ ...title, id: "imported-title" }] }));
    await button(importDialog, "Import to draft").click();
    await page.getByTestId("rule-row-imported-title").waitFor();
    await page.reload();
    await page.getByRole("radio", { name: /^Actions & targets / }).click();
    await button(page, "Notifications & MCP").click();
    const targetDialog = page.getByRole("dialog");
    await targetDialog.getByText(/either agentId for session events or workspaceId for workspace events/).waitFor();
    check((await textbox(targetDialog, "Body (JSON, optional)").inputValue()).includes("{{workspaceId}}"),
      "Workspace ID placeholder was not loaded in the Webhook editor");
    results.push({ name: "英文工作区预览、导入校验和 Webhook 工作区占位符", status: "passed" });
    return results;
  } finally {
    await page.evaluate(({ key, value }) => value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value), { key: storageKey, value: original });
    await page.goto(url);
  }
}
