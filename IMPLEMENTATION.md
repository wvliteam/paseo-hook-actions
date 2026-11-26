# 实现说明

## 规则化实现

shared/rules.ts 集中定义规则 schema、默认规则和匹配函数；shared/conditions.ts 定义条件组与运算符。Controller 按列表顺序选择第一条启用且匹配的规则。runRecovery 逐步执行最多 8 步动作链，每步确认完成后才进入下一步：command 当前仅支持 compact，prompt 与 continue 向原会话发送配置文本并观察对应回合，continue 预填接续任务提示。旧 providers/trigger 格式仍兼容。

settings schema 为版本 2，migratePreferences 将 v1 allowedProviders 转入默认规则并保留原有开关和限制。规则为空列表表示不自动匹配任何错误。journal 的可选 rule 字段兼容旧记录，并保存新 incident 的规则快照，包括配置提示。任何消息发送后发生未知错误都记为 uncertain，包括不执行 compact 的路径。

设置屏提供可视化规则列表、搜索、启停筛选、AND/OR 条件构建器、动作增删与上移、只读表达式预览、校验、显式保存和载入默认规则。桌面表格和紧凑卡片均显示优先级与单个六点排序手柄，手柄触控区域为 48×48。PanResponder 在手柄内处理长按与拖动，测量可见行位置并按行中心选择落点；松手后按规则 ID 插入完整列表，取消或上下文变化时撤销拖动。手机手势约 350 毫秒后激活，提前滑动不会排序，桌面鼠标拖动直接激活。轻点或键盘激活手柄打开完整列表的位置选择器，支持不拖动排序和移动筛选隐藏的优先级。只有一条规则时禁用手柄。草稿保存使用开始编辑时的完整设置与 revision；并发修改会拒绝保存并保留草稿。运行中删除、关闭或修改当前规则时暂停后续动作。

Controller 提供同步的压缩槽位申请及幂等释放函数。runRecovery 在每次 compact 前等待槽位，同时检查取消、外部输入、设置与会话状态；压缩和结算窗口确认结束后在 finally 中释放。prompt/continue 不占槽，动作链中的下一次 compact 需重新申请；失败、取消和超时路径也通过 finally 释放已取得的槽位。

每次实际发送前重新核验全局开关与命中规则的完整快照，覆盖命令能力查询和 journal 写入期间的规则变化。provider 字段沿用 v1 的非空字符串列表校验，以保留旧设置接受的数量、长度和拼写。

journal 的可选 lastFailure 保存失败 turn ID、输入序号、错误码及错误文本哈希，不保存错误正文。手动重试先关联当前 provider、时间线 epoch、最近用户或 agent 输入及错误摘要，再复用结构化错误码；恢复提示对应的 agent_message 没有 turn ID 时，使用已关联的 resumeTurnId。旧 journal 缺少该字段时仍可读取并按文本匹配。

配置格式及示例见 [RULES.md](RULES.md)。以下 compact 细节对应默认规则。

## 模块划分

| 文件 | 职责 |
| --- | --- |
| index.server.ts | 注册 host-scoped 设置、agent.turn.after hook、状态/重试/取消 RPC；创建 Store 与 Controller |
| server/controller.ts | 触发筛选、错误和时间线关联、每 agent worker、并发槽位、速率限制、journal 去重、手动操作与重载协调 |
| server/recovery.ts | 状态机、超时和取消边界、时间线观察、发送前检查、compact 与续执行的序列控制 |
| server/store.ts | Zod journal schema、文件锁、私有目录、原子持久化、记录列表和过期清理 |
| server/paseo-session.ts | 将 Paseo agent SDK 映射到 recovery 的 Session 接口；发送 agent 消息并投影状态 |
| server/types.ts | 生命周期事件、时间线页面和 Session 抽象类型 |
| shared/error.ts | 识别结构化或封装文本中的 session_turn_limit_exceeded |
| shared/contracts.ts | 状态/设置 Zod schema、RPC contract、状态文案及设置默认值 |
| index.client.tsx | 注册设置页、agent panel、时间线 renderer、slash commands 和 Command Center action |
| client/settings.tsx | 自动规则总开关和可视化规则编辑器 |
| client/rule-builder.tsx | 可视化 AND/OR 条件、动作链编辑和表达式预览 |
| client/rule-order-control.tsx、client/rule-order.ts | 拖动手柄、行测量与落点反馈、按 ID 插入完整规则列表 |
| client/status.tsx | agent 状态面板及时间线状态行 |
| tests/recovery.test.ts | 错误识别、恢复状态机、停止条件和 journal 行为测试 |
| tests/daemon-smoke.ts、tests/fake-codex.mjs | 隔离 Paseo daemon 与假 Codex app-server 的集成验证 |

## 运行时流程

