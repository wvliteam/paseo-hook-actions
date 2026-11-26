# 设计说明：Codex 会话轮次上限恢复

## 规则化恢复

恢复触发器由 host 设置中的 rules 列表提供。浏览时可搜索、筛选或新增规则。编辑时可修改、启停、删除规则，也可通过行末手柄排序。手机支持长按拖动，桌面支持鼠标拖动，轻点或用键盘激活手柄可选择目标位置。列表越靠前优先级越高，只执行首条启用且匹配的规则。排序作用于包含筛选隐藏项的完整列表，并保留其他规则之间的相对顺序。所有规则改动在点击“保存规则”后生效。[规则配置](RULES.md)

条件字段为 provider、error.code 和 error.message，支持 equal、not_equal、contains、wildcard、regex；组内 AND、组间 OR。新规则动作链最多 8 步：command 当前仅支持 /compact，prompt 与 continue 均发送普通文本并观察对应回合完成，continue 预填接续任务提示。每一步确认完成后才执行下一步。旧 providers/trigger 格式及其 compact/continue 行为仍兼容。

下面的 compact-first 流程描述内置默认规则。观察条件、再次命中时熔断和每小时恢复限制是所有规则共享的执行保护，不支持任意脚本或任意命令。规则修改或停用时停止该 incident 的后续动作。journal 保存命中规则的快照（包括用户配置的提示），不保存聊天正文或凭证。v1 设置自动迁移到等效默认规则。

## 目标与边界

当 Codex 会话因 session_turn_limit_exceeded 结束本轮时，默认规则尝试在原会话内先执行原生 /compact，再提交一条续执行提示。当前版本不 fork agent，也不创建新会话；不自动批准权限；每个 incident 的每个动作步骤最多提交一次，多步规则为各步分配不同消息 ID。若无法可靠确认操作结果，插件暂停，不会因为超时而自动重发。

兼容要求为 Paseo daemon 0.17.4 或更高版本。自动恢复默认只针对 provider ID 为 codex 的前台 agent。真实第三方供应商在 compact 后是否会重置 100 轮计数尚未实测，因此压缩完成不等于供应商一定允许下一轮请求。

## 默认规则触发条件

插件监听 Paseo 的 agent.turn.after 事件。自动恢复要求同时满足：

- 本轮结果为 failed，且错误能识别出 session_turn_limit_exceeded。错误识别支持错误对象字段、嵌套 JSON，以及供应商把该错误码包在文本中的情况。
- 自动恢复设置已开启，agent provider 在允许列表中；默认允许列表只有 codex。
- agent 不是后台 agent，也未关闭或归档；当前没有运行中的 turn 或待处理权限请求。
- agent 的当前错误与失败事件、最近用户消息和时间线位置能够关联；时间线窗口无缺口，且会话配置与失败时记录一致。
- 会话公开的命令列表包含 compact。

不满足条件时不会发送消息。若已创建恢复记录后检查失败，会记录 paused 或 uncertain；在创建记录前退出的预检查可能只留下插件日志。

## 恢复流程与状态

failed + turn-limit error → detected → checking → compact_dispatching → compact_waiting → settling → resume_dispatching → resume_waiting（可能进入 awaiting_permission）→ recovered

| 状态 | 含义 |
| --- | --- |
| detected / checking | 已识别事件，检查设置、会话、错误与时间线 |
| compact_dispatching / compact_waiting | 先持久化发送标记，再向原 agent 发送一次 /compact，等待时间线事件 |
| settling | 观察压缩完成后的短结算窗口，捕获紧随其后的错误或取消 |
| resume_dispatching / resume_waiting | 先持久化续执行发送标记，再发送唯一的续执行提示，并关联其用户消息及 turn ID |
| awaiting_permission | 续执行需要用户处理权限请求；插件不代替用户批准 |
| recovered | 关联到的续执行 turn 正常完成 |
| paused | 条件变化、收到其他错误、用户取消或有新输入时暂停 |
| uncertain | 时间线断线、请求超时或操作是否提交无法确认；不自动重发 |
| tripped | 续执行再次遇到轮次上限，或达到每小时恢复上限；停止自动循环 |

