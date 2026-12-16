# Loop+ 两批流水线验收

- 日期为 2026-12-10
- 类型为 perf
- 状态为 completed
- 负责人为 Codex
- 关联计划为 [Loop+ 群聊并行验收开关](2026-12-10-feature-loop-plus-review-toggle.md)，该计划提供全局并行验收开关

## 背景与目标

主模型返回 parallel_review 后，单消费者等待本批 reviewer 完成，后到交付延迟取得授权。实现最多两批在途、主模型单请求、全批次共享三个 reviewer 席位，允许独立批次提前授权及验收。

## 实施范围

调度器保存第二批冻结归属及授权状态。宿主后台运行验收并按原序提交，验收运行器共享席位。材料授权覆盖两个活动批次。群聊投影活动事件及主模型真实状态。同步调度、恢复、功能清单和 ontology。

## 验收标准

- [x] A 批验收期间 B 批请求主模型授权，有空位时 B 批提前启动
- [x] 最多两批在途，合计最多三个 reviewer，依赖及写入冲突继续顺序处理
- [x] 后批回执先到时持久保存并按前后批次顺序提交
- [x] 失败回退、停止、方案变化与重启恢复保留事件并防止重复结算
- [x] 构建、定向及扩围回归、Chromium 验证通过

## 风险与处理

跨批次结果乱序由冻结归属及 FIFO 提交约束。材料许可按活动批次保留，继续核对父任务、会话、配置及方案。恢复由主模型重新授权。隔离副本以当前工作区内容为基线，合回时逐文件核对并合并外部修改。

## 验证计划

最小回归覆盖 scheduler、review materials、runner、orchestration clone review。运行 npm run build，再扩大到 Loop+ 调度、交接、存储与群聊投影。浏览器复用现有冒烟脚本。临时产物位于 ~/work/tmp/20261210/loop-plus-pipeline.l8Y5q1/。

## 实施结果

已合回当前工作区。本轮逐文件比较隔离基线与当前工作区后合入 22 个文件，各目标文件在合入前均与隔离基线一致。保留进入任务时已有的工作区改动。

后批规划在首批 reviewer 真正启动后开放，以保留准入失败的有界回退。主模型同一时间最多一个请求，后台验收与后批授权重叠。后批报告先完成时沿现有个人报告接口保存，快照负责批次和授权归属，恢复后各批重新授权并验收。三个共享席位在实际授予后才开始 reviewer 启动计时，批次守护包含前批占席等待。主模型对后批的撤销决策等该批提升后应用一次。

材料许可按批次分别保留，前批提交后后批沿原许可继续核验。首批部分回退会取消后批活动，未结算事件仍在队列。计划变更取消两批并重置后台运行标记，席位使用和释放触发状态刷新。

## 验证结果

当前工作区 `npm run build` 成功。以下命令以实际工作区为 cwd，临时根为 `/Users/fangjiawei/work/tmp/20261210/loop-plus-pipeline.l8Y5q1`。

```sh
TMPDIR=/Users/fangjiawei/work/tmp/20261210/loop-plus-pipeline.l8Y5q1/test-tmp node --test $(rg --files dist/test | rg '(loopPlus|loopplus|loopCrash|loopGroupChat)' | rg '\.test.js$')
```

共 1717 项，1700 通过、17 按原生 CLI 可用条件跳过、0 失败和取消。覆盖调度、旧快照、依赖、共享席位与计时、材料、宿主、回退、撤销、停止、方案变化、重启、交接、完成门禁、投影和渲染。日志为临时根下 `final-tests.log`，构建日志为 `final-build.log`。

```sh
PLAYWRIGHT_MODULE=/Users/fangjiawei/work/tmp/20261210/launcher-round33-frontend-pack-final/apps/frontend/node_modules/playwright LOOP_PLUS_REGRESSION_TMP=/Users/fangjiawei/work/tmp/20261210/loop-plus-pipeline.l8Y5q1/final-browser TMPDIR=/Users/fangjiawei/work/tmp/20261210/loop-plus-pipeline.l8Y5q1/test-tmp node --test scripts/loop_plus_continue_refresh_smoke.cjs
python3 .agents/skills/ontology/scripts/search_ontology.py --validate
python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'
git diff --check
```

Chromium 42/42，包含主模型真实运行状态、两批席位使用、排队、等待前批提交及增量刷新，截图已查看。截图在临时根下 `final-browser/loop-plus-review-pipeline.png`。ontology 校验及 9 项测试通过，diff 空白检查通过。

扩围初轮发现三类问题并完成重跑。runner 可选席位实现增加了无席位调用的一次异步延迟，已保留其原同步启动行为。旧 provider 消息阶段测试仍 mock fetch，生产已改为独立请求接口，现显式注入模拟接口。TMPDIR 使用含 `..` 的路径触发已有 canonical 路径断言，最终命令使用规范绝对路径。

## 覆盖边界与知识维护

验证在 macOS 的合成宿主夹具和 headless Chromium 执行。实际模型供应商、真实 Codex/Grok 原生分叉、Extension Development Host 及 Windows/Linux 原生环境仍需独立验证，17 项原生 CLI 测试按既有条件跳过。

稳定行为已同步调度与恢复设计、群聊状态边界、功能清单和 ontology。当前计划保留本轮验证证据，记忆热区无需重复记录同一设计。
