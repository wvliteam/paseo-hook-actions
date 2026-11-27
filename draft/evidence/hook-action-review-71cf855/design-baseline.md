# Agent 会话 Hook + Action 规则引擎详细设计

- 文档状态：设计草案，尚未实施。
- 编写日期：2026-11-26。
- 代码基线：`1f58179`，项目 `paseo-hook-actions`。
- SDK 基线：`@getpaseo/plugin`、`@getpaseo/client`、`@getpaseo/protocol` 均为 `0.17.4`。
- 当前插件最低版本声明：Paseo `>=0.17.4`。
- 本次交付范围：设计文档；不修改插件源码、配置、依赖，不安装或重载插件。

本文中的“拟议”“首版”均指本次设计的通用规则模型，不表示当前插件已经具备对应能力。SDK 事实以项目安装的 `0.17.4` 类型声明为基准，官方文档用于核对语义；后续实施前仍应核对目标 daemon 的实际版本与能力。

## 1. 结论与目标

方案可行，适合将当前的错误恢复插件扩展为面向 Agent 会话执行过程的声明式规则引擎。

插件预定义 Hook 目录、Action 目录与二者的绑定策略，用户只通过界面选择触发事件、匹配条件、动作以及动作参数。界面与服务端共用定义和校验规则，服务端执行预先实现的动作处理器。

用户提出的三类定义之外，需要增加“规则实例”承载用户配置。静态绑定关系负责约束可配置组合，运行时仍需检查请求、会话状态、能力与动作完成条件。

### 1.1 用户配置模型

```text
选择 Hook
  → 根据该 Hook 选择字段、运算符和匹配值
  → 从兼容 Action 中选择一个或多个动作
  → 填写参数或引用事件字段
  → 预览、校验并保存规则
```

Hook 参数是事件传入的只读数据，不是用户传给 SDK 的输入；Action 参数才是需要执行时传入的数据。

类别、字段、运算符与枚举值适合下拉菜单。提示文本、数值、布尔值和结构化键值应使用相应控件，不要求所有输入都变成下拉菜单。

### 1.2 目标

1. 以 SDK 契约为依据，清晰呈现用户可匹配、可引用的字段。
2. 将界面选项、持久化校验与实际执行限制绑定到同一套目录。
3. 支持有顺序、有完成标准的动作链。
4. 保留当前恢复流程的去重、关联、取消、并发限制和不确定状态处理。
5. 扩展新 Hook 或 Action 时，以增加定义、处理器与契约检查为主，减少界面分支。
6. 保证旧规则与现有恢复记录能够被读取，迁移不导致自动重放操作。

### 1.3 首版范围

| 层次 | 纳入内容 |
| --- | --- |
| 用户可选 Hook | `agent.turn.before`、`agent.turn.after`、`agent.permission.before`、`agent.permission.after` |
| 用户可选 Action | `message.send`、`session.compact`、`permission.respond`、`metadata.set` |
| 内部收尾 Hook | `agent.close.after`、`agent.archive.after` |
| 规则匹配 | 按 Hook 分发、按列表优先级选择首条有效匹配规则；组内 AND、组间 OR |
| 目标会话 | 当前事件对应的同一个 Agent；继续默认排除后台 Agent |
| 权限响应 | 首版仅设计 `tool` 类请求的有限参数集，必须显式配置规则 |
| 既有能力 | Codex 轮次上限识别、compact 后续执行、手动检查／重试／取消继续保留 |

首版不纳入：Agent 创建和启动配置注入、workspace/worktree 运维、终端启动拦截、任意脚本、任意 SDK 方法调用、跨 Agent 操作、定时触发，以及通用工具调用前后拦截。`agent.open.before` 可在未来作为单独的启动配置能力设计。

## 2. 设计依据与现状

### 2.1 当前项目结构

| 位置 | 当前实现 | 本设计中的处理方向 |
| --- | --- | --- |
| `index.server.ts` | 只注册 `agent.turn.after`，并注册设置及检查／重试／取消 RPC | 未来扩展事件接入；设置与手动控制保持兼容 |
| `server/controller.ts` | 非后台、`failed` 事件进入恢复；运行中的 worker 优先接收轮次结果 | 分离通用事件分发与失败恢复逻辑，保留观察事件优先投递 |
| `shared/conditions.ts` | 固定 `provider`、`error.code`、`error.message`，AND/OR 条件组 | 升级为按 Hook 登记的类型化字段 |
| `shared/rules.ts` | 错误匹配、顺序动作、默认规则与旧格式兼容 | 扩展为目录 ID、类型化参数与绑定校验 |
| `server/recovery.ts` | compact、发送提示、时间线关联、完成观察与停止条件 | 保留业务执行机制，作为组合 Action 的实现基础 |
| `server/paseo-session.ts` | 会话快照、命令查询、时间线、发送与状态投影 | 扩展受控 SDK 适配能力 |
| `server/store.ts` | 每 Agent journal、文件锁、原子写入 | 复用存储机制，避免把长生命周期恢复锁扩展到所有控制动作 |
| `client/rule-builder.tsx` | 条件编辑、动作编辑、表达式预览 | 由目录驱动字段、控件和动作候选 |
| `shared/contracts.ts` | host 级设置，设置 schema 版本为 2 | 未来通过新设置版本进行显式迁移 |

### 2.2 必须保留的 SDK 语义

1. 本文选取的四个执行期 Hook 都是通知，Paseo 不等待处理器完成后才继续执行会话。
2. `agent.turn.before` 在轮次开始时通知，不是修改本轮输入或通过返回值阻止本轮执行的拦截点。
3. `agent.turn.after` 同时覆盖 `completed`、`failed`、`canceled`，通过 `outcome` 区分。
4. `agent.permission.before` 表示请求进入待处理状态，回应需要调用 SDK，不是返回一个布尔值。
5. `agent.permission.after` 提供 `requestId` 与 `resolution`，没有原始 `request`。
6. Hook 中的 `agent` 不是完整会话快照，不能从中假定存在 `status`、`pendingPermissions` 或 `activeTurn`。
7. `send()` 的 Promise 完成表示 daemon 接收了消息，不表示对应轮次完成。
8. 当前项目中的 compact 是命令查询、发送 `/compact`、观察压缩完成等操作的组合，不是可假定存在的 `agent.compact()` 方法。
9. SDK handle 属性反映其最近观察到的状态；执行前需要显式刷新所需状态。
10. 时间线订阅不自动补齐断线期间的历史，完成判断需要结合关联、补读与窗口有效性检查。

### 2.3 静态映射的定位

SDK 向 Hook 处理器提供 `paseo` 和 `signal` 上下文，没有直接提供一张“每个 Hook 只准调用哪些 SDK 方法”的完整白名单。

本文定义的 `hook → action` map 是插件自己的能力开放策略。某个组合暂不开放，不代表 SDK 技术上禁止调用；某个组合可配置，也不代表事件触发后始终满足执行条件。

因此，映射至少需要表达三层限制：

- **目录兼容性**：该 Hook 是否提供此 Action。
- **事件兼容性**：例如仅对 `completed/failed` 轮次开放自动发送，仅对 `tool` 类待处理请求开放首版权限响应。
- **运行时兼容性**：会话是否仍空闲、请求是否仍待处理、命令能力是否存在。

## 3. 总体架构

```mermaid
flowchart TD
  SDK[SDK Hook 事件] --> Router[事件接入与归一化]
  Router --> Observers[先投递运行中任务的观察器]
  Observers --> Matcher[按 Hook 和优先级匹配规则]
  Catalog[共享定义目录与校验 schema] --> UI[规则编辑界面]
  Catalog --> Matcher
  Catalog --> Validator[绑定与参数校验]
  UI --> Save[服务端校验后保存设置]
  Matcher --> Validator
  Validator --> Guards[刷新会话与能力检查]
  Guards --> Runner[动作执行与完成观察]
  Runner --> Store[执行记录与状态投影]
  Runner --> SDKAPI[受控 SDK 适配器]
  SDKAPI --> SDK
```

### 3.1 职责分层

| 层 | 职责 | 不承担的工作 |
| --- | --- | --- |
| 共享目录 | 定义 ID、显示信息、字段、参数、静态绑定与校验规则 | 不持有 SDK 实例，不执行副作用 |
| 界面 | 根据目录生成控件、限制选择、展示约束与错误 | 不自行决定服务端是否允许执行 |
| 事件接入 | 接收通知、建立上下文、投递观察事件、启动规则判定 | 不阻塞通知以模拟 SDK 拦截 |
| 匹配器 | 解析已登记字段、判断用户条件与绑定事件条件、选择规则 | 不把缺失数据猜成有效值 |
| 执行协调器 | 管理会话任务、权限控制通道、取消与限额 | 不把所有操作塞入同一个长期互斥锁 |
| Action 执行器 | 调用 SDK、观察完成、返回统一结果 | 不允许用户指定任意代码或方法名 |
| 存储与投影 | 持久化步骤、关联证据、去重与状态 | 不以界面投影失败为由重发业务操作 |

