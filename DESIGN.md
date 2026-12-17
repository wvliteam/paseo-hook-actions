# 架构与设计说明

本文总结 Paseo Hook Actions 的模块划分、恢复状态机、防重并发控制与持久化设计，替代早期单功能阶段分开维护的旧版设计与实现文档。具体可配置能力与参数参考见 [HOOKS-ACTIONS.zh-CN.md](HOOKS-ACTIONS.zh-CN.md)。

## 1. 模块划分

| 目录 / 文件 | 职责 |
| --- | --- |
| `index.server.ts` | 注册 host 级设置、7 个 Paseo 生命周期 Hook（`turn.before/after`、`open.before`、`permission.before/after`、`close.after`、`archive.after`）、状态/控制、历史游标分页及 Webhook 测试 RPC，并启动历史维护 |
| `server/controller.ts` | 失败触发筛选、错误与时间线关联、每 Agent worker、压缩并发槽位、恢复速率限制、手动重试/取消与重载恢复 |
| `server/recovery.ts` | 失败恢复状态机、超时与取消边界、时间线增量观察、发送前复核及有序动作链执行 |
| `server/hook-runner.ts`、`server/builtin-tools.ts` | 通用事件与启动动作编排、成功链调度、`/hook-input` 来源凭据、通知额度预留，以及 5 个内置 Agent 工具注册（`session_context`、`hook_metadata_get`/`set`、`hook_notify`、`hook_status`） |
| `server/history-reader.ts`、`server/history-maintenance.ts`、`server/history-ledger.ts` | 历史缓存与游标分页、保留策略与周期维护、永久去重事实与格式迁移 |
| `server/rollback-compat.ts` | 停机时显式验证/导出旧版可读的去重账本与自动轮次标记；默认只检查，保留原账本备份与聚合索引 |
| `server/settings-state.ts` | 协调规则与命名动作两个设置源。动作库暂时不可读时沿用最后一次有效快照；整个库因版本过高冻结时不再沿用。若仍无法核验任一启用规则的命名动作依赖，本次整份有效设置不可用，暂停自动规则，避免低优先级规则接管。停用规则和未使用的链不触发此暂停；动作库可读且确认条目缺失或不可用时，只隔离受影响的规则 |
| `server/event-runtime.ts` | 派生事件运行时（`slowTurn`、`slowRequest`、`toolFailed`、`contextHigh`、`tripped`、`uncertain`）与权限请求快照校验 |
| `server/success-chain.ts`、`server/prompt-tracker.ts` | 成功后模型动作链执行、消息归属追踪与重载后核对 |
| `server/feedback.ts`、`server/targets.ts`、`server/metadata.ts` | 时间线备注、Webhook 正式投递与草稿连通性测试（`redirect: "manual"`，拒绝重定向，附加 `idempotency-key`）、MCP 连接解析、会话元数据读写 |
| `server/store.ts`、`server/paseo-session.ts`、`server/sdk-types.ts` | Zod journal schema、文件锁、原子持久化、恢复历史写入、Paseo SDK 适配，以及从 `@getpaseo/plugin/server` 派生服务端类型（保障无 `node_modules` 干净安装通过边界校验） |
| `shared/` | 跨端共享的 Zod 契约（`contracts.ts`）、规则与条件匹配（`rules.ts`、`conditions.ts`）、规则预设（`rule-presets.ts`）、内置工具目录（`builtin-tools.ts`）、事件目录（`event-catalog.ts`、`hook-actions.ts`、`action-bindings.ts`）、复用动作（`action-templates.ts`）、值来源与目标校验（`value-spec.ts`、`targets.ts`、`metadata.ts`）。注：客户端「预览匹配」需与服务端共用规则判定与模板渲染语义，因此纯函数匹配逻辑保留在 `shared/`，仅服务端使用的 `matchRecoveryRule` 置于 `server/recovery.ts`。 |
| `index.client.tsx`、`client/` | 设置屏（`settings.tsx`）、独立执行保护表单（`execution-guards.tsx`）、弹窗（`settings-modals.tsx`）、共享动作链管理与绑定、规则/条件/动作/目标编辑器、选项与悬浮说明、排序、Agent 面板与时间线渲染 |
| `client/host-i18n.tsx`、`client/i18n.tsx`、`shared/i18n*.ts` | 使用固定 SDK 0.17.4 的语言订阅和注册消息引用，为各 surface 提供独立语言上下文；显示标签翻译与用户参数分开组合 |
| `client/settings-draft.ts`、`client/hook-editor-state.ts`、`client/status-classification.ts`、`client/webhook-test-guard.ts` | 表单草稿协调、规则筛选/复制与动作解绑、历史结果分类、Webhook 测试配置签名与迟到响应隔离 |
| `shared/rule-explanation.ts`、`client/rule-explanation.tsx` | 基于当前样例解释共享匹配器的结果，保留失效引用以供排查，区分首条命中与独立到期 |
| `shared/execution-classification.ts`、`shared/history-filter.ts`、`server/step-duration.ts` | 复用执行状态分类，按开始时间和筛选条件分页，按现有写入边界保存步骤耗时 |
| `client/history-controls.tsx`、`client/history-diagnostics.ts` | 本地时间范围解析、筛选与诊断摘要的字段白名单 |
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
- 同一 Agent 的任务在进程内**串行排队**，跨进程通过 `0600` PID 文件锁避免并发写 journal。探测 PID 时，进程已退出（`ESRCH`）则回收锁。由于锁目录仅限当前用户访问，插件沿用原有约定，将 `EPERM` 视为其他用户复用了 PID，也会回收锁。
- **Linux 进程启动标记**来自 `/proc/<pid>/stat`，新锁将它保存在 `processStartId` 中，并保留 `processStartedAt` 供旧版读取。若 PID 探测成功且锁有启动标记，只有重新读取的标记与记录不同时才回收锁。读取失败时保留锁，不再用系统时钟推断 PID 复用。
- **没有启动标记的锁**使用时间判断。插件将当前进程的启动时间或 `ps` 查到的其他进程启动时间与锁中的时间记录对照。纯 PID 锁以文件修改时间作为加锁时间。若可用证据相互矛盾，则保留锁。若无法查询其他进程的启动时间（包括 Windows），且锁中也没有记录进程启动时间，才根据加锁时间是否早于系统启动时间判断。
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
| `hooks/<agentHash>/notify-*.json` | 通过 `dedup.json` 校验后，在与限频预留相同的文件级队列及跨进程锁内，清理超过 2 小时且滑动窗口内时间戳均已过期（≥ 1 小时）的计数文件；文件正被其他进程占用时暂缓该文件清理 |
| `hooks/<agentHash>/automatic-turns/` | 超过 90 天且未被保留执行或 `model.pending` 引用的合法标记，先持久归并到 `automatic-turns-index.json`，成功后才删除单文件；坏或未知标记保留 |
| `hooks/<agentHash>/automatic-turns-index.json` | 永久保留已归并的 turn hash，防止旧自动轮次重放；属于防重事实，不是可删除的显示缓存 |
| `events/requests/` | 定期维护清理超过 30 天的已结束（`done: true`）请求，也清理超过 30 天、可确定所属会话已不存在的未完成请求。关闭、归档、查询失败或身份不明时保留。删除前检查同一请求的队列，已有后续事件时保留文件。权限结果若在异步删除期间到达，优先读取磁盘上的新记录，仅当文件已不存在时才沿用本进程中删除前核验过的字段。请求清理不阻塞提醒和观察器的恢复 |
| `events/reminders/` | 有打开代次的提醒按会话、事件、请求或轮次及打开代次存储。读取打开标记失败时保留已有文件，新提醒暂存于内存，不生成无代次文件。新版打开标记明确要求代次匹配，避免重开后再重启时恢复无代次的旧提醒；仅重启而未重新打开的旧会话仍可恢复原提醒 |
| `events/`（`reminders/`、`usage/`、`opens/`） | 仅清理超过 30 天且确认会话不活跃、无内存定时器/观察者的状态文件 |
| `hooks/<agentHash>/dedup.json` | 在删除 Hook 详细日志前，原子保存执行 ID→获胜规则 ID；v2 去掉不参与判断的事件与时间，兼容读取并维护迁移旧格式；不随展示历史过期 |

