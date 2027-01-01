# Hooks、Actions 与可配置参数参考

本文介绍设置界面中可直接选择、填写或引用的 **28 个 Hook 时机、19 种 Action 类型**及其参数。`failed` 单独保存为失败规则，其余 27 个时机保存为事件规则。

## 1. 配置入口与组织方式

入口：Settings → Plugins → Paseo Hook Actions。

| 配置区域 | 可操作内容 | 生效方式 |
| --- | --- | --- |
| 插件设置 | 启用自动规则、压缩等待时长（30–600 秒）、折叠的高级执行保护 | 各表单独立保存；未保存输入不会因保存其他表单而被覆盖 |
| 失败规则 | 新增、编辑、复制、启停、删除、排序失败恢复与反馈规则 | 确认弹窗后还需保存规则草稿 |
| 动作管理 | 命名动作、选择内置类型、配置完整参数、编辑或删除 | 保存动作；引用规则使用最新参数 |
| 共享动作链 | 创建、编辑、删除有序步骤；失败规则与事件规则可绑定同一链 | 应用动作链到草稿后保存规则；修改增加修订号 |
| 管理通知目标和 MCP 服务 | 登记目标标识、种类及连接参数。Webhook 可发送草稿测试通知 | 浏览时直接保存。编辑规则时仅可暂存新增目标，点击「保存规则」后一并生效。测试会直接发送当前草稿，不保存目标 |
| 其他事件规则 | 编辑、复制、搜索与筛选其余 27 个 Hook 时机的事件规则；只读展示成功后提示次数上限 | 应用到草稿后保存 |
| 预览匹配 | 按样例解释匹配、前序遮挡和独立到期，也可用观察样本单条或批量对比已保存规则与草稿 | 仅预览，不发送动作 |
| 导入 / 导出 | 复制依赖清单，映射本地动作和目标，手动保存并比较命名版本 | 版本单独保存。导入或恢复到草稿后需保存规则才会生效 |
| 规则执行状态 | 在「规则统计」搜索规则标识，查看执行次数、失败率和失败分类，按失败次数或平均步骤耗时排序。查看记录后可返回原统计列表 | 查询当前会话符合已应用筛选条件的保留历史，不执行动作 |

新增或编辑规则时，草稿检查会提示重复条件、前序无条件规则覆盖及同组数值范围冲突。这些提示不阻止保存。等待提醒独立匹配，即使条件相同也不会互相遮挡。

限时观察可采集失败、完成、权限请求和两类超时检查的脱敏样本。批量试算只标记哪些规则、共享链、步骤或参数发生变化，不展示参数原文。缺少证据的提醒单独标明「无法判定」，不影响其他提醒的已确认结果。

规则步骤可选已保存的快捷动作、适用的系统预设或自定义内联动作。系统预设包括压缩上下文、继续任务、事件备注、启动说明、会话信息工具和拒绝权限请求。内联步骤可用「编辑参数」就地修改；已保存动作可通过「转为内联编辑」复制当前参数，独立修改而不影响动作库及其他引用。菜单按 Hook、参数引用字段、目标有效性和步骤位置筛选动作。

快捷动作名称去除首尾空白后为 1–128 字符，不能重名。规则通过稳定标识引用动作，改名不破坏引用，修改参数影响所有引用规则；仍被规则或共享链引用时不能直接删除。命名动作不能嵌套引用另一个命名动作。

共享动作链最多 40 条，每条最多 8 步。新建后标识固定，编辑步骤增加 revision；绑定规则保存 actionListId 而不复制内联步骤。选择独立步骤来源会复制链的当前步骤并保留命名动作引用。仍被规则引用（含停用规则、待撤销删除项）的链不能删除；被高版本保留规则引用的链只读。链管理与规则编辑共用最终「保存规则」边界。界面跟随宿主简体中文/英文，切换语言保留草稿及用户名称、标识与正文。

会话引擎的用户值、规则表达式、历史原因/步骤状态及来源不明的远端错误保持原文；只有固定标签和明确由插件产生的文案参与翻译。即使 provider 或错误内容等于“取消”“全部”等标签，也不会据此替换其显示。

两类规则复制后均生成唯一 ID 并默认停用，ID 同时避开两类规则及保留的高版本条目。其他事件规则可按标识搜索、按时机与启停状态筛选，当前正在编辑的规则不会被筛选隐藏。筛选期间禁用拖动，仍可轻点或用键盘激活排序手柄，在包含隐藏项的完整列表中选择优先级。弹窗「应用到草稿」后仍需「保存规则」才会生效。

### 1.1 高级执行保护

在「插件设置」展开「高级执行保护」。以下数值均为整数；续执行观察在界面中使用秒，写入设置时换算为毫秒。

| 界面字段 | 设置字段 | 可填范围 / 默认值 |
| --- | --- | --- |
| 每小时单会话恢复上限 | maxRecoveriesPerHourPerAgent | 1–20 次，默认 3 |
| 全局最大并发压缩数 | maxConcurrentCompactions | 1–8 个，默认 2 |
| 续执行观察超时（秒） | resumeObservationTimeoutMs | 30–3600 秒，默认 600 秒（存储为 600000 毫秒） |
| 压缩稳定核对窗口（毫秒） | settleWindowMs | 500–5000 毫秒，默认 1000 |
| 成功后提示上限（次/小时） | maxHookTurnsPerHour | 每条规则、每个会话 1–20 次，默认 3 |