压缩完成只证明 Paseo 时间线报告了 compact 完成。它不能证明上游供应商已清零会话轮次计数。若续执行仍返回轮次上限错误，状态转为 tripped，并提示人工处理或新建会话。

## 防重与并发

- 每个 agent 以失败 turn ID（缺少时使用时间线 epoch、错误位置和最近用户消息序号）生成去重键。已处理事件不会被自动重复执行；手动重试会创建单独的 incident ID。
- 开始发送前，journal 会先写入对应的 dispatch 标记和稳定的 message ID。若 Paseo 返回超时或插件在调用期间重载，结果按 uncertain 处理，不据此重发。
- 同一插件进程按 agent ID 只运行一个 worker；每个 agent 另有文件锁，避免并行写 journal。默认压缩并发上限为 2，每个 compact 步骤单独获取槽位，确认压缩和结算窗口结束后即释放，不占用后续 prompt/continue 的等待时间。动作链中的后续 compact 必须重新获取槽位；失败、取消或超时退出该步骤时同样释放。默认每个 agent 每小时最多恢复 3 次。
- 观察期间反复检查 agent 状态、配置哈希和时间线游标。检测到外部输入、配置变化、权限请求、错误、时间线替换或断线时停止或标记 uncertain。
- Paseo SDK 没有“仅当 agent 仍空闲时原子发送”的条件式 API。检查 agent 空闲与调用 send 之间仍存在竞态；消息采用 queue 行为以避免打断新 turn，但无法保证覆盖所有用户输入竞态。

## 持久化与重载

journal 位于 Paseo daemon 的 plugin-data/paseo-turn-limit-recovery/ 目录。文件名为 agent ID 的 SHA-256，文件使用原子临时文件加 rename 写入，文件权限为 0600，目录权限为 0700。记录保留事件标识、阶段、游标、配置摘要、发送时间、去重键、尝试时间和原因；不保存聊天记录或凭证；会保存配置中的规则提示文本。

插件首次通过 hook 或 RPC 连接 Paseo 时会核对未完成记录：未写入任何消息 dispatch 标记的记录变为 paused；已经写入 compact 或续执行发送标记的记录变为 uncertain。插件不会在重载后自动接着发送，因为之前的请求可能已到达 agent。状态还会尽力投影到 agent metadata 和插件时间线，便于界面查看；投影失败不会触发命令重发。

## 用户控制

“规则配置”设置屏顶部的“插件设置”仅提供“启用自动规则”总开关，下方配置匹配条件、动作链和规则优先级。压缩等待、续执行观察时限和每小时恢复次数属于执行器内部保护，不在页面提供调节入口；默认分别为 2 分钟、10 分钟和每会话每小时 3 次，已有持久化值继续生效并在保存时保留。Agent 面板显示当前记录，并提供检查状态、手动重试和取消操作。Slash commands 为 /turn-limit-status、/turn-limit-retry 与 /turn-limit-cancel。

手动重试仍会先核对原会话；如果上次 dispatch 的结果不确定，只有时间线出现对应终结证据时才允许再试。取消可终止插件 worker 和后续动作，但已经提交给 agent 的操作可能继续运行。

## 验收标准

1. 只对可识别的轮次上限错误、允许的前台 Codex agent 启动恢复。
2. 先发送一次原生 /compact；观察到压缩完成并经过结算窗口后才发送续执行提示。
3. 正常完成后记录 recovered；压缩失败、错误、权限请求、用户新输入或不确定时间线都不会导致盲目重发。
4. 续执行再次达到轮次上限时停止自动恢复，不形成循环。
5. 进程重载不会重新发送尚未确认的操作。
6. 假 Codex app-server 的隔离 smoke test 证明插件能识别该错误、调用一次 compact 并提交一次续执行提示。第三方供应商的 100 轮计数是否被重置需要单独用真实供应商验证。
