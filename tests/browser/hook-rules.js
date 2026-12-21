// Run on the settings preview with playwright-cli run-code --filename=tests/browser/hook-rules.js
async page => {
  page.setDefaultTimeout(6500);
  const button = name => page.getByRole("button", { name, exact: true });
  const openTab = name => page.getByRole("radio", { name }).click();
  const actionsPanel = page.locator("section").filter({ has: page.getByRole("heading", { name: "动作管理", level: 2, exact: true }) });
  const storageKey = "paseo-recovery-h5-preview-v1";
  const saved = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey);
  const viewport = page.viewportSize();
  const checkLayout = async width => {
    await page.setViewportSize({ width, height: 850 });
    await page.waitForFunction(() => {
      const headings = [...document.querySelectorAll("h2")];
      const panel = title => headings.find(h => h.textContent === title)?.closest("section");
      const rules = panel("自动规则");
      if (!rules) return false;
      const r = rules.getBoundingClientRect();
      return document.documentElement.scrollWidth <= window.innerWidth && r.width > 0;
    });
  };
  await button("重置演示").click();
  try {
    await checkLayout(1280);
    await openTab(/^动作与目标 /);
    await actionsPanel.getByRole("button", { name: "新建动作" }).waitFor();
    await openTab(/^规则 /);

    // Two recovery rules and an event rule still depend on the same v3 list.
    await page.evaluate(key => {
      const values = JSON.parse(localStorage.getItem(key));
      const templates = [
        ["独立复盘", { type: "prompt", prompt: "修改后的独立参数" }],
        ["逐项复盘", { type: "prompt", prompt: "", params: { prompt: { kind: "template", parts: [{kind:"text",value:"复盘 "}, {kind:"field",fieldId:"provider"}] } } }],
        ["继续验证", { type: "continue", prompt: "继续验证" }],
        ["成功复盘", { type: "prompt", prompt: "成功后复盘" }],
        ["完成备注", { type: "note", text: "任务完成" }],
        ["工作区说明", { type: "instruction", text: "先阅读工作区说明" }],
        ["拒绝并人工复查", { type: "permission", decision: "deny", reason: "请人工复查" }],
      ].map(([name, action]) => ({ name, action }));
      localStorage.setItem("paseo-action-templates-h5-preview-v1", JSON.stringify({ templates }));
      const list = { id: "shared", name: "旧链", revision: 5, actions: [{ type: "prompt", prompt: "旧参数" }] };
      values.actionLists = [list];
      for (const rule of values.rules.slice(1)) Object.assign(rule, { actionListId: list.id, actions: [] });
      values.hookRules = [{ id: "old-success", event: "completed", enabled: false, providers: ["*"], workspaceIds: ["preview-workspace"], actionListId: list.id, actions: [] }];
      localStorage.setItem(key, JSON.stringify(values));
    }, storageKey);
    await page.reload();
    await button("编辑规则列表").click();
    await button("编辑规则 context-window-recovery").click();
    const conditionsOnly = page.getByRole("dialog", { name: "编辑规则" });
    await conditionsOnly.getByRole("textbox", { name: "值", exact: true }).last().fill("*review-context*");
    await button("更新草稿").click();
    await button("编辑规则 transient-error-prompt").click();
    const edit = page.getByRole("dialog", { name: "编辑规则" });
    const selectAction = async (where, index, name) => {
      await where.getByRole("button", { name: /^执行动作:/ }).nth(index).click();
      await where.getByTestId("rule-select-options").getByRole("button", { name, exact: true }).click();
    };
    const choose = async (label, value) => {
      await page.getByRole("button", { name: new RegExp("^" + label + ":") }).click();
      await page.getByTestId("rule-select-options").getByRole("button", { name: value, exact: true }).click();
    };
    await edit.getByText(/^提示内容 · 旧参数/).waitFor();
    if (await edit.getByRole("textbox", { name: "提示内容" }).count()) throw new Error("规则允许修改固定动作的参数");
    await selectAction(edit, 0, "逐项复盘");
    await edit.getByRole("button", { name: "取消", exact: true }).click();
    await edit.getByRole("button", { name: "放弃更改", exact: true }).click();
    await edit.waitFor({ state: "hidden" });
    await button("编辑规则 transient-error-prompt").click();
    await edit.getByText(/^提示内容 · 旧参数/).waitFor();
    await selectAction(edit, 0, "独立复盘");
    await button("更新草稿").click();

    await button("新增规则").click();
    const dialog = page.getByRole("dialog", { name: "新增规则" });
    if (await dialog.getByRole("button", { name: /模板/ }).count()) throw new Error("新增规则仍显示模板按钮");
    await dialog.getByRole("button", { name: "规则标识与备注", exact: true }).click();
    await dialog.getByRole("textbox", { name: "规则标识" }).fill("temporary-upstream");
    await dialog.getByRole("textbox", { name: "值" }).fill("upstream_busy");
    await dialog.getByRole("checkbox", { name: "启用规则", exact: true }).click();
    if (await dialog.getByRole("button", { name: /共享|引用|内联/ }).count()) throw new Error("新增规则仍暴露共享链入口");
    await selectAction(dialog, 0, "内置 · 压缩上下文");
    const appendAction = async name => {
      await button("＋ 添加动作").click();
      await dialog.getByTestId("rule-select-options").getByRole("button", { name, exact: true }).click();
    };
    await appendAction("逐项复盘");
    await checkLayout(375);
    if (!((await dialog.getByRole("button", { name: /^执行动作:/ }).nth(1).getAttribute("aria-label")) ?? "").includes("逐项复盘"))
      throw new Error("更改布局丢失选定动作");
    await appendAction("继续验证");
    await button("添加到草稿").click();
    await button("预览匹配").click();
    await page.getByRole("textbox", { name: "错误码", exact: true }).fill("upstream_busy");
    await page.getByText(/1\. \/compact[\s\S]*复盘 codex[\s\S]*3\. 继续验证/).waitFor();
    await button("关闭").click();

    await button("编辑规则 old-success").click();
    const eventDialog = page.getByRole("dialog", { name: "编辑事件规则" });
    const scope = eventDialog.getByRole("button", { name: "工作区范围", exact: true });
    if (await scope.getAttribute("aria-expanded") !== "false" || !((await scope.textContent()) ?? "").includes("预览工作区")) {
      throw new Error("已有作用域应在收起时显示已绑定工作区");
    }
    await choose("触发时机", "轮次开始时");
    await eventDialog.getByRole("button", { name: "取消", exact: true }).click();
    await eventDialog.getByRole("button", { name: "放弃更改", exact: true }).click();
    await eventDialog.waitFor({ state: "hidden" });
    await button("编辑规则 old-success").click();
    await eventDialog.getByText(/^提示内容 · 旧参数/).waitFor();
    await choose("触发时机", "轮次开始时");
    await choose("触发时机", "轮次成功后");
    await eventDialog.getByText(/^提示内容 · 旧参数/).waitFor();
    await button("更新草稿").click();
    await button("保存规则").click();
    await button("编辑规则列表").waitFor();
    if ((await saved()).hookRules[0].actionListId !== "shared") throw new Error("往返切换断开已有共享链");
    await button("编辑规则列表").click();
    await button("编辑规则 old-success").click();
    await selectAction(eventDialog, 0, "成功复盘");
    await button("更新草稿").click();

    await button("新增规则").click();
    await choose("触发时机", "轮次成功后");
    await selectAction(dialog, 0, "完成备注");
    await button("工作区范围").click();
    await page.getByRole("checkbox", { name: "预览工作区" }).click();
    await page.getByRole("checkbox", { name: "所有工作区" }).click();
    await button("添加到草稿").click();
    await button("新增规则").click();
    await choose("触发时机", "新会话启动前");
    await button("工作区范围").click();
    await page.getByRole("checkbox", { name: "预览工作区" }).click();
    await selectAction(dialog, 0, "工作区说明");
    await button("添加到草稿").click();
    await button("新增规则").click();
    await choose("触发时机", "请求待处理时");
    await button("添加匹配条件").click();
    await choose("字段", "请求种类");
    await choose("条件值", "工具权限");
    await selectAction(dialog, 0, "拒绝并人工复查");
    await dialog.getByRole("button", { name: "高级：规则表达式", exact: true }).click();
    await dialog.getByText(/agent\.permission\.before AND \$request\.kind equal "tool" AND/).waitFor();
    await choose("触发时机", "轮次失败后");
    await choose("触发时机", "轮次开始时");
    await choose("触发时机", "请求待处理时");
    await dialog.getByRole("button", { name: "执行动作: 拒绝并人工复查", exact: true }).waitFor();
    await button("条件值: 工具权限").waitFor();
    await button("添加到草稿").click();
    await button("保存规则").click();
    await button("编辑规则列表").waitFor();
    await page.reload();
    const values = await saved();
    const steps = values.rules.find(r => r.id === "temporary-upstream").actions;
    if (new Set(steps.map(s => s.stepId)).size !== 3 || steps.some(s => !s.stepId) || steps.slice(1).some(s => !s.shortcutId)) throw new Error("恢复步骤缺少独立标识");
    if (steps.length !== 3 || steps[0].type !== "command" || steps[0].command !== "compact" ||
      steps[1].type !== "prompt" || steps[1].params?.prompt?.kind !== "template" ||
      JSON.stringify(steps[1].params.prompt.parts) !== JSON.stringify([{kind:"text",value:"复盘 "},{kind:"field",fieldId:"provider"}]) ||
      steps[2].type !== "continue" || steps[2].prompt !== "继续验证") throw new Error("步骤顺序、类型或参数未正确保存");
    const unchangedList = values.rules.find(r => r.id === "context-window-recovery");
    if (unchangedList.actionListId !== "shared" || unchangedList.actions.length || unchangedList.conditions[0].at(-1).value !== "*review-context*")
      throw new Error("仅修改匹配条件时丢失了共享链引用或条件输入");
    const changed = values.rules.find(r => r.id === "transient-error-prompt");
    if (changed.actionListId || changed.actions[0].prompt !== "修改后的独立参数" ||
      values.rules.find(r => r.id === "context-window-recovery").actionListId !== "shared" ||
      values.actionLists[0].actions[0].prompt !== "旧参数" || values.actionLists[0].revision !== 5) throw new Error("修改规则影响了旧共享链");
    const [followUp, note, creation, permission] = values.hookRules;
    if (Object.hasOwn(note, "workspaceIds")) throw new Error("切回所有工作区后仍持久化了工作区限制");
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
    await button("预览匹配").click();
    const previewDialog = page.getByRole("dialog", { name: "预览规则匹配" });
    await choose("预览时机", "请求待处理时");
    await choose("请求种类", "提问");
    await previewDialog.getByText("other-note", { exact: true }).waitFor();
    await previewDialog.getByText("首条命中", { exact: true }).waitFor();
    await previewDialog.getByText(/仅回应工具请求/).waitFor();
    await choose("请求种类", "工具权限");
    await previewDialog.getByText("tool-reply", { exact: true }).waitFor();
    await previewDialog.getByText("首条命中", { exact: true }).waitFor();
    await button("关闭").click();
    return [{ name: "固定动作列表和只读参数", status: "passed" }, { name: "固定动作有序组合、试跑、保存与重载", status: "passed" }, { name: "切换与取消后保留草稿及共享链", status: "passed" }, { name: "工具请求与提问在试跑中命中不同规则", status: "passed" }];
  } finally {
    if (viewport) await page.setViewportSize(viewport);
    await page.reload();
    await button("重置演示").click();
  }
}