「保存高级执行保护设置」只保存这组参数；压缩等待时长与规则编辑使用各自草稿。高级参数按字段合并外部修改，未改字段自动更新，外部值追平本地输入时清除未保存状态。双方修改同字段且值不同时保留本地草稿并提示冲突；「采用最新值」只替换冲突字段，保存本地值也保留其他字段的外部更新。事件规则编辑弹窗中该项仅只读展示当前配置并引导至「插件设置 → 高级执行保护」统一调整。

## 2. Hook 时机与动作兼容表

“额外字段”不含第 4 节通用会话字段。

| 时机 ID | 界面 Hook / 来源 | 触发含义 | 可配置动作 | 额外字段 |
| --- | --- | --- | --- | --- |
| failed | agent.turn.after · failed | 实时轮次因错误结束 | command、prompt、continue、note、notify、metadata.set | 失败字段 |
| completed | agent.turn.after · completed | 实时轮次成功结束 | note、notify、metadata.set、prompt、continue、command | turn.id、outcome.kind |
| canceled | agent.turn.after · canceled | 实时轮次取消 | note、notify、metadata.set | turn.id、outcome.kind、cancel.reason |
| started | agent.turn.before | 实时轮次开始 | note、notify、metadata.set | turn.id |
| worktreeCreating | worktree.create.before | 获取 Git 引用和创建目录前 | worktreeSet、deny | 创建请求 |
| worktreeCreated | worktree.create.after | 工作树已创建，工作区尚未注册 | requirePath、deny | 实际工作树 |
| terminalCreating | terminal.create.before | 在工作区新建终端前 | env、wrap、deny | 终端请求 |
| commandRunning | command.run.before | 执行 setup、teardown 或端口脚本前 | env、wrap、deny | 命令请求 |
| workspaceCreating | workspace.create.before | 显式创建工作区前 | workspaceTitle、metadata.set | 创建请求字段 |
| workspaceCreated | workspace.create.after | 工作区记录已创建且目录可用 | notify | 工作区字段 |
| workspaceArchiving | workspace.archive.before | 预览归档或普通归档前 | workspaceWarning | 工作区字段、活动状态 |
| workspaceArchived | workspace.archive.after | 工作区归档成功后 | notify | 工作区字段 |
| creating | agent.create.before | 创建会话并保存配置前 | config、env、mcp、metadata.set | config.model、config.modeId、config.thinkingOptionId |
| created | agent.create.after | 普通会话创建完成，不含导入或恢复 | note、notify、metadata.set | 无 |
| message | agent.message.before | 发送消息或排队前 | message | message.text、message.source、message.activeTurnBehavior、message.messageId |
| create | agent.open.before · create | 新建会话交互式启动前 | instruction、env、tool、mcp、wrap | 无 |
| resume | agent.open.before · resume | 已有会话交互式恢复前 | instruction、env、tool、mcp、wrap | 无 |
| refresh | agent.open.before · refresh | 已有会话交互式刷新前 | instruction、env、tool、mcp、wrap | 无 |
| permission | agent.permission.before | 向用户展示权限请求或提问前 | note、notify、metadata.set、permission | 请求字段 |
| resolved | agent.permission.after | 请求已处理 | note、notify、metadata.set | 请求字段、处理结果字段 |
| closed | agent.close.after | 运行实例关闭，会话记录保留 | note、notify | 无 |
| archived | agent.archive.after | 归档状态已保存 | note、notify | archive.time |
| tripped | 插件派生 | 自动恢复熔断，停止后续恢复 | note、notify | 恢复状态字段 |
| uncertain | 插件派生 | 自动恢复结果无法确认 | note、notify | 恢复状态字段 |
| slowTurn | 插件派生 | 达到等待阈值且原轮次仍在运行 | note、notify | turn.id、wait.minutes |
| slowRequest | 插件派生 | 达到等待阈值且原请求仍待处理 | note、notify | 请求字段、wait.minutes |
| toolFailed | 插件派生 | 时间线出现工具调用失败 | note、notify | 工具失败字段 |
| contextHigh | 插件派生 | 上报的上下文占比达到阈值 | note、notify、command | context.percent |

### 2.1 使用前提

- 工作区规则不依赖 Agent 或 Provider。创建前可按来源和请求参数筛选，其余三个时机还可指定已有工作区。查找或导入已有目录不会执行创建前规则。
- 归档预览和普通归档都会检查警告，不发送通知或改动数据。首条命中规则的每个警告动作会生成一条警告。出现警告时普通归档停止，用户可以强制归档。强制归档跳过检查，归档成功后仍会触发通知。检查抛错或超过宿主的 30 秒时限时，Paseo 会返回检查失败警告。
- 工作区事件不写入某个会话的执行记录。通知发送失败可查看插件日志。