### 3.2 三类上下文必须分开

- `hook`：不可变的原始事件数据，匹配本次事件时使用。
- `derived`：显式登记的补充字段，可能通过原请求关联、错误提取或 SDK 读取获得。
- `runtime`：最新会话状态、执行 ID、消息 ID、取消信号等执行上下文；默认不作为用户自由引用源。

不要用刷新后的会话数据覆盖原始 `outcome` 或 `turnId`，否则会把历史事件与后续轮次混在一起。

`paseo`、函数、`AbortSignal`、SDK handle 等对象仅供服务端执行器使用，不进入用户配置或可选择字段目录。

## 4. 领域实体与契约

以下 TypeScript 仅用于说明设计契约，不是本次新增的可执行实现。后续实现应关联 SDK 类型，并使用实际 runtime schema 做校验。

公共辅助契约如下，确保目录与规则都只能表达有限、可校验的数据：

```ts
type JsonValue = null | boolean | number | string | JsonValue[]
  | { [key: string]: JsonValue };

interface Condition {
  fieldId: string;
  op: string;
  value?: JsonValue;
}

type PredicateDefinition =
  | { kind: "compare"; condition: Condition }
  | { kind: "all" | "any"; items: PredicateDefinition[] };

interface AvailabilityDefinition {
  sdkVersionRange: string;
  paseoVersionRange: string;
  requiredHostFeatureIds: string[];
  requiredCapabilityIds: string[];
}

interface LegacyMatchDefinition {
  kind: "compat.recovery_v2";
  sourceRule: JsonValue;
}
```

`op`、能力 ID 和解析器 ID 必须属于插件目录中的已知集合；这里用 string 表达序列化形式，不表示接受任意方法名。`sourceRule` 还必须通过旧版规则 schema 校验。能力检查 ID 可以映射为 SDK 查询或复合判断，不能假定 SDK 存在同名的原生 capability 字段。

### 4.1 HookDefinition

Hook 定义描述事件身份、语义和可交互字段。

```ts
type HookId =
  | "agent.turn.before"
  | "agent.turn.after"
  | "agent.permission.before"
  | "agent.permission.after";

interface HookDefinition {
  id: HookId;
  label: string;
  description: string;
  definitionVersion: number;
  timing: "notification";
  fields: FieldDefinition[];
  availability: AvailabilityDefinition;
}
```

`id` 优先直接使用 SDK Hook 名，减少额外转换。显示名称可本地化；逻辑判断和持久化不使用显示名称。

### 4.2 FieldDefinition

字段定义同时服务条件构建器与参数绑定。

```ts
interface FieldDefinitionBase {
  id: string;
  label: string;
  displayPath?: string;
  valueType: "string" | "number" | "boolean" | "enum" | "json";
  enumValues?: string[];
  optional: boolean;
  nullable: boolean;
  operators: string[];
  availableWhen?: PredicateDefinition;
  allowCondition: boolean;
  allowParameterBinding: boolean;
}

type FieldDefinition = FieldDefinitionBase & (
  | {
      source: "hook";
      pathSegments: ReadonlyArray<string | number>;
      resolverId?: never;
    }
  | {
      source: "derived";
      resolverId: string;
      pathSegments?: never;
    }
);
```

约束：

1. 原始字段的 `pathSegments` 由插件预定义，用户配置只保存已登记的 `fieldId`。`displayPath` 用于展示，不作为直接执行的路径。
2. `availableWhen` 表达分支前提，例如 `outcome.kind = failed`。
3. `optional` 与 `nullable` 分别表达“不存在”和“存在但为 null”。
4. `resolverId` 只引用服务端已实现的字段解析器，不是可执行表达式。
5. 开放 JSON 对象不自动递归展开。首版仅登记通用字段，特定 provider 的字段通过适配器补充。
6. 补充字段明确说明来源、读取成本、失效条件与失败行为。
7. 内部关联标识即使可见，也可以禁止用户覆写或用于不相关参数绑定。
8. `source = hook` 与 `source = derived` 使用互斥契约；前者通过规范路径段取值，后者调用已登记解析器，避免来源和取值方式不一致。

### 4.3 ActionDefinition

Action 是插件的稳定操作实体，可封装单个 SDK 操作或多个 SDK 操作。

```ts
type ActionId =
  | "message.send"
  | "session.compact"
  | "permission.respond"
  | "metadata.set";

interface ActionDefinition {
  id: ActionId;
  label: string;
  description: string;
  definitionVersion: number;
  inputSchemaId: string;
  inputFields: ParameterDefinition[];
  completionModes: string[];
  defaultCompletionMode: string;
  effect: "message" | "permission" | "metadata";
  lane: "workflow" | "permission-control" | "state";
  availability: AvailabilityDefinition;
}
```

SDK 类型用于约束适配器，Zod 等 runtime schema 用于校验持久化与解析后的值；表单描述采用可共享的数据结构。

实际执行函数保存在服务端注册表，以 `ActionId` 查找。函数、SDK 客户端、凭证和上下文不序列化给客户端。

### 4.4 ParameterDefinition 与参数值

```ts
interface ParameterDefinition {
  id: string;
  label: string;
  valueType: "string" | "number" | "boolean" | "enum" | "json";
  required: boolean;
  enumValues?: string[];
  defaultValue?: JsonValue;
  allowedSources: Array<"literal" | "field" | "template">;
  availableWhen?: PredicateDefinition;
  systemManaged: boolean;
}

type ValueSpec =
  | { kind: "literal"; value: JsonValue }
  | { kind: "field"; fieldId: string }
  | {
      kind: "template";
      parts: Array<
        | { kind: "text"; value: string }
        | { kind: "field"; fieldId: string }
      >;
    };
```

设计约束：

- 参数 schema 决定最终类型，`ValueSpec` 只是值的来源描述。
- 字段引用需要同时满足“来源存在”“该 Hook 提供”“允许引用”“类型兼容”。
- 字符串模板仅做已登记字段插值，不执行 JavaScript、函数调用或任意表达式。
- JSON 参数中的可绑定叶子节点应有 schema 描述，不支持藏在任意 JSON 内的未声明引用。
- 解析引用后必须再次校验最终参数，不能只校验 `ValueSpec` 外壳。
- 缺失的必填参数使当前动作不可执行；不转换为字符串 `undefined`、空字符串或默认批准。

### 4.5 BindingDefinition

```ts
interface BindingDefinition {
  hookId: HookId;
  actionId: ActionId;
  eventGuards: PredicateDefinition[];
  systemBindings: Record<string, string>;
  runtimeGuardIds: string[];
  parameterConstraints: string[];
  disabledReason?: string;
}
```

`PredicateDefinition` 是插件实现的有限条件描述，例如字段比较与 AND/OR，不是任意代码。`runtimeGuardIds` 指向服务端已实现的检查器。

绑定数据可以组织为：

```text
BindingMap[hookId][actionId] = BindingDefinition
```

界面用它生成候选 Action、自动绑定和约束说明；保存与执行时分别再校验一次。

### 4.6 RuleInstance

规则实例承载用户的实际选择。

```ts
interface RuleInstance {
  id: string;
  enabled: boolean;
  definitionVersion: number;
  hookId: HookId;
  conditions: Condition[][];
  actions: Array<{
    stepId: string;
    actionId: ActionId;
    params: Record<string, ValueSpec>;
  }>;
  compatMatch?: LegacyMatchDefinition;
}
```

说明：

- 规则数组顺序继续作为优先级的唯一来源，界面序号由数组位置计算，避免另存 `priority` 后发生不一致。
- 条件组内 AND、组间 OR；空条件语义必须固定为“无附加用户条件”，不能依赖数组方法的偶然结果。
- 即使用户没有附加条件，后台会话排除、绑定事件条件和运行时检查仍有效。
- `stepId` 在编辑、重排与运行记录中保持稳定，不直接使用数组下标充当步骤身份。
- `definitionVersion` 标识规则依赖的目录契约版本，与插件包版本、设置迁移版本分别管理。
- `compatMatch` 只用于受控迁移旧规则，用户不能借它指定任意匹配函数。
- 首版继续限制最多 20 条规则、每条最多 8 个动作，空规则列表表示关闭自动匹配。

