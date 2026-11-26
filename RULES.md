# 通用恢复规则

打开 Settings → Plugins → Paseo Hook Actions，在“自定义规则管理”中可以搜索、筛选或直接新增规则。点击“编辑”可修改、启停、删除或排序已有规则。弹窗里的“添加规则”和“确认修改”更新列表草稿，点击列表底部的“保存规则”才会生效。“取消”放弃本次列表编辑。如果保存时发生版本冲突，草稿会保留，可先复制表达式，再取消编辑并基于当前配置重新合并修改。

规则按列表从上到下匹配，界面中的“匹配优先级”数字越小越优先。编辑时，每条规则末尾会出现六点拖动手柄。手机长按约 350 毫秒后上下拖动，桌面可用鼠标直接拖动。拖动时会高亮规则和落点，松手后更新草稿，取消手势可保留原顺序。轻点或用键盘激活同一手柄，可选择完整列表中的目标位置，包括搜索或状态筛选隐藏的规则。移动一条规则会保留其他规则之间的相对顺序。只有一条规则时手柄禁用。宽泛规则应放在更具体的规则之后。

## 条件构建器

预定义字段为 provider、error.code、error.message。组内条件使用 AND，条件组之间使用 OR，表达式预览显示括号。运算符支持 equal、not_equal、contains、wildcard、regex。

equal 和 not_equal 区分大小写；contains 忽略大小写；wildcard 的 * 匹配任意文本，其他字符按字面匹配；regex 使用 JavaScript 正则表达式，保存时校验语法。错误码从结构化 code、JSON 包装和文本中的完整 token 提取。缺失错误码不会匹配 not_equal。

动作链最多 8 步，每一步确认完成后才执行下一步；支持 command（候选命令当前为 /compact）、prompt（自定义提示）和 continue（预填接续任务提示，可修改）。prompt 与 continue 都向原会话发送普通文本并观察对应回合完成。任何一步失败、被取消、结果不确定或有外部输入都会停止后续动作。

压缩并发上限只约束 compact 步骤：每次压缩前获取槽位，压缩与结算窗口结束或该步骤异常退出时释放；后续提示等待不占槽，同一动作链中的下一次 compact 需要重新获取槽位。

表达式是结构化规则的单行可复制展示，文本通过 JSON 转义；当前只读，不反向解析或执行表达式文本。新规则保存 conditions（OR 条件组数组，组内是 AND 条件数组）和 actions。旧版 providers / trigger 保持兼容，首次编辑条件或动作时转换为新模型。

## 旧版匹配与动作

- 按数组顺序选择第一条启用且匹配的规则，单个失败事件只运行一条规则。空数组表示没有自动恢复规则。
- providers 使用 Paseo 的 provider ID，区分大小写；星号 * 匹配任意 provider。后台 agent 仍会跳过。
- errorCodes 匹配结构化 code、JSON 包装中的 code 或错误文本中的完整错误码 token，区分大小写；messageContains 对错误文本做不区分大小写的字面子串匹配。只检查错误文本的前 65536 字符。
- 两组触发条件都非空时要求同时满足；每组内部任一项匹配即可。至少一组非空。
- actions 支持一个 continue，或一个 compact 后接一个 continue。continue.prompt 为 1–4000 字符的普通提示，不能以斜杠开头；不支持任意脚本、任意命令、fork 或自动授权。
- compact 仍要求 provider 提供 compact 命令，并产生可观察的手动压缩完成事件。配置其他 provider 不代表它自动具备兼容能力。
- 最多 20 条规则，ID 唯一。每个 incident 中每个动作步骤只提交一次，重复类型的步骤使用不同 message ID。观察时间、compact 并发上限、每会话每小时恢复上限属于全局执行保护，不在规则配置页提供编辑入口；已有配置值继续生效并保留。完成条件与再次失败的停止策略由执行器固定提供。

## 示例

下面数组保留默认 compact 场景，并展示第二条仅续执行规则。第二条默认关闭，启用前应将 provider ID、错误码和文本改为实际错误。

```json
[
  {
    "id": "codex-turn-limit",
    "enabled": true,
    "providers": ["codex"],
    "trigger": {
      "errorCodes": ["session_turn_limit_exceeded"],
      "messageContains": []
    },
    "actions": [
      { "type": "compact" },
      { "type": "continue", "prompt": "请依据压缩摘要、现有工作区状态和最近要求接续未完成任务，先核对进度，避免重复操作。" }
    ]
  },
  {
    "id": "temporary-provider-error",
    "enabled": false,
    "providers": ["codex"],
    "trigger": {
      "errorCodes": ["upstream_busy"],
      "messageContains": ["please try again"]
    },
    "actions": [
      { "type": "continue", "prompt": "上次请求暂时失败。先核对当前进度和已有结果，接续尚未完成的任务，避免重复产生副作用。" }
    ]
  }
]
```

## 生命周期与兼容

设置 schema 从 v1 迁移到 v2，旧 allowedProviders 转为默认规则的 providers，保留原有数量、长度和拼写，不截断或自动去除空白；自动恢复开关、超时和限制也会保留。旧 journal 可继续读取。新 incident 保存命中规则快照，包括配置的续执行提示；不要把凭证放进提示。聊天记录不会被复制到 journal。

运行中修改、删除或停用命中的规则会在下次核验时停止后续动作。已经提交的命令或请求可能继续运行。检查与发送之间仍存在 SDK 层面的竞态。

续执行再次命中该规则时进入 tripped，停止该会话的后续自动恢复，可在检查原会话后手动重试。其他错误暂停；发送结果不确定时不自动重发；插件重载不会重放未完成动作。

为支持仅含结构化错误码的手动重试，journal 会保存失败 turn ID、输入位置、错误码及错误文本的 SHA-256 摘要。重试只有在 provider、时间线 epoch、最近输入和当前错误摘要都与证据一致时才复用该错误码。旧 journal 没有这些证据时仍可按错误文本匹配，不猜测缺失的错误码。

当前自动触发源为 agent.turn.after 的 failed 事件，不支持按轮数、时间表或普通聊天消息触发。仅续执行模式会立即尝试一次，不包含延迟退避。真实第三方供应商在 compact 后是否重置会话计数仍需单独验证。
