# 架构与设计说明

本文总结 Paseo Hook Actions 的模块划分、恢复状态机、防重并发控制与持久化设计，替代早期单功能阶段分开维护的旧版设计与实现文档。具体可配置能力与参数参考见 [HOOKS-ACTIONS.zh-CN.md](HOOKS-ACTIONS.zh-CN.md)。

## 1. 模块划分

| 目录 / 文件 | 职责 |
| --- | --- |
| `index.server.ts` | 注册 host 级设置、7 个 Paseo 生命周期 Hook（`turn.before/after`、`open.before`、`permission.before/after`、`close.after`、`archive.after`）、6 个状态/控制 RPC 与 Webhook 测试 RPC，并启动历史维护 |
| `server/controller.ts` | 失败触发筛选、错误与时间线关联、每 Agent worker、压缩并发槽位、恢复速率限制、手动重试/取消与重载恢复 |
| `server/recovery.ts` | 失败恢复状态机、超时与取消边界、时间线增量观察、发送前复核及有序动作链执行 |
| `server/hook-runner.ts`、`server/builtin-tools.ts` | 通用事件规则与启动规则执行器、成功链调度、`/hook-input` 来源凭据、通知额度预留、历史维护与持久去重账本，以及 5 个内置 Agent 工具注册（`session_context`、`hook_metadata_get`/`set`、`hook_notify`、`hook_status`） |
| `server/event-runtime.ts` | 派生事件运行时（`slowTurn`、`slowRequest`、`toolFailed`、`contextHigh`、`tripped`、`uncertain`）与权限请求快照校验 |
| `server/success-chain.ts`、`server/prompt-tracker.ts` | 成功后模型动作链执行、消息归属追踪与重载后核对 |
| `server/feedback.ts`、`server/targets.ts`、`server/metadata.ts` | 时间线备注、Webhook 正式投递与草稿连通性测试（`redirect: "manual"`，拒绝重定向，附加 `idempotency-key`）、MCP 连接解析、会话元数据读写 |
| `server/store.ts`、`server/paseo-session.ts`、`server/sdk-types.ts` | Zod journal schema、文件锁、原子持久化、恢复历史写入、Paseo SDK 适配，以及从 `@getpaseo/plugin/server` 派生服务端类型（保障无 `node_modules` 干净安装通过边界校验） |
| `shared/` | 跨端共享的 Zod 契约（`contracts.ts`）、规则与条件匹配（`rules.ts`、`conditions.ts`）、规则预设（`rule-presets.ts`）、内置工具目录（`builtin-tools.ts`）、事件目录（`event-catalog.ts`、`hook-actions.ts`、`action-bindings.ts`）、复用动作（`action-templates.ts`）、值来源与目标校验（`value-spec.ts`、`targets.ts`、`metadata.ts`）。注：客户端「预览匹配」需与服务端共用规则判定与模板渲染语义，因此纯函数匹配逻辑保留在 `shared/`，仅服务端使用的 `matchRecoveryRule` 置于 `server/recovery.ts`。 |
| `index.client.tsx`、`client/` | 设置屏（`settings.tsx`）、一键规则预设选择器（`rule-presets.tsx`）、规则/条件/动作/目标编辑器、中文化选项与悬浮说明（`select-copy.ts`、`select-tooltip.tsx`）、拖动手柄排序（`rule-order-control.tsx`）、Agent 面板与时间线渲染（`status.tsx`） |
| `client/settings-draft.ts`、`client/hook-editor-state.ts`、`client/status-classification.ts`、`client/webhook-test-guard.ts` | 表单草稿协调、规则筛选/复制与动作解绑、历史结果分类、Webhook 测试配置签名与迟到响应隔离 |
| `preview/`、`tests/` | 独立 H5 设置预览（不打包进插件）；单元测试、浏览器回归、无 `node_modules` 干净安装测试（`tests/install-smoke.ts`）与隔离 daemon 冒烟测试（`tests/daemon-smoke.ts`、`tests/fake-codex.mjs`） |

## 2. 默认失败恢复流程与状态机

内置默认规则监听 `agent.turn.after` 的 `failed` 结果，识别 Codex 的 `session_turn_limit_exceeded` 错误（支持结构化字段、嵌套 JSON 与封装文本），并在原会话内先发送 `/compact` 再提交一次接续提示：

`failed -> detected -> checking -> compact_dispatching -> compact_waiting -> settling -> resume_dispatching -> resume_waiting (或 awaiting_permission) -> recovered`

| 状态 | 含义 |
| --- | --- |
| `detected` / `checking` | 识别失败事件，核对开关、会话状态、错误与时间线游标 |
| `compact_dispatching` / `compact_waiting` | 先落盘发送标记，再向原会话发送一次 `/compact` 并等待非自动压缩完成事件 |
| `settling` | 默认 1 秒结算窗口（高级设置可调 500–5000 毫秒），捕获紧随压缩之后的错误或取消 |
| `resume_dispatching` / `resume_waiting` | 先落盘续执行标记，再发送接续提示并关联对应的用户消息与 turn ID |
| `awaiting_permission` | 续执行触发权限请求；默认恢复规则不会代为批准 |
| `recovered` / `accepted` | 关联的续执行轮次正常完成（或末步配置为 SDK 接收即结束） |
| `paused` | 条件变化、收到其他错误、用户取消或出现新输入时停止 |
| `uncertain` | 时间线断线、请求超时或投递结果无法确认；不自动重发 |
| `tripped` | 续执行再次触及轮次上限，或达到每小时恢复上限；熔断停止循环 |

