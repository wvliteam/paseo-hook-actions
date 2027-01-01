async page => {
  page.setDefaultTimeout(6500);
  const url = page.url();
  const settingsKey = "paseo-recovery-h5-preview-v1";
  const libraryKey = "paseo-action-templates-h5-preview-v1";
  const original = await page.evaluate(keys => keys.map(key => ({ key, value: localStorage.getItem(key) })), [settingsKey, libraryKey]);
  const read = key => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
  const button = (scope, name) => scope.getByRole("button", { name, exact: typeof name === "string" });
  const textbox = (scope, name) => scope.getByRole("textbox", { name, exact: true });
  const checkbox = (scope, name) => scope.getByRole("checkbox", { name, exact: true });
  const dialog = name => page.getByRole("dialog", { name, exact: true });
  const options = scope => scope.getByTestId("rule-select-options");
  const choose = async (scope, label, value) => {
    await button(scope, new RegExp(`^${label}:`)).click();
    await button(options(scope), value).click();
  };
  const templateValue = async (scope, label, value) => {
    await scope.getByRole("radiogroup", { name: `${label}：值来源`, exact: true }).getByRole("radio", { name: "文本模板", exact: true }).click();
    await textbox(scope, label).fill(value);
  };
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const draft = dialog("新增规则");
  const startRule = async (timing, id) => {
    await button(page, "新增规则").first().click();
    await choose(draft, "触发时机", timing);
    await button(draft, "规则标识与备注").click();
    await textbox(draft, "规则标识").fill(id);
    await checkbox(draft, "启用规则").click();
  };
  const saveRules = async () => {
    await button(page, "保存规则").click();
    await button(page, "编辑规则列表").waitFor();
  };
  const saveNewRule = async id => {
    await button(draft, "添加到草稿").click();
    await draft.waitFor({ state: "hidden" });
    await saveRules();
    return (await read(settingsKey)).hookRules.find(rule => rule.id === id);
  };
  const addAction = async name => {
    await button(draft, "＋ 添加动作").click();
    await button(options(draft), name).click();
  };
  const preview = dialog("预览规则匹配");
  const openPreview = async timing => {
    await button(page, "预览匹配").click();
    await choose(preview, "预览时机", timing);
  };
  const results = [];
  try {
    await page.evaluate(({ settingsKey, libraryKey }) => {
      localStorage.setItem(settingsKey, JSON.stringify({ rules: [], hookRules: [], actionLists: [], targets: [] }));
      localStorage.setItem(libraryKey, JSON.stringify({ templates: [] }));
    }, { settingsKey, libraryKey });
    await page.reload();

    const worktreeRuleId = "worktree-placement";
    await startRule("Worktree 创建前", worktreeRuleId);
    check(!await button(draft, "工作区范围").count() && !await checkbox(draft, "全部引擎 (*)").count(), "Worktree creation exposed an unavailable scope");
    await button(draft, "添加匹配条件").click();
    await choose(draft, "字段", "Worktree 创建种类");
    await choose(draft, "条件值", "检出现有分支");
    await button(draft, "编辑参数").click();
    await choose(draft, "Worktree 配置项", "路径");
    await templateValue(draft, "Worktree 配置值", "/worktrees/{{request.slug}}");
    await button(draft, "追加字段").click();
    await button(options(draft), "请求 Worktree 名称").waitFor();
    check(!await button(options(draft), "会话标题").count() && !await button(options(draft), "工作区 ID").count(), "Placement template offered unavailable fields");
    await button(options(draft), "请求 Worktree 名称").click();
    await textbox(draft, "Worktree 配置值").fill("/worktrees/{{request.slug}}");
    const placement = await saveNewRule(worktreeRuleId);
    check(placement.event === "worktreeCreating" && placement.providers.join() === "*" && !Object.hasOwn(placement, "workspaceIds") &&
      placement.tests[0][0].value === "checkout-branch" && placement.actions[0].key === "path" &&
      placement.actions[0].params.value.parts.some(part => part.fieldId === "request.slug"), "Worktree placement did not round-trip");
    await openPreview("Worktree 创建前");
    check(!await textbox(preview, "会话引擎").count() && !await textbox(preview, "工作区 ID").count(), "Worktree preview exposed session fields");
    await textbox(preview, "请求 Worktree 名称").fill("release");
    await choose(preview, "Worktree 创建种类", "新建分支");
    await preview.getByText("无匹配动作", { exact: true }).waitFor();
    await choose(preview, "Worktree 创建种类", "检出现有分支");
    await preview.getByText(/→ 路径 · \/worktrees\/release/).waitFor();
    await button(preview, "关闭").click();
    results.push({ name: "Worktree 创建前正确匹配创建种类并预览模板生成的路径", status: "passed" });

    const pathRuleId = "worktree-check-path";
    await startRule("Worktree 创建后", pathRuleId);
    check(!await button(draft, "工作区范围").count() && !await checkbox(draft, "全部引擎 (*)").count(), "Post-create event exposed an unavailable scope");
    await button(draft, "添加匹配条件").click();
    await choose(draft, "字段", "Worktree 来源不受信任");
    await choose(draft, "条件值", "是");
    await button(draft, "编辑参数").click();
    await textbox(draft, "Worktree 内相对路径").fill("../paseo.json");
    await draft.getByText(/请输入 Worktree 内不含 \.\. 的相对路径/).waitFor();
    await textbox(draft, "Worktree 内相对路径").fill("paseo.json");
    const required = await saveNewRule(pathRuleId);
    check(required.event === "worktreeCreated" && required.tests[0][0].value === true &&
      required.actions[0].type === "requirePath" && required.actions[0].path === "paseo.json", "Required path did not round-trip");
    await openPreview("Worktree 创建后");
    await choose(preview, "Worktree 来源不受信任", "是");
    await preview.getByText(/1\. Worktree 内相对路径 · paseo\.json/).waitFor();
    await button(preview, "关闭").click();
    results.push({ name: "Worktree 创建后校验必需路径并预览布尔条件", status: "passed" });

    await page.getByRole("radio", { name: /^动作与目标 / }).click();
    await button(page, "新建动作").click();
    const namedAction = dialog("新建动作");
    await choose(namedAction, "动作类型", "指定启动包装程序");
    await textbox(namedAction, "动作名称").fill("Project launcher");
    await textbox(namedAction, "启动包装程序绝对路径").fill("./project-launcher");
    await button(namedAction, "保存动作").click();
    await namedAction.getByRole("alert").filter({ hasText: "请输入包装程序的绝对路径" }).waitFor();
    await textbox(namedAction, "启动包装程序绝对路径").fill("/usr/local/bin/project-launcher");
    await button(namedAction, "添加包装参数").click();
    await textbox(namedAction, "包装参数 1").fill("--profile=project terminal");
    await button(namedAction, "添加包装参数").click();
    await button(namedAction, "保存动作").click();
    await namedAction.waitFor({ state: "hidden" });
    const wrapper = (await read(libraryKey)).templates.find(action => action.name === "Project launcher");
    check(wrapper.action.type === "wrap" && wrapper.action.args.length === 2 && wrapper.action.args[1] === "", "Named wrapper lost the empty argument");
    await page.getByRole("radio", { name: /^规则 / }).click();

    const terminalRuleId = "terminal-project-launcher";
    await startRule("终端启动前", terminalRuleId);
    await button(draft, "工作区范围").click();
    await checkbox(draft, "预览工作区").click();
    check(!await checkbox(draft, "全部引擎 (*)").count(), "Terminal rule exposed a provider scope");
    await button(draft, "编辑参数").click();
    await textbox(draft, "变量名").fill("TERMINAL_ARGUMENTS");
    await templateValue(draft, "变量值", "{{request.args}}");
    await addAction("Project launcher");
    const terminal = await saveNewRule(terminalRuleId);
    check(terminal.event === "terminalCreating" && terminal.workspaceIds.join() === "preview-workspace" &&
      terminal.actions[0].params.value.parts[0].fieldId === "request.args" && terminal.actions[1].shortcutId === wrapper.id,
    "Terminal environment or named wrapper did not round-trip");
    await openPreview("终端启动前");
    await textbox(preview, "工作区 ID").fill("preview-workspace");
    await button(preview, /^展开更多事件字段/).click();
    await textbox(preview, "命令参数").fill("[");
    await preview.getByRole("alert").filter({ hasText: "JSON 格式有误" }).waitFor();
    await textbox(preview, "命令参数").fill('["-l","name with spaces"]');
    await preview.getByText(/变量值 · \["-l","name with spaces"\].*project-launcher.*--profile=project terminal/s).waitFor();
    await button(preview, "关闭").click();

    await button(page, "编辑规则列表").click();
    await button(page, `编辑规则 ${terminalRuleId}`).click();
    const edit = dialog("编辑事件规则");
    await choose(edit, "触发时机", "Worktree 创建后");
    check(!await button(edit, "工作区范围").count(), "Switching to a worktree rule retained the workspace picker");
    await choose(edit, "触发时机", "终端启动前");
    await button(edit, "工作区范围").click();
    check(await checkbox(edit, "预览工作区").isChecked(), "Returning to terminal startup lost the workspace scope");
    await button(edit, "执行动作: Project launcher").waitFor();
    await button(edit, "取消").click();
    await button(edit, "放弃更改").click();
    await button(page, "退出编辑").click();
    results.push({ name: "终端环境变量预览 JSON 参数，切回规则时保留工作区和命名包装动作", status: "passed" });

    const commandRuleId = "skip-port-script";
    await startRule("命令运行前", commandRuleId);
    await button(draft, "添加匹配条件").click();
    await choose(draft, "字段", "命令用途");
    await choose(draft, "条件值", "服务端口");
    await choose(draft, "执行动作", "自定义 · 拒绝操作");
    await textbox(draft, "拒绝理由").fill("Port lookup is disabled here.");
    check(!await button(draft, "＋ 添加动作").count(), "Deny allowed more actions in the same rule");
    const deny = await saveNewRule(commandRuleId);
    check(deny.event === "commandRunning" && deny.tests[0][0].value === "port" && deny.actions[0].type === "deny" &&
      deny.actions[0].text === "Port lookup is disabled here." && !Object.hasOwn(deny.actions[0], "params"), "Command refusal did not round-trip");

    const englishUrl = new URL(url);
    englishUrl.searchParams.set("lang", "en");
    await page.goto(englishUrl.href);
    await button(page, "Preview matches").click();
    const englishPreview = dialog("Preview rule matches");
    await choose(englishPreview, "Preview event", "Before command execution");
    await choose(englishPreview, "Command purpose", "Service port");
    await englishPreview.getByText(/1\. Denial reason · Port lookup is disabled here\./).waitFor();
    await page.reload();

    await button(page, "New rule").first().click();
    const englishDraft = dialog("New rule");
    for (const timing of ["Before a new session starts", "Before a resumed session starts", "Before a refreshed session starts"]) {
      await choose(englishDraft, "Trigger event", timing);
      await button(englishDraft, /^Action:/).click();
      await button(options(englishDraft), "Project launcher").waitFor();
      await button(options(englishDraft), "Custom · Set launch wrapper").waitFor();
      await button(englishDraft, /^Action:/).click();
    }
    results.push({ name: "英文预览命令拒绝，三种交互式会话启动均可使用包装动作", status: "passed" });
    return results;
  } finally {
    await page.evaluate(entries => {
      for (const { key, value } of entries) {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    }, original);
    await page.goto(url);
  }
}
