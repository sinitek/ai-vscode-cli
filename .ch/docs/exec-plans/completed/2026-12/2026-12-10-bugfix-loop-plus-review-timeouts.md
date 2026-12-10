# Loop+ 并行验收分阶段超时

- 日期：2026-12-10
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-10
- claim_ttl：已释放
- handoff_to：

## 背景

Loop+ reviewer 的 provider 请求使用全局 `fetch`，响应头等待可在约五分钟后以 `UND_ERR_HEADERS_TIMEOUT` 结束。该时限无法区分首次 reviewer 尚未连通与已开始验收时的慢响应。Codex 与 Grok reviewer 启动路径也没有共同的 provider 就绪握手。

## 目标

并行验收 reviewer 启动后先通过真实 provider 请求回复“已就绪”，等待此握手最多五分钟。握手成功后，整轮 reviewer 验收最多运行六十分钟，provider 的响应头和响应体等待不得再用更短的隐式时限截断。

## 范围

- 为 Codex 与 Grok 并行 reviewer 增加真实 provider 就绪握手并验证确认文本。
- 将启动与验收时限分开，超时后沿用当前逐项回退主任务流程。
- 移除 provider `fetch` 隐式响应头/正文空闲时限对已就绪验收的影响。
- 补充传输与 runner 回归，并同步调度事实来源、功能清单及 ontology。

## 非目标

- 修改普通主任务或子任务的 CLI 超时。
- 修改已提交的 `~/.sinitek_cli` 任务、会话或日志数据。
- 执行发布或真实模型验收。

## 验收标准

- [x] Codex 与 Grok reviewer 都必须先收到真实 provider 的“已就绪”响应，启动阶段超时为五分钟。
- [x] 连接就绪后，单个 reviewer 的完整验收与回执核对最多六十分钟。
- [x] 已就绪后的 provider 响应头或响应体等待不受五分钟隐式网络超时影响。
- [x] 超时只回退未获得有效验收结论的项目，保留已有效结论及现有取消、失效语义。
- [x] 最小相关单测、`npm run build`、ontology 校验和单测通过。

## 影响面

- 代码目录：Loop+ clone review runner、Codex/Grok provider transport、provider HTTP 请求、并行验收调度。
- 测试目录：Loop+ reviewer runner、Codex/Grok transport 与 provider 测试。
- 文档目录：Loop+ scheduling、功能清单、CLI plugin runtime ontology。

## 风险与缓解

- 额外握手会多产生一次短 provider 请求。握手只发送固定确认提示，不读取验收材料。
- 过早清除启动超时可能让失联 reviewer 占用执行资源。只在经过真实 provider 请求并验证“已就绪”后切换到六十分钟阶段。
- 超时导致并行验收无法完成时继续调用现有主任务验收回退，不丢弃未结算事件。

## 验证计划

- 最小相关验证：编译后运行 provider、runner、Codex 与 Grok transport 相关 `node --test`。
- 单元自测命令：在 `~/work/tmp/20261210/` 的工作区副本执行 `npm run build` 和相关单测。
- 扩展验证：运行 ontology `--validate`、ontology Python 单测及 `git diff --check`。

## 测试与清单同步

- 单元测试新增/更新：启动握手等待与已就绪后验收超时的隔离测试；两种 provider 的真实握手协议测试。
- 单元自测结果：`npm run build` 退出 0；8 个相关编译后测试文件共 173/173 通过，失败/取消/跳过/TODO 均为 0。Ontology 校验退出 0，Python 单测 9/9 通过；`git diff --check`、安装验收夹具 `node --check` 通过。
- 失败处理记录：首轮构建发现仓库 Node 类型定义仍使用旧虚拟时钟签名，按既有 Reflect.apply 用法修复。原生 Codex 验收失败定位为新增握手历史未列入 relay 的精确允许文本，已按 seed/ready/review 阶段验证。超时集成测试仍期待全批回退，按逐槽超时语义改为保留兄弟有效回执。重定向测试改核对实际脱敏诊断而非通用异常正文；最终全部通过。
- 功能清单：已同步并行验收超时阶段、默认时限及握手后的首次验收正文。
- 相关文档同步：已同步 Loop+ scheduling、CLI plugin runtime ontology 和 PITFALLS；未修改热区记忆，稳定结论已有设计与排障事实来源。

## 任务列表

- [x] 核对现有 provider、transport、runner 和调度器的超时边界。
- [x] 增加 Codex/Grok 就绪握手并分离五分钟启动与六十分钟验收时限。
- [x] 补充相关回归测试并执行构建、单测和 ontology 校验。
- [x] 更新调度设计、功能清单和 ontology，并归档计划。

## 决策记录

- 2026-12-10：以 reviewer 通过真实 provider 请求返回“已就绪”作为联通确认；确认后每个 reviewer 的实际验收阶段单独计时六十分钟。

## 当前结论

已完成并通过定向验证。启动握手覆盖真实 provider 请求；确认后每槽验收计时六十分钟。provider HTTP 请求不再受全局 fetch 隐式网络时限影响，Codex 本地 relay 的空闲时限覆盖完整验收窗口。每槽超时独立取消，保留其它有效回执。外层批次保护额外预留材料核对时间，不替代每槽的五分钟/六十分钟硬限制。

## 最终验证证据

验证副本和中间产物仅位于 `/Users/fangjiawei/work/tmp/20261210/loop-plus-review-timeouts/`；共享仓库的 `dist/` 未重建。

- 构建命令：在验证副本运行 `npm run build`，输出 `build.log`。
- 统一定向命令：`TMPDIR=/Users/fangjiawei/work/tmp/20261210 CODEX_REVIEW_TEST_EXECUTABLE=/Users/fangjiawei/.nvm/versions/node/v24.22.2/bin/codex GROK_REVIEW_TEST_EXECUTABLE=/Users/fangjiawei/.nvm/versions/node/v24.22.2/bin/grok node --test --test-reporter=tap dist/test/loop/loopplusclonereviewrunner.test.js dist/test/extensionHost/loopPlusReviewProvider.test.js dist/test/loop/loopplusclonereview.test.js dist/test/extensionHost/loopplusclonereviewintegration.test.js dist/test/extensionHost/loopplusclonereviewproductionwiring.test.js dist/test/extensionHost/loopPlusOrchestrationCloneReview.test.js dist/test/loop/loopplusclonereviewcodextransport.test.js dist/test/extensionHost/loopPlusGrokReviewTransport.test.js`，输出 `final-tests.log`，173 项全部通过。
- Ontology：`PYTHONDONTWRITEBYTECODE=1 python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 与 `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'`，校验通过，`ontology-tests.log` 记录 9 项通过。
- 静态检查：`git diff --check`、`node --check scripts/fixtures/loop_plus_installed_review.cjs` 均退出 0。
- 覆盖边界：macOS 上的真实 Codex app-server/Grok CLI 协议使用隔离目录、本地 provider 替身；未调用付费模型、未运行图形 Extension Development Host、未验证 Linux/Windows 原生执行。五分钟/六十分钟边界通过虚拟时钟验证，未实际空等一小时。未修改本地任务运行数据，也未执行发布。