- 带有后台标识的会话事件跳过后台 Agent。creating 跳过内部任务。message 的请求没有后台标识。
- creating 必须选择工作区。会话配置、元数据和 MCP 服务会随会话保存，禁用插件后仍然保留。MCP 目标中引用的环境变量会解析为实际值，包含凭据时建议改用启动规则。Paseo 0.23.2 会保存创建时的 env 并在恢复和刷新时复用。临时变量请用启动规则。创建前动作报错会导致创建失败。
- message 只接受一个决策。来源 user 表示普通输入，queue 表示用户选择排队发送，agent 表示代 Agent 发送。正文不含附件或图片。新会话的首条消息可能在会话创建前就被检查。creating 和 message 直接返回结果，不写入会话执行历史。
- 消息或工具权限决策中，任何插件拒绝都优先。Hook 抛错、超时或返回无效结果时，Paseo 忽略普通插件的决定，对必需插件则按拒绝处理。权限规则内部跳过或前序动作失败时，插件可能正常返回空决定，此时仍由其他插件和宿主决定。
- create/resume/refresh 只修改本次交互式启动请求；导入和非交互式打开跳过。启动规则必须选择至少一个工作区。
- completed 的备注、通知、元数据更新可由普通输入触发，要求稳定的轮次标识；模型动作（command、prompt、continue）还需要通过 /hook-input 任务内容 确认用户输入来源，并指定至少一个工作区。插件自动轮次不会递归触发成功链。
- permission 中只要含应答动作，整条规则隐含要求 request.kind equal tool；其他请求可继续匹配后面的反馈规则。
- slowTurn/slowRequest 每个 OR 条件组都必须含 wait.minutes gte 正数，默认 5 分钟；contextHigh 每组必须含 context.percent gte 正数，默认 80，最大 100。
- 超时升级可配置多条规则，如 5 分钟、10 分钟分别提醒；同一轮次/请求的每条规则最多触发一次，记录跨重载保留。权限等待期间延后轮次超时提醒，解除后仍按包含权限等待的墙上时间计算。
- 等待时长建议用 `gte`（大于等于）。例如要在等待满 5 分钟后提醒，使用 `wait.minutes >= 5` 即可。再加上 `equal 5` 会要求检查时间恰好是 5 分钟，晚 1 毫秒就会错过。
- contextHigh 依赖 provider 上报用量，持续命中同一规则不重复触发；不再命中后重新进入可再次触发。
- toolFailed 依赖 provider 时间线。tool.failures 按同一轮次、同一工具累计连续失败；工具成功、轮次切换或订阅资料重置会清除相应计数。

## 3. 规则参数与条件

| 界面配置 | 数据含义 | 约束或行为 |
| --- | --- | --- |
| 规则 ID | id | 1–64 字符；首字符为字母或数字，其余可含字母、数字、点、下划线、连字符；跨失败/事件规则也不能重复 |
| 启用规则 | enabled | 从空白表单新建失败规则或事件规则时均默认停用。场景预设采用各自的启用配置；切换新规则的时机时保留启用状态、标识和目标时机支持的工作区及引擎范围。执行还受插件总开关控制 |
| Hook 时机 | event；失败规则单独保存 | 决定可选字段、操作符和动作 |
| 工作区范围 | workspaceIds | 工作区创建前及 Worktree 创建前后不可指定。其他时机不限定表示全部。使用稳定 ID。会话创建前规则、启动规则和成功事件模型动作必须限定 |
| Provider 条件 | 条件中的 provider | 工作区、Worktree、终端和命令事件不可选。会话事件可通过条件限制；事件规则还提供会话引擎范围多选，可选择全部引擎（*）或具体引擎。自定义引擎可用逗号分隔，点击「添加引擎」后才会纳入所选范围；未添加的输入须先应用或清空才能提交 |
| 条件组 | failed 为 conditions，其他为 tests | 组内 AND、组间 OR；失败规则 1–256 组，事件规则最多 32 组，每组 1–16 条；普通事件可不设条件 |
| 执行步骤 | actions | 每条规则 1–8 步，按顺序执行；快捷动作参数到动作管理修改 |
| 匹配优先级 | 列表顺序 | 数字越小越优先；普通事件取首条匹配规则，超时升级继续检查尚未触发的到期规则 |

失败规则和事件规则各最多 20 条。条件只读取登记字段及自定义元数据选择器，不开放任意事件对象路径。

### 3.1 操作符

| 字段类型 | 比较操作 | 存在性 / null 操作 |
| --- | --- | --- |
| 普通字符串 | equal、not_equal、contains、wildcard、regex | exists、not_exists；允许 null 的字段另有 is_null、not_null |
| 失败规则 provider/error.code/error.message | equal、not_equal、contains、wildcard、regex、in | exists、not_exists |
| 枚举 | equal、not_equal、in | 同上 |
| 数字 | gte、lte、gt、lt、equal、not_equal | exists、not_exists |
| 布尔 | equal、not_equal | exists、not_exists |
| JSON | 无内容比较 | exists、not_exists、is_null、not_null |

equal/not_equal 区分大小写；contains 忽略大小写；wildcard 仅把 * 解释为任意文本并匹配整个字符串；regex 区分大小写，编辑和导入时校验支持的正则语法。普通分组、分支、字符类、锚点和常用量词可用，环视、反向引用和超限表达式不可用；已有不支持的条件会保留并不命中。失败错误码匹配还考虑结构化 code、JSON 包装和错误文本中的完整 token；缺失错误码不会命中 not_equal。

普通比较遇到缺失、不可用、无效字段均不命中。not_exists 只匹配确认缺失；原权限请求未关联、类型错误或超限不等于不存在。exists 包含已提供的空字符串、0、false 和字段允许的 null。

数字必须有限；除自定义数字元数据及 tool.exitCode 外，不接受负数；context.percent 条件值不超过 100。条件字符串最多 256 字符；枚举 in 接受 1–64 个有效枚举值，失败规则的上述三个字符串字段接受 1–64 个非空字符串候选。presence 操作符不填写比较值；错误码存在性只基于有效字段证据，不能把字段无效或来源未知当作缺失。

## 4. 可读取字段

下列字段可用于条件，也可用于类型兼容的动作参数；agent.background 明确禁止参数绑定。实际有无值取决于事件和 provider 上报。

### 4.1 通用会话字段

下表适用于会话事件。其他事件的字段见 4.7 和 4.8。

| 字段 | 类型 | 范围与说明 |
| --- | --- | --- |
| provider | string | 所有时机，provider ID |
| workspace.id | string / null | 所有时机，工作区 ID |
| agent.title | string / null | 所有时机，会话标题 |
| agent.id | string | 除 creating 外，当前 Agent ID |
| agent.cwd | string | 所有时机，工作目录 |
| agent.parentAgentId | string / null | failed、completed、started、canceled、created、permission、resolved、closed、archived；其他时机未登记 |
| agent.background | boolean | 除 creating、message 外可作条件，不能绑定参数；后台执行仍会跳过 |
| metadata.customStatus | string，可缺失 | 除 message 外；读取 paseo-turn-limit-recovery.custom.status |

