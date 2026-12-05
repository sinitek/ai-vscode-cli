# Loop+ 并行验收中报告引用的取证与结算

- 日期：2026-12-05
- 类型：bugfix
- 状态：completed
- 负责人：Codex
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-05-bugfix-loop-plus-review-receipt-correction.md`，沿用同一 reviewer 的回执补正与正式结算。

## 背景与目标

当前安装版的单项 Codex 验收已创建和渲染标签，十秒后宿主以 `receipt-evidence` 将该项交还主审。使用此次执行报告回放，发现自然语言中的程序标识符和工具规则路径均能制造硬性缺口，报告中的忽略配置反而未提供。目标是让 reviewer 按本次实际交付的材料结算，并能定位真实兜底的阶段和证据类别。

## 验收与影响面

- [x] 对照正式日志、任务记录、原执行报告，以当时的交付内容复现旧安装行为。
- [x] 依据路径的引用来源冻结材料，涵盖命令、链接、配置文件和背景引用。缺少明确证据的事件仍逐项交主审。
- [x] 用生产入口回放相同输入，验证可恢复的引用填写错误与真实缺证的诊断。使用隔离 VS Code 检查验收标签、正式结论和普通主审调用数。
- [x] 运行相关单测、macOS 统一检测与 ontology 校验，更新调度设计、功能清单和排障手册。
- [x] 将本次材料回归与两种主模型的验收编排回归接入 Loop+ 常规检测并复验。

## 风险与验证

报告举例和真实文件可能有相同的拼写。保留明确引用的强度、文件读取边界和按事件绑定的回执校验，使用有证据和缺少指定文件的对照场景。使用隔离的工作区及宿主保留原任务记录。主要范围为 `loopPlusReviewMaterials`、回执校验与诊断和两种原生 reviewer 的共享流程。

## 原因与改动

单项原生 fork 成功且验收标签已渲染。约十秒后宿主把材料判作缺失，首次回执即转主审。使用当时的完整执行报告、原生终态和成功读文件命令的输出，在隔离目录还原两份 Java 源码及 `.gitignore`。日常安装中涉及此次修复的模块与上次交付包逐字节一致。

旧安装将报告中的 `Arrays.sort` 视为不支持的文件，把执行规则 `loop-plus/attempt.md` 视为缺失的工作区文件，并漏收 `.gitignore`。固定其余输入与合成回执，仅保留两种误报中的任意一种都能复现 `receipt-evidence`，同时移除才可通过。此前安装包夹具使用整理过的报告，缺少这几种引用同时出现时从冻结到结算的覆盖。

宿主现在按引用来源识别正式材料，包括命令的文件实参、链接和报告中出现的明确派发文件。背景引用由 reviewer 依据已冻结的编号文件说明。回执模板列出本事件可用编号，引用填错可在原 reviewer 补正一次。实际缺少明确引用文件时逐事件记录 `receiptEvidenceGaps`，继续交主审兜底。

## 验证记录

- 材料与回执回放使用相同的原报告。新版本提供三份实际文件，六项验收均可提交。单独移走命令引用的验证源码后只报告该项文件缺口。对照结果保存于本地 `.tmp/loop-plus-review-reference-evidence/replay.json`。
- 在隔离的 macOS VS Code 1.149.0 中安装同一 VSIX，使用原生 Codex 和 Grok 及本机模拟供应商。从群聊继续冻结任务，映射隔离工作区路径后核对原报告正文及文件字节。两次均创建一个可选验收标签、写入六项检查和 `parallelReviewed=true`，普通主审调用数均为零。Grok 走了一次原 reviewer 补正。另以仓库夹具 `scripts/fixtures/loop_plus_installed_review.cjs` 运行 `--report-evidence --mutate-after-read --review-tabs`，冻结后修改工作区文件仍能按原内容结算。三个宿主均正常退出。
- 最终 VSIX 以上次已验证的 1.10.11 包为基础，仅替换本次改动的七个运行时 JS 文件。三个宿主报告的安装包 SHA-256 均为 `04a9c3dd59c874366bdf5a369e03c148dcb61c2bbfc749ec7db67429abb2a745`。隔离宿主报告在上述本地目录的 `codex-exact/`、`grok-exact/`、`codex-file-report/`。安装包实测覆盖 macOS 原生 CLI 与本地模拟模型响应。原任务和日常安装用作只读对照。
- 初次一键检测的 1,936 项回归通过，报告的用例清单显示此次材料和编排回归只在专项检测中运行。已将两个测试文件加入 `scripts/verify_loop_plus_fix.js` 的常规回归及其清单测试。`python3 verify_mac.py --report .tmp/loop-plus-review-reference-evidence/macos-final/verification.json` 完成构建、81 个文件的 2,033 项回归、三轮原生进程池交接与公共 runner 交接，零失败、零跳过。日志逐项记录了 Java 报告取证及 Codex、Grok 启动标签并保存结论的回归。最终构建的七个运行时文件与宿主实测包逐字节一致。
- 专项检测指定本机 `CODEX_REVIEW_TEST_EXECUTABLE`、`GROK_REVIEW_TEST_EXECUTABLE`，运行以下八个已编译测试文件，175 项通过，零跳过。专项检测与一键检测有重叠。

```sh
node --test \
  dist/test/extensionHost/{loopPlusGrokReviewTransport,loopPlusOrchestrationCloneReview,loopPlusReviewEvidence,loopPlusReviewMaterials,loopPlusReviewPermit,loopplusclonereviewintegration}.test.js \
  dist/test/loop/{loopplusclonereviewrunner,loopplusclonereviewcodextransport}.test.js
```

- 调度设计、功能清单、并行验收协议、排障手册与运行时 ontology 已同步。`python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过，`python3 -m unittest discover -s .agents/skills/ontology/tests` 九项通过。
