# 架构与设计说明

本文总结 Paseo Hook Actions 的模块划分、恢复状态机、防重并发控制与持久化设计，替代早期单功能阶段分开维护的旧版设计与实现文档。具体可配置能力与参数参考见 [HOOKS-ACTIONS.zh-CN.md](HOOKS-ACTIONS.zh-CN.md)。

## 1. 模块划分

| 目录 / 文件 | 职责 |
| --- | --- |
| `index.server.ts` | 注册 host 级设置、7 个 Paseo 生命周期 Hook（`turn.before/after`、`open.before`、`permission.before/after`、`close.after`、`archive.after`）与 6 个状态/控制 RPC |
| `server/controller.ts` | 失败触发筛选、错误与时间线关联、每 Agent worker、压缩并发槽位、恢复速率限制、手动重试/取消与重载恢复 |
| `server/recovery.ts` | 失败恢复状态机、超时与取消边界、时间线增量观察、发送前复核及有序动作链执行 |
| `server/hook-runner.ts`、`server/builtin-tools.ts` | 通用事件规则与启动规则执行器、成功链调度、`/hook-input` 来源凭据、通知额度预留与 5 个内置 Agent 工具注册（`session_context`、`hook_metadata_get`/`set`、`hook_notify`、`hook_status`） |
| `server/event-runtime.ts` | 派生事件运行时（`slowTurn`、`slowRequest`、`toolFailed`、`contextHigh`、`tripped`、`uncertain`）与权限请求快照校验 |
| `server/success-chain.ts`、`server/prompt-tracker.ts` | 成功后模型动作链执行、消息归属追踪与重载后核对 |
| `server/feedback.ts`、`server/targets.ts`、`server/metadata.ts` | 时间线备注、Webhook 投递（`redirect: "error"` 与 `idempotency-key`）、MCP 连接解析、会话元数据读写 |
| `server/store.ts`、`server/paseo-session.ts`、`server/sdk-types.ts` | Zod journal schema、文件锁、原子持久化、30 天历史清理、Paseo SDK 适配，以及从 `@getpaseo/plugin/server` 派生服务端类型（保障无 `node_modules` 干净安装通过边界校验） |
| `shared/` | 跨端共享的 Zod 契约（`contracts.ts`）、规则与条件匹配（`rules.ts`、`conditions.ts`）、规则预设（`rule-presets.ts`）、内置工具目录（`builtin-tools.ts`）、事件目录（`event-catalog.ts`、`hook-actions.ts`、`action-bindings.ts`）、复用动作（`action-templates.ts`）、值来源与目标校验（`value-spec.ts`、`targets.ts`、`metadata.ts`）。注：客户端「预览匹配」需与服务端共用规则判定与模板渲染语义，因此纯函数匹配逻辑保留在 `shared/`，仅服务端使用的 `matchRecoveryRule` 置于 `server/recovery.ts`。 |
| `index.client.tsx`、`client/` | 设置屏（`settings.tsx`）、一键规则预设选择器（`rule-presets.tsx`）、规则/条件/动作/目标编辑器、中文化选项与悬浮说明（`select-copy.ts`、`select-tooltip.tsx`）、拖动手柄排序（`rule-order-control.tsx`）、Agent 面板与时间线渲染（`status.tsx`） |
| `preview/`、`tests/` | 独立 H5 设置预览（不打包进插件）；单元测试、浏览器回归、无 `node_modules` 干净安装测试（`tests/install-smoke.ts`）与隔离 daemon 冒烟测试（`tests/daemon-smoke.ts`、`tests/fake-codex.mjs`） |

## 2. 默认失败恢复流程与状态机

内置默认规则监听 `agent.turn.after` 的 `failed` 结果，识别 Codex 的 `session_turn_limit_exceeded` 错误（支持结构化字段、嵌套 JSON 与封装文本），并在原会话内先发送 `/compact` 再提交一次接续提示：

`failed -> detected -> checking -> compact_dispatching -> compact_waiting -> settling -> resume_dispatching -> resume_waiting (或 awaiting_permission) -> recovered`

| 状态 | 含义 |
| --- | --- |
| `detected` / `checking` | 识别失败事件，核对开关、会话状态、错误与时间线游标 |
| `compact_dispatching` / `compact_waiting` | 先落盘发送标记，再向原会话发送一次 `/compact` 并等待非自动压缩完成事件 |
| `settling` | 1 秒结算窗口，捕获紧随压缩之后的错误或取消 |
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
- **私有存储与权限**：数据保存在 `$PASEO_HOME/plugin-data/paseo-turn-limit-recovery/`，目录权限 `0700`，文件通过临时文件 `fsync` + 原子 `rename` 写入，权限 `0600`。已终结记录（`recovered`、`accepted`、`paused`）超过 30 天自动清理，`uncertain` 与 `tripped` 保留供人工检查。
- **隐私边界**：日志保存规则快照与选定的请求业务字段（命令、路径、URL、选项摘要），不保存完整聊天记录、原始权限输入对象或解析后的连接凭据。

## 4. 已知边界

- 第三方供应商在 `/compact` 后是否重置 100 轮计数尚未实测验证；压缩完成只代表 Paseo 时间线收到完成事件，若继续触发上限则直接 `tripped` 停止。
- Paseo SDK 目前没有“仅在会话空闲时原子发送”的条件式 API，状态检查与实际发送之间存在极短窗口竞态；插件通过队列发送并在观察期持续核对外部输入来降低风险。
- 浏览器回归基于 `preview/` 的 H5 适配层，不等同于原生桌面/移动端实机视觉验收。