每个会话的维护使用独立的进程内队列与跨进程文件锁，在锁内读取、合并和写入账本，再删除详细记录。排队者取消会立即结束自身等待，同时保留后续任务对前驱的顺序。

未完成请求的字段快照承担迟到权限回调的规则匹配依据，没有确定的最晚回调期限时不能仅按年龄删除，因此始终未收到处理结果的请求会长期保留。已有快照为空、请求来源字段无效或与回调 ID 不符，或者快照缺失且无法确认会话活跃时，权限处理回调只结算已有权限执行状态，不根据缺失字段降级匹配兜底规则；已确认活跃会话仍支持未观察到初始请求时的结果事件。

新提醒无法读取打开标记时，保留首次等待的起点与匹配字段，30 秒后重试，刷新设置也会重新检查。先前不可读的标记若已消失或其写入时间晚于事件起点，则放弃这次提醒，不把它当成旧版无代次提醒。投递前仍需核验代次、会话状态与待处理的请求或轮次。关闭、重开、请求解决、轮次结束或运行时停止会取消相应重试。标记恢复前若 daemon 退出，尚未绑定代次的新提醒不会跨进程保留。

恢复已持久化的提醒时，如果暂时读不到设置，保留提醒文件并在 30 秒后自动重新读取，核验提醒文件、会话代次及当前规则；不会因此重发已提交的动作。

