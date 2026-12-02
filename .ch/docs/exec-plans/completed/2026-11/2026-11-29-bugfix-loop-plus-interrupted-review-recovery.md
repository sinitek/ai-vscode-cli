# Loop+ 中断任务续跑与待验收恢复

- 日期：2026-11-29
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景

指定任务的持久快照保留四个开放 attempt，三个子任务显示中断，一个显示运行中。对应沟通记录包含完整交付报告。显式继续沿用原 attempt 重启执行，重新创建沟通文件，期间还发生身份锁竞争和任务更新失败。冷恢复把失去句柄的 attempt 标为 blocked，现有主任务巡检又跳过该状态，因而无法进入已有的未确认结果验收流程。

## 目标

恢复和继续时，将缺少真实执行句柄的中断 attempt 交给主任务核对报告与产物。可信完成回执保留 completed 结果，其他结果以 unconfirmed 进入待验收。主任务据此验收或决定返工，状态刷新、持久化重试和迟到回调保持一致。

## 范围

Loop+ 冷恢复、父任务继续、开放 attempt 的执行所有权、验收事件、持久化与面板投影，相关回归、功能清单、设计文档和 ontology。

## 验收标准

- [x] 中断且没有活动执行的开放 attempt 在继续时进入待验收，保留原报告路径。
- [x] 精确匹配的完成回执恢复成功，缺少回执时主任务收到核对报告与产物的提示。
- [x] 活动兄弟任务和待启动预留按实际所有权处理，重复继续和迟到回调保持幂等。
- [x] 控制器先登记，所有权覆盖写入和同步刷新，写入成功后才调度验收。
- [x] 覆盖存储竞争、读写失败和启动结果未确认，刷新展示已提交状态。
- [x] 相关单测、构建和本机隔离恢复验证通过，产品规格及 ontology 已同步。

## 影响面

- 代码集中在 `src/extensionHost/loopPlusOrchestration.ts` 及按证据确定的状态投影入口。
- 验证使用既有 Loop+ 恢复、调度、所有权与面板测试体系。
- 文档集中在 Loop+ 恢复设计、功能清单和运行时 ontology。

## 风险与缓解

- 工作区已有并行改动，按当前源码增量修改并保留原实现。
- 模糊或旧格式报告仅作为主任务验收上下文，完成结果使用精确回执。
- 真实任务数据定向只读，恢复验证使用项目 `.tmp/` 内隔离数据与脚本模型。

## 验证计划

- 先补冷恢复、显式继续、控制器交接及并发完成回归，再执行 `npm run build`。
- 执行 `node --test dist/test/extensionHost/loopPlusOrchestration.test.js` 及相关恢复、运行时和面板回归。
- 使用真实磁盘任务仓储与隔离本机运行时验证完整状态链路。
- 运行 ontology 校验与其 Python 单测。

## 实施结果

- 续跑时优先恢复唯一匹配的成功回执。普通 Loop+ 将其余失去执行所有者的开放 attempt 交给主任务验收，保留原报告路径及摘要。历史路径已指向空模板时，验收提示指导主任务按子任务 ID 查找原轮次报告和核对产物。
- 群聊继续、切模型后的续跑和主对话显式继续进入父任务恢复流程。继续说明、验收队列和活动列表在同次恢复中保存。提交失败保留可重试状态。
- 控制器在发布前登记。发布恢复快照期间可查到所有权，队列提交成功后才执行。冷宿主群聊在确认没有控制器和活动子调用后，允许从历史 running 记录继续验收。
- 分钟巡检和启动结果未确认回调均可交回原 attempt。仍在执行的同级、已登记的准备或收尾调用和真正的 waiting 启动预留分别按其所有权处理。

## 验证结果

- `npm run build` 通过。11 个定向测试文件共 657 项通过，涵盖状态机、磁盘交接、群聊入口、切模型、巡检和完成门禁。报告为 `.tmp/loop-plus-recovery-final-domain.log`。
- 三个磁盘用例分别从 `running`、`stopped`、`error` 父记录进入恢复。每个用例只有一个主模型调用，子模型调用为零，主任务收到继续说明并验收两份原报告。对每次运行状态刷新记录所有权和活动 ID，在测试主体断言，并核对终态和控制器释放。
- `node --test scripts/loop_plus_continue_refresh_smoke.cjs` 使用本机 Chromium，11 项通过。覆盖同一页面从中断刷新到待验收、验收中，核对成员标签与运行计数。报告为 `.tmp/loop-plus-review-current-chromium.log`。
- `python3 verify_mac.py --report .tmp/loop-plus-review-delivery-macos.json` 的统一回归通过 1877/1878。唯一失败为经典 Loop 提示文案断言。用隔离的 `git archive HEAD` 重新构建并独立运行 `classic Loop reuses reported verification`，复现同一断言，见 `.tmp/loop-plus-classic-baseline-test.log`。
- 统一入口在该基线失败处停止。单独执行 `node scripts/verify_codex_thread_handoff.js --live` 三轮和 `node scripts/verify_codex_runner_unload.js --live --report .tmp/loop-plus-review-isolated-runner.json`，原会话交接、兄弟会话保留、进程退出、流关闭与临时目录清理均通过。使用本机 macOS 与隔离模型夹具。
- `search_ontology.py --validate` 和 ontology 的 9 项 Python 测试通过。恢复规则写入崩溃恢复设计、调度设计、功能清单、运行时 ontology 和排障手册。
- 共享工作区在验证后并行移除了产研部源码，收尾时重新构建遇到 `TS2307`，ontology 校验报告 248 个失效引用。使用 `.tmp/loop-plus-verified-source.t4WpfA/` 另建验证目录，仅在该目录复制移除前的产研部依赖。隔离构建、657 项相关回归和 ontology 引用校验再次通过。报告见 `.tmp/loop-plus-review-isolated-build.log`、`.tmp/loop-plus-review-isolated-domain.log`、`.tmp/loop-plus-review-isolated-ontology.log`。本次验收前后核对的 17 份源码、测试和脚本指纹一致。

实际任务记录按用户授权只读核查。上述验证覆盖源码构建的 macOS 环境，用户使用包含此修复的扩展构建后即可在原任务发起验收。
