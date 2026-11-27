# Hook + Action 实现与设计差距：两轮 Review 详细结论与证据

审查日期：2026-11-27。本文归档两轮 review 已获得的结果，后续补齐建议尚未实施。

## 1. 结论与审查基线

方案方向合理。当前实现已具备多事件接入、可配置规则和多种专用动作执行机制，但还没有完整达到设计中的通用 Hook、字段、Action、绑定与执行契约。应优先修复执行可靠性，再补齐通用目录与参数能力。

两轮共确认 **6 个执行问题：5 项 P1、1 项 P2**；另归纳 **6 组 P2 设计能力缺口**。后者是设计对照结果，不全部等同于已发生的运行故障。

| 项目 | 基线 |
| --- | --- |
| 代码 | `main` / `71cf855b196011bf07ac923fc0816cc684c77649` |
| 设计 | `draft` / `f67d6dcf940f8afa7d1cfdf50781483d5d41b2ac` 中的 `draft/hook-action-rule-engine-design.md` |
| SDK | `@getpaseo/client`、`@getpaseo/plugin`、`@getpaseo/protocol` 均为 `0.17.4` |
| 范围 | 静态代码与设计对照、模拟 SDK 的定向复现、已有测试结果分析 |
| 未覆盖 | 真实 daemon/provider 行为、浏览器交互与原生客户端验收 |

所有代码行号和摘录均对应上述代码提交；设计章节号对应随附的 [`design-baseline.md`](evidence/hook-action-review-71cf855/design-baseline.md)。设计文档中的“当前实现”描述基于更早的代码，不能当作本次代码基线的现状。

材料最初在 `main` 工作区归档，再提交至 `draft` 文档分支；未实施生产功能修复，也未修改用户设置、重载插件或重启 daemon。源码链接固定到受审查提交 `71cf855`，随附设计快照供独立阅读。仓库既有 `.gitignore` 忽略 `draft/` 及 `*.log`；本次仅将本文与配套证据显式纳入版本控制，无需改变忽略规则。

### 1.1 总览

| ID | 优先级 | 结论 | 证据性质 |
| --- | --- | --- |
| R1 | P1 | 成功事件的消息结果缺少超时、重载核对和人工解锁 | 模拟运行复现 + 代码检查 |
| R2 | P1 | 阈值 compact 会把自动压缩或伴随错误误判为完成 | 模拟运行复现 + 代码检查 |
| R3 | P1 | 关闭/归档和取消没有覆盖通用动作链 | 模拟运行复现 + 代码检查 |
| R4 | P1 | 权限规则在写提交标记期间停用，仍会提交批准 | 模拟运行复现 + 代码检查 |
| R5 | P1 | 成功提示处于未知提交状态时，其他工作流仍可继续发命令 | 模拟运行复现 + 代码检查 |
| R6 | P2 | compact 旧别名通过校验，但 contextHigh 执行器拒绝 | 模拟运行复现 + 代码检查 |
| F1 | P2 | 补齐首版 metadata.set 动作 | 设计对照 + 代码检查 |
| F2 | P2 | 路径方案只实现了逻辑字段读取，尚无规范路径段目录 | 设计对照 + 代码检查 |
| F3 | P2 | 参数绑定与条件类型能力尚未达到通用契约 | 设计对照 + 代码检查 |
| F4 | P2 | 兼容矩阵与动作链仍受专用分支限制 | 设计对照 + 代码检查 |
| F5 | P2 | 缺少目录契约版本与完整的通用执行证据 | 设计对照 + 代码检查 |
| F6 | P2 | 切换 Hook 会静默删条件或替换动作 | 设计对照 + 代码检查 |

## 2. 已实现且应保留的基础