提醒文件按打开代次隔离，但执行按会话、事件、请求或轮次 ID、规则 ID 去重。交互式打开也可能是恢复或刷新，不能据此认定同一 ID 是新请求。升级不改执行键：先检查以请求或轮次 ID 为键的旧回执是否命中同一规则，再检查逐规则执行记录；两次查询都涵盖已裁剪历史的去重账本。

只有账本不存在（`ENOENT`）时才按空账本处理。读取、JSON 或结构校验失败会阻止依赖该账本的执行，并在任何历史/回执删除前停止该会话的维护；单个会话失败不阻止其他会话清理。精确去重事实仍随不同 ID 增长，整个紧凑账本的写入仍是 O(N)；没有宿主重放期限或低水位时，不按任意 TTL 或容量删除事实。

历史列表通过独立 `.history-index/` 文件指纹索引（mtime/ctime/size/inode）及内存缓存减少内容读取，v2 校验和检测意外的元数据修改，格式、schema 或校验和错误时从源记录重建。校验和不是抗篡改签名；「重新读取原始记录」可显式绕过两级缓存。每次仍 O(N) 枚举和 stat，首次无索引可能全量解析；当前测量没有支持增加后台索引的必要。新 `hooks.history-page` 以稳定 startedAt 和来源/文件名游标持续分页，没有累计 200 条上限，每页 1–200、默认 20；旧 `hooks.history(limit)` 保留数组返回。游标分页不是事务快照，刷新从当前第一页读取。