## 5. Hook 目录

### 5.1 四个 Hook 的公共字段

原始事件的 `agent` 来自 `PluginHookAgent`。

| 字段 | SDK 类型 | 首版用途 |
| --- | --- | --- |
| `agent.id` | string | 显示、精确匹配、执行目标自动绑定 |
| `agent.provider` | string | provider 下拉与精确匹配 |
| `agent.cwd` | string | 工作路径匹配 |
| `agent.workspaceId` | string 或 null | 按工作区匹配，可不设置 |
| `agent.parentAgentId` | string 或 null | 可登记为高级条件 |
| `agent.title` | string 或 null | 可选文本匹配 |
| `agent.background` | boolean | 执行器默认排除；界面说明该约束 |
| `agent.metadata` | JSON record | 只开放明确登记的插件字段，不枚举任意动态键 |

`status`、`activeTurn`、`pendingPermissions` 等不是这些 Hook 的公共原始字段。需要它们时，执行器刷新会话快照。

### 5.2 agent.turn.before

原始参数：`{ agent, turnId }`；`turnId` 可以为 null。

适合：记录本轮开始、更新插件元数据、建立轮次关联。

首版不开放向当前会话自动发送或 compact。该限制属于插件策略，避免把开始通知误当作可以修改本轮输入的拦截点，也避免每次开始都排入下一轮消息。

### 5.3 agent.turn.after

原始参数：`{ agent, turnId, outcome }`。

| 字段 | 类型与分支 | 匹配建议 |
| --- | --- | --- |
| `turnId` | string 或 null | 精确关联；缺失时不能猜测 |
| `outcome.kind` | completed / failed / canceled | 枚举下拉 |
| `outcome.error.message` | failed 时存在的 string | 文本匹配 |
| `outcome.error.code` | failed 时可选的 string | 错误码匹配 |
| `outcome.reason` | canceled 时存在的 string | 取消原因匹配 |

没有单独的“成功 Hook”“失败 Hook”“取消 Hook”；在同一个事件下按 `outcome.kind` 分支。

此事件不携带完整聊天正文。若以后支持输出文本匹配，必须通过显式登记的派生字段读取时间线，按事件的 `turnId` 关联；不能将“当前最新一轮”直接当作触发事件对应的轮次。

### 5.4 agent.permission.before

原始参数：`{ agent, request }`。

| 字段 | SDK 类型 | 首版策略 |
| --- | --- | --- |
| `request.id` | string | 系统自动绑定为回应目标 |
| `request.provider` | provider 标识 | 可登记匹配 |
| `request.kind` | tool / plan / question / mode / other | 枚举匹配；首版响应限定 tool |
| `request.name` | string | 精确或文本匹配 |
| `request.title` | 可选 string | 可选文本匹配 |
| `request.description` | 可选 string | 可选文本匹配 |
| `request.input`、`detail` | 可选对象 | 由已知适配器登记稳定子字段 |
| `request.actions` | 可选动作数组 | 运行时核对提供的选择，不假设静态菜单完整 |
| `request.suggestions`、`metadata` | 可选开放数据 | 首版不直接展开为通用参数菜单 |

请求挂起不表示本轮已经结束。首版不能在该事件里一边回应权限一边盲目发送“继续”消息。

### 5.5 agent.permission.after

原始参数：`{ agent, requestId, resolution }`。

| 字段 | 类型与分支 | 首版用途 |
| --- | --- | --- |
| `requestId` | string | 关联原请求 |
| `resolution.behavior` | allow / deny | 结果匹配 |
| `resolution.selectedActionId` | 可选 string | 已选动作关联 |
| `resolution.message` | deny 分支可选 string | 拒绝原因匹配 |
| `resolution.interrupt` | deny 分支可选 boolean | 可选结果匹配 |
| `resolution.updatedInput`、`updatedPermissions` | allow 分支可选数据 | 首版不自动展开 |

该事件没有 `request.kind`、`request.name` 或 `request.input`。以后如需按原始请求匹配，应在 before 阶段建立以 Agent 与 requestId 为键的关联，或者使用可验证的 SDK 读取结果。

关联缓存缺失、重启后丢失或结果无法核实时，字段标记为不可用；不能猜测原始请求，不能据此执行需要该数据的动作。

### 5.6 内部收尾事件

`agent.close.after` 与 `agent.archive.after` 首版仅供执行器内部使用，不作为用户可配置的规则入口。

接收后停止该 Agent 的后续自动动作、唤醒等待器、收尾执行记录。取消插件任务不等于撤销已经提交给 provider 的操作；归档事件到达时也不能假定所有运行资源已经清理完毕。

## 6. Action 目录及完成标准

### 6.1 message.send

底层：`agent.send(text, options)`；目标固定为本次事件的 Agent。

| 参数 | 来源与校验 | 首版界面 |
| --- | --- | --- |
| `text` | 必填字符串，1–4000 字符；不以斜杠开头 | 文本框；可选择固定文本、兼容字段引用或受限模板 |
| `completion` | accepted / turn_finished | 枚举；默认 turn_finished |
| Agent、消息 ID、发送来源、队列行为 | 系统管理 | 只读说明，不提供自由填写 |
| 轮次观察超时 | 沿用内部设置或对应配置覆盖 | 默认不新增编辑入口 |

执行前要求：绑定事件允许、会话未关闭或归档、非后台、无其他活动轮次、无待处理权限、规则仍有效、事件未过时。

SDK 调用前后存在状态变化窗口，仍采用插件自身消息来源与 queue 策略降低打断新轮次的风险，但不宣称具备 SDK 原子条件发送能力。

完成标准：

- `accepted`：SDK 调用确认消息已被接收；界面显示“消息已接收，尚未确认轮次完成”。
- `turn_finished`：关联到本动作消息及其 turn 后，确认该轮次为 completed。失败、取消、外部输入、观察失效或超时按相应状态停止。

首版 `accepted` 仅允许作为动作链最后一步，避免后续动作把消息接收误认为业务已完成。带后续步骤时使用 `turn_finished`。

现有 `prompt` 与 `continue` 可作为此 Action 的迁移入口和界面预设；两者的旧等待、失败与熔断语义不能在迁移中丢失。`continue` 不是新增一个假定存在的 SDK 方法。

### 6.2 session.compact

组合流程：检查命令能力 → 取得压缩槽位 → 订阅／补读准备 → 发送 `/compact` → 观察手动压缩完成 → 结算窗口 → 再次核验。

| 参数 | 设计 |
| --- | --- |
| `timeoutMs` | 执行器参数，默认继承现有 compactTimeoutMs；初始默认 120000 ms，继承当前 30000–600000 ms 范围 |
| `settleWindowMs` | 执行器参数，继承现有值；初始默认 1000 ms，不放宽现有固定结算要求 |
| 命令文本 | 固定为 `/compact`，用户不能改为任意斜杠命令 |
| 完成方式 | 固定为观察到有效压缩完成并经过结算窗口，不提供 accepted 模式 |

这些参数可存在于 Action 的运行输入与描述中，首版仍由内部设置提供；是否在高级表单开放应单独决定，不因实体化而默认扩大界面范围。

压缩和结算窗口结束后释放压缩槽位；后续消息等待不占用槽位。动作链中的后续 compact 步骤重新获取槽位。

超时、断线或无法确认是否提交时进入 uncertain，不重发。压缩完成只证明观察到相应事件，不代表上游供应商的轮次限制一定重置。

### 6.3 permission.respond

底层：`agent.respondToPermission({ requestId, response })`。

首版仅允许在 `agent.permission.before` 且 `request.kind = tool` 时配置。

| 参数 | 来源与限制 |
| --- | --- |
| `requestId` | 自动绑定当前 `request.id`，用户不可修改 |
| `response.behavior` | allow / deny，必须显式选择 |
| `response.message` | 仅 deny 分支可填 |
| `selectedActionId` | 首版不作为任意文本开放；未来需要时从实际请求动作中核对 |
| `updatedInput`、`updatedPermissions`、`interrupt` | SDK 存在的参数，但首版不因 API 存在就全部开放 |

执行前刷新 Agent，并确认对应 requestId 仍在待处理请求中；核对请求类别、已选策略与实际请求匹配。

请求已经被用户或其他处理器解决时，记录 skipped 或明确的请求失效原因，不选择另一个 pending 请求代替，不自动再次提交回应。