1. agent.turn.after hook 把失败事件交给 Controller。Controller 仅接受 failed outcome 中命中启用规则的错误，并排除后台 agent。默认规则识别轮次上限错误。
2. Controller 获取 agent 快照和尾部时间线，确认最近用户消息与失败 turn 对得上，检查设置、错误字段、状态、权限、provider、配置摘要和 compact 命令可用性。使用事件 turn ID 优先关联；缺少时以时间线错误条目辅助核对。
3. 通过 Store 获得 agent 锁，写入 incident journal 和 compact message ID，再开始观察 timeline 和 turn lifecycle。compact dispatch 前再次核对状态与设置。
4. compact 步骤取得并发槽位后，Session.send("/compact", messageId) 向原 agent 提交 provider 原生命令。插件等待非自动 compaction completed 时间线项。结束后保留 1 秒结算窗口，允许紧随其后的 failed/canceled 事件到达；出现错误或取消则暂停。离开该步骤即释放槽位。
5. compact 完成后再次检查 agent idle、配置与时间线，再提交规则中配置的续执行提示。提示的 user timeline entry 和下一次 turn_started 事件用于关联续执行 turn。
6. 等待关联 turn 完成、失败、取消、权限请求或超时。完成转 recovered；再次出现轮次上限转 tripped；其他错误转 paused；无法确认时转 uncertain。

Live timeline 观察与增量 refetch 同时使用，以覆盖订阅前后产生的事件。遇到 gap、epoch 替换、stale cursor、subscription 恢复或读取失败时按不确定处理。事件队列超过保留窗口也会丢失并触发停止保护。

## 持久化与状态投影

每个 agent 一个 SHA-256 命名的 JSON journal。journal 包含 schema version、agent/provider、incident 和失败 turn 标识、epoch/sequence、配置 hash、两条待发消息的稳定 ID、发送时间、续执行关联 turn、恢复次数、去重 hash、阶段与原因。不会写入聊天正文或凭证；会保存规则配置中的续执行提示。

写入先创建 0600 临时文件并 fsync，再 rename 替换目标文件；Unix 平台额外 fsync 目录。数据目录以 0700 创建。agent 锁文件以 0600 创建并记录 PID，发现锁进程已退出时清理陈旧锁。

Controller 第一次连接 Paseo 时 reconcile 未完成 journal：有 compactSentAt 或 resumeSentAt 的记录改为 uncertain，否则改为 paused，并发布最新状态，不重放消息。完成或 paused 记录超过 30 天会在 list 时清理；uncertain 与 tripped 记录保留供检查。

状态通过两个 best-effort 投影向用户显示：插件专属的 agent metadata 键，以及 ID 固定为 recovery-status 的插件 timeline row。投影失败只影响展示，不会重新提交 compact 或提示。

## 设置和界面

设置 schema 默认值：

| 设置 | 默认值 | 当前设置页 |
| --- | ---: | --- |
| enabled | true | “插件设置”中的“启用自动规则”总开关 |
| rules | 默认 Codex compact-first 规则 | 可视化条件、动作链与规则优先级编辑器 |
| compactTimeoutMs | 120000（2 分钟） | 内部保护，不提供编辑入口 |
| settleWindowMs | 1000（1 秒） | 不可编辑 |
| resumeObservationTimeoutMs | 600000（10 分钟） | 内部保护，不提供编辑入口 |
| maxRecoveriesPerHourPerAgent | 3 | 内部保护，不提供编辑入口 |
| maxConcurrentCompactions | 2 | 不可编辑 |

Settings 使用 scope: host 保存。“规则配置”页仅暴露自动规则总开关和规则编辑器；移除超时与恢复次数控件不更改 settings schema 或版本，已有保护参数继续使用，保存开关或规则时保留这些字段。Agent panel 调用 recovery.inspect、recovery.retry、recovery.cancel；slash commands 分别是 /turn-limit-status、/turn-limit-retry、/turn-limit-cancel。所有 RPC 只传 agent ID，实际 agent 操作留在 daemon 端执行。

## 验证

运行：npm run typecheck、npm test、npx tsx tests/daemon-smoke.ts。

单元测试覆盖条件匹配、动作链、防重、取消、发送前规则变更、重启后的结构化错误码手动重试、旧证据失效和 v1 provider 设置迁移。并发回归检查压缩槽位不会被后续提示占用、每个压缩步骤重新遵守上限及退出时释放。Smoke test 使用隔离 daemon 和 fake Codex app-server，检查默认规则仅发送一次原生 compact 和一次续执行提示，不访问真实供应商网络。测试结果以当前版本实际执行的报告为准。

## 已知限制

- 真实第三方供应商达到 100 次后，执行 compact 是否重置该供应商的计数尚未验证。供应商若继续返回该错误，插件只会停止并显示 tripped。
- Paseo SDK 没有带条件的原子 send。状态检查和消息提交之间存在小的并发竞态；queue 语义避免打断已启动 turn，但不能完全消除外部输入并发。
- SDK 回执与时间线事件不能为每个请求提供强事务保证。发送前写入 journal 是有意的保守策略：插件重载或超时可能把尚未实际送达的操作也标为 uncertain，以避免重复执行。
- 状态 timeline row 依赖插件 renderer；agent metadata 是另一个展示投影。若投影失败，可通过 agent panel 的状态 RPC 和插件日志继续诊断。
- 默认规则只对 provider ID 为 codex 的前台 agent 自动处理，其他 provider 可通过规则配置，且不 fork 或创建新会话。