`preferences.version` 保持为 9。只有 Webhook 目标显式设置 `allowPrivateNetwork: true` 时，规则设置顶层的 `definitionVersion` 才升至 v3。规则、共享动作链和动作模板的条目版本仍为 v1/v2。各版本的读写行为见 [版本迁移与兼容性](RULES.md#5-版本迁移与兼容性)。

回滚永久账本格式需要停止 daemon，运行 `server/rollback-compat.ts` 导出旧 map 与自动轮次单文件，并保留 v2 备份及聚合索引。配置降级需要另行移除新版能力。具体命令与兼容占位语义见 [回滚磁盘格式](RULES.md#51-回滚磁盘格式)。

### 3.2 历史查询与缓存基准

每个历史目录在读取完成后最多缓存 201 条完整记录，优先保留当前请求的记录和一个翻页探测项。目录仍保留所有文件的指纹和可用筛选字段。筛选在排序前剔除已确定不匹配的候选，旧索引缺少字段时仍读取原文核验。完整记录被逐出后，下次命中需重读。此限制只影响内存缓存，不会删除历史、归属信息或去重事实。无索引冷读期间的临时内存仍随记录数增长。

运行 `npm run bench:history` 可在临时目录生成每会话 100、1,000、10,000 条待核对记录。两类目录各占一半，每条包含约 1 KiB 的原因文本。输出 JSON 行记录首次无索引读取、热读、第二页、精确筛选、重新加载磁盘索引和双会话并发耗时，以及永久去重账本写入、追加耗时和文件字节数。热读、第二页、精确筛选、并发各取五次中位数，其他耗时为单次测量。heapDelta 为首个会话冷读前后显式 GC 后的堆增量，单位为字节。冷读指应用索引和内存缓存为空，操作系统可能已缓存文件。基准不设机器相关的通过阈值。

## 4. 编辑草稿、Webhook 测试与结果展示

规则列表按草稿、动作链、动作模板、保留标识和语言缓存行数据。展示与搜索共用条件摘要和动作标签，连续输入仅匹配预先生成的检索文本。原始索引跟随每行保留，过滤不改变排序语义。

- **保存边界**：弹窗「应用到草稿」不持久化，最终「保存规则」才写入。内联步骤保留稳定 `stepId`；从已保存动作转为内联时深拷贝当前参数并移除引用，不改动作库。规则副本默认停用，ID 避开两类规则及保留的高版本条目。失败规则与事件规则的撤销删除均按当前两类规则和保留 ID 检查冲突；冲突时保留撤销项。筛选仅改变可见列表，排序位置始终基于完整列表；有筛选时禁用拖动，仍可轻点或用键盘选择位置。
- **设置协调**：压缩等待与高级执行保护分别维护草稿和保存基线。高级参数按字段比较本地、基线与远端：未改字段接收远端，远端追平本地时清除未保存标记，仅同字段发生不同修改时保留冲突。「采用最新值」只替换冲突字段，保存使用当前修订和合并后的其他值。
- **Webhook 目标校验**区分读取和编辑。读取时保留旧 URL 和规则的 `enabled`，编辑器保存时严格校验新增或修改的目标。`resolveShortcutSettings` 在解析动作引用时排除指向违规目标的整条规则。`server/targets.ts` 构造请求时再次调用 `webhookUrlIssue`，静态检查 URL 中的凭据、IP 字面量和主机名，不查询 DNS。修复流程见 [旧 Webhook 目标升级](RULES.md#旧-webhook-目标升级)。
- **Webhook 测试** `targets.test-webhook` 与正式投递共用七种方法及 JSON/文本/表单正文构造，GET/HEAD 无正文。环境变量、Header、幂等键及拒绝 3xx 的语义一致。返回状态码、耗时和固定分类的网络错误，不回显连接凭据。客户端配置签名包含私有网络访问开关与正文格式，并区分空正文、JSON `null` 与无效 JSON。配置变化和新请求会使旧结果或迟到响应失效。设置存储 v9 迁移对旧目标 Header 按大小写不敏感的最后项覆盖语义归一化，再执行重复名称校验。
- **展示语义**：历史面板区分真正完成、SDK 已接收、人工解除、结果未知及请求已结束，并按该分类筛选。`settled` 不直接等同动作成功。筛选先于分页，游标绑定会话、筛选条件与稳定排序位置。旧版无筛选游标继续可用。历史索引可附带规则标识、事件和状态分类，缺少这些字段时从原记录读取并补齐。预览匹配只运行共享匹配与参数解析，常用字段优先，其他事件字段折叠并提供工作区快速选择。

### v0.1.8 的一致性约束

- 直接新增以同一份配置快照提供内容与修订号，提交前在最新快照上追加并重新校验。已有草稿和替换导入保留原始修订。未保存状态由当前草稿与基线的差异计算。
- 分页的 `partial` 是可选字段。单文件 stat 或内容读取在重试一次后仍失败时，合并两类目录的可读行，返回 `partial: true` 和 `nextCursor: null`。界面提示刷新。文件已删除或 JSON 无效按原策略跳过，旧数组接口格式不变。
- 维护任务先核验模型占用和 Hook 执行记录，再检查回执。未识别的执行版本会中止该会话本轮维护，保留消息回执和自动轮次标记。其他会话仍可独立清理。

### 4.1 首次设置与判定观察

体检 RPC（`shared/setup-health.ts`、`server/setup-health.ts`）只读 daemon 的有效配置和总开关，不探测网络或发送测试通知。连接名来自宿主，不从 daemon 路径推测。首条备注规则限定在一个工作区，追加到规则列表并定位高亮，仍走普通草稿、修订校验、显式保存和单独启用流程。优先级提示只基于合成样例已有的证据，不猜测实际引擎或缺失字段。

真实事件观察独立于执行 journal 和去重账本。`hooks.observe-rules`（`shared/rule-observation.ts`、`server/rule-observation.ts`）按会话读、开始或停止：默认关闭，5 分钟过期，单 daemon 同时最多 8 个会话；每窗最多 50 条判定、每关联事件至多 8 条，另外保留最多 12 个可试算样本。窗口标识和匿名关联号将异步结果限制在同一代次，不能把无关联终态并入临近事件。前端只在已知活跃窗口对读取失败按 0.5、1、2 秒退避，忽略已停止、过期或换会话后的旧结果。

诊断分支只记录脱敏原因码，不增加时间线提示或重复执行，也不补跑权限应答。失败事件到达既有 `correlatedFailure` 核验分支后，只在证据齐全时用生产匹配器将 `unverified` 回填为 `matched` 或 `not-matched`，并标记匹配语义 `codex-limit-legacy-token-v1`；不为观察额外读取会话快照，不回填错误原文，也不把未到核验分支当成不匹配。

`client/observed-rule-preview.ts` 用同一个脱敏样本独立比较当前保存版与草稿，遵循现有规则顺序及正则预算，并对删减字段保留未知；默认恢复码负向证据只用于匹配语义相同的规则。总开关关闭时仅作假设试算。试算和观察都不回放事件或新增持久化格式，不改变生产规则的选择及执行。

## 5. 已知边界

- 第三方供应商在 `/compact` 后是否重置 100 轮计数尚未实测验证；压缩完成只代表 Paseo 时间线收到完成事件，若继续触发上限则直接 `tripped` 停止。
- Paseo SDK 目前没有“仅在会话空闲时原子发送”的条件式 API，状态检查与实际发送之间存在极短窗口竞态；插件通过队列发送并在观察期持续核对外部输入来降低风险。
- 浏览器回归基于 `preview/` 的 H5 适配层，不等同于原生桌面/移动端实机视觉验收。