SDK 成功回应表示本次响应调用得到确认，不等于工具已执行完毕或整个轮次已结束。首版该 Action 为终结步骤，之后不自动追加发送“继续”；用户可通过 permission.after 规则记录结果。

如果 SDK 调用超时，不能仅凭之后出现一个相似 resolution 就断言本插件的调用一定成功；结果不明应保留不确定状态，不重复批准或拒绝。

### 6.4 metadata.set

底层：`agent.setMetadata(patch)`。

| 参数 | 设计 |
| --- | --- |
| `patch` | 结构化键值，值符合 JSON 类型；允许按已声明 schema 绑定叶子值 |
| 键名 | 限制在插件自定义子命名空间，例如 `<PLUGIN_ID>.custom.<key>` |
| 值为 null | 按 SDK 语义表示删除该键，界面必须明确展示删除效果 |
| 完成标准 | API 确认写入；不能把失败或未知结果显示为成功 |

禁止用户覆盖内部状态键，例如当前 `<PLUGIN_ID>.status`。执行器应核对目标 host 是否支持相应 metadata 能力。

此 Action 在四个执行期 Hook 下均可开放，但仍受目标有效性、参数校验与执行记录机制约束。

### 6.5 动作结果的统一接口

执行器至少返回：

| 结果 | 含义 | 动作链处理 |
| --- | --- | --- |
| succeeded | 达到该 Action 配置的完成标准 | 执行下一步；accepted 终结步骤除外 |
| skipped | 请求已失效等可明确确认的无需执行情形 | 首版停止该动作链并展示原因 |
| blocked | 规则、绑定或运行条件不满足 | 停止，不自动尝试下一条低优先级规则 |
| failed | 有明确失败证据 | 停止 |
| canceled | 插件收到取消信号 | 停止后续动作；已提交操作可能继续 |
| uncertain | 无法确认提交或完成结果 | 持久化并停止，不自动重发 |
| tripped | 达到限额或再次命中恢复规则 | 停止自动循环 |

等待状态是执行中的中间状态，不作为终结成功。完成方式也写入记录，避免把“已接收”与“轮次完成”混为一谈。

## 7. Hook → Action 兼容矩阵

### 7.1 首版矩阵

| Hook | message.send | session.compact | permission.respond | metadata.set |
| --- | --- | --- | --- | --- |
| agent.turn.before | 不开放 | 不开放 | 不开放 | 允许 |
| agent.turn.after | 条件允许 | 条件允许 | 不开放 | 允许 |
| agent.permission.before | 不开放 | 不开放 | 条件允许 | 允许 |
| agent.permission.after | 不开放 | 不开放 | 不开放 | 允许 |

“允许”仍需通过参数、目标会话和能力检查；不是无条件调用保证。

### 7.2 事件条件

- `turn.after → message.send/session.compact`：默认仅允许 outcome 为 completed 或 failed，不在用户取消后默认自动续执行。
- `permission.before → permission.respond`：首版限定 tool 类请求，且规则显式选择响应方式。
- 对 metadata 的修改必须符合插件命名空间限制。

事件约束作为 BindingDefinition 的固定约束展示，不隐藏在执行器里。规则的有效匹配条件为：

```text
用户条件
AND 动作链中所有 Binding 的事件约束
AND 插件默认事件范围约束
```

因此，不满足固定事件约束的规则不算匹配。按有效条件选定首条规则后，若随后运行时 guard 失败，则记录停止原因，不回退到下一条规则执行其他副作用。

### 7.3 系统参数绑定

| Action | 参数 | 系统来源 |
| --- | --- | --- |
| 所有会话 Action | 目标 Agent | 原始事件 `agent.id` |
| permission.respond | requestId | 原始事件 `request.id` |
| message.send / session.compact | messageId | 执行记录与稳定 stepId 派生的系统 ID |
| SDK 调用 | 取消信号、日志、客户端 | 当前执行上下文 |

绑定表不能允许规则把任意字符串当作 SDK 客户端、会话句柄或执行函数传入。

### 7.4 运行时 guard 示例

| guard | 检查内容 | 不满足时 |
| --- | --- | --- |
| agent.usable | 非后台、未归档、未关闭 | blocked 或取消 |
| agent.idle | 无活动 turn、未处于运行／初始化中 | 停止当前动作，不抢占用户新轮次 |
| permission.none_pending | 不存在待处理权限请求 | 消息／压缩停止或由已有等待流程处理 |
| permission.request_pending | 指定 requestId 仍待处理且类别匹配 | skipped，不替换请求 |
| command.compact_available | 实际命令列表存在 compact 且查询无错误 | blocked |
| metadata.supported | 当前 host 支持 metadata，键名合法 | blocked |
| rule.snapshot_current | 开关、规则内容和目录契约未变化 | 停止后续动作 |
| event.still_relevant | 原 turn／请求与当前输入、时间线仍可关联 | 停止或 uncertain |

## 8. 条件与参数解析

### 8.1 类型对应的运算符

| 类型 | 首版运算符方向 |
| --- | --- |
| string | equal、not_equal、contains、wildcard、regex、exists、not_exists |
| enum | equal、not_equal、in、exists、not_exists |
| number | equal、not_equal、gt、gte、lt、lte、exists、not_exists；仅对已登记数值字段开放 |
| boolean | equal、exists、not_exists |
| JSON | 默认不提供任意对象匹配；需要时先登记明确子字段 |

匹配值使用字段对应类型，不把数字、布尔值和字符串隐式混用。新字段的大小写策略在定义中显式说明。

现有字符串匹配中 equal/not_equal 区分大小写、contains 忽略大小写等行为，迁移旧规则时保持不变。通配符和正则的展示、语法校验及输入长度限制要明确，不把受限模板变成正则或脚本执行器。

### 8.2 缺失值、null 与分支

1. 分支不可用、补充字段读取失败与值为 null 是不同情况。
2. 缺失值不满足普通比较，包括 not_equal；用户需要使用 exists/not_exists 表达缺失判断。
3. 明确的 null 判断只对允许为 null 的字段开放，不先转成字符串。
4. `outcome.error.*` 在 completed/canceled 下不可用；`resolution.message` 在 allow 下不可用。
5. 引用不可用字段作为必填 Action 参数时，阻止执行并给出字段级原因。
6. 静态校验能发现矛盾时阻止保存；无法静态证明的引用仍必须做运行时校验。

补充字段读取失败、关联无法证实属于 unknown，不等于已经证实字段不存在；不能通过 not_exists 把读取失败转成匹配成功。

### 8.3 派生字段边界

例如原始请求关联、规范化错误码集合、输出正文、状态快照都可能成为未来的 derived 字段，但必须分别登记。

派生字段不能伪装成 SDK 原始参数。其定义应说明：解析器、关联键、超时、是否允许缓存、失效条件与不可用结果。首版不为了扩展字段列表就默认抓取完整时间线或整个 provider 对象。

### 8.4 Hook 对象与点路径语义

本文中的“路径匹配”分成两件事：先按字段路径读取值，再使用该字段允许的运算符比较值。路径本身不是表达式，值匹配支持 wildcard/regex 不代表字段路径也支持通配查询。

Hook 的主体参数可理解为结构体式的嵌套对象：TypeScript 接口描述结构，运行时接收对象。处理器另有包含 paseo、signal 的执行上下文，不能把它与用户可匹配的事件字段混在一起。

例如以下是简化的 `agent.turn.after` 数据，仅展示本节需要的字段，不是完整 SDK payload：

```json
{
  "agent": {
    "provider": "codex",
    "metadata": {
      "paseo-turn-limit-recovery.custom.status": "paused"
    }
  },
  "turnId": "example-turn",
  "outcome": {
    "kind": "failed",
    "error": {
      "code": "session_turn_limit_exceeded",
      "message": "Session turn limit exceeded"
    }
  }
}
```

| 字段表示 | 按登记路径解析的结果 |
| --- | --- |
| agent.provider | codex |
| outcome.kind | failed |
| outcome.error.code | session_turn_limit_exceeded |
| request.kind | 本 Hook 没有登记该字段，配置校验时拒绝 |

JavaScript 的 `event["outcome.error.code"]` 读取名为 `outcome.error.code` 的单个属性，不等于 `event.outcome.error.code`。因此不能把用户输入的点路径直接放进一次方括号访问后，就认为已经实现嵌套读取。

当前 `shared/conditions.ts` 中的 `provider`、`error.code`、`error.message` 是固定逻辑字段名。特别是 error.code 对应提取后的错误码集合，并不是对 SDK event 执行通用路径读取。新解析层与旧兼容解析器必须明确区分。