### 4.2 轮次、错误及派生状态

| 字段 | 类型 | 时机 / 含义 |
| --- | --- | --- |
| turn.id | string / null | failed、completed、started、canceled、slowTurn、toolFailed |
| outcome.kind | enum | failed、completed、canceled；值为 failed/completed/canceled |
| error.code | string，可缺失 | failed；归一化错误码 |
| outcome.error.code | string，可缺失 | failed；原始结构化错误码 |
| error.message | string | failed；错误文本 |
| cancel.reason | string | canceled；取消原因 |
| incident.id | string | tripped、uncertain；恢复故障标识 |
| rule.id | string | tripped、uncertain；原恢复规则 ID |
| recovery.reason | string | tripped、uncertain；停止或待确认原因 |
| wait.minutes | number | slowTurn、slowRequest；已等待分钟数 |
| context.percent | number | contextHigh；已用上下文 token / 最大 token × 100 |
| archive.time | string | archived；归档时间 |

### 4.3 请求字段

适用于 permission、resolved、slowRequest。resolved 除请求 ID 外的请求资料依赖关联原请求，没有资料时不可用。

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| request.kind | enum | tool、plan、question、mode、other |
| request.id | string | 当前请求 ID；权限动作自动绑定，不能另填目标请求 |
| request.provider | string | 请求 provider |
| request.name | string | 请求名称 |
| request.title | string，可缺失 | 请求标题 |
| request.description | string，可缺失 | 请求描述 |
| tool.name | string | 请求为 tool 时的工具名 |
| request.hasOptions | boolean | 是否提供选项 |
| request.firstActionId | string，可缺失 | 第一个选项 ID |
| request.firstActionLabel | string，可缺失 | 第一个选项文本 |
| request.firstActionBehavior | enum，可缺失 | 第一个选项行为 allow/deny |
| request.command | string，可缺失 | 规范化命令，兼容输入 command/cmd |
| request.cwd | string，可缺失 | 工作目录，兼容 cwd/workdir |
| request.path | string，可缺失 | 文件路径，兼容 file_path/filePath/path |
| request.url | string，可缺失 | 可解析的 HTTP(S) URL |
| request.domain | string，可缺失 | 请求域名 |
| request.optionCount | number，可缺失 | 选项数量 |
| request.optionIds | string，可缺失 | 选项 ID 数组的 JSON 文本 |
| request.optionLabels | string，可缺失 | 选项文本数组的 JSON 文本 |
| request.optionBehaviors | string，可缺失 | 选项行为数组的 JSON 文本 |

详情优先读取规范化 detail，仅在高优先级字段确实缺失时回退；无效值不回退、不截断。单个请求文本及 JSON 选项摘要最多 65536 字符，最多 256 个选项。无效或超限请求字段会阻止自动权限应答。

### 4.4 处理结果字段

仅用于 resolved。

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| resolution | enum | 最终行为 allow/deny |
| resolution.selectedActionId | string，可缺失 | 已选选项 ID |
| resolution.message | string，可缺失 | deny 分支的拒绝原因 |
| resolution.interrupt | boolean，可缺失 | deny 分支是否中断 |

### 4.5 工具失败字段

仅用于 toolFailed，另可读 turn.id。

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| tool.name | string | 工具名 |
| tool.failures | number | 本轮该工具连续失败次数 |
| tool.callId | string，可缺失 | 调用 ID |
| tool.error.message | string，可缺失 | 错误消息 |
| tool.error.code | string，可缺失 | 错误码 |
| tool.exitCode | number，可缺失 | 退出码，可为负数 |
| tool.command | string，可缺失 | 命令 |
| tool.cwd | string，可缺失 | 工作目录 |
| tool.path | string，可缺失 | 文件路径 |
| tool.url | string，可缺失 | URL |
| tool.inputSummary | string，可缺失 | 输入摘要 |

诊断文本限制 4000 字符，不提供任意完整工具输入输出访问。

### 4.6 自定义元数据

除 message 外，会话事件和工作区事件可在字段选择器选择“自定义元数据字段…”，填写类型和键名。

格式为 metadata.custom.<类型>.<键名>，读取 paseo-turn-limit-recovery.custom.<键名>。

| 类型 | 示例 | 使用方式 |
| --- | --- | --- |
| string | metadata.custom.string.status | 字符串比较或绑定字符串/JSON 参数 |
| number | metadata.custom.number.retryCount | 数字比较或绑定数字/JSON 参数 |
| boolean | metadata.custom.boolean.ready | 布尔比较或绑定 JSON 参数；模板可转文本 |
| json | metadata.custom.json.details | 存在性/null 判断或绑定 JSON 参数 |

读取键名为 1–128 个字母、数字、点、下划线、连字符，不能以点开头；按点分段不能含 __proto__、constructor、prototype。点属于顶层键名，不遍历对象。类型不符不隐式转换。

metadata.set 写入键校验仅要求 custom 前缀及非空后缀，比读取选择器更宽；需要跨 Hook 读取时应遵守上述较严格命名规则。

### 4.7 工作区字段

工作区的 metadata.customStatus 和 metadata.custom.* 读取工作区自身的元数据，与会话分别存储。配置创建前的多个步骤时，每个字段引用都读取原始请求。

