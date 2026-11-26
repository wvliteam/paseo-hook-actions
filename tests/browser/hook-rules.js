// Run on the settings preview with playwright-cli run-code --filename=tests/browser/hook-rules.js
async page => {
  const button = name => page.getByRole("button", { name, exact: true });
  const actionsPanel = page.locator("section").filter({ has: page.getByRole("heading", { name: "动作管理", level: 2, exact: true }) });
  const storageKey = "paseo-recovery-h5-preview-v1";
  const saved = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey);
  const viewport = page.viewportSize();
  const checkLayout = async width => {
    await page.setViewportSize({ width, height: 850 });
    await page.waitForFunction(() => {
      const headings = [...document.querySelectorAll("h2")];
      const panel = title => headings.find(h => h.textContent === title)?.closest("section");
      const rules = panel("自定义规则管理");
      const actions = panel("动作管理");
      if (!rules || !actions || rules.contains(actions) || actions.contains(rules)) return false;
      const r = rules.getBoundingClientRect(), a = actions.getBoundingClientRect();
      if (document.documentElement.scrollWidth > window.innerWidth || !r.width || !a.width) return false;
      return a.bottom <= r.top && Math.abs(a.left - r.left) < 2 && Math.abs(a.right - r.right) < 2;
    });
  };
  await button("重置演示").click();
  try {
    await checkLayout(1280);
    await actionsPanel.getByRole("button", { name: "新建动作模板" }).waitFor();

    // Two recovery rules and an event rule still depend on the same v3 list.
    await page.evaluate(key => {
      const values = JSON.parse(localStorage.getItem(key));
      const list = { id: "shared", name: "旧链", revision: 5, actions: [{ type: "prompt", prompt: "旧参数" }] };
      values.actionLists = [list];
      for (const rule of values.rules.slice(1)) Object.assign(rule, { actionListId: list.id, actions: [] });
      values.hookRules = [{ id: "old-success", event: "completed", enabled: false, providers: ["*"], workspaceIds: ["preview-workspace"], actionListId: list.id, actions: [] }];
      localStorage.setItem(key, JSON.stringify(values));
    }, storageKey);
    await page.reload();
    await button("编辑规则列表").click();
    await button("编辑规则 transient-error-prompt").click();
    const prompt = page.getByRole("textbox", { name: "Prompt 文本", exact: true });
    if (await prompt.inputValue() !== "旧参数") throw new Error("旧链参数未展开");
    await prompt.fill("取消的更改");
    await page.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
    await button("编辑规则 transient-error-prompt").click();
    if (await prompt.inputValue() !== "旧参数") throw new Error("取消规则编辑丢失旧参数");
    await prompt.fill("修改后的独立参数");
    await button("确认修改").click();

    await button("新增规则").click();
    const dialog = page.getByRole("dialog", { name: "新增规则" });
    if (await dialog.getByRole("button", { name: /模板/ }).count()) throw new Error("新增规则仍显示模板按钮");
    await dialog.getByRole("textbox", { name: "规则 ID" }).fill("temporary-upstream");
    await dialog.getByRole("textbox", { name: "目标值" }).fill("upstream_busy");
    if (await dialog.getByRole("button", { name: /共享|引用|内联/ }).count()) throw new Error("新增规则仍暴露共享链入口");
    const selectType = async (index, label) => {
      await dialog.getByRole("button", { name: /^操作类型:/ }).nth(index).click();
      await dialog.getByTestId("rule-select-options").getByRole("button", { name: label, exact: true }).click();
    };
    await selectType(0, "command · 执行命令");
    await dialog.getByRole("button", { name: "命令参数: /compact · 压缩上下文" }).click();
    await dialog.getByTestId("rule-select-options").getByRole("button", { name: "/compact · 压缩上下文" }).click();
    await button("＋ 添加动作").click();
    await selectType(1, "prompt · 发送提示");
    await prompt.fill("/compact");
    await button("添加规则").click();
    await dialog.getByRole("alert").filter({ hasText: "斜杠命令" }).waitFor();
    await prompt.fill("复盘 ");
    await button("替换事件字段").click();
    await dialog.getByRole("button", { name: /^插入事件字段:/ }).click();
    await dialog.getByTestId("rule-select-options").getByRole("button", { name: "Provider", exact: true }).click();
    await checkLayout(375);
    if (await prompt.inputValue() !== "复盘 {{provider}}") throw new Error("更改布局丢失参数");
    await button("＋ 添加动作").click();
    await dialog.getByRole("textbox", { name: "Continue 提示" }).fill("继续验证");
    await button("添加规则").click();
    await button("规则试跑").click();
    await page.getByRole("textbox", { name: "错误码", exact: true }).fill("upstream_busy");
    await page.getByText(/1\. \/compact[\s\S]*复盘 codex[\s\S]*3\. 继续验证/).waitFor();
    await button("关闭").click();

    await button("事件规则（1）").click();
    await button("old-success · 用户轮次成功").click();
    const choose = async (label, value) => {
      await page.getByRole("button", { name: new RegExp("^" + label + ":") }).click();
      await page.getByTestId("rule-select-options").getByRole("button", { name: value, exact: true }).click();
    };
    const scope = button("工作区范围");
    if (await scope.getAttribute("aria-expanded") !== "false" || !((await scope.textContent()) ?? "").includes("预览工作区")) {
      throw new Error("已有作用域应在收起时显示已绑定工作区");
    }
    await choose("Hook 时机", "agent.turn.before");
    await page.getByRole("dialog", { name: "事件规则" }).getByRole("button", { name: "取消", exact: true }).click();
    await button("事件规则（1）").click();
    await button("old-success · 用户轮次成功").click();
    if (await prompt.inputValue() !== "旧参数") throw new Error("取消事件编辑改变了外层草稿");
    await choose("Hook 时机", "agent.turn.before");
    await choose("Hook 时机", "agent.turn.after · completed");
    if (await prompt.inputValue() !== "旧参数") throw new Error("切回原时机未恢复共享动作参数");
    await button("返回规则草稿").click();
    await button("保存更改").click();
    await button("编辑规则列表").waitFor();
    if ((await saved()).hookRules[0].actionListId !== "shared") throw new Error("往返切换断开已有共享链");
    await button("编辑规则列表").click();
    await button("事件规则（1）").click();
    await button("old-success · 用户轮次成功").click();
    await choose("操作类型", "continue · 继续任务");
    if (await page.getByRole("textbox", { name: "Continue 提示" }).inputValue() !== "旧参数") throw new Error("切换文本动作类型丢失参数");
    await choose("操作类型", "写入时间线备注");
    await choose("操作类型", "prompt · 发送提示");
    await prompt.fill("成功后复盘");
    await button("返回规则草稿").click();

    await button("新增规则").click();
    await choose("Hook 时机", "agent.turn.after · completed");
    await page.getByRole("textbox", { name: "备注文本" }).fill("任务完成");
    await button("添加规则").click();
    await button("新增规则").click();
    await choose("Hook 时机", "agent.open.before · create");
    await button("工作区范围").click();
    await page.getByRole("checkbox", { name: "预览工作区" }).click();
    await page.getByRole("textbox", { name: "启动说明" }).fill("先阅读工作区说明");
    await button("添加规则").click();
    await button("新增规则").click();
    await choose("Hook 时机", "agent.permission.before");
    await button("添加匹配条件").click();
    await choose("字段", "请求种类");
    await choose("条件值", "tool");
    await choose("操作类型", "回应权限");
    await choose("回应方式", "拒绝");
    await page.getByRole("textbox", { name: "拒绝理由（可选）" }).fill("请人工复查");
    await page.getByText(/仅回应工具请求（request.kind = tool）/).waitFor();
    await choose("Hook 时机", "agent.turn.after · failed");
    await choose("Hook 时机", "agent.turn.before");
    await choose("Hook 时机", "agent.permission.before");
    if (await page.getByRole("textbox", { name: "拒绝理由（可选）" }).inputValue() !== "请人工复查") throw new Error("切换时机丢失应答参数");
    await button("条件值: tool").waitFor();
    await button("添加规则").click();
    await button("保存更改").click();
    await button("编辑规则列表").waitFor();
    await page.reload();
    const values = await saved();
    const steps = values.rules.find(r => r.id === "temporary-upstream").actions;
    if (new Set(steps.map(s => s.stepId)).size !== 3 || steps.some(s => !s.stepId)) throw new Error("恢复步骤缺少独立标识");
    if (steps.length !== 3 || steps[0].type !== "command" || steps[0].command !== "compact" ||
      steps[1].type !== "prompt" || steps[1].prompt !== "复盘 {{provider}}" || !steps[1].substitute ||
      steps[2].type !== "continue" || steps[2].prompt !== "继续验证") throw new Error("步骤顺序、类型或参数未正确保存");
    const changed = values.rules.find(r => r.id === "transient-error-prompt");
    if (changed.actionListId || changed.actions[0].prompt !== "修改后的独立参数" ||
      values.rules.find(r => r.id === "context-window-recovery").actionListId !== "shared" ||
      values.actionLists[0].actions[0].prompt !== "旧参数" || values.actionLists[0].revision !== 5) throw new Error("修改规则影响了旧共享链");
    const [followUp, note, creation, permission] = values.hookRules;
    if (permission.event !== "permission" || permission.tests[0][0].value !== "tool" || permission.actions[0].reason !== "请人工复查") throw new Error("事件条件或回应参数未保存");
    if (JSON.stringify(creation.workspaceIds) !== '["preview-workspace"]' || JSON.stringify(followUp.workspaceIds) !== '["preview-workspace"]') throw new Error("工作区绑定保存后丢失");
    if (followUp.actionListId || followUp.actions[0].prompt !== "成功后复盘" || note.actions[0].type !== "note" ||
      creation.actions[0].type !== "instruction") throw new Error("事件参数编辑改变了投递方式");
    await page.evaluate(key => {
      const config = JSON.parse(localStorage.getItem(key));
      config.actionLists = [{ id: "reply", name: "reply", revision: 1, actions: [{ type: "permission", decision: "deny" }] }, ...config.actionLists];
      config.hookRules = [
        { id: "tool-reply", event: "permission", enabled: true, providers: ["*"], actions: [], actionListId: "reply" },
        { id: "other-note", event: "permission", enabled: true, providers: ["*"], actions: [{ type: "note", text: "其余请求提醒" }] },
      ];
      localStorage.setItem(key, JSON.stringify(config));
    }, storageKey);
    await page.reload();
    await button("规则试跑").click();
    await choose("试跑时机", "agent.permission.before");
    await choose("请求种类", "question");
    await page.getByText("other-note · 首条命中", { exact: true }).waitFor();
    await page.getByText(/tool-reply · 仅回应工具请求/).waitFor();
    await choose("请求种类", "tool");
    await page.getByText("tool-reply · 首条命中", { exact: true }).waitFor();
    await button("关闭").click();
    return [{ name: "纵向动作目录与参数编辑", status: "passed" }, { name: "三种动作的校验、试跑、保存与重载", status: "passed" }, { name: "切换与取消后保留草稿及共享链", status: "passed" }, { name: "工具请求与提问在试跑中命中不同规则", status: "passed" }];
  } finally {
    if (viewport) await page.setViewportSize(viewport);
    await page.reload();
    await button("重置演示").click();
  }
}