### 8.5 字段标识、显示路径与规范路径段

内部采用三层表示：

| 层次 | 示例 | 职责 |
| --- | --- | --- |
| fieldId | outcome.error.code | 稳定的目录标识，写入用户规则 |
| displayPath | outcome.error.code | 界面显示和搜索提示，不直接执行 |
| pathSegments | ["outcome", "error", "code"] | 原始事件字段的规范读取路径 |

普通字段的 fieldId 可以与显示路径相同，但不能依赖它们永远等于实际对象路径。派生字段、历史别名和复杂 metadata 键尤其需要这层分离。

以下是目录定义的关键属性示意，省略了标签、运算符等其他必填描述：

```json
{
  "id": "outcome.error.code",
  "source": "hook",
  "displayPath": "outcome.error.code",
  "pathSegments": ["outcome", "error", "code"],
  "valueType": "string",
  "optional": true,
  "nullable": false,
  "availableWhen": {
    "kind": "compare",
    "condition": {
      "fieldId": "outcome.kind",
      "op": "equal",
      "value": "failed"
    }
  }
}
```

#### 含点号的字面键

metadata 的单个键可以包含点号。例如示例中的 `paseo-turn-limit-recovery.custom.status` 是一个键，而不是四层对象。

```json
{
  "id": "metadata.customStatus",
  "source": "hook",
  "displayPath": "agent.metadata[\"paseo-turn-limit-recovery.custom.status\"]",
  "pathSegments": ["agent", "metadata", "paseo-turn-limit-recovery.custom.status"],
  "valueType": "string",
  "optional": true,
  "nullable": false
}
```

不能用一次无条件的 `split(".")` 解析所有显示路径。目录直接保存路径段，避免点号、转义和字面键之间的歧义。这里的括号形式用于显示，不表示首版必须开放用户手写任意括号语法。

#### 数组

目录可以预定义固定的非负整数下标，例如 `pathSegments = ["request", "actions", 0, "id"]`。数组缺少该元素时按字段定义返回缺失结果；不修改原对象。

首版不开放用户自由编写数组过滤器、负数索引、通配段、递归下降或函数表达式。若未来要匹配“数组中任一元素”，应定义显式数组字段／集合运算符，不把路径读取扩展成不受控查询语言。

### 8.6 标准 API、开源库与选型

JavaScript 标准 API 没有直接等价于通用深层点路径 get 的接口。`Reflect.get` 接收一个属性键，也不会自动把 a.b 分成两层；可选链同样不会把动态字符串自动变成对象路径。

| 方案 | 已有能力 | 本插件的使用建议 |
| --- | --- | --- |
| dot-prop | getProperty、hasProperty、parsePath；点路径、数组索引、转义和路径段数组 | 优先评估，作为通用路径解析与读取工具 |
| Lodash | _.get 支持字符串／数组路径和默认值；_.has 检查路径上的自有属性 | 若同时需要其他 Lodash 能力，可复用；不只因路径读取就默认引入全部能力 |
| JSON Pointer | RFC 6901 标准化路径语法，例如 /outcome/error/code | 是规范而非 JavaScript 内置库；外部交换有需求时可另行设计，首版界面不切换语法 |

选型边界：

1. 本草案优先评估 dot-prop，但没有安装或锁定具体依赖版本。实施时核对版本、类型声明、模块格式、Node／Paseo 运行时与客户端打包兼容性。
2. 对静态原始字段，运行时直接使用目录的 pathSegments。parsePath 可用于受控导入或开发辅助，不在每次匹配时重新解释用户自由输入。
3. 只使用读取能力，不向规则开放库的任意写入／删除方法。
4. 库解决通用解析与读取，不负责 Hook 字段白名单、Action 参数类型、事件分支与读取失败语义。
5. dot-prop 的官方说明提醒路径可能访问继承属性；不能仅依赖库的存在性检查作为插件的自有属性策略。Lodash 的访问行为同样需以选定版本的契约为准。
6. 不把普通字段缺失、分支不可用和解析错误统一折叠为某个默认值；匹配层必须拿到明确结果分类。

建议增加薄的字段读取适配层，对条件匹配和 Action 参数引用提供同一接口。需要维护的是业务契约与边界，不是自行重写完整的点路径语法。

### 8.7 统一读取流程

```mermaid
flowchart LR
  Input[选择或输入字段名] --> Catalog[查询当前 Hook 的字段目录]
  Catalog --> Branch[检查来源和事件分支]
  Branch --> Access[路径段读取或登记的派生解析器]
  Access --> Result[存在性与类型结果]
  Result --> Use[条件比较或 Action 参数绑定]
```

处理顺序：

1. 以 Hook ID 和 fieldId 查找定义，不直接以任意字符串遍历对象。字段不属于当前 Hook 时，在保存阶段拒绝。
2. 检查字段是否允许条件匹配或参数引用，再检查 availableWhen；该描述应只依赖已登记的基础分支字段，不形成循环依赖。
3. 原始字段以当前事件 payload 为根，按 pathSegments 只读访问；派生字段交给 resolverId 对应的已登记解析器。
4. 在库读取前落实逐段自有属性策略，例如使用 Object.hasOwn 等能力检查每一段。拒绝原型链访问、危险保留路径段以及越出当前事件根的访问，不使用 eval 或动态函数。
5. 中间可选父节点未提供时返回 missing；不符合事件 schema 的中间类型返回 invalid。不能让空对象、null 或错误结构引发未处理的属性访问异常。
6. 保留读取值的真实类型；值为 false、0、空字符串或 null 不等同于未提供。
7. 将结果交给类型化运算符或 Action 参数校验器。解析为参数后仍要通过该 Action 的实际输入 schema。

只有经过验证的 JSON 式事件数据进入这一读取流程，paseo、signal、SDK handle、函数和任意宿主对象均不是取值根。

### 8.8 读取结果与匹配语义

统一读取接口应返回明确分类，而不是只返回一个值或统一的 undefined。以下为设计契约示意：

```ts
type FieldReadResult =
  | { status: "value"; value: JsonValue }
  | { status: "missing" }
  | { status: "unavailable"; reason: string }
  | { status: "invalid"; reason: string };
```

| 结果 | 含义 | exists | not_exists | 普通比较或参数绑定 |
| --- | --- | --- | --- | --- |
| value | 字段有符合定义的值 | true | false | 按真实类型处理 |
| value 且值为 null | 明确提供的空值 | true | false | 仅接受声明允许的 null 比较／参数 |
| missing | 已确认可选字段未提供，包括按定义视为未提供的 undefined | false | true | 普通比较不匹配；必填参数绑定失败 |
| unavailable | 当前分支不提供该字段，或补充数据读取／关联无法确认 | 不匹配 | 不匹配 | 不匹配；需要该字段的参数不执行 |
| invalid | 路径契约、事件结构或值类型不合法 | 不匹配 | 不匹配 | 阻止相关执行并报告原因 |

示例：

- failed 事件中的可选 error.code 没有提供：missing。
- completed 事件读取仅对 failed 开放的 error.code：unavailable，不将其算作 not_exists 条件命中。
- 原始字段值为 false 或 0：value，不能通过真假值判断误判为缺失。
- permission.after 原请求关联读取失败：unavailable，不能因 not_exists 而触发动作。

这套结果应在预览、条件匹配、表达式说明与 Action 参数绑定中保持一致；不能各自实现一套缺省值逻辑。

### 8.9 用户输入与持久化边界

默认使用带搜索的字段下拉。如果允许输入 a.b，该输入框仍是字段选择器：只能选择或解析为当前 Hook 下唯一、已登记的字段定义，未登记的路径在保存时拒绝。

规则仅持久化 fieldId。真实路径段、读取来源与可用条件由版本化目录提供，用户不能绕过目录提交自定义 pathSegments 或 resolverId。字段定义升级时，需要校验原规则的 definitionVersion。

固定数组下标与含点号键使用目录项提供的显示路径，不要求用户掌握库的所有转义语法。路径中的通配符不等于值匹配的 wildcard；输入 a.*、函数或任意查询表达式不能被自动当作额外匹配能力。

现有 error.code 等兼容逻辑字段保留原解析器。只有明确映射到 SDK 原始路径的字段才使用通用取值工具，不能用新路径解析器替换旧错误码提取后改变原规则语义。

## 9. 规则配置示例

以下 JSON 是拟议规则格式的示意，不是当前版本可直接保存的配置，也不表示新的 schema 已经实现。

### 9.1 轮次上限后 compact 再继续