| 字段 | 可用时机与含义 |
| --- | --- |
| workspace.name | 创建前为请求中的可选标题，其他时机为工作区名称，可为空 |
| workspace.cwd | 创建前为 directory 的 path 或 worktree 的 cwd，可能缺失。其他时机为实际目录 |
| workspace.projectId | 创建前取来源中的可选项目 ID。已创建的工作区可为 null |
| workspace.sourceKind | 仅创建前，取 directory、managed_directory 或 worktree |
| workspace.id、workspace.untrusted、workspace.archivedAt | 创建后、归档前和归档后可用，分别为工作区 ID、来源是否不受信任和归档时间。未归档时归档时间为 null |
| workspace.hasRunningAgents、workspace.hasPendingPermissions | 仅归档前，分别表示工作区内是否有运行中的会话、待处理请求，包括后台会话 |
| workspace.hasActiveRecovery、workspace.hasUncertainRecovery | 仅归档前，分别表示工作区内是否有进行中的自动恢复或接续任务、结果待确认的任务 |

### 4.8 Worktree、终端和命令字段

- Worktree 创建前可按 `request.kind`、`request.repoRoot`、`request.sourceCheckout`、`request.branch`、`request.slug`、`request.path` 筛选。不同来源还可提供 request 下的 baseRef、startPoint、forge、changeRequestNumber、githubPrNumber、headRef、headRepositoryOwner、headRepository、checkoutRefs、pushRemoteUrl 和 trackOriginHead。Git 仍可能调整最终分支名。目录由 Paseo 创建，指定的绝对路径必须尚不存在。
- 创建后读取 `worktree.path`、`worktree.branch`、`worktree.sourceCheckout`、`worktree.untrusted`。若拒绝或必需路径检查失败，Paseo 中止创建并清理新工作树。恢复已归档的工作树不会触发这两个时机。
- 终端请求提供 `request.cwd`、`request.source`（client、agent、script、worktree）、`request.name`、`request.command`、`request.args` 和 `request.input`。默认 Shell 的 command 为 null。脚本和工作树终端在 Shell 启动后输入的内容见 input。Daemon 重启后接管已有终端不会再次触发。
- 命令请求提供 `request.cwd`、`request.purpose`（setup、teardown、port）和 `request.command`。仅覆盖 paseo.json 的工作树初始化、清理命令以及项目或 Daemon 配置的 servicePorts.portScript。拒绝 teardown 会保留工作树目录。终端内手动输入的命令不会触发。
- 终端和命令可限制工作区。按路径归档且工作区记录已不存在时，命令的工作区 ID 为 null。

## 5. Action 类型及参数

“可绑定”表示可选择固定值、事件字段、文本模板；数字参数仅支持固定值或数字字段。

| 类型 | 可配置参数 | 约束与执行行为 |
| --- | --- | --- |
| command | command 固定为 compact | 界面只读显示 /compact；等待 provider 压缩完成及结算，不能填任意命令 |
| prompt | prompt：可绑定字符串；completion：完成条件 | 解析后非空、最多 4000 字符，去除首尾空白后不能以 / 开头；向原会话发送普通文本 |
| continue | prompt：可绑定字符串；completion：完成条件 | 执行同 prompt，提供可修改的接续默认文本，不是独立 provider 恢复命令 |
| note | text：可绑定字符串 | 非空、最多 4000 字符；追加插件时间线备注，不消耗模型轮次 |
| notify | text：可绑定字符串；target：Webhook 目标；maxPerHour：可选、可绑定数字 | 正文非空、最多 4000 字符；次数为正整数；目标须已登记为 webhook |
| metadata.set | patch：一个或多个自定义键及各自值来源；每键可选写入/替换或删除 | 支持 JSON、字段引用、文本模板；写入当前会话或新工作区的 custom 命名空间，不消耗模型轮次 |
| instruction | text：可绑定字符串 | 非空、最多 4000 字符；追加本次启动系统说明，同文去重，不消耗模型轮次 |
| env | key：变量名；value：可绑定字符串 | key 满足 [A-Za-z_][A-Za-z0-9_]*；value 最多 4000 字符，可为空；creating 保存到会话，启动规则仅修改本次环境 |
| tool | name 可选 5 个内置工具之一 | 附加受限内置 Agent 工具：`session_context`（当前会话/工作区/provider ID）、`hook_metadata_get`/`hook_metadata_set`（读写本会话 `paseo-turn-limit-recovery.custom.*` 元数据；注意该命名空间与规则读取的 `metadata.customStatus`/`metadata.custom.*` 共用，勿将其用于自动批准权限或敏感启动注入的信任判断）、`hook_notify`（向已登记 Webhook 发通知，按会话计 20 次/小时，不暴露 URL/凭据，信封 `event` 为 `tool.hook_notify`）、`hook_status`（只读恢复与近期执行摘要） |
| worktreeSet | key 选 branch、slug 或 path，value 为目标值 | 只修改所选字段。修改 slug 不会重算目标路径 |
| requirePath | path 为工作树内的相对路径 | 要求文件或目录存在，符号链接解析后仍须位于工作树内 |
| deny | text 为固定拒绝理由 | 中止当前操作，向 Paseo 返回错误 |
| wrap | executable 为 Daemon 上的绝对路径，args 为字符串数组 | 只作用于本次启动，路径和参数均为固定值 |
| workspaceTitle | text，可绑定字符串 | 创建前设置非空标题，同一条规则只能设置一次 |
| workspaceWarning | text，可绑定字符串 | 归档前向用户展示警告，建议说明要先处理的事项 |
| config | key 选 model、modeId 或 thinkingOptionId，value 填 Provider 支持的非空标识 | 保存到新会话，同一个配置项只能设置一次 |
| message | decision 选 allow 或 deny | 仅 deny 可填写固定理由，最多 400 字符 |
| mcp | target：已登记 MCP 服务 | creating 保存到会话配置，启动规则只加入本次启动请求，不在 Hook 触发时直接调用 MCP 工具 |
| permission | decision：allow/deny/option；option：选项 ID；reason：可绑定拒绝理由 | 仅工具请求；option 模式必填当前选项 ID，最多 256 字符；deny 才能填 reason，最多 400 字符；只可放末步 |

