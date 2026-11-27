# 前端页面 UI/UX 审查与优化建议（基于 kubai-design-tips）

更新日期：2026-11-27
审查范围：client/、preview/、index.client.tsx；结论经 Kubai 对应 Tip、当前源码与部分 H5 页面渲染交叉核验。

## 1. 核验范围与总体判断

**总体判断：原文方向基本合理。弹窗尺寸、部分空状态、控件语义和样式漂移有源码支持；移动端表现、排版收益与投入收益排序需限定证据范围。浮层、选择控件、设计系统和加载策略不宜整类套用同一种方案。**

- **产品与技术栈**：Paseo 插件前端，React 19、React Native 0.81、React Native Web 0.21，附 Vite H5 预览。主要界面为规则配置设置页、规则执行状态 Agent 面板与时间线。
- **当前已有基础**：settings-table.ts 复用表框、表头、行高及操作按钮样式；通知目标有独立管理弹窗；RuleSelect 支持 buttonText；颜色使用 theme.colors，H5 有浅色和深色主题入口。这些是当前结构事实；本次未用历史基线证明引入时间，也未完成双主题全状态验收。
- **并行核验与后续修复**：文档论证与 Kubai 标准、代码证据、真实浏览器截图交叉核对；随后修复了拖拽占位、历史筛选恢复、单选组键盘操作、多选控件语义和弹窗尺寸 5 项问题，并在 H5 预览中复核。
- **渲染证据**：Chromium H5，桌面 1280×720、移动 375×812。实测「新建动作」与「事件规则」弹窗均为 360×612px，「通知目标和 MCP 服务」弹窗宽 360px。移动视口下规则表转为卡片布局，所检查画面未见桌面表格横向溢出。
- **证据限制**：本次修复复核覆盖 Chromium H5 的桌面和窄屏视口，不代表 iOS Safari 真机点击高亮、悬停残留、动态工具栏和软键盘验证；未覆盖 RN 原生宿主。H5 preview 的 Modal 是浏览器替身，不能把其 CSS 问题直接外推到 Paseo 宿主。

截图（本地核验产物）：

- [新建动作：360×612px](../.playwright-cli/page-2026-11-27T05-16-08-281Z.png)
- [事件规则：360×612px](../.playwright-cli/page-2026-11-27T05-19-20-198Z.png)
- [375×812 移动布局](../.playwright-cli/page-2026-11-27T05-17-03-367Z.png)

## 2. 8 项核心优化总览

以下是结合问题确定性与影响面的**初步优先级**，不是经过工时和用户收益测量的 ROI 排序。S/M 是范围粗估；新增浮层、撤销机制或跨端基础组件可能扩大规模，应单独估算。详细说明沿用相同序号，补充细节并入这 8 项，不另增任务组。

