# 每 Tab 聊天气泡保留与永久清理

- 日期：2026-11-11
- 状态：已实现并通过针对性合并验收（2026-11-09）；平台与覆盖率限制见验收表。
- 产品入口：[功能总表](../product-specs/FEATURE_INVENTORY.md#每-tab-聊天气泡显示限额)
- 实施记录：[功能执行计划](../exec-plans/completed/2026-11/2026-11-09-feature-chat-bubble-retention.md)。旧独立文档计划路径 `.ch/docs/exec-plans/completed/2026-11/2026-11-09-docs-chat-bubble-retention.md` 已无归档文件；基础计划路径 `.ch/docs/exec-plans/completed/2026-11/2026-11-09-chat-bubble-retention.md` 的迁移映射见[删除审计](../exec-plans/migrations/test-plan-removals/2026-11-11-nov-active.json)，其 `reference_path` 指向上述功能归档。
- 清理区间与保护判定修正：[缺陷修复计划](../exec-plans/completed/2026-11/2026-11-09-bugfix-chat-bubble-retention-protection-fix.md)；测试历史见[删除审计](../exec-plans/migrations/test-plan-removals/2026-11-11-nov-active.json)，按来源键 `source_old_path` = `.ch/docs/exec-plans/completed/2026-11/2026-11-09-chat-bubble-retention-protection-fix.md` 检索，仅保留单测 200/200、ontology 9/9、桌面/窄屏及混合历史等摘要，不代表原测试全文、完整命令或全部浏览器证据已保存。以下规则以本次用户澄清后的语义为准，历史失败与验收限制见正文。
- 真正删除的后续要求：[永久删除功能计划](../exec-plans/completed/2026-11/2026-11-09-feature-chat-bubble-persistent-deletion.md)；测试历史见[删除审计](../exec-plans/migrations/test-plan-removals/2026-11-11-nov-active.json)，按来源键 `source_old_path` = `.ch/docs/exec-plans/completed/2026-11/2026-11-09-chat-bubble-persistent-deletion.md` 检索，仅保留 build 命令、日志路径等有限摘要。本节现行行为覆盖前两轮“只影响显示”的历史边界；永久删除是后续独立要求，不是旧缺陷修复。
- JSON 最终气泡清理补充（2026-11-10）：[缺陷修复计划](../exec-plans/completed/2026-11/2026-11-10-bugfix-json-final-bubble-retention.md)；测试历史见[删除审计](../exec-plans/migrations/test-plan-removals/2026-11-11-nov-active.json)，按来源键 `source_old_path` = `.ch/docs/exec-plans/completed/2026-11/2026-11-10-json-final-bubble-retention.md` 检索，仅概述 build 及相关 Webview、解析器与会话生命周期单测。最终标记或主色边框不再保护 JSON 树气泡，其余窗口与安全规则不变。
- 触发与比例调整（2026-11-11）：达到设置上限即检查最早 25%（向上取整），替代超过上限 110% 后按 20% 清理；保护判定、区间内跳过且不补删、永久删除与宿主确认链路不变。

## 背景与边界

长对话持续追加过程消息，会增加活动 Tab 的 DOM 和渲染开销。用户要求每个 Tab 默认 500 个气泡，并可在工具设置 → AI任务配置修改；先清理最早的过程气泡，排除用户发起与非 JSON 渲染最终答复（2026-11-10 补充：JSON 最终气泡不保护）。因此 500 定义为软基准，保护优先，不能宣传为任何时候都最多 500 条。

用户后续明确选择真正删除插件内存与插件本地会话存档：宿主确认后，被清理的过程消息不再占用后续清理窗口，重开会话、提高设置或导出历史均不会恢复。外部 CLI 自己的会话日志与上下文不修改；本功能也不混同按天清理的 `historyRetentionDays`。这是插件消息的数据生命周期规则，不只是 DOM 或显示投影优化。

既有 `messageRendering.ts` 使用按 CLI/Tab 隔离的视图缓存，最多保留两个非活动视图、合计 5000 条缓存消息，并通过 `renderMessages` 复用未变化节点。这是另一层性能策略，原阈值、淘汰和增量渲染行为不变；不能把修改该常量当成本需求实现。本次不重设布局、颜色、交互模式或 CLI 完成协议。

## 配置与状态契约

| 项目 | 约定 |
| --- | --- |
| 用户入口 | 工具设置 → AI任务配置中的“每个标签页气泡上限”数字输入（范围 1–10000）；中文说明明确会永久删除插件消息及本地历史、提高上限不会恢复，不修改外部 CLI 数据 |
| 设置键与作用域 | `chatMessageLimit`，全局工具设置；同一基准对每个 Tab 独立计算，不是全局消息总配额 |
| 持久化 | 复用 `src/toolSettings.ts` 的 `~/.sinitek_cli/settings.json`，不新增工作区覆盖项或独立配置文件 |
| 归一化 | 默认 500、整数范围 1–10000；仅接受有限数字及非空且可转换为有限数字的字符串，先 `floor` 再 `clamp` |
| 无效输入 | `undefined`、`null`、空串、空白串、非数字串、布尔、数组、对象、NaN、正负无穷均回退 500；不可通过通用强制转换把它们视为 0 或 1 |
| 边界输入 | 0、负的有限数钳制为 1；500.9 与 `"500.9"` 为 500；大于 10000 的有限数钳制为 10000 |
| 宿主面板状态 | `PanelState.chatMessageLimit?: number`，可选以兼容旧快照；缺失或非法值按同一归一化规则处理 |
| 实际浏览器状态 | `state.chatMessageLimit` 启动即为 500，不以可选类型造成 undefined；宿主同步、设置更新使用相同归一化语义 |
| 设置消息 | 沿用 `updateSetting`，`key: "chatMessageLimit"`；保存后由现有宿主状态链回推并重新计算显示投影 |

已落地链路为 `src/toolSettings.ts` 的全局 `~/.sinitek_cli/settings.json` 读写、`src/panelStateBuilder.ts` 的宿主状态构建、`src/webview/viewContentScript/modelAndPanelState.ts` 的浏览器状态同步，以及 `src/webview/viewContentScript/settingsAndOverlays.ts` 的数字输入绑定与 `updateSetting` 消息。输入提交会归一化并立即重算显示投影；面板状态字段可选以兼容旧快照，浏览器初始状态为 500。

## 显示集合与批次滞回

1. 从当前 Tab 的原始消息按现有基础显示规则排除空内容、隐藏 Loop+ 协议、系统运行状态及解析后的隐藏任务列表等，保留每项原始索引；此时不应用「仅显示最终结果」。基础集合的消息项总数为 C，不按折叠指令组的 DOM 节点数计数，也不以仅可清理项的数量替代 C。
2. N 为归一化后的设置基准，B=`max(1, ceil(0.25N))`。当 C<N 时保留全部基础集合，达到 N 即触发清理。
3. 当 C≥N 时，最旧清理区间大小 Q=`B * ceil((C-N+1)/B)`。仅检查基础集合最早 Q 项，移除其中可清理的过程消息，跳过保护项。保护项占用区间位置，不越过 Q 向后补删；实际移除数是该区间内的可清理项数，不是必须删除 Q 条，也不是只截断最后 N 条。
4. Webview 将候选消息的 ID 与内容快照发给宿主。宿主成功写入存档后，原地移除缓存和运行中数组中的相同消息，再回传权威剩余集合；索引按剩余集合重新计算。随后才应用「仅显示最终结果」过滤与增量渲染。
5. 后续 C 以真正剩余消息计数，不含已经清理的消息。同一批确认后的重复渲染不向后补删；消息集合、保护状态、忙闲状态或设置变化才重新计算。等待宿主确认时只允许一个清理请求，避免重复提交。

批次滞回避免每增加一条消息就移除一条旧气泡。每次以同一原始集合和设置重算应获得同一投影，不能因重复渲染继续削减同一批数据；切换过滤也不能重置成不同的清理计数口径。

### 默认边界示例

以下均为 N=500、B=125，且最旧清理区间内没有保护项的情况；区间内有保护项时实际保留数增加相应数量。

| C | Q（区间大小） | 保留数 | 行为 |
| --- | --- | --- | --- |
| 499 | 0 | 499 | 未达到上限，不清理 |
| 500 | 125 | 375 | 达到上限，检查最早 125 项 |
| 501 | 125 | 376 | 尚属同一批次 |
| 624 | 125 | 499 | 尚属同一批次 |
| 625 | 250 | 375 | 下一批，累计检查最旧 250 项 |

例如 C=500 时只检查最早 125 项；其中若有 1 条用户发起与 1 条最终答复，只清理其余 123 项、保留 377 项。第 126 项及其后的指令和思考不受本批清理影响。

N=1 时 B=1，避免批量为零；达到 1 条即检查，未受保护的消息可全部清理，数组末尾不额外保护。N=10000 时 B=2500；10000 是可配置基准的上限，不是承诺最大可见数。

## 最旧优先与保护优先

- 用户发起消息一律保护，不能为了凑 Q 删除原始需求。
- 最终答复保护基于主色边框使用的 `isFinalAssistantSummaryMessage`，包括助手正文的协议文本 `[final_answer]` 及 `loopAnswerConclusion`、`loopFinalSummary`、`codexFinalAnswer` 等结构化标记，但排除完整 JSON 对象/数组渲染气泡。去掉开头最终标记后，裸 JSON 或单代码围栏内 JSON（含空对象/数组、BOM、空白、CRLF、反引号或波浪线围栏）与思考/指令同等清理，尤其主任务分派子任务的最终协议气泡；不因主色边框保留。带正文说明、混合 Markdown、无效 JSON 或 JSON 标量仍按普通最终答复保护。Webview 与宿主共享 `src/shared/jsonContainer.ts`，与 Markdown JSON 树渲染判定一致。不改变最终答复样式、仅看结果过滤或 CLI 完成判定。
- 无最终标记的普通助手正文、兼容识别的思考、显式思考和指令均为过程消息，不因 `assistant` 角色或缺少 `kind` 而额外保护。清理不另设保守最终判定，不改变 CLI 完成或隐藏重试协议。
- 正在流式输出、尚待 Markdown 收尾的助手正文临时保护，不截断；结束后按是否为最终答复重新计算。处于数组末尾本身不构成永久保护理由。
- 清理区间由原始顺序决定，区间内对思考和指令同等处理，不按消息类型分别凑清理数量，不跨过区间边界向后补删。
- 区间内保护优先，保护项自身超出 N 也保留。可见气泡可能超过 500 甚至设置最大基准；这是显式安全取舍，不是严格内存上限。

## 真正删除与持久化确认

- 协议使用 `pruneChatMessages` / `chatMessagesPruned`，携带请求 ID 和 Tab/CLI/会话身份。宿主重新检查消息内容快照、用户/最终答复保护以及活动输出，过期请求不应用到新会话。
- 主色边框与宿主保护共用 `finalAnswerProtocol.ts` 的 `isFinalAnswerMessage`；宿主不信任前端关于可删除性的单方面判断。运行中当前助手消息临时保护，结束后可重新清理普通过程正文。
- 宿主的 `src/sessionLifecycle.ts#pruneChatMessages` 保留 Tab/CLI/session 身份授权、权威 source 与共同目标数组收集、活跃 ID 识别、持久化及原地提交编排；纯删除规划由 `src/sessionMessagePruningPolicy.ts#buildSessionMessagePruningPlan` 负责。Policy 仅接收消息快照和保护 ID，不依赖生命周期或副作用。
- 写入采用同目录临时文件加重命名；保存失败保留原存档和内存，回传错误恢复真实显示，不假报成功或在每次渲染中无休止重试。
- 成功后原地压缩宿主缓存、主运行、并行/交互运行及待绑定草稿的消息数组，避免旧数组后续保存把数据写回。主运行索引重定位，交互流式写入按消息 ID 重新定位。
- 存档使用兼容字段 `retentionPruned: true` 标记主动清理。Claude 在只剩用户消息时不再从外部 transcript 自动补回被清理的过程；标记随正常保存、草稿绑定和本地会话迁移保留。
- Webview 依据宿主回复替换实际运行时消息集合，后台 Tab 的回复不会覆盖前台；保留既有未变化节点、阅读锚点和指令展开状态。隐藏协议/空内容等不在基础气泡集合内，不因本功能顺带清理。

## 更新、隔离与兼容

- 计算和缓存身份沿用 CLI/Tab，A Tab 的消息量和清理不能消耗 B Tab 的额度。关闭 Tab 继续使用既有释放路径。
- 设置降低或提高后重新计算清理条件；缓存命中也必须核对当前设置，不能恢复旧集合。提高设置不能复活已经从插件历史删除的消息。
- 历史打开、全量 `setMessages`、宿主状态回传、增量消息追加/更新、流式输出与后台 Tab 更新均需覆盖，不能只在用户发送时执行。
- 后台 Tab 切回后应使用最新消息和设置，保留未淘汰节点的增量复用、可用的阅读位置和指令展开状态；其他 Tab 的滚底帧不得覆盖当前视图。
- 「仅显示最终结果」前后均先选同一基础窗口再过滤；不借该模式删保护项或更改最终结果过滤本身的语义。

## 验收与尚待证实风险

2026-11-09 永久清理实现已通过构建与 16 文件 328 项相关回归，覆盖实际 JSON 删除、全新生命周期控制器重开不恢复、Claude 修复不复活、草稿绑定和迁移、连续清理、写盘失败保留、旧身份与内容快照、后台回复隔离、流式索引。桌面 1280×960 和窄屏 420×900 Chromium 各通过 14 项页面断言与 4 项 runner 检查，无浏览器/网络错误；使用实际生成 Webview、真实 sessionLifecycle 与临时 JSON，仅 VS Code API/消息传输由本地适配器替代。详细记录以永久清理执行计划为准。前轮 200 项单测与双视口证据保留为历史记录，不能代替永久清理验收。

| 验收面 | 要求 | 当前证据边界 |
| --- | --- | --- |
| 设置 | 默认、读写重启、输入归一化、旧面板快照、浏览器初值均一致 | 配置专属 10/10、配置/宿主/静态测试 115/115；桌面/390×844 Chromium 与本地宿主 mock 通过；真实扩展宿主未验证 |
| 批次 | 499/500/501/624/625、小基准、最大基准、多批跨越；重复渲染幂等 | 历史批次验收对应旧阈值；新阈值验证见下方补充 |
| 保护 | 用户、非 JSON 渲染的跨 CLI 最终答复、临时流式项、全保护超限；JSON 最终气泡参与最旧窗口清理，跳过保护项且不补删 | 修正回归覆盖未标记思考、普通助手过程正文、各最终标记与区间外新指令；JSON 补充验证见后续计划 |
| 永久清理 | 插件内存与 JSON 真正删除，重开不恢复；外部 CLI 数据不变；先清理再结果过滤 | 生命周期真实临时文件测试、全新控制器重开、完整 Webview 消息路由及连续两轮回归通过 |
| 多入口 | Tab 隔离、设置变化、历史加载、全量/增量与后台更新 | 运行时测试及 Chromium 两视口证据通过；浏览器用本地宿主 mock，不是扩展宿主端到端 |
| 性能 | 既有 5000 条非活动 DOM 缓存阈值不变，未变化节点复用、阅读位置/展开状态不回退 | 缓存回归、20 次增量不重建邻居节点、阅读锚点/渲染状态用例通过；无独立长列表性能基准 |

风险/限制：基础集合扫描仍随剩余历史增长，保护消息和基础集合外的隐藏消息不受此限额约束；过程历史删除不可逆。全仓 `npm run test:unit`、c8 百分比覆盖率、真实 VS Code 扩展宿主/CLI、Windows/Linux 和独立长列表性能基准尚未运行；不把合成宿主 Chromium 验证等同真实扩展宿主验证。前轮记录见[功能计划](../exec-plans/completed/2026-11/2026-11-09-feature-chat-bubble-retention.md)。

### 2026-11-11 触发与比例调整验证

- `npm run build` 通过。
- `node --test dist/test/webview/chatBubbleRetention.test.js dist/test/webview/chatBubbleRetentionWebview.test.js dist/test/webview/cliPageStaticRenderCoverage.test.js dist/test/webview/clipagescriptruntimecoverage.test.js`：221/221 通过，覆盖达到上限、25% 向上取整、多批历史、保护项不补删、真实运行时确认、配置文案、流式更新与阅读锚点。首次执行发现局部 VM 夹具遗漏 JSON 解析运行时，补用生产环境已有的 `buildJsonContainerRuntimeSource()` 后重跑通过，未修改保护规则。
- `node --test dist/test/core/chatMessageLimit.test.js dist/test/core/toolSettings.test.js dist/test/session/sessionLifecycleCoreCoverage.test.js dist/test/session/sessionMessageActionsCoreCoverage.test.js dist/test/loop/loopGroupChatBubbleRetention.test.js`：79/79 通过，覆盖配置、临时存档永久删除和会话隔离，并确认独立群聊策略不变。
- 额外执行 `node --test dist/test/webview/looppluswebviewintegration.test.js`：1 项通过、2 项失败，均为既有局部 VM 夹具未注入 `retainChatBubbleEntries`。在内存中将策略模块替换为 `git show HEAD:src/webview/chatBubbleRetention.ts` 编译产物后仍复现相同缺失符号错误，归类为范围外夹具问题，本次不修复。
- ontology 结构校验与脚本单测 9/9 通过；`git diff --check` 通过。本次未运行 Chromium、真实 VS Code/CLI、全仓测试或 Windows/Linux；配置只更改说明文字，DOM 与样式未变，以生成页面静态断言及运行时回归验证。

## 已核对事实来源

- `src/chatMessageLimit.ts`、`src/toolSettings.ts`：本功能限额常量与归一化（默认 500、范围 1–10000、有限数字/非空数字字符串先向下取整再钳制，无效值回退 500），以及全局 `~/.sinitek_cli/settings.json` 读写。
- `src/panelStateBuilder.ts`、`src/webview/types.ts`、`src/webview/viewContentScript/coreBootstrap.ts`、`src/webview/viewContentScript/modelAndPanelState.ts`：宿主面板状态、浏览器默认值与同步边界。
- `src/webview/viewContentStrings.ts`、`src/webview/viewContentHtml.ts`、`src/webview/viewContentScript/settingsAndOverlays.ts`：工具设置、AI任务配置入口及既有设置绑定。
- `src/webview/viewContentScript/messageRendering.ts`：`getVisibleMessages`、`renderMessages`、基础过滤、非活动 DOM 缓存与增量渲染。
- `src/webview/chatBubbleRetention.ts`：达到上限触发、25% 批量向上取整及保护项跳过的共享策略和浏览器运行时注入源。
- `src/sessionLifecycle.ts`、`src/sessionMessagePruningPolicy.ts`、`src/sessionStore.ts`、`src/shared/atomicWrite.ts`：宿主授权/持久化/提交编排、纯删除规划、兼容存档标记与原子写入；`src/panelMessageHandlers/session.ts` 和 `windowMessageDispatch.ts` 连接确认协议。
- `ARCHITECTURE.md` 的 Webview/UI 层、[既有功能总表](../product-specs/FEATURE_INVENTORY.md#ai-对话标签切换性能)：现有渲染/Tab 缓存边界。
- [CLI 运行时参考](../references/cli-runtime-reference.md)：最终结论协议；保守显示保护不能取代运行终态判定。