例如，设置 `{"type":"wrap","executable":"/opt/bin/sandbox-run","args":["--profile","local dev"]}` 后，Paseo 会在这三个参数后追加原程序和参数。`local dev` 是一个参数。只使用可信的包装程序。Windows 的 .cmd 和 .bat 会经过 cmd.exe。其他插件已指定不同包装程序时启动失败。Agent 的 Provider 需要支持 `launchWrap`。包装终端会关闭 Paseo Shell 集成，脚本无法上报完成状态。setup 和 teardown 包装的是 Shell，port 包装的是端口脚本本身。

通知次数按**规则 + 会话**或**规则 + 工作区**共用最近一小时的记录，不是快捷动作全局预算或各步骤独立预算。同规则多个 notify 会消耗同份记录，达到上限会停止后继步骤；未填时不施加此动作的显式通知次数限制。

权限 allow/deny 在展示前直接返回。Paseo 采用直接决策后不会触发 resolved，记录表示本插件作出的决定。option 需要等待请求进入待处理列表，再核对完整请求、选项、工作区及规则，提交指定选项。已被宿主工具策略处理的请求不会进入权限 Hook。

### 5.1 值来源

| 来源 | 配置方式 | 解析行为 |
| --- | --- | --- |
| 固定值 | 文本/数字输入；元数据用 JSON 编辑器 | 按目标参数类型保存 |
| 事件字段 | 选择当前 Hook 登记且类型兼容的字段 | 保留原类型；缺失、不可用、无效时停止 |
| 文本模板 | 固定文本与字段组合，如 会话 {{agent.id}} 等待 {{wait.minutes}} 分钟 | 替换一次；结果为字符串；数字/布尔转文本，JSON 序列化，null 不可插入 |

可设值来源的参数：workspaceTitle.text、workspaceWarning.text、prompt.prompt、continue.prompt、note.text、notify.text、notify.maxPerHour、instruction.text、env.value、permission.reason，以及 metadata.set.patch 每个键的值。

command、tool.name、target、环境变量名、权限 decision/option、completion 不支持事件字段绑定。maxPerHour 不接受文本模板。元数据模板结果是 JSON 字符串，不会再解析成对象。

字符串参数直接接受 string/enum 字段；数字参数只接受 number 字段；JSON 参数可接受任意登记类型。跨类型转文本用模板。参数运行时解析后再次检查类型、长度、非空、正整数等约束。旧版不完整动作可显示在动作库，但不能被新规则选用。

### 5.2 元数据删除语义

填键名时界面自动加 paseo-turn-limit-recovery.custom. 前缀。值支持对象、数组、字符串、数字、布尔值及嵌套 JSON null。

选择“删除此键”会提交顶层 null；JSON 框直接填顶层 null 提示改用删除操作。字段引用解析为顶层 null 会停止，不误删原键。“移除此项配置”只移除动作项，不删除已存元数据。

例如 resolved 将 resolution 写入 status，后续 started 可按 metadata.custom.string.status equal deny 或兼容字段 metadata.customStatus 匹配。

## 6. Webhook 与 MCP 连接参数

最多 64 个目标；id 唯一，格式同规则 ID。动作选择目标 ID，不直接填写 URL。动作库不可读时，独立目标管理不可用。删除目标或更改其标识、种类前，必须能核对全部依赖，并先更新仍指向该目标的引用（包括已保存动作和未被规则使用的共享链）。

### 6.1 Webhook

| 参数 | 类型 / 默认 | 约束 |
| --- | --- | --- |
| kind | webhook | 选择 Webhook |
| id | string | 目标标识，1–64 字符 |
| url | string，必填 | HTTP(S) URL，不得包含用户名或密码 |
| allowPrivateNetwork | boolean，可选，默认关闭 | 仅适用于 Webhook。设为 `true` 允许该目标访问下列受限地址 |
| headers | JSON 对象，可选 | 值为固定字符串或 {"env":"VARIABLE_NAME"} |
| method | POST/PUT/PATCH/GET/HEAD/DELETE/OPTIONS，默认 POST | GET/HEAD 不发送正文，拒绝显式 body |
| timeoutMs | integer，默认 10000 | 100–120000 毫秒 |
| bodyFormat | json/text/form，可选，默认 json | JSON、纯文本或 URL 编码表单 |
| body | JSON 或文本，可选 | JSON/form 留空使用默认信封；text 留空使用通知正文；GET/HEAD 禁用 |