| 序号 | 位置 | 核验结论 | 建议改动 | 对应 Tip | 规模粗估 |
| --- | --- | --- | --- | --- | --- |
| 1 | preview/styles.css、action-template-panel.tsx、settings.tsx | **源码与截图支持**：宽度按中文标题白名单决定；动作表单偏窄，短内容弹窗高度空旷；删除确认复用高弹窗 | 去除标题耦合，按内容决定宽高和浮层类型；短表单收缩高度，长表单比较宽弹窗与抽屉；删除按可撤销性选择 Undo 或 Popconfirm | [009 Overlays](https://vibedesign.tips/009-overlays/) | S–M |
| 2 | preview/styles.css | **CSS 事实明确，设备影响待测**：预览工具栏 hover 未隔离，无 tap-highlight 覆盖，弹窗仅用 vh | 保留按压与键盘反馈，隔离 hover；评估 tap-highlight 和 dvh 渐进增强，并验证真实 Safari | [023 Mobile web pages](https://vibedesign.tips/023-mobile-web/) | S |
| 3 | preview/styles.css、settings.tsx、status.tsx | **改进候选**：未启用部分排版属性；缺失属性本身不能证明可读性或宽度抖动问题 | 针对实际换行和动态数字验证后应用；代码、输入框及静态文本不一概处理 | [007 Type switches](https://vibedesign.tips/007-type-switches/) | S |
| 4 | action-template-panel.tsx、hook-settings.tsx、status.tsx、settings.tsx | **主要问题有源码支持**：动作表裸空文案、HookEditor 空列表空白、执行历史初载可能误显无记录 | 区分首用、无结果、加载、失败；提供合适的就地动作，按 row/card 尺寸复用空态 | [022 Empty states](https://vibedesign.tips/022-empty-states/) | S–M |
| 5 | value-source.tsx、metadata-editor.tsx、predicate-input.tsx、action-parameters.tsx、status.tsx | **语义问题成立，替换需逐项判断**：固定短选项用下拉；唯一选项仍可点；多选及历史筛选用普通按钮加勾选文本 | 固定短选项考虑 segmented，长说明用 radio；历史筛选选项动态生成，优先 select；补正确角色与选中态 | [020 Choice controls](https://vibedesign.tips/020-choice-controls/) | M |
| 6 | metadata-editor.tsx、value-source.tsx、rule-form.tsx、action-template-panel.tsx、hook-settings.tsx | **漂移有证据**：部分 Text 未显式字号、JSON 输入非等宽、工具栏按钮高度和按压反馈不一致 | 先盘点现有 token 和组件，复用并最小补齐；将条目分隔、告警、详情排版纳入同层一致化 | [Design system pass 来源](https://x.com/Kubai087/status/2123266417671958600) | M，按层拆分 |
| 7 | settings.tsx、action-template-panel.tsx、status.tsx | **状态缺口成立，跳动幅度未实测**：文字加载占位；History 无 loading/刷新忙碌反馈，但刷新已保留旧 rows | 测量等待后按类型选反馈；已知布局首载考虑骨架，刷新保留数据并反馈；共享延迟 helper 可用 | [017 Loading states](https://vibedesign.tips/017-loading-states/) | M |
| 8 | rule-order-control.tsx、settings.tsx | **源码支持**：仅当前行 transform，相邻行静止，释放立即清空 drag；缺少拖动光标 | 克制补齐落点、相邻避让和回弹，覆盖取消、列表外释放与键盘；减少动态效果时保留落点信息 | [005 Drag to reorder](https://vibedesign.tips/005-drag-ripple/) | M |

## 3. 逐项核验与建议边界

### 1. 浮层尺寸与删除确认

**证据**：preview/styles.css 默认 rule-select-dialog 为 min(360px, 100%)，只有「新增规则」「编辑规则」扩宽至 760px；包含 rule-modal-viewport 时高度为 min(860px, 85vh)。preview/host-ui.tsx 将 scrollable=false 映射到该类；action-template-panel.tsx 的新建、编辑和删除弹窗都采用此容器。

截图确认「新建动作」360×612px，表单偏窄且底部留白；「事件规则」同尺寸，但当前内容短，主要问题是空旷高度。不能把这些弹窗都描述成复杂长表单，或要求统一加宽。试跑表单的适宜尺寸还需逐态检查。

建议：

- 用明确的尺寸/内容类型配置替代中文 aria-label 白名单；短内容按内容收缩，宽度与高度分别判断。
- 短表单且不需看背景可保留 dialog；长表单、需要横向空间或背景参考时比较 drawer；主要任务或需要独立链接时再考虑页面。760px 是候选尺寸，不是所有表单的验收标准。
- 删除快捷动作当前确认内容短，沿用高容器不合适。若能可靠撤销，可即删并提供 Undo；若不可撤销且仅涉及单项，考虑锚定 Popconfirm。撤销要处理保存失败、引用校验与版本冲突，不是只换提示文案。
- HookEditor 删除的是待保存草稿中的规则，应按取消编辑是否能恢复评估保护方式，不能把无确认直接等同于不可逆删除缺陷。

验收：按真实内容检查每个浮层；检查焦点、Escape、未保存内容关闭策略及保存失败。宿主与 H5 分别验收。

### 2. H5 触控态与悬停隔离

**证据**：preview/styles.css 有一条未被 (hover: hover) 包裹的 .preview-actions button:hover；该文件未设置 -webkit-tap-highlight-color，弹窗高度使用 vh。这构成潜在移动浏览器风险，本次 Chromium 截图不能确认 iOS Safari 实际表现。

建议隔离 CSS hover，保留桌面 hover 与 focus-visible；移除默认点击高亮时必须保留清晰按压反馈；评估带 vh 回退的 dvh。还需检查 RN Web 生成控件自身触控反馈，不能仅凭预览 CSS 推断所有控件都缺少反馈。

验收：Safari 真机或 iOS 模拟器检查点击残留、动态工具栏、软键盘与底部按钮可达性，并检查生产构建。本项只覆盖 H5 触控与视口片段；未声称完成 Tip 023 的 PWA、安全区、底栏及状态栏审查，也不建议为演示预览盲目新增 PWA。

### 3. 排版增强应以可见问题为前提

未启用 text-wrap: balance/pretty、text-autospace、text-spacing-trim 不等于已经出现孤字、混排难读或抖动。Tip 007 将这些视为渐进增强，需要在产品页面比较。

- 对确有换行问题的标题与说明试用 balance/pretty；只改 H5 的 h1/h2 无法覆盖所有由 RN Text 渲染的标题，应确认实际样式落点。
- 中文规则用 :lang(zh) 限定，排除代码、输入框和等宽文本，检查手工空格是否造成重复间距。
- tabular-nums 优先用于动态计数、计时或需要列对齐的时间/数字；静态步骤号不必普遍启用。验证字体具备等宽数字及更新前后宽度，RN/RNW 样式支持按目标平台检查。

验收：使用长标题、混排段落和动态数字比较前后；未观察到问题的文本保持现状。

### 4. 空状态与加载、失败分开

**证据**：动作表空行仅有「暂无快捷动作」（action-template-panel.tsx:141）；HookEditor 只映射规则，无空列表 fallback（hook-settings.tsx:164）；执行历史初始 rows 为空且无 loading，异步返回前可能显示「暂无执行记录」（status.tsx:148–182）。

建议首用空列表提供就地主操作；草稿事件规则区域明确说明如何新增。执行历史区分尚未加载、真正无数据和筛选无匹配，失败则保留局部错误与重试。规则搜索结果应保留关键词和筛选，并提供清空入口；原文关于提示未回显关键词的断言未完成独立渲染核验，实施前确认。

共享 EmptyState 的 row/card 尺寸符合 Tip 022，按现有组件实现即可，无需为小区域添加插画。History 的筛选来自已有事件集合；首次空列表通常只有「全部」。还应覆盖刷新后原筛选选项消失等情形，不能假设所有空态同样常见。

验收：分别构造首用、无结果、失败与初载，保留页面框架和用户输入；不要把加载当空状态。

### 5. 选择控件按语义、长度与增长性决定

**证据**：值来源选项由兼容字段和类型决定（value-source.tsx:20–30），键操作固定二选一（metadata-editor.tsx:50）；完成条件二选一、回应方式三选一、工具仅一个选项（action-parameters.tsx:65–85）。命令选项当前也只有 /compact（shared/rules.ts:15）。PredicateInput 的 in 多选使用普通 RuleButton 拼接「✓」（predicate-input.tsx:21）。

建议：

- 固定且短的「来源」「键操作」「目标种类」可比较 segmented；值来源可能只剩一个可用选项，需覆盖此状态，窄屏和选项长度也要检查。
- 「完成条件」有长说明，适合纵向 radio；「回应方式」包含较长的「选择请求提供的选项」，优先比较 radio 或保留下拉，不强制分段。
- 唯一可选的「工具」「命令参数」可展示只读值，避免暗示有切换空间；未来扩展时再恢复选择器。
- in 多选补 checkbox 语义、checked 状态、选中视觉与键盘交互。
- ExecutionHistory 是单选筛选，但选项从 rows 的事件集合动态生成（status.tsx:163）。Tip 020 对数量可增长的选项推荐 select，不能因当前只有几项就统一改 segmented；若保留可见筛选按钮，也需正确的单选语义与键盘行为。

验收：保留已有值和生效时机；核对长标签、动态选项、单选/多选和可选项消失，检查键盘、读屏、窄屏与触控目标。不能仅给容器加 radiogroup 就宣称完整无障碍。

### 6. 一致化先复用，按层最小补齐

**证据**：metadata-editor.tsx 中多个标签/提示/错误 Text、value-source.tsx:37 的模板标签未显式字号；但不能说其全部表单标签都无字号，内部复用的 RuleSelect、RuleInput 已指定字号。JsonInput 复用的 RuleInput 未指定等宽字体。动作工具栏 RuleButton 最小高度 36px，而新建按钮为 40px 且无 pressed 样式回调；ActionButton 也未显式设置字号与按压态。

原文对 notice、execution.issues、blockedItems 的视觉分组及上限输入旁路可作为后续盘点项；本次未逐条完成呈现核验，不将「所有裸 Text 都需要警告框」作为结论。

建议从已有 theme.colors、settingsTableStyles、RuleButton、RuleInput、RuleCard 出发，盘点同角色近似值，按样式层、组件层、模式层分别合并。确有缺口再新增 token 或组件，不预设必须创建 tokens.ts 和整套 Button/Checkbox/AlertBanner/CodeInput；字号按角色统一，也不把所有文本统一为 12px。

并入本项的细节：

- 元数据与通知目标条目目前主要靠 gap 分隔（metadata-editor.tsx:48、hook-settings.tsx:107）；用多条配置检验归属，再选择分隔线、间距或 RuleCard，避免机械套卡片。
- 规则末行与表框双底边是待截图确认的边框候选问题，不能仅据两个 border 属性断言一定视觉叠为 2px。
- 历史详情包含多行技术字段（status.tsx:169–179）；按信息组改善层次，代码值可用等宽字体，普通说明不必全部等宽。
- 动作保存成功目前只关闭 modal，缺少局部成功反馈；可按 [016 Toast or notification](https://vibedesign.tips/016-toast-or-notification/) 比较列表更新是否已足够明确，再决定 Toast。预览 Toast 暂无悬停暂停能力，属于一致化候选，不是本次独立高优任务。缓动可参考 [011 Easing curves](https://vibedesign.tips/011-easing-curves/)，不为统一而引入额外特效。

Design system pass 来源：[1](https://x.com/Kubai087/status/2123266417671958600)、[2](https://x.com/Kubai087/status/2121615225816494303)、[3](https://x.com/Kubai087/status/2123279382664077343)。

验收：保留品牌、布局和既有控件行为；说明合并的值与复用的组件，检查同角色控件在浅色、深色及宿主中的一致性。

### 7. 加载反馈按等待类型选择

**证据**：设置页与动作面板加载分支用文字替代内容区；状态面板初载保留操作区，但徽章、时间和原因在数据到达后出现，原文「初始仅渲染标题」不准确。执行历史没有 loading 或刷新按钮忙碌态，初载可能误显空记录；刷新时旧 rows 已保留，无需重新实现保留数据。

布局改变有代码依据，但「整页大幅跳动」未在慢网真实宿主中测量。H5 settings store 直接返回 ready，本次默认预览截图不能证明加载期间的表现。

建议先测量等待时长与影响区域，再选择反馈：已知布局的列表首载考虑等高骨架；局部操作用按钮内反馈；刷新保留旧数据并防重复触发。Tip 017 明确给出共享延迟与最短展示 helper（如 useDelayedFlag(loading, 300, 500)），该提案有依据；300/500ms 是起始默认值，不决定每次等待都必须显示 skeleton，也不能替代慢网测量。

验收：快响应不闪烁、慢响应不误显空态；刷新保留已知内容；失败局部提示并可重试；检查 aria-busy、完成/失败播报与 reduced motion。不要为满足固定时间而延迟可用数据的呈现。

### 8. 拖拽反馈与完整生命周期

**证据**：修复前 useRuleDrag.rowStyle 只给当前行 translateY、zIndex、elevation 和 opacity（rule-order-control.tsx:68）；已有抬高层级，不能说完全无层级变化。结束立即清空 drag（同文件 :60），未见相邻行避让、释放过渡及 grab/grabbing 光标。修复后在 Chromium H5 桌面视口检查了拖动中占位与相邻行避让，以及释放后的顺序和布局。

建议按 Tip 005 的适用场景克制补齐光标、抬起、薄落点线、相邻项 transform 避让与回弹；处理原位占位/旧 slot 闭合，避免拖动行遮挡落点。具体幅度应适配密集规则表，不机械照搬 demo。

验收包含鼠标、触屏长按、正常落点、Escape、取消和列表外释放；验证键盘选位能力与焦点保持。reduced motion 下保留落点信息和键盘操作，停用避让与弹性动画。性能检查覆盖 transform 之外的事件与状态更新，不能仅凭使用 transform 就承诺无抖动。

## 4. 当前已有的良好基础与未覆盖范围

- **生效时机**：顶部自动规则开关即时保存，规则编辑态启停随保存生效，switch/checkbox 的选择方向符合 Tip 020；完整键盘/读屏行为仍需专项检查。
- **样式复用**：settingsTableStyles、RuleButton、RuleInput 等已有复用基础；RuleStatusFilter 的内外圆角为 4px/8px，H5 已有 corner-shape 渐进增强。
- **基础行为**：H5 设置 lang；预览 Modal 实现 Tab 焦点循环、Escape 与焦点还原；CSS 有 reduced-motion transition 兜底。这不是对背景 inert、所有嵌套浮层或全部动画的完整无障碍认证。
- **场景判断**：当前未发现需要级联菜单、Wiki 布局、悬停卡片或营销类特效的明确位置，因此未据此增加任务。PWA、生产构建 Safari 行为、跨宿主样式兼容和加载实测仍属未覆盖范围。

## 5. 五项问题修复后的浏览器复核

以下结论来自真实 Chromium H5 页面交互与截图，不是单凭源码推断。截图是本地复核产物；H5 结果不能代表原生宿主。

| 问题 | 修复与实测结果 | 证据 |
| --- | --- | --- |
| 拖拽时原行留下空槽、拖动项覆盖邻行 | 保留原位插入槽，拖动越过的邻行按目标位置避让；桌面拖动中可见占位，释放后规则顺序与行布局稳定。触屏长按、Escape、列表外释放和原生宿主未覆盖。 | [拖动中](../output/playwright/review-drag-active.png)、[释放后](../output/playwright/review-drag-dropped.png) |
| 刷新后历史筛选可能锁在已消失类型 | 刷新结果不再包含当前事件类型时自动回到「全部」；浏览器回归脚本验证旧类别不再筛空，并显示剩余记录。 | [筛选恢复截图](../output/playwright/history-filter-reset.png)、[回归脚本](../tests/browser/history-filter-refresh.js) |
| 自定义单选组方向键无法切换 | 水平组使用左右键、垂直组使用上下键并循环切换；浏览器中按 ArrowDown 后选项与焦点均切换。屏幕阅读器和原生平台行为未专项验收。 | [方向键切换截图](../output/playwright/review-radio-arrow-down.png) |
| `in` 多选仍表现为 pressed toggle button | 更换为 checkbox 语义并提供 checked 状态；浏览器实测 5 个 checkbox，分别选中 `tool` 与 `plan` 后两者均保持选中。屏幕阅读器播报未专项验收。 | [多选状态截图](../output/playwright/review-predicate-checkbox-desktop.png) |
| 短内容弹窗仍被设为 760px 宽、至少 60dvh 高 | 移除所有弹窗共享的固定高度，普通内容按内容收缩；长规则表单仍保留最大尺寸并可滚动至底部操作区。深色窄屏中已检查长弹窗底部可达，以及短「事件规则」弹窗收缩。 | [短弹窗](../output/playwright/kubai-event-rules-after.png)、[长弹窗底部](../output/playwright/review-rule-modal-dark-mobile-bottom.png) |

**验证结果**：新增历史筛选浏览器回归脚本通过；全量 TypeScript 类型检查和单元测试通过。截图交互覆盖上述五项的 Chromium H5 路径；生产构建、iOS Safari、Paseo/RN 原生宿主及辅助技术专项测试未在本轮覆盖。