## 3. 防重、并发与持久化

- **先写标记后发送**：在调用 `session.send`、Webhook 或权限应答前先持久化稳定 `deliveryId` / `messageId` 和执行记录。若调用超时或插件重载，记录保持待确认（`uncertain` / `pending`），绝不盲目重发。
- **串行与文件锁**：同一 Agent 维度在进程内串行排队，并配合 `0600` PID 文件锁避免跨进程并发写 journal（检测陈旧 PID 自动清理）。
- **压缩并发槽位**：默认全局最多 2 个并发压缩，每个 `compact` 步骤单独申请槽位，在压缩结算或异常退出时立即释放，不占用后续提示等待时间。
- **私有存储与权限**：数据保存在 `$PASEO_HOME/plugin-data/paseo-turn-limit-recovery/`，目录权限 `0700`，文件通过临时文件 `fsync` + 原子 `rename` 写入，权限 `0600`。恢复 journal、展示历史、消息回执与 Hook 去重账本分别承担当前状态、展示、归属核对与幂等职责；展示记录裁剪不会删除恢复 journal 的防重状态。
- **隐私边界**：日志保存规则快照与选定的请求业务字段（命令、路径、URL、选项摘要），不保存完整聊天记录、原始权限输入对象或解析后的连接凭据。

### 3.1 历史保留与去重账本

`HookRunner` 在插件启动约 60 秒后扫描，之后每轮完成约 6 小时再扫描；不依赖用户打开历史面板。`stop()` 清除定时器、取消排队和争锁等待，并等待已启动任务结束。

| 数据 | 保留与清理策略 |
| --- | --- |
| `hooks/<agentHash>/runs/` | 非保护终态按开始时间排序，保留最新 100 条且 `updatedAt` 在 30 天内的记录；`pending`、`uncertain`、`model.pending` 及有效消息回执引用的执行不参与裁剪 |
| `history/<agentHash>/` | 恢复展示历史独立应用同样的 100 条与 30 天交集；保留 `pending`、`uncertain` 记录，幂等依据仍在恢复 journal |
| `hooks/<agentHash>/messages/` | 按文件修改时间清理超过 7 天的回执；仍关联 `pending`、`uncertain` 或 `model.pending` 的回执受保护 |
| `hooks/<agentHash>/dedup.json` | 在删除 Hook 详细日志前，原子保存执行 ID、规则 ID、事件与时间；不随展示历史过期，执行前查询可阻止旧事件重放 |

每个会话的维护使用独立的进程内队列与跨进程文件锁，在锁内读取、合并和写入账本，再删除详细记录。排队者取消会立即结束自身等待，同时保留后续任务对前驱的顺序。

只有账本不存在（`ENOENT`）时才按空账本处理。读取、JSON 或结构校验失败会阻止依赖该账本的执行，并在任何历史/回执删除前停止该会话的维护；单个会话失败不阻止其他会话清理。历史列表读取容忍维护期间文件消失，仍只返回最新 20 条有效记录。

## 4. 编辑草稿、Webhook 测试与结果展示

- **保存边界**：弹窗「应用到草稿」不持久化，最终「保存规则」才写入。内联步骤保留稳定 `stepId`；从已保存动作转为内联时深拷贝当前参数并移除引用，不改动作库。规则副本默认停用，ID 避开两类规则及保留的高版本条目。筛选仅改变可见列表，排序位置始终基于完整列表；有筛选时禁用拖动，仍可轻点或用键盘选择位置。
- **设置协调**：压缩等待与高级执行保护分别维护草稿和保存基线。高级参数按字段比较本地、基线与远端：未改字段接收远端，远端追平本地时清除未保存标记，仅同字段发生不同修改时保留冲突。「采用最新值」只替换冲突字段，保存使用当前修订和合并后的其他值。
- **Webhook 测试**：`targets.test-webhook` 校验草稿，使用与正式投递一致的方法、JSON 请求体、环境变量与 Header 解析，并拒绝 3xx。返回状态码、耗时和固定分类的网络错误，不回显连接凭据。客户端配置签名区分空请求体、JSON `null` 与无效 JSON；配置变化和新请求会使旧结果或迟到响应失效。设置存储 v9 迁移对旧目标 Header 按大小写不敏感的最后项覆盖语义归一化，再执行重复名称校验。
- **展示语义**：历史面板区分真正完成、SDK 已接收、人工解除、结果未知及请求已结束，并按该分类筛选；`settled` 不直接等同动作成功。预览匹配只运行共享匹配与参数解析，常用字段优先，其他事件字段折叠并提供工作区快速选择。

## 5. 已知边界

- 第三方供应商在 `/compact` 后是否重置 100 轮计数尚未实测验证；压缩完成只代表 Paseo 时间线收到完成事件，若继续触发上限则直接 `tripped` 停止。
- Paseo SDK 目前没有“仅在会话空闲时原子发送”的条件式 API，状态检查与实际发送之间存在极短窗口竞态；插件通过队列发送并在观察期持续核对外部输入来降低风险。
- 浏览器回归基于 `preview/` 的 H5 适配层，不等同于原生桌面/移动端实机视觉验收。
