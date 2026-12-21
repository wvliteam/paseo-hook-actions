// Run on the H5 settings preview with playwright-cli run-code --filename=tests/browser/hook-switch.js
async page => {
  page.setDefaultTimeout(6000);
  const storage = "paseo-recovery-h5-preview-v1";
  const button = (name, where = page) => where.getByRole("button", { name, exact: true });
  const choose = async (where, label, option) => {
    await where.getByRole("button", { name: new RegExp("^" + label + ":") }).click();
    await button(option, where.getByTestId("rule-select-options")).click();
  };
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const valueOf = (where, name) => where.getByRole("textbox", { name, exact: true }).inputValue();
  const seed = async () => {
    await button("重置演示").click();
    await page.evaluate(key => {
      localStorage.setItem("paseo-action-templates-h5-preview-v1", JSON.stringify({ templates: [
        { name: "改为备注", action: { type: "note", text: "修正后的参数" } },
        { name: "接收即结束", action: { type: "prompt", prompt: "接收时结束", completion: "accepted" } },
        { name: "等待本轮", action: { type: "prompt", prompt: "等待本轮结束", completion: "turn_finished" } },
      ] }));
      const values = JSON.parse(localStorage.getItem(key));
      const list = { id: "review-reply", name: "审批", revision: 3, actions: [{ type: "permission", decision: "deny", reason: "原始理由", stepId: "reply" }] };
      values.actionLists = [list];
      values.hookRules = [{ id: "original", event: "permission", enabled: true, providers: ["*"], workspaceIds: ["preview-workspace"],
        tests: [[{ field: "request.id", op: "equal", value: "only-this-request" }]], actions: [], actionListId: list.id }];
      localStorage.setItem(key, JSON.stringify(values));
    }, storage);
    await page.reload();
    await button("编辑规则列表").click();
  };
  const edit = async () => {
    await button("编辑规则 original").click();
    return page.getByRole("dialog", { name: "编辑事件规则" });
  };
  const results = [];
  const oldViewport = page.viewportSize();
  try {
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 850 });
      await seed();
      let dialog = await edit();
      await choose(dialog, "触发时机", "轮次开始时");
      assert(await button("更新草稿", dialog).isDisabled(), "不兼容的条件和动作可以提交");
      assert(await valueOf(dialog, "条件值") === "only-this-request", "切换时丢弃了原条件值");
      await dialog.getByText(/原始理由/).waitFor();
      await dialog.getByText(/共享动作链 review-reply/).waitFor();
      await dialog.getByRole("alert").filter({ hasText: "request.id" }).first().waitFor();
      await dialog.getByRole("alert").filter({ hasText: "permission" }).first().waitFor();
      await choose(dialog, "触发时机", "请求待处理时");
      assert(await button("更新草稿", dialog).isEnabled(), "切回原 Hook 未恢复共享链与条件");
      await choose(dialog, "触发时机", "轮次开始时");
      await button("取消", dialog).click();
      await button("放弃更改", dialog).click();
      await dialog.waitFor({ state: "hidden" });
      dialog = await edit();
      await dialog.getByText(/原始理由/).waitFor();
      await choose(dialog, "触发时机", "轮次开始时");
      await button("删除条件", dialog).click();
      assert(await button("更新草稿", dialog).isDisabled(), "仅移除失效条件即可提交失效共享步骤");
      const nextAction = width === 1280 ? "改为备注" : "内置 · 添加时间线备注";
      await choose(dialog, "执行动作", nextAction);
      await button("更新草稿", dialog).click();
      if (width === 1280) {
        await button("保存规则").click();
        await button("编辑规则列表").waitFor();
        const stored = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), storage);
        assert(stored.hookRules[0].enabled && stored.hookRules[0].event === "started" && !stored.hookRules[0].actionListId &&
          stored.hookRules[0].actions[0].stepId === "reply" && stored.actionLists[0].actions[0].reason === "原始理由", "修正结果或原共享链保存错误");
      } else {
        await button("重置演示").click();
        await button("核对差异并覆盖…").waitFor();
        assert(await button("保存规则").isDisabled(), "外部更新后保存按钮未保留冲突禁用保护");
        dialog = await edit();
        await button("执行动作: " + nextAction, dialog).waitFor();
        await button("取消", dialog).click();
      }
      results.push({ name: width + "px 事件编辑保留失效项、原共享链及步骤身份", status: "passed" });
    }
    await seed();
    await button("新增规则").click();
    const create = page.getByRole("dialog", { name: "新增规则" });
    const enabled = create.getByRole("checkbox", { name: "启用规则", exact: true });
    assert(!await enabled.isChecked(), "空白失败规则应默认停用");
    await choose(create, "触发时机", "轮次成功后");
    assert(!await enabled.isChecked(), "空白事件规则应默认停用");
    await choose(create, "触发时机", "轮次失败后");
    assert(!await enabled.isChecked(), "未修改的草稿切回失败时机后仍应停用");
    await create.getByRole("textbox", { name: "值", exact: true }).last().fill("custom-error");
    await button("添加到草稿", create).click();
    await button("保存规则").click();
    await button("编辑规则列表").waitFor();
    const savedRule = await page.evaluate(key => JSON.parse(localStorage.getItem(key)).rules.find(rule => rule.id === "failure-recovery"), storage);
    assert(savedRule && !savedRule.enabled, "空白失败规则应以停用状态持久化");

    await button("新增规则").click();
    await enabled.click();
    await choose(create, "触发时机", "轮次成功后");
    assert(await enabled.isChecked(), "首次切换时机应保留用户显式启用状态");
    await choose(create, "触发时机", "轮次开始时");
    assert(await enabled.isChecked(), "首次进入另一事件时机应保留显式启用状态");
    await enabled.click();
    await choose(create, "触发时机", "轮次成功后");
    assert(await enabled.isChecked(), "切回成功时机应恢复该时机自己的启用状态");
    await choose(create, "触发时机", "轮次开始时");
    assert(!await enabled.isChecked(), "切回开始时机应恢复该时机自己的停用状态");
    await button("套用预设 Codex 轮次上限压缩续跑", create).click();
    assert(await enabled.isChecked(), "启用状态的场景预设仍应采用其预设值");
    await button("从场景预设填充", create).click();
    await button("套用预设 临时网络或限流错误续跑", create).click();
    assert(!await enabled.isChecked(), "停用状态的场景预设仍应采用其预设值");
    await button("取消", create).click();
    await button("放弃更改", create).click();
    await create.waitFor({ state: "hidden" });
    results.push({ name: "空白规则默认停用、时机切换保留显式启停且场景预设采用原配置", status: "passed" });

    await seed();
    await button("新增规则").click();
    await choose(create, "比较方式", "正则匹配");
    await create.getByRole("textbox", { name: "值" }).fill("custom-pattern");
    await choose(create, "触发时机", "轮次开始时");
    await create.getByRole("alert").filter({ hasText: /error.code/ }).first().waitFor();
    assert(await valueOf(create, "条件值") === "custom-pattern", "原始正则值没有出现在失效条件中");
    assert(await button("添加到草稿", create).isDisabled(), "新增时跨表单丢弃原 regex");
    await choose(create, "触发时机", "轮次失败后");
    assert(await valueOf(create, "值") === "custom-pattern", "切回失败恢复表单丢失正则");
    await choose(create, "触发时机", "轮次开始时");
    await button("删除条件", create).click();
    await choose(create, "执行动作", "改为备注");
    assert(await button("添加到草稿", create).isEnabled(), "移除失效项并修正动作后未解锁保存");
    await button("添加到草稿", create).click();
    await button("保存规则").click();
    await button("编辑规则列表").waitFor();
    results.push({ name: "新增规则跨失败恢复表单保留条件与输入，修正后可保存", status: "passed" });
    await button("新增规则").click();
    await choose(create, "触发时机", "轮次成功后");
    await choose(create, "执行动作", "接收即结束");
    assert(!await button("＋ 添加动作", create).count(), "仅等待接收的消息仍可追加步骤");
    await choose(create, "执行动作", "等待本轮");
    await button("＋ 添加动作", create).click();
    await button("等待本轮", create.getByTestId("rule-select-options")).click();
    await create.getByRole("button", { name: /^执行动作:/ }).first().click();
    assert(!await button("接收即结束", create.getByTestId("rule-select-options")).count(), "中间步骤可替换为仅等待接收的消息");
    await button("等待本轮", create.getByTestId("rule-select-options")).click();
    await choose(create, "触发时机", "请求待处理时");
    assert(await button("添加到草稿", create).isDisabled(), "多个失效步骤未拦住保存");
    const replaceStep = async (i, type) => {
      await create.getByRole("button", { name: /^执行动作:/ }).nth(i).click();
      await button(type, create.getByTestId("rule-select-options")).click();
    };
    await replaceStep(0, "改为备注");
    await replaceStep(1, "内置 · 拒绝工具权限");
    assert(!await button("＋ 添加动作", create).count(), "权限应答仍可追加步骤");
    assert(await button("下移", create).first().isDisabled(), "使用排序使权限应答移到链中间");
    await button("取消", create).click();
    await button("放弃更改", create).click();
    await create.waitFor({ state: "hidden" });
    results.push({ name: "失效多步骤可逐项修正，消息完成条件和权限应答遵守末步约束", status: "passed" });
    return results;
  } finally {
    if (oldViewport) await page.setViewportSize(oldViewport);
    await page.reload();
    await button("重置演示").click();
  }
}