| 能力 | 当前证据 |
| --- | --- |
| 四类执行期 Hook 接入 | [index.server.ts:40–60](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/index.server.ts#L40) |
| 组内 AND、组间 OR、首条有效匹配 | `shared/hook-actions.ts` 的 `hookSkipReason/hookMatches`，以及旧失败 matcher |
| 共享候选目录与服务端校验的基础 | `shared/event-catalog.ts` 的 `eventActions/fields`，`validateBindings` |
| 权限 requestId 独立控制通道 | [server/hook-runner.ts:211–219](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/hook-runner.ts#L211)；`requestLane(agentId, requestId)` |
| permission.after 的原请求关联 | [server/event-runtime.ts:194–220](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/event-runtime.ts#L194)；请求事实按 Agent/requestId 保存 |
| value/missing/unavailable/invalid 四态读取 | [shared/event-catalog.ts:80–98](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/shared/event-catalog.ts#L80)；关联缺失不当作 not_exists 命中 |
| 稳定步骤/消息身份、去重、私有原子存储 | `stepId`、消息 receipt、`Store` 与 `writeAtomic` |
| 旧恢复 compact 的完成保护 | [server/recovery.ts:242–267](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/recovery.ts#L242)；观察、结算与按步骤释放槽位 |
| 旧规则兼容与设置冲突保护 | `migratePreferences`、旧错误码 matcher、Settings revision |

这些基础可以继续复用。补齐通用能力不要求一次性重写旧恢复状态机，也不要求仅为名称一致而改写已有 prompt/continue/command 配置。

## 3. 已复现的执行问题

### R1 [P1] 成功事件的 pending 缺少超时、重载核对和人工解除

**轮次/依据：** 第一轮；设计 §6.1、§11.5、§13.4。

**代码证据：** [server/hook-runner.ts:112–137](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/hook-runner.ts#L112)、[server/hook-runner.ts:169–206](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/hook-runner.ts#L169)；旧记录核对仅见 [server/controller.ts:79–90](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/controller.ts#L79)，检查/取消主要见 [server/controller.ts:226–280](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/controller.ts#L226)。

```ts
        record.steps[0].submission = "unknown";
        await save();
        await this.read(session.send(action.prompt, record.deliveryId));
        record.steps[0].submission = "accepted";
        record.reason = "已提交，等待轮次结果";
      } catch (e) {
        record.reason = record.state === "pending" ? "提交结果待确认" : (e as Error).message;
      }
```

**复现方法：**

1. 配置成功事件发送提示，并为触发用户输入领取来源 receipt。
2. 让模拟 `send` 抛出回执丢失错误。
3. 等待测试观察期，停止并重建 HookRunner。
4. 再提交一个可确认来源的成功轮次。

```json
{
  "name": "completed-pending",
  "before": {
    "state": "pending",
    "reason": "提交结果待确认"
  },
  "afterReload": {
    "state": "pending",
    "reason": "提交结果待确认"
  },
  "nextRule": {
    "state": "skipped",
    "reason": "已有执行或提交结果待确认"
  },
  "sent": 1
}
```

**实际/影响：** 原记录重建后仍为 pending；新成功提示因“已有执行或提交结果待确认”跳过。没有新的可关联终结回调时，缺少自动进入可核对终态和人工解除占用的路径。

**证据边界：** 观察探针在 `settingsSchema.parse` 后将 `resumeObservationTimeoutMs` 缩短为 10ms，等待 35ms，以检查是否存在按该值执行的观察逻辑；这不是生产 schema 接受的配置，也不是一次实际等待生产默认 10 分钟的测试。结论同时依据该专用成功路径未设置观察截止/重载核对的代码事实。

**补齐建议/验收：** 补充按执行 ID/messageId/实际 turnId 关联的观察器与截止时间；重载时核对未完成记录，不确定时保守停止并提供检查、取消和基于证据解除占用的入口，禁止自动重发。 验收应覆盖回执丢失、终结回调缺失、重载，以及人工核对后安全释放占用；不能以自动重发解除阻塞。证据：[`observations-first-pass.json`](evidence/hook-action-review-71cf855/observations-first-pass.json) 的 `completed-pending`、[`reproduce-first-pass.mts`](evidence/hook-action-review-71cf855/reproduce-first-pass.mts)。

### R2 [P1] 阈值 compact 会误认压缩完成并跳过结算

**轮次/依据：** 第一轮；设计 §6.2、§10.3。contextHigh 虽是草案首版之外的扩展，其 compact 完成语义仍需一致。

**代码证据：** [server/controller.ts:40–69](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/controller.ts#L40) 与较完整的 [server/recovery.ts:242–267](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/recovery.ts#L242)。

```ts
          const page = await bounded(session.after(baseline.epoch, cursor), signal);
          if (page.error || page.reset || page.gap || page.staleCursor || page.epoch !== baseline.epoch) break;
          if (page.entries.some(e => e.item.type === "user_message" && e.item.clientMessageId !== messageId && e.item.messageId !== messageId)) break;
          if (page.entries.some(e => e.item.type === "compaction" && e.item.status === "completed")) return;
          cursor = page.endCursor?.seq ?? cursor;
          if (!page.hasNewer) await delay(this.pollMs, undefined, { signal });
        }
        throw new Error("压缩完成状态不可核对");
      } catch {
        throw new DeliveryUncertain("压缩已提交，结果待确认");
```

**复现方法：** 在模拟时间线增量中同时返回 `trigger=auto/status=completed` 的 compaction 和 error，调用阈值压缩所用的 `Controller.compact`。

```json
{
  "name": "compact-auto-and-error",
  "result": "confirmed",
  "settleWindowMs": 1000,
  "elapsedMs": 37
}
```

**实际/影响：** 调用仍被探针归类为 confirmed；未执行配置的 1000ms 结算窗口。上述 elapsedMs 只是单次观察值，不是性能基准。代码也未覆盖与旧路径等价的错误/外部 Agent 输入检查和最终会话核验。

**补齐建议/验收：** 抽出并复用同一 compact 执行器，统一命令能力、手动压缩关联、观察失效/外部输入/错误检测、结算窗口、最终核验与槽位释放。 自动压缩、同批或紧随的错误/取消、外部输入、断线和游标失效都应纳入负向验收。证据：[`observations-first-pass.json`](evidence/hook-action-review-71cf855/observations-first-pass.json) 的 `compact-auto-and-error`。

### R3 [P1] 关闭、归档和取消没有覆盖通用动作链

**轮次/依据：** 第一轮；设计 §5.6、§10.3、§16。

**代码证据：** [server/event-runtime.ts:250–262](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/event-runtime.ts#L250)、[server/hook-runner.ts:237–266](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/hook-runner.ts#L237)、[server/controller.ts:270–286](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/controller.ts#L270)。

```ts
  async closed(agent: PluginHookAgent, archivedAt?: string) {
    return this.enqueue(agent.id, async () => {
      this.observers.get(agent.id)?.close(); this.observers.delete(agent.id);
      const dir = join(this.directory, "reminders");
      const names = await readdir(dir).catch((err: NodeJS.ErrnoException) => { if (err.code === "ENOENT") return []; throw err; });
      for (const name of names) {
        const path = join(dir, name);
        if (name.endsWith(".json") && (await readState<Reminder>(path))?.agent.id === agent.id) await this.forget(path);
      }
      const closeId = this.openIds.get(agent.id) ?? "initial";
      if (archivedAt) this.openIds.delete(agent.id);
      await this.dispatch(archivedAt ? "archived" : "closed", agent, archivedAt ?? closeId, { "archive.time": archivedAt });
    });
```

**复现方法：** 配置两步备注链，暂停第一步追加；其间投递 closed，再解除第一步暂停，观察是否还提交第二步。

```json
{
  "name": "close-does-not-stop-next-step",
  "notes": [
    "first",
    "second"
  ],
  "state": "confirmed"
}
```

**实际/影响：** 第二步仍提交，整链为 confirmed。关闭处理排在原 Agent 队列后面，未先使当前动作失效；通用执行缺少独立取消信号。归档采用同一个 closed 入口，取消 RPC 则主要操作旧恢复 worker；后两点是代码路径检查，未单独运行归档/取消复现。

**补齐建议/验收：** 建立按 Agent/执行 ID 管理的取消信号；关闭或归档先发停止信号再排收尾任务，每步提交前复查目标；把通用执行接入检查/取消入口。已提交操作保留实际已知状态。 分别覆盖关闭、归档、手动取消和排队中的任务，检查后续副作用次数为 0。证据：[`observations-first-pass.json`](evidence/hook-action-review-71cf855/observations-first-pass.json) 的 `close-does-not-stop-next-step`。

### R4 [P1] 权限规则停用发生在提交标记写入期间时仍会提交批准

**轮次/依据：** 第二轮；设计 §10.2–10.3、§12.4。

**代码证据：** [server/event-runtime.ts:168–175](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/event-runtime.ts#L168)；提交标记持久化见 [server/hook-runner.ts:261–265](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/hook-runner.ts#L261)；设置变化的现有处理见 [index.server.ts:36–38](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/index.server.ts#L36)。

```ts
        const fresh = await this.settings();
        const winner = fresh.hookRules.find(r => hookMatches(r, event, current.provider, current.workspaceId,
          { ...eventFields(current), ...requestFacts(live) }, fresh.actionLists));
        if (!fresh.enabled || !expected || !winner || stable([expected, boundList(expected, config.actionLists)]) !==
            stable([winner, boundList(winner, fresh.actionLists)])) return { state: "skipped", reason: "请求或规则已变更" };
        await beforePermission({ behavior, ...(action.decision === "option" && { selectedActionId: choice!.id }) });
        if (signal.aborted) return { state: "skipped", reason: "已停止应答" };
        await bounded(sdk.respondToPermission({ requestId: identity, response }), signal).catch(() => { throw new DeliveryUncertain("权限应答结果待确认"); });
```

**复现方法：** 包装传给原执行器的 `beforePermission` 回调，在实际写入提交标记结束后、调用权限回应前，分别停用当前规则或全局开关。SDK 方法使用 mock 记录调用，没有批准任何真实权限。

```json
[
  {
    "name": "permission-disabled-rule",
    "changedBeforeSdkCall": true,
    "enabledAtCall": false,
    "responses": [
      {
        "requestId": "request-rule",
        "response": {
          "behavior": "allow"
        }
      }
    ]
  },
  {
    "name": "permission-disabled-global",
    "changedBeforeSdkCall": true,
    "enabledAtCall": false,
    "responses": [
      {
        "requestId": "request-global",
        "response": {
          "behavior": "allow"
        }
      }
    ]
  }
]
```

**实际/影响：** 两种情况下仍调用 `respondToPermission`，传入 allow。这里只证明该异步窗口内缺少提交前失效检查，不表示每次停用都会触发，也不把模拟 SDK 接收视为真实工具完成。

**补齐建议/验收：** 设置变化应使执行的规则版本令牌失效；标记写入结束后、SDK 调用前检查开关、规则版本、目标与请求状态。确认尚未调用 SDK 时记录 not_sent/skipped；已经调用且结果未知时保留 uncertain，不重发。 需使用提交前可检查的版本/失效令牌；两种用例均要求停用发生在 SDK 调用前时，调用次数为 0。证据：[`observations-second-pass.json`](evidence/hook-action-review-71cf855/observations-second-pass.json)、[`acceptance-tests.xml`](evidence/hook-action-review-71cf855/acceptance-tests.xml)、[`reproduce-second-pass.test.mts`](evidence/hook-action-review-71cf855/reproduce-second-pass.test.mts) 中的两个 permission 用例。

### R5 [P1] 成功提示结果未知时，其他工作流仍能继续发命令

**轮次/依据：** 第二轮；设计 §11.1、§11.5、§13.3。

**代码证据：** [server/controller.ts:40–52](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/controller.ts#L40)、[server/controller.ts:92](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/controller.ts#L92)、[server/hook-runner.ts:169](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/hook-runner.ts#L169)、[server/hook-runner.ts:198–205](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/hook-runner.ts#L198)。

```ts
  busy(agentId: string) { return this.running.has(agentId); }
```

**复现方法：** 启用 completed 提示与 contextHigh compact；令提示发送回执丢失，随后通过实际 `contextHigh → HookRunner.dispatch → Controller.compact` 路由触发压缩，模拟快照仍为空闲。

```json
{
  "name": "workflow-submission-after-uncertain-prompt",
  "prompt": {
    "state": "pending",
    "reason": "提交结果待确认",
    "submission": "unknown"
  },
  "controllerBusy": false,
  "sent": [
    {
      "text": "continue user task",
      "messageId": "hook-3decf48cc9658f16e4156e03f5203f9ad6031af97ccb40fb27c4c14c36a0a214-step-1"
    },
    {
      "text": "/compact",
      "messageId": "hook-34572129d49aed6aba17d8913e81a0b5bec68b6c6ff103e8178511a04ff226a0-step-1"
    }
  ],
  "compact": {
    "state": "confirmed",
    "reason": "上下文已压缩"
  }
}
```

**实际/影响：** 提示为 pending/submission=unknown，`Controller.busy` 却为 false；同 Agent 随后提交 /compact 并记为 confirmed。

**精确界定：** HookRunner 的同 Agent 队列会串行执行发送调用。最终复现不是直接并行调用公共方法并绕开队列，也不是声称同一队列的两个 SDK 调用同时穿透。缺口发生在发送调用已结束、业务提交事实仍未知之后：这份未决所有权没有约束其他执行器。R1 说明占用无法核对释放，R5 说明其他路径又不受该占用约束，属于同一协调层缺失的两种后果。

**补齐建议/验收：** 为成功提示、失败恢复和阈值压缩共用 Agent 工作流所有权，覆盖提交、等待与 uncertain。需要强关联的后续模型/压缩动作在未决时停止，并提供基于证据的人工核对入口；权限响应继续走独立 requestId 通道，避免死锁。 验收同 Agent 的提示/恢复/压缩相互约束，不同 Agent 可并行；权限 requestId 控制通道不被等待权限的任务长期锁住。证据：[`observations-second-pass.json`](evidence/hook-action-review-71cf855/observations-second-pass.json) 的 `workflow-submission-after-uncertain-prompt`。

### R6 [P2] compact 旧别名通过校验，但实际路由失败

**轮次/依据：** 第二轮；设计 §7、§14.3。

**代码证据：** [shared/hook-actions.ts:58–61](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/shared/hook-actions.ts#L58)、[shared/hook-actions.ts:153–154](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/shared/hook-actions.ts#L153)、[server/event-runtime.ts:178–189](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/event-runtime.ts#L178)。

```ts
export function supportsAction(event: HookEvent | "failed", action: HookAction) {
  const allowed: readonly string[] = eventActions[event];
  return allowed.includes(action.type === "compact" ? "command" : action.type) && unsupportedField(action, event) === undefined;
}
```

```ts
      if (action.type === "command" && event === "contextHigh") {
        const session = sessionFor(this.api!, agent.id);
        const winner = config.hookRules.find(r => hookMatches(r, event, agent.provider, agent.workspaceId, { ...eventFields(agent), ...facts }));
        await this.controller.compact(session, delivery, signal, async () => {
```

**复现方法：** 构造通过 settingsSchema 的 contextHigh 规则，动作使用 `{ type: "compact" }`，通过原分发路径执行，记录压缩执行器调用次数。

```json
{
  "name": "compact-alias",
  "schemaAccepted": true,
  "compactCalls": 0,
  "state": "failed",
  "reason": "此事件不支持该动作"
}
```

**实际/影响：** 保存校验接受，运行时却为 failed，“此事件不支持该动作”；旧共享动作链使用该别名也受影响。

**补齐建议/验收：** 在编译执行计划时统一转换兼容别名，校验、菜单、模板和路由共用 canonical Action ID。保留旧配置与执行记录的身份和等待语义，并为内联/共享链补充“校验通过后能路由到实际处理器”的测试。 内联及共享链都应验证 compact 与 command:compact 等价。证据：[`observations-second-pass.json`](evidence/hook-action-review-71cf855/observations-second-pass.json) 的 `compact-alias`。

## 4. 与设计相比的六组功能缺口

### F1 [P2] 首版 metadata.set 尚未提供

**设计依据：** 设计 §6.4、§7.1。

**代码证据：** [shared/event-catalog.ts:41–46](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/shared/event-catalog.ts#L41)、[server/paseo-session.ts:28–34](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/server/paseo-session.ts#L28)。

**现状与差距：** 现有 setMetadata 只投影内部 STATUS_KEY；时间线备注不能替代可被后续规则读取的 metadata 状态。探针显示 metadata.set 配置被拒绝。

**补齐内容：** 提供结构化 patch 表单与执行器，限制 custom 命名空间，禁止覆盖内部状态键；JSON 值和 null 删除均显式表达，核对 host 能力。

**验收要求：** 四个执行期 Hook 的合法元数据写入可执行；内部键拒绝；null 删除不被当作普通空值。

### F2 [P2] 字段目录与规范路径读取尚未完整落地

**设计依据：** 设计 §4.2、§5、§8.4–8.9。

**代码证据：** [shared/event-catalog.ts:54–77](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/shared/event-catalog.ts#L54)、[shared/event-catalog.ts:83–98](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/shared/event-catalog.ts#L83)。

**现状与差距：** 目前读取预先展开的 facts[key]。tool.name 等已登记逻辑字段可以正常使用，不能因此声称现有点号字段全都无效；缺少的是 source/pathSegments/resolverId、用途/分支元信息，以及登记后的通用嵌套读取能力。agent.cwd、request.title/description、resolution.message/selectedActionId 等草案字段也未完整开放。

**补齐内容：** 原始字段按已登记路径段读取，派生字段用受控 resolver；支持含点号字面键和固定数组下标。逐段限制自有属性，保留四态，条件/预览/参数同源。旧 error.code 保留兼容错误码解析。dot-prop 是可评估工具，不是必须安装的功能要求。

**验收要求：** 嵌套字段、字面键、固定下标、越界、原型链、false/0/空字符串/null、分支不可用、关联读取失败均有一致结果；不开放任意路径或表达式。

### F3 [P2] 类型化参数和条件契约不完整

**设计依据：** 设计 §4.4、§8.1–8.2、§12.3。

**代码证据：** [shared/hook-actions.ts:63–77](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/shared/hook-actions.ts#L63)、[shared/event-catalog.ts:101–110](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/shared/event-catalog.ts#L101)、[shared/hook-actions.ts:17](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/shared/hook-actions.ts#L17)。

**现状与差距：** 当前受限替换主要服务 text/prompt，并 String(value)；predicate.value 为字符串。缺少通用 literal/field/template 值来源、部分新事件运算符与明确 null 比较。allow 携带 deny 专用 reason 会被 schema 接受后忽略。旧失败规则的 regex 不代表所有 Hook 都支持 regex。

**补齐内容：** 按 Action 参数 schema 保留 string/number/boolean/JSON/null，解析后再校验；字段引用同时检查来源、归属、用途和类型。按登记字段补齐运算符，并使用参数分支校验。

**验收要求：** 类型不隐式混用；缺失/不可用参数阻止执行；allow/deny 不合法组合被明确拒绝；模板不执行脚本。

### F4 [P2] 兼容矩阵和合法动作链仍受专用分支限制

**设计依据：** 设计 §4.3–4.5、§6.1、§7、§10.3。

**代码证据：** [shared/event-catalog.ts:41–46](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/shared/event-catalog.ts#L41)、[shared/hook-actions.ts:125–129](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/shared/hook-actions.ts#L125)。

**现状与差距：** completed 未开放 compact；非 failed/启动事件的多步模型或混合链被拒绝。“成功后 compact → 发提示”和“提示 → 等关联轮次完成 → 下一条提示”无法配置。accepted/turn_finished 未作为显式完成策略建模。

**补齐内容：** 由同一声明式定义描述事件限制、系统绑定、guard、参数约束及完成策略，驱动菜单、保存与执行校验。在完成可靠性保护后开放合法链；permission.respond 与 accepted 消息维持终结步骤。名称可以继续使用兼容别名。

**验收要求：** 菜单不支持的非法组合服务端也拒绝；合法有序链可执行；完成策略不同不会混记；选中后 guard 失败不回退执行低优先级副作用。

### F5 [P2] 目录契约版本与通用执行证据不足

**设计依据：** 设计 §4.6、§13.1–13.2。

**代码证据：** [shared/hook-actions.ts:26–31](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/shared/hook-actions.ts#L26)、[shared/hook-actions.ts:174–184](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/shared/hook-actions.ts#L174)。

**现状与差距：** 设置 schema v6、共享链 revision 与执行 schemaVersion 已有，但不等于 definitionVersion。通用记录主要保留 hash，缺少可恢复规则/契约快照、完成策略、已观察轮次/游标等最小关联证据。旧恢复 journal 具有更完整的一部分证据。

**补齐内容：** 分开管理目录、设置和执行记录版本；保留不兼容配置并标记不可执行。记录最小规则快照、系统身份、提交/完成事实与终结原因，不默认保存完整聊天正文或权限 input。

**验收要求：** 目录升级不静默重解释旧规则；旧 journal 可核对且不重放；记录可区分接收确认、轮次完成、权限最终结果与 unknown。

### F6 [P2] 切换 Hook 的失效草稿处理不符合设计

**设计依据：** 设计 §12.4。

**代码证据：** [client/hook-settings.tsx:83–94](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/client/hook-settings.tsx#L83)、[client/hook-settings.tsx:152–172](https://github.com/wvliteam/paseo-hook-actions/blob/71cf855b196011bf07ac923fc0816cc684c77649/client/hook-settings.tsx#L152)。

**现状与差距：** switchEvent 会过滤不兼容条件，或替换为默认动作；同次编辑的 Map 支持切回恢复，但保存新 Hook 可丢弃原条件/动作，且保留原 enabled。缺少失效项提示和修正前禁止保存。

**补齐内容：** 保留原草稿并标记字段/步骤级错误；用户显式修正或移除后才保存。切回原 Hook 能恢复；保留现有 Settings revision 冲突保护。

**验收要求：** 切换不会静默扩大生效范围或改变副作用；不兼容项有明确位置/原因；草稿取消和冲突后仍保留输入。

F1、F3、F4 的 schema 观察还可见 [`observations-first-pass.json`](evidence/hook-action-review-71cf855/observations-first-pass.json) 的 `schema-matrix`。功能缺口的完整机器可读记录见 [`findings.json`](evidence/hook-action-review-71cf855/findings.json) 的 `features`。

## 5. 范围变化与可接受的实现差异

| 项目 | 性质 | 处理判断 |
| --- | --- | --- |
| agent.open.before 与启动说明/env/tool/MCP | 超出草案首版 | 已实现扩展，应补充正式设计边界与验收；不计为功能缺失 |
| Webhook、工具失败/超时/上下文阈值派生事件 | 超出草案首版 | 已有额外能力；先补齐共同执行语义，暂不建议继续堆 Hook |
| close/archive 作为用户可选事件 | 与草案“仅内部收尾”不同 | 需要记录产品决策；无论是否开放，都须先完成内部停止逻辑 |
| 成功规则要求 /hook-input 来源凭据 | 比草案更窄的触发政策 | 普通输入会记来源不明并跳过；属于已记录的保守策略，需在正式设计中说明 |
| Hook 别名、prompt/continue/command 命名 | 可接受的实现差异 | 不要求为统一名字做重构；保留别名时需保证能力与完成语义等价 |

这些差异应与缺陷分开管理。尤其不要把“没有引入 dot-prop”列为缺陷，或仅因 Hook/Action ID 使用别名就要求重写。静态 hook→action 映射是插件策略，不是 SDK 原生的操作白名单。

## 6. 建议补齐的共同契约

| 契约 | 当前基础 | 建议补充 | 最小验收 |
| --- | --- | --- | --- |
| HookDefinition / FieldDefinition | 当前有事件、字段和四态读取目录 | 补齐 SDK Hook 身份与事件分支、字段来源、pathSegments/resolverId、类型、用途权限、目录版本 | 注册嵌套字段、含点号字面键和固定下标后，预览/条件/参数读取得到相同结果；未登记路径拒绝 |
| ActionDefinition / 执行器注册表 | 类型、schema、表单与执行分支分散 | 规范 Action ID、别名归一化、参数 schema、完成策略、lane 和 host 能力要求 | 每个被目录接受的组合均能路由至处理器；compact 与 command:compact 语义一致 |
| BindingDefinition / 编译后的执行计划 | eventActions 给出候选，部分 guard 写在执行器中 | 固定事件约束、系统参数绑定、运行 guard、终结步骤限制写入有限描述；保留原始规则快照与稳定 stepId | 菜单、保存与执行同源；选定规则后 guard 失败不会执行低优先级副作用 |
| ExecutionCoordinator / GuardFence | 旧恢复、成功提示和派生压缩分别维护状态 | 统一同 Agent 的工作流所有权；权限按 requestId 独立；设置/关闭/归档使相关执行失效 | 待确认提示阻止后续模型/压缩操作；权限响应不被正在等待权限的长任务阻塞；停用后不再提交 |
| FieldReader / ValueSpec / 参数表单 | 现有 {{field}} 只进行受限字符串替换 | 固定值、类型化字段引用和受限模板分开；增加 metadata.set，解析后按真实参数 schema 校验 | false/0/空字符串/null 不当作缺失；metadata null 删除需显式展示；内部状态键不能覆盖 |
| ExecutionRecord / 检查与取消 | 旧 journal 和通用历史已共存 | 补充目录版本、完成策略、关联证据与提交事实，核对两类未完成记录，区分执行占用和压缩槽位 | 重载不重发、不永久卡住；关闭/归档停止后续动作；压缩槽位不占后续消息观察时间 |

### 6.1 建议的事件与提交边界

```mermaid
flowchart TD
 E[Hook 事件] --> O[先投递已有结果观察器]
 O --> C[匹配规则并编译执行计划]
 C --> L{动作通道}
 L --> W[Agent 工作流所有权]
 L --> P[requestId 权限通道]
 W --> G[提交前条件核验]
 P --> G
 G --> J[持久化提交意图]
 J --> F[核对失效令牌与最新条件]
 F --> A[按规范 ID 路由 Action]
 F -->|不再有效| X[停止并保留已知提交事实]
 A --> R[按完成策略观察与记账]
```

已有观察器应优先收到结果事件；是否开启新规则另行判断。同 Agent 的消息和压缩共享工作流所有权，权限响应按 requestId 独立。压缩槽位只覆盖单个 compact 的压缩与结算阶段，不占用后续提示观察时间。

写入提交意图后检查失效令牌，可以缩小插件内部持久化等待造成的异步窗口；这不提供 SDK 原子条件发送或 exactly-once 保证。已经调用 SDK 的操作，不能因插件取消就假定撤回。

### 6.2 补齐优先级

1. **执行可靠性：R1–R6。** 统一未决执行占用与取消、提交前失效检查、完成观察与重载核对、compact 语义与别名路由。
2. **通用能力：F1–F4。** 补齐字段目录、受限路径读取、类型化参数、metadata.set、绑定限制与合法链。
3. **升级与交互：F5–F6。** 完善目录版本、最小执行证据、失效草稿提示和检查/取消状态展示。

该顺序是后续建议，不是已开始的实施计划。可保留旧恢复执行机制，通过适配接入共同协调层，减少同时改变匹配、存储与执行语义的风险。

## 7. 测试结果、复现方式与限制

### 7.1 已运行结果

| 检查 | 结果 | 判断 | 证据 |
| --- | --- | --- | --- |
| 第一轮类型检查 | 退出 0 | 通过 | [`typecheck.log`](evidence/hook-action-review-71cf855/typecheck.log)、[`typecheck-result.json`](evidence/hook-action-review-71cf855/typecheck-result.json) |
| 第一轮完整单测 | 101 项，98 通过、3 失败 | 三项为计时/并发等待相关失败 | [`unit-tests.xml`](evidence/hook-action-review-71cf855/unit-tests.xml) |
| 同名失败项单独复跑 | 3 项全部通过 | 暂不能认定稳定逻辑缺陷，也不能宣称完整套件已全绿 | [`unit-tests-rerun.xml`](evidence/hook-action-review-71cf855/unit-tests-rerun.xml)、[`unit-test-failures.json`](evidence/hook-action-review-71cf855/unit-test-failures.json) |
| 第一轮观察探针 | 记录三项运行问题及 schema 差距 | 模拟 SDK 与短测试窗口；输出观察值，不等同于正确性验收通过 | [`observations-first-pass.json`](evidence/hook-action-review-71cf855/observations-first-pass.json) |
| 第二轮定向验收 | 4 项均未满足正确行为断言，退出 1 | 复现规则停用、全局停用、compact 别名、未决执行协调 | [`acceptance-tests.xml`](evidence/hook-action-review-71cf855/acceptance-tests.xml)、[`observations-second-pass.json`](evidence/hook-action-review-71cf855/observations-second-pass.json) |

第一轮完整套件失败、单独复跑通过的用例：

- `every compact in a multi-step chain reacquires capacity and respects the limit`：`next compact did not start`。
- `waiting for compact capacity stops on cancel without leaking a slot`：`first compact did not start`。
- `waiting for compact capacity stops on foreign-input without leaking a slot`：`first compact did not start`。

第二轮的四项是仓库外编写的定向验收，不属于原仓库完整套件的新增回归统计，也不能与“98/101”相加汇总为一个总通过率。测试中权限 SDK 是 mock，未发送真实提示或命令到真实 Agent。

### 7.2 在仓库根目录复现

复现时，代码工作区必须处于受审查提交 `71cf855b196011bf07ac923fc0816cc684c77649`，并安装与该提交 package-lock 相符的依赖。`draft` 是文档分支，本身不等于受审查代码；若从该分支获取材料，应在独立工作区检出受审查提交，再将本证据目录复制到相同相对路径。使用支持 `node --import tsx` 的 Node 环境，输出目录必须存在；所有实际 Store 数据由脚本在系统临时目录创建并在结束时清理。

```sh
review_output="$(mktemp -d)"
HOOK_ACTION_REVIEW_OUTPUT="$review_output" node --import tsx draft/evidence/hook-action-review-71cf855/reproduce-first-pass.mts
HOOK_ACTION_REVIEW_OUTPUT="$review_output" node --import tsx --test --test-reporter=junit --test-reporter-destination="$review_output/acceptance-tests.xml" draft/evidence/hook-action-review-71cf855/reproduce-second-pass.test.mts
```

在当前基线，第一条探针退出 0 并输出观察值；第二条进程预期退出 1，表示四个正确行为断言未成立，不表示问题已修复或验收通过。两个脚本只使用模拟 SDK，不连接 daemon。归档版本将原脚本的绝对导入改为仓库相对导入，将输出变量改为 `HOOK_ACTION_REVIEW_OUTPUT`；没有改变模拟业务分支。

完整套件和指定失败项的复跑命令如下。它们是原 review 的复现说明，不表示本次文档归档重新运行了完整套件：

```sh
npm run typecheck
node --import tsx --test --test-reporter=junit --test-reporter-destination="$review_output/unit-tests.xml" tests/*.test.ts
node --import tsx --test --test-name-pattern="every compact in a multi-step chain|waiting for compact capacity" --test-reporter=junit --test-reporter-destination="$review_output/unit-tests-rerun.xml" tests/recovery.test.ts
```

### 7.3 本次归档的验证范围

本次归档已核对 Markdown 引用、源文件行号/摘录、JSON/XML 可解析性、证据哈希，并复跑验证两个相对路径复现脚本。归档前保存的报告保留原始内容，不以重新运行结果覆盖。脚本可移植复跑的结果单独记录在 [`portable-replay-verification.json`](evidence/hook-action-review-71cf855/portable-replay-verification.json)，不与原报告混记。

尚未验证真实 provider 在 compact 后是否重置会话上限、真实网络竞态、真实 daemon 重载、浏览器和原生客户端交互。因此本文是对指定代码基线的审查与模拟复现结论，不是线上行为或生产验收报告。

## 8. 证据目录与完整性

证据目录：[`draft/evidence/hook-action-review-71cf855/`](evidence/hook-action-review-71cf855/README.md)。

| 文件 | 用途 |
| --- | --- |
| `baseline.json` | 代码/设计提交、SDK 版本、范围和统计定义 |
| `design-baseline.md` | 设计提交中的原始文档快照 |
| `findings.json` | R1–R6、F1–F6 完整机器可读结论 |
| `observations-first-pass.json` | 第一轮运行与 schema 观察值 |
| `observations-second-pass.json` | 第二轮调用/提交事实与最终记录 |
| `typecheck.log`、`typecheck-result.json` | 第一轮类型检查输出与退出码 |
| `unit-tests.xml` | 第一轮 101 项测试的原始 JUnit |
| `unit-tests-rerun.xml`、`unit-test-failures.json` | 三个失败项的原始失败详情与独立复跑报告 |
| `acceptance-tests.xml` | 第二轮四项未通过的正确行为断言 |
| `reproduce-first-pass.mts` | 可相对路径运行的观察探针 |
| `reproduce-second-pass.test.mts` | 可相对路径运行的定向验收 |
| `portable-replay-verification.json` | 本次归档对脚本可移植性的独立验证 |
| `evidence-manifest.json` | 证据文件字节数与 SHA-256；不包含清单自身 |

后续若代码已变化，应先核对 `baseline.json` 的提交和源文件，再复跑并记录新的结果；不要将基线报告直接当成新版本结论。