```json
{
  "id": "codex-turn-limit",
  "enabled": true,
  "definitionVersion": 1,
  "hookId": "agent.turn.after",
  "conditions": [[
    { "fieldId": "agent.provider", "op": "equal", "value": "codex" },
    { "fieldId": "outcome.kind", "op": "equal", "value": "failed" },
    { "fieldId": "outcome.error.code", "op": "equal", "value": "session_turn_limit_exceeded" }
  ]],
  "actions": [
    {
      "stepId": "compact-context",
      "actionId": "session.compact",
      "params": {}
    },
    {
      "stepId": "continue-task",
      "actionId": "message.send",
      "params": {
        "text": { "kind": "literal", "value": "请依据压缩摘要和现有工作区状态接续未完成任务，先核对进度，避免重复操作。" },
        "completion": { "kind": "literal", "value": "turn_finished" }
      }
    }
  ]
}
```

本例只展示 SDK 原始 `error.code` 明确存在时的规则。它不完整替代当前对嵌套错误、封装文本与 Agent 当前错误的识别；旧规则迁移必须保留原错误识别逻辑，见兼容章节。

### 9.2 按工具请求显式配置拒绝响应

```json
{
  "id": "deny-configured-tool",
  "enabled": false,
  "definitionVersion": 1,
  "hookId": "agent.permission.before",
  "conditions": [[
    { "fieldId": "request.kind", "op": "equal", "value": "tool" },
    { "fieldId": "request.name", "op": "equal", "value": "replace-with-an-actual-tool-name" }
  ]],
  "actions": [
    {
      "stepId": "respond-request",
      "actionId": "permission.respond",
      "params": {
        "response": {
          "kind": "literal",
          "value": { "behavior": "deny", "message": "该工具请求命中了已配置的拒绝规则。" }
        }
      }
    }
  ]
}
```

本例默认关闭；工具名需要以目标 provider 实际请求为准。requestId 来自当前事件，不由用户输入。未匹配规则的请求继续保持正常用户处理流程。

### 9.3 参数字段引用

例如 message.send 的文本可引用 `agent.title`，但该字段可为 null。只有确认存在且类型兼容时才能作为必填文本；否则应选择固定文案，或使用明确支持缺省处理的模板设计。

系统自动绑定的 agentId、requestId 和 messageId 不作为自由参数供用户输入。首版不支持引用前一个 Action 的任意输出，避免在尚未定义输出 schema 时形成隐式数据流语言。

## 10. 事件与动作执行流程

### 10.1 事件接入顺序

1. 接收 SDK 通知，记录 Hook、Agent、事件标识和到达时间，保留不可变原始参数。
2. 先将事件投递给正在等待轮次、压缩或权限结果的观察器。
3. 执行内部关闭／归档等收尾处理。
4. 判定该事件是否允许触发新的用户规则，包括后台范围、自身动作归因和重复事件过滤。
5. 获取一致的设置快照，按当前 Hook 筛选规则并保持完整列表顺序。
6. 判断有效匹配条件，选择首条启用且匹配的规则。
7. 创建执行记录、绑定参数并由对应通道调度。

观察事件投递不能被用户规则覆盖，也不能因“这是插件自己发起的轮次”而被丢弃，否则现有等待器可能永远收不到完成事件。

### 10.2 动作开始前

- 检查规则快照、目录版本与全局开关。
- 校验 Action 与 Hook 的绑定，以及步骤级约束。
- 解析固定值、字段引用或模板；再次校验实际参数。
- 刷新会话、请求和命令能力，运行所需 guard。
- 检查执行记录与去重状态，持久化本步骤即将提交的标记及系统 ID。
- 提交一次 SDK 操作，进入对应的确认或观察流程。

### 10.3 动作链推进

每一步达到自己的完成标准后，才能执行下一步。运行时状态变化、外部输入、规则修改、用户取消、观察失效或 Action 明确失败都会停止后续动作。

message.send 的 accepted 模式与 permission.respond 首版必须是最后一步。compact 一律等待压缩与结算完成。不得简单以所有 SDK Promise 均为 void 为由，将它们当作相同完成语义。

### 10.4 执行状态

拟议通用执行记录可使用以下阶段；这不是本次对现有 phase schema 的修改。

```mermaid
stateDiagram-v2
  [*] --> matched
  matched --> checking
  checking --> dispatching
  dispatching --> waiting: 需要观察业务结果
  dispatching --> succeeded: 达到本步骤完成标准
  waiting --> succeeded
  succeeded --> checking: 还有下一步
  checking --> blocked
  checking --> skipped
  dispatching --> failed
  dispatching --> uncertain
  waiting --> failed
  waiting --> uncertain
  waiting --> tripped
  checking --> canceled
  dispatching --> canceled
  waiting --> canceled
```

记录需要同时区分步骤状态与整条执行状态；一个步骤成功但下一步受阻，不能将整条规则显示为成功。

## 11. 并发、控制通道与防循环

### 11.1 普通动作链

同一 Agent 的消息与压缩动作由会话执行协调器串行管理。排队不代表稍后无条件执行；取出任务后仍要检查事件是否过时、是否有外部输入以及当前状态。

全局压缩槽位继续仅约束 compact 步骤，初始默认并发为 2。消息观察不占用压缩槽位。

### 11.2 权限响应独立于长任务等待

权限响应以 `(agentId, requestId)` 做短生命周期互斥和去重，使用独立控制通道。

不能把 permission.respond 排在“正等待该权限被处理”的恢复任务后面，也不能让它等待该任务持有的长期 Agent 文件锁，否则会形成互相等待。

建议将状态写入的短锁、会话工作流所有权与权限请求锁区分开；观察等待不长期持有阻止控制通道推进的共享锁。现有 Store.acquire 的使用边界需要在后续实现时重新梳理，不能直接复制到所有 Action。

### 11.3 自身触发与事件归因

message.send 会触发新的 turn.before/after，权限响应会触发 permission.after。插件必须同时做到：

- 继续向已有任务投递这些事件，完成关联与观察。
- 对是否启动新规则另做判断，防止自身动作形成无上限循环。

归因依赖稳定消息 ID、关联后的 turnId、执行记录与请求 ID。不能把 SDK 没有提供的 causeId、sourceRuleId 等字段当作原始 Hook 字段。

默认阻止同一规则对同一已识别轮次或请求重复提交动作。自身续执行产生的新轮次应继承执行来源与次数限制，而不是每次视作全新、无来源事件。

### 11.4 去重与限额

| 场景 | 建议关联与去重键 |
| --- | --- |
| 有 turnId 的轮次事件 | Hook、Agent、turnId、规则与步骤身份 |
| turnId 缺失的恢复事件 | 复用现有时间线 epoch、输入／错误位置等可验证证据，不只使用当前时间或“最新一轮” |
| 权限事件 | Hook、Agent、requestId、规则与步骤身份 |
| 消息发送 | 执行 ID 与稳定 stepId 对应的系统 messageId |

没有可靠关联证据时停止需要强关联的副作用，不声称所有 SDK Hook 都可实现跨重启 exactly-once。

初始继续保留恢复型消息链每 Agent 每小时最多 3 次的限制，以及再次命中恢复规则时熔断。权限响应和纯 metadata 更新需要独立的请求／状态限流策略，不能机械套用“每小时 3 次恢复”额度。

### 11.5 不确定结果

提交前持久化标记与稳定 ID；调用超时、插件退出、断线或时间线缺口使结果无法确认时记录 uncertain。

稳定 ID 与持久化机制用于插件关联和减少重复尝试，不等价于 SDK 对所有操作提供幂等保证。重载或取消也不能撤销已提交副作用。

首版只允许在有明确新证据、通过现有人工重试检查的情况下重新尝试，不提供“超时就自动重发”。

## 12. 界面交互设计

### 12.1 规则编辑顺序

1. 规则名称／标识、开关与优先级展示。
2. Hook 类别下拉，附事件时序说明。
3. 该 Hook 的条件字段、运算符、匹配值，保留 AND/OR 构建方式。
4. 从 BindingMap 提供的 Action 中选择动作，添加、删除与重排步骤。
5. 按 Action 输入描述展示参数及固定约束。
6. 展示规则摘要、保存校验结果与生效状态。

### 12.2 条件控件

| 字段情况 | 界面处理 |
| --- | --- |
| 枚举 | 下拉或多选，不让用户猜写枚举字符串 |
| 普通字符串 | 文本输入；展示大小写与匹配语义 |
| 可选字段 | 提供存在性判断，解释缺失值行为 |
| 分支字段 | 展示适用分支，明显矛盾时就地报错 |
| provider 列表 | 可从 SDK 提供候选，保留已保存且当前不可用的值供检查，不静默改写 |
| 派生字段 | 标记补充来源，以及读取不到时不会匹配／不能执行 |
| 路径输入 | 带搜索／补全的字段选择；只接受当前 Hook 登记项，复杂路径以目录显示名呈现 |