Webhook 默认拒绝环回、私有、链路本地和基准测试网段（`198.18.0.0/15`）等受限 IP 字面量，以及 `localhost`、`*.localhost`、`*.local`、`*.internal`。校验只检查 URL，不查询 DNS，其他域名仍可能解析到内网地址。勾选「允许访问本机与私有网络地址」也不能在 URL 中使用用户名或密码。已有配置的处理方式见 [旧 Webhook 目标升级](RULES.md#旧-webhook-目标升级)。

默认信封含 text、event、deliveryId，以及会话事件的 agentId 或工作区事件的 workspaceId。留空请求体与填写 JSON `null` 不同：前者使用默认信封，后者发送 JSON `null`。自定义 body 字符串值只支持 {{text}}、{{event}}、{{agentId}}、{{workspaceId}}、{{deliveryId}}，递归处理对象/数组的值，只替换一次；这不是完整 Hook 字段模板。

工作区事件引用 {{agentId}} 或会话事件引用 {{workspaceId}} 会在发送前报错。测试发送时两种 ID 占位符都可使用，值为 test。

例如会话通知的 body 可填 {"content":"{{text}}","source":{"agent":"{{agentId}}"}}。

JSON 默认 Content-Type 为 application/json，文本为 text/plain; charset=utf-8，表单为 application/x-www-form-urlencoded；可用自定义 Content-Type 覆盖。表单填写扁平 JSON 对象，数组编码为同名重复键，默认信封含 text、event、deliveryId，以及会话事件的 agentId 或工作区事件的 workspaceId。GET/HEAD 不生成默认正文。省略 bodyFormat 保持旧 JSON 语义，文本中的固定占位符也只替换一次。自动附加 idempotency-key；Header 名称须有效，不允许大小写重复，不能覆盖 Host、Content-Length、Connection、Idempotency-Key，值不能换行。不跟随 HTTP 重定向，非 2xx 视为失败；网络错误或超时造成送达不明时，会话通知记录待确认，工作区通知在插件日志报告错误。两者均不自动重发。

目标编辑器的「发送测试通知」会使用当前未保存草稿，从 daemon 发起真实请求，不执行规则链或保存目标。测试信封的 text 为固定连通性通知，event 和 agentId 为 `test`，deliveryId 与幂等键使用独立的 `test-` ID；方法、请求体模板、Header、环境变量与超时解析同正式发送。界面显示 HTTP 状态码、耗时或 DNS、TLS、连接、超时等错误分类，不回显连接凭据。修改配置会清除旧结果，迟到响应不会覆盖当前结果；测试失败不会自动重试。

设置存储从 v8 升级到 v9 时，旧目标 Header 转小写，同名项按配置中最后一项覆盖，保持原有发送语义及环境引用；新草稿和测试仍拒绝重复名称。MCP 的 HTTP/SSE Header 也遵守此校验与迁移规则。

### 6.2 MCP

| 参数 | 适用传输 | 类型 / 约束 |
| --- | --- | --- |
| kind | 全部 | mcp |
| id | 全部 | 唯一标识，也作启动请求 MCP 服务键 |
| transport | 全部 | http/sse/stdio，默认 http |
| alwaysLoad | 全部 | 使用宿主默认（省略字段）/ 开启（true）/ 关闭（false），用于本次连接配置 |
| url | http/sse | 必填 HTTP(S) URL |
| headers | http/sse | JSON 对象，值为固定文本或环境引用 |
| command | stdio | 可执行文件路径或名称，必填，去首尾空白后 1–4096 字符 |
| args | stdio | JSON 字符串数组，最多 128 项，每项最多 8192 字符 |
| env | stdio | JSON 对象；变量名满足 [A-Za-z_][A-Za-z0-9_]*，值为固定文本或环境引用 |

stdio 不接受 `url`、`headers`。HTTP 和 SSE 不接受 `command`、`args`、`env`。MCP 不接受 `allowPrivateNetwork`、`method`、`bodyFormat`、`body` 或 `timeoutMs`。

插件将 stdio 的 `command` 和 `args` 分别传给 Paseo。合法路径可以包含 `&` 和 `..` 父目录段，参数可以包含换行。在上述格式和长度限制内，命令和参数只禁止 NUL 字符。

如果旧配置的命令或参数含有 NUL，插件会保留目标和规则的启用状态，只跳过引用该目标的启动规则。未修改的旧目标不影响保存其他设置。新增或修改目标时必须移除 NUL，保存后原本启用的规则会自动恢复匹配。

headers/env 固定字符串最多 8192 字符，header 键最多 256 字符。环境引用从 daemon 机器读取（可访问运行 daemon 的用户环境中的任意变量），变量缺失会阻止执行；不是 Hook 字段替换，解析出的凭据不写回设置和执行历史。**安全提示**：stdio 传输配置的 `command` / `args` 会在 daemon 主机上以 daemon 运行用户身份由会话进程启动，请仅登记可信的本地可执行程序与最小必需的环境变量。

## 7. 顺序、完成条件及预算

- 每步确认后才执行下一步。失败、取消、限频、结果不明、规则变更或外部输入导致停止时不继续；已提交动作仍可能在宿主运行。
- prompt/continue 的 completion 默认 turn_finished，等待对应轮次成功结束；可选 accepted，SDK 接收即结束，只能放末步。
- command 固定等待压缩结算；permission 只可放末步。allow 和 deny 在插件生成返回给宿主的决定时完成，option 在提交所选应答时完成。其他类型完成条件固定，不提供任意完成策略配置。
- contextHigh 含 command 时必须单步；纯 note/notify 可组合最多 8 步。
- 同启动规则内 env.key、tool.name 和 MCP target 分别不能重复；任何启动参数或目标解析失败，整组修改不应用。
- “成功后提示次数上限”统一在「插件设置 → 高级执行保护」设置，事件规则编辑中仅只读展示：1–20，默认每条规则、每个会话每小时 3 次；每条 prompt/continue 模型消息计一次。
- failed 纯备注/通知/元数据链不使用恢复额度；含模型动作的链仍受恢复额度及执行占用保护。模型动作还要检查空闲状态、待处理权限及预算等运行条件。
- 去重和提交凭据由插件管理，重复回调、重载或结果不明不会直接重发已记录提交。

## 8. 可直接照配的示例

### 8.1 工具权限等待 5 分钟通知

登记 Webhook 目标，创建 notify 快捷动作：选择目标，正文设模板“会话 {{agent.id}} 的 {{request.name}} 已等待 {{wait.minutes}} 分钟”，按需填次数上限。

新建 slowRequest 规则，同组条件为 wait.minutes gte 5 和 request.kind equal tool，步骤选通知动作，启用并保存。10 分钟再次提醒可增加另一条阈值 10 的规则。

### 8.2 拒绝特定工具命令

创建 permission 动作，decision 选 deny，填写理由。规则选 agent.permission.before、限定工作区，将 request.command equal git push 与 provider 等条件放同组，末步选择拒绝动作。

命令只做字面比较，不进行 shell 解析；git push origin main 不等于 git push，应按实际投影值配置。

### 8.3 启动配置组合

分别保存 instruction、env、tool、mcp 动作；规则选 create/resume/refresh 中需要的时机并指定工作区，按顺序引用。env 变量名可填 PROJECT_MODE；tool 可按需选择 session_context、hook_metadata_get、hook_metadata_set、hook_notify 或 hook_status；mcp 选已登记服务。

### 8.4 成功后压缩并继续

规则选 completed、指定工作区，步骤先选系统压缩动作，再选保存好的 continue 动作，completion 保持 turn_finished。使用 /hook-input 任务内容 发起任务，对应用户轮次成功后才有资格执行；仍需通过预算、空闲等检查。

### 8.5 归档前提醒核对恢复任务

选择「工作区归档前」，将 workspace.hasActiveRecovery 等于 true 和 workspace.hasUncertainRecovery 等于 true 分别放进两个条件组，任意一组命中即可。添加「显示归档警告」，填写“工作区仍有恢复任务进行中或结果待确认，请先检查会话执行状态。”如需归档成功后通知团队，另建「工作区归档后」规则，选择已登记的 Webhook 目标。

### 8.6 检查新 Worktree 的项目配置

选择「Worktree 创建后」，将 worktree.sourceCheckout 设为目标仓库的检出目录，添加「检查必需路径」，填入 `paseo.json`。该文件必须已经存在于检出的版本中，稍后执行的 setup 来不及生成它。

### 8.7 只给 setup 设置环境变量

选择「命令运行前」，限定目标工作区，设置条件 request.purpose 等于 setup。添加环境变量 PROJECT_MODE，填入固定值 review。teardown、端口脚本和终端不会应用这条规则。

## 9. 排除范围

以下实现内容不作为可直接配置能力展开：

- 兼容 compact 别名、旧 trigger/errorCodes/messageContains、旧 substitute：新配置使用 command、条件构建器和值来源编辑器。
- definitionVersion、stepId、shortcutId、revision、快照、delivery/message ID、历史状态和内部 RPC 参数。
- 历史保留条数、保留时间与维护周期：由执行器管理，当前不提供界面编辑；策略见 [架构设计第 3.1 节](DESIGN.md#31-历史保留与去重账本)。压缩等待与高级执行保护的可编辑参数见第 1.1 节。
- optionDenyReason：仅兼容旧 option 动作，旧值存在时可能显示，不是新建动作常规参数。
- 未登记原始 payload、完整工具输入输出、独立执行任意脚本的动作（`command` 仅支持 `/compact`，`wrap` 会在启动时执行配置的程序，stdio MCP 在目标管理中登记）、任意工具定义、跨会话元数据写入。

## 10. 实现依据

| 核对内容 | 主要代码 |
| --- | --- |
| Hook 注册及路由 | index.server.ts |
| Worktree 创建、终端和命令启动 | server/launch-hooks.ts |
| 工作区创建、归档检查和通知 | server/workspace-hooks.ts |
| 时机、兼容动作、字段、操作符 | shared/event-catalog.ts |
| Action/Hook schema、绑定校验及参数解析 | shared/hook-actions.ts、shared/rules.ts |
| 失败条件差异 | shared/conditions.ts |
| 值来源及类型规则 | shared/value-spec.ts |
| 元数据及删除语义 | shared/metadata.ts、client/metadata-editor.tsx |
| 快捷动作、引用与内联解绑 | shared/action-templates.ts、client/action-template-panel.tsx、client/hook-editor-state.ts |
| 参数编辑入口 | client/action-parameters.tsx、client/value-source.tsx、client/rule-actions.tsx |
| 规则编辑入口 | client/settings.tsx、client/rule-builder.tsx、client/hook-settings.tsx |
| 高级参数校验与草稿合并 | shared/contracts.ts、client/settings-draft.ts、client/execution-guards.tsx |
| 共享动作链管理与绑定 | client/action-lists-editor.tsx、client/action-list-state.ts、client/action-list-binding.tsx |
| 自定义字段入口 | client/event-field-picker.tsx |
| 连接校验、迁移与测试结果隔离 | shared/targets.ts、shared/contracts.ts、client/shortcut-settings.ts、client/target-connection-editor.tsx、client/webhook-test-guard.ts、server/targets.ts |
| 启动、普通 Hook、通知预算 | server/hook-runner.ts |
| 历史分页、缓存、维护与防重账本 | server/history-reader.ts、server/history-maintenance.ts、server/history-ledger.ts |
| 历史分类与筛选 | shared/execution-classification.ts、shared/history-filter.ts、client/history-controls.tsx、client/status.tsx |
| 超时、权限、工具失败、上下文越线 | server/event-runtime.ts |
| 投递及连接解析 | server/feedback.ts、server/targets.ts |
| 链约束及模型执行 | shared/action-bindings.ts、server/success-chain.ts、server/recovery.ts |

本文属于静态实现分析，不代表已对所有 provider、Webhook、MCP 服务实际联调。