### 12.3 Action 参数控件

- 枚举、布尔、数值、普通文本和结构化键值分别使用适合的控件。
- 参数来源选择只包含该参数支持的固定值、字段引用或模板。
- 字段引用菜单仅显示当前 Hook 下允许且类型兼容的字段。
- 内部自动参数显示为“当前 Agent”“当前请求”“系统消息 ID”等只读说明。
- allow/deny 分支联动显示参数，不把 deny.message 当作 allow 的合法输入。
- 不支持的组合隐藏或禁用并说明原因；不能只显示一个无法解释的灰色选项。
- 首版不默认暴露内部超时、结算窗口、并发与频率设置。

### 12.4 切换与保存

切换 Hook 或参数分支导致原条件／Action 失效时，保留草稿并标注失效项，阻止保存；用户可以移除失效项或恢复原 Hook，不静默丢失用户输入。

保存时前后端都执行：目录存在性、字段归属、类型、枚举、分支、引用、动作顺序、兼容绑定和规则数量检查。服务端不因为客户端已过滤菜单就信任整个配置。

继续保留当前 host 设置 revision 冲突处理：冲突时保留草稿并提示重新载入或合并，不覆盖其他客户端的新设置。运行中的规则内容或开关改变时停止后续动作。

### 12.5 摘要与错误

摘要同时显示用户条件与固定约束，例如：

```text
当 Codex 的轮次失败，错误码为 session_turn_limit_exceeded，且会话仍可执行时：
  1. 压缩上下文并确认完成。
  2. 发送配置的提示，等待对应轮次完成。
目标：当前会话。后台会话不触发。自动恢复受次数与循环限制。
```

错误应说明位置、原因与修复方式，例如“步骤 2 的 text 引用了本 Hook 不提供的 request.name”，而不是笼统显示“配置无效”。摘要不是可执行 DSL，不能反向执行用户输入的摘要文本。

## 13. 持久化、版本与可观测性

### 13.1 配置版本

建议后续使用新的设置迁移版本，例如从当前 host 设置 schema 版本 2 升至 3；具体版本在实际实施时确定。

插件 ID、host scope 和设置标识不能仅因界面改名而随意变化。目录定义版本、设置迁移版本、执行记录 schema 版本分别管理。

规则记录目录契约版本；执行时保存规则快照及摘要 hash。未知定义或不兼容版本保留原配置并标为不可执行，不静默删除或按旧定义执行。

### 13.2 执行记录

拟议通用执行记录至少包含：

- schema 版本、执行 ID、Agent ID、Hook ID、规则 ID 与定义版本。
- 原始事件的关联身份、规则快照／摘要、当前步骤与稳定 stepId。
- 参数摘要、系统消息 ID 或 requestId、提交标记与时间。
- 完成策略、观察到的对应轮次、时间线 epoch／游标及必要证据。
- 步骤结果、整条执行结果、停止原因、更新与结束时间。
- 自身动作来源关联、限额计数和去重信息。

不因为引擎通用化而默认保存整个 Hook payload、聊天正文、完整权限 input 或所有解析后的参数。配置提示仍可能随规则快照保存；敏感运行数据只记录完成关联所需的最小信息。

### 13.3 与旧 journal 共存

当前恢复 journal 为 schemaVersion 1，记录位于插件数据目录的 Agent 哈希文件中。

首版通用化应先保留旧记录读取与人工检查能力；新的通用执行记录使用明确区分的 schema／存储位置，例如插件数据目录下的 executions 子目录。不能把新格式直接覆盖进旧文件后让旧解析器尝试猜测。

跨两种记录的执行协调由同一个协调层管理，避免对同一 Agent 重复启动新旧 worker。不可读或不兼容的记录保留供检查，不能当作“从未执行过”。

### 13.4 重载与状态投影

重载后先核对未完成记录：没有提交标记的任务暂停；已有提交标记但结果不明确的任务进入 uncertain。首版不自动续跑持久化队列。

继续尽力投影到 Agent metadata、插件时间线和状态面板。投影失败记录独立错误，不重试业务 Action。自定义 metadata Action 不可覆盖内部状态投影键。

检查、手动重试与取消入口继续存在；需要区分事件匹配、动作阻塞、权限响应失效、业务失败与不确定结果。

## 14. 兼容与迁移设计

### 14.1 迁移原则

- 保留全局开关、规则顺序、规则 ID、provider 原值、提示文本和保护参数。
- 旧规则的触发源统一补为 `agent.turn.after`，并保留 `outcome.kind = failed` 范围。
- 迁移不触发执行、不发送消息、不回应权限，也不改变已有未完成 journal 的提交事实。
- 旧 compact/prompt/continue 的顺序、等待、熔断、外部输入和规则变更停止语义必须保持。
- 新增权限响应不能成为默认启用的模板或被既有错误规则隐式选中。

### 14.2 错误匹配不能直接替换成原始字段相等

现有匹配会提取结构化、嵌套 JSON 与文本包装中的错误码，还会结合当前 Agent 错误与时间线核对。仅把旧 `error.code` 改成原始 `outcome.error.code` 会丢失有效场景。

建议提供受控的 `compat.recovery_v2` 匹配适配层，在迁移规则中保留旧 matcher 的输入与语义，同时补上通用 Hook 范围。它不是用户可注册的任意函数。

该适配层需要保持：

- 旧 providers 的精确值与匹配规则。
- 旧 conditions 的 AND/OR、大小写、通配符、正则与缺失值行为。
- 旧 trigger 中 errorCodes 与 messageContains 的组间 AND、组内任一匹配。
- 错误码集合、完整 token 和错误文本长度等既有规则。
- 当前 Agent 错误、失败轮次、最近输入与时间线的有效关联检查。

如果未来将其转换为新字段条件，应先证明等价或明确提示语义变化，不能为了界面统一直接展开大量笛卡尔条件组或截断旧 provider 列表。

### 14.3 动作迁移

| 旧动作 | 拟议映射 | 必须保留 |
| --- | --- | --- |
| compact | session.compact | 能力查询、观察、结算、槽位和未知结果停止 |
| command: compact | session.compact | 与 compact 同义，不变成任意命令入口 |
| prompt | message.send，completion=turn_finished | 原提示、消息关联、失败与取消处理 |
| continue | message.send 的续执行预设，completion=turn_finished | 原提示、再次命中熔断与对应轮次观察 |

旧规则中的恢复约束可以由迁移 profile 或执行上下文保留，不因 Action 名称统一而丢失。不能将旧 prompt/continue 的等待降级为 send 接收后立即成功。

### 14.4 设置与运行记录迁移顺序

1. 读取并校验当前设置版本，保留可恢复的原始数据。
2. 迁移旧规则的定义与动作，不触发副作用。
3. 处理旧 journal 与新执行记录的读取、检查和互斥关系。
4. 保持原规则顺序，在 UI 说明兼容条件块与固定约束。
5. 迁移结果通过完整服务端校验并由设置机制成功提交后切换读取；已启用旧规则继续通过等价兼容配置运行。用户新增或编辑规则仍需显式保存才生效。

这是一套未来实施的迁移要求，本次没有提升设置版本或写入用户设置。

## 15. 拟议模块边界

以下路径仅为后续实施时的职责划分建议，不表示本次创建这些模块，也不要求一次性重构全部代码。

| 位置方向 | 职责 |
| --- | --- |
| shared 目录中的 catalog 定义 | Hook、字段、Action、绑定与表单数据 |
| shared 目录中的 rule schema | 条件、ValueSpec、规则实例、跨实体校验与摘要 |
| server 目录中的事件路由 | SDK 通知接入、观察器投递与执行上下文 |
| server 目录中的协调层 | 会话工作流、权限控制通道、取消与去重 |
| server 目录中的 Action 执行器 | SDK 基础操作与 compact 等组合动作 |
| 当前 recovery/store/session 模块 | 复用恢复关联、持久化、能力查询与完成观察 |
| client 的规则编辑与状态模块 | 目录驱动表单、兼容约束、执行状态与错误 |

后续实施的主要复杂度在执行语义和兼容层，而不只是增加几个下拉菜单。应先固化目录与契约，再接入执行器，最后扩展界面；每个阶段都应保留现有默认恢复能力。

## 16. 验收场景

本节是未来实施的验收要求，不是当前已执行的测试报告。

| 类别 | 场景 | 预期 |
| --- | --- | --- |
| Hook 目录 | 四个事件切换 | 仅出现对应字段和兼容 Action |
| 通知语义 | turn.before 中配置动作 | 不承诺修改或阻止本轮输入 |
| 字段类型 | 枚举、布尔、数字与文本 | 控件和比较不做隐式类型混用 |
| 可选字段 | code 缺失、turnId 为 null | 明确缺失／空值语义，不误匹配或猜测关联 |
| 分支字段 | completed 下引用 error.message | 保存时发现矛盾或运行时阻止无效引用 |
| 原请求缺失 | permission.after 按 request.name 匹配 | 未登记派生关联时不可配置；关联缺失时不猜测 |
| 路径取值 | agent.provider、outcome.error.code | 从对应事件的嵌套对象读取，不查找同名的单个点号属性 |
| 字面键 | metadata 的键自身包含点号 | 依据规范路径段读取，字面键保持完整 |
| 数组下标 | 预定义固定下标存在／越界 | 存在时取值，缺失时按定义返回 missing；不改写数组 |
| 路径范围 | 未登记字段、其他 Hook 字段、原型链或越界访问 | 保存或执行前拒绝，不读取宿主上下文 |
| 路径语法 | a.*、过滤器、函数表达式 | 首版拒绝，不等同于值的 wildcard／regex |
| 真假值 | false、0、空字符串、null | 保留真实值和类型，不当作 missing |
| 分支缺失 | completed 事件查询 failed 专用字段 | unavailable，不触发 not_exists |
| 补充失败 | 原请求关联或解析失败后使用 not_exists | 不匹配，不把无法确认当成确实不存在 |
| 库适配 | 选定库的转义、数组段、默认值与继承访问 | 满足统一字段读取契约，否则不能仅以库 API 成功视为通过 |
| 参数绑定 | 引用其他 Hook 的字段 | 客户端提示，服务端拒绝 |
| 兼容矩阵 | 直接提交 UI 不提供的组合 | 服务端仍拒绝 |
| 参数分支 | allow 携带 deny.message | 按 schema 拒绝或要求显式修正，不默默放行 |
| 动作顺序 | accepted 消息后继续 compact | 首版拒绝此链；需要 turn_finished |
| 压缩 | 支持／不支持 compact | 查询实际命令能力，不仅按 provider 名推断 |
| 完成观察 | 压缩后继续 | 压缩完成和结算确认后才发送提示 |
| 消息关联 | 发送期间有另一轮启动 | 不把另一轮完成误记为本动作完成 |
| 权限并发 | 用户先处理请求 | 不重复回应，不选择其他待处理请求代替 |
| 权限控制 | 恢复 worker 正等待权限 | 响应通道不被该 worker 的长期锁阻塞 |
| 首版权限范围 | plan/question/mode/other | 不进入仅为 tool 设计的响应 Action |
| 自身触发 | 自动消息引发新的 turn Hook | 观察器可完成；不形成无限自动循环 |
| 无可靠 ID | turnId 缺失且补读不能关联 | 停止需要强关联的副作用 |
| 规则变化 | 删除／停用／改动运行规则 | 停止后续步骤，不撤销已提交操作 |
| 关闭归档 | 动作等待中收到内部收尾事件 | 取消后续动作、保存实际已知状态 |
| 未知结果 | SDK 超时、断线或进程重载 | uncertain，不自动重发 |
| 状态投影 | metadata 或 timeline 投影失败 | 业务副作用不重发 |
| metadata | 覆盖内部状态键 | 拒绝配置或执行 |
| 迁移 | v1/v2 设置和旧规则 | 保留原匹配、提示、顺序、限额与等待语义 |
| 错误包装 | 原始 error.code 缺失但文本含错误码 | 迁移后保留旧识别行为 |
| journal | 未完成、损坏或旧 schema 记录 | 不视作从未执行，不自动重放 |
| SDK 契约 | SDK 升级 | 核对 Hook 参数、响应 schema、方法与 host 能力变化 |
| 布局交互 | 桌面与紧凑布局、键盘操作 | 下拉、字段错误和动作排序可正常使用 |

## 17. 已确定的设计决策与后续扩展

### 17.1 本草案采用的决策

1. 用户配置只保留四个执行期 Hook，关闭和归档作为内部收尾。
2. 采用 HookDefinition、ActionDefinition、BindingDefinition、RuleInstance 四类实体。
3. 静态 map 是插件策略，必须配合事件约束与运行时 guard。
4. Action 不要求与 SDK 方法一一对应，compact 等业务动作使用组合执行器。
5. 参数来源为受限数据引用，执行函数固定在服务端。
6. 按有效条件选择首条规则；选定后运行受阻不自动回退执行其他副作用。
7. 消息接收、轮次完成、压缩完成、权限回应分别定义完成语义。
8. 权限响应使用请求级控制通道，避免被等待权限的任务阻塞。
9. 保留旧恢复语义、journal 与不确定结果不重发原则。
10. 目录生成表单，前后端保存校验与执行校验均不可省略。
11. 原始字段以规范路径段读取，派生字段使用登记的 resolver；通用库与统一适配层负责取值，规则只保存字段标识。

### 17.2 后续可独立设计的能力

- 启动配置：agent.open.before 的环境变量、系统指令、工具和 MCP 注入。
- 派生事件字段：输出正文、特定 provider 工具参数、请求前后关联。
- 新增插件 Action：通知、Webhook 或其他明确封装的操作；不能假定它们是 SDK 已有方法。
- 更复杂的权限交互：question、plan、mode 与动态请求动作选择。
- Action 输出 schema 与后续步骤引用；需要单独定义数据流和失效语义。
- 多规则执行、跨会话目标、自动退避或定时触发；需要重新评估并发和循环策略。

上述扩展不作为本次首版目录默认开放，也不在本次文档写入中实施。

## 18. 参考资料

### 18.1 仓库依据

- [当前恢复设计](../DESIGN.md)
- [当前实现说明](../IMPLEMENTATION.md)
- [当前规则配置](../RULES.md)
- [服务端 Hook 接入](../index.server.ts)
- [当前规则定义](../shared/rules.ts)
- [当前条件定义](../shared/conditions.ts)
- [设置与 RPC 契约](../shared/contracts.ts)
- [恢复控制器](../server/controller.ts)
- [恢复执行流程](../server/recovery.ts)
- [SDK 会话适配](../server/paseo-session.ts)
- [恢复记录与文件锁](../server/store.ts)
- [规则编辑界面](../client/rule-builder.tsx)

### 18.2 SDK 核对位置

以下是本次安装环境中的类型声明位置，node_modules 不属于仓库交付内容：

- `node_modules/@getpaseo/plugin/dist/server/lifecycle.d.ts`：Hook payload、上下文与通知时序注册。
- `node_modules/@getpaseo/client/dist/index.d.ts`：Agent handle、权限响应、命令、metadata 与时间线 API。
- `node_modules/@getpaseo/client/dist/daemon-client.d.ts`：发送参数与 Agent 消息队列行为。
- `node_modules/@getpaseo/protocol/dist/agent-types.d.ts`：权限请求／响应与事件类型。

### 18.3 官方文档

- [Plugin hooks](https://paseo.sh/docs/plugins/hooks)
- [SDK API reference](https://paseo.sh/docs/sdk/reference)
- [SDK events](https://paseo.sh/docs/sdk/events)
- [Plugin reference](https://paseo.sh/docs/plugins/reference)

官方在线文档可能先于本项目锁定版本更新。本文不会因为在线文档出现新的 Hook 或参数，就将其视作 SDK 0.17.4 已支持。

### 18.4 字段路径与开源库参考

- [dot-prop 官方仓库与 API](https://github.com/sindresorhus/dot-prop)：点路径、路径段数组、读取／存在性 API 与继承属性注意事项。
- [Lodash 官方文档：get](https://lodash.com/docs/#get)：深层属性读取及路径表示。
- [Lodash 官方文档：has](https://lodash.com/docs/#has)：路径存在性与自有属性语义。
- [ECMAScript：Property Accessors](https://tc39.es/ecma262/multipage/ecmascript-language-expressions.html#sec-property-accessors)：属性访问与属性键求值。
- [RFC 6901：JSON Pointer](https://www.rfc-editor.org/rfc/rfc6901)：标准化 JSON 路径语法。

库的最终采用版本与适配行为应在实施时通过契约用例确认。本次仅补充设计与选型依据，没有新增依赖或实现路径解析器。
