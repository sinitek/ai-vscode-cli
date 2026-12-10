# Loop+ reviewer 实时文件读取修复

- 日期为 2026-12-10
- 类型为 bugfix
- 状态为 completed
- 负责人为 Codex
- 关联计划为同目录的 `2026-12-10-bugfix-loop-plus-mixed-decision-receipt-recovery.md`，共同涉及 Loop+ 验收可靠性，各自处理回执恢复与文件取证

## 背景与根因

按用户给出的消息线索定向查阅任务记录、沟通报告与 reviewer 结论，定位到 DOCX 技能改写交付连续两轮被判“冻结材料不可读取”。技能正文与三个维护 reference 均存在且 UTF-8 可读，大小依次为 6,015、7,560、46,517、29,107 字节。

宿主取证路径包含四个问题。

- 隐藏路径过滤拒绝 `.agents`，并依据 env、auth、secrets 等名字和正文模式过滤文件。
- 只接受派发、完成说明与报告预解析出的引用白名单，限制路径数量。
- 准入预读正文，后续读取复用首次内容或缺失状态。
- 大文件只返回 24 KiB 首尾节选，中段内容无法核对。

reviewer 的原生会话运行在隔离目录，通过宿主 `readEvidence` 获取文件。上述路径和内容过滤在宿主读取链上生效。主任务采纳“无法访问”作为交付失败后触发返工，扩大了取证失败的影响。

## 用户要求与实现

按用户确认的路径实时读取方案，准入传递目标、派发、工作区路径、建议写入范围、执行结果、报告路径与历史。文件正文由 reviewer 在需要时请求。

- 每次请求按宿主进程的操作系统权限读取本地普通 UTF-8 文本。
- 覆盖隐藏目录、未预先引用的路径、工作区外绝对路径、相对 `..`、符号链接与硬链接目标。
- workspace 相对路径从工作区解析。communication 相对链接从报告所在目录解析，`subtasks/`、`reviews/` 与 `main-task.md` 从任务沟通根解析。
- 返回完整正文，支持空文件、多个请求与同路径复读。读取结果保留该事件最新观察。
- 文件创建、修改、删除由 reviewer 根据实际观察判断。单次读取遇到文件变化时返回错误供重试。
- 读取错误包含实际错误码与重试提示。无法取得判断所需证据时提交 `acceptance inconclusive`，由主审继续核对。
- 事件、attempt、任务、路由、许可、取消与验收方案在取证和提交时核验。文件只读。
- 回执补正提示要求结合事件材料与已取得的读取结果，并可继续读取当前文件。

## 验收结果

- [x] `.agents`、`.env`、隐藏嵌套路径及未引用文件可读取。
- [x] 工作区外绝对路径、相对越级路径及链接目标可读取。
- [x] 大 reference 返回完整正文，包含中段标记。
- [x] 文件修改、删除、缺失后创建与重复请求返回当前观察。
- [x] 验收事件、attempt、许可和取消门禁回归通过。
- [x] Codex 与 Grok 原生会话取证及回执补正回归通过。
- [x] 修复已保留式合入用户当前工作区。
- [x] 构建、统一 Loop+ 检测、本体校验及静态检查通过。

## 影响面与事实同步

产品实现位于 `src/extensionHost/loopPlusReviewEvidence.ts`、`loopPlusReviewMaterials.ts`、`loopPlusReviewPrompt.ts` 和 `loopPlusReviewReceiptRelay.ts`。回归更新覆盖材料服务、取证循环、Codex/Grok 原生传输及真实宿主夹具。

已同步 `.ch/docs/design-docs/loop-plus-scheduling.md`、`.ch/docs/product-specs/FEATURE_INVENTORY.md`、`.ch/docs/ontology/domains/cli-plugin-runtime.json` 与 `.ch/docs/runbooks/PITFALLS.md`。本次可复用失败原因已沉淀到 PITFALLS。

## 验证记录

以下命令的临时目录均位于 `~/work/tmp/20261210/`。

### 最新主工作区构建与 reviewer 回归

`npm run build` 退出 0，日志为 `loop-review-main-final-build.log`。

设置 `CODEX_REVIEW_TEST_EXECUTABLE` 与 `GROK_REVIEW_TEST_EXECUTABLE` 为本机相应 CLI，设置日期目录内的 `TMPDIR` 后运行以下六个编译后测试，63/63，失败、取消、跳过和 TODO 均为 0。完整输出为 `loop-review-main-final-native.log`。

```sh
node --test \
  dist/test/extensionHost/loopPlusReviewMaterials.test.js \
  dist/test/extensionHost/loopPlusReviewEvidence.test.js \
  dist/test/extensionHost/loopPlusReviewReceiptRelay.test.js \
  dist/test/extensionHost/loopPlusReviewMessagePhases.test.js \
  dist/test/extensionHost/loopPlusGrokReviewTransport.test.js \
  dist/test/loop/loopplusclonereviewcodextransport.test.js
```

真实 CLI 连接本地模型替身，覆盖原生握手、路径请求、完整正文、实时复读、字段补正与回执保存。

### 统一 Loop+ 检测

`TMPDIR=<日期临时目录> npm run verify:loop-plus -- --report <日期临时目录>/loop-review-main-run2.json` 退出 0。构建成功，83 个必要回归文件共 2252/2252，失败、取消、跳过和 TODO 均为 0。默认三轮 pool 交接与一次公共 runner 交接通过，报告记录进程退出、stdio 关闭与临时目录清理。

环境为 macOS arm64、Node 24.22.2、Codex 0.174.0，源码版本 1.10.22。报告 `fullyVerified=false`。统一检测后只修改两处回执提示措辞，随后重新构建并运行上述 63 项专项回归。

### 隔离真实 VS Code 宿主功能

以 `vsce package --no-rewrite-relative-links` 生成验证 VSIX，真实 VS Code 1.149.0 激活候选扩展。两个独立临时 profile 的功能断言均通过。

- `node scripts/fixtures/loop_plus_installed_review.cjs <候选VSIX> <证据目录> --report-evidence --mutate-after-read` 完整读取隐藏 SKILL 与三个约 192 KiB reference，修改后复读，保存 passed、通知主任务并完成。证据为 `loop-review-final-host-live/installed-continue.json`。
- `node scripts/fixtures/loop_plus_installed_review.cjs <候选VSIX> <证据目录> --single --repair-scope` 读取四个源文件和工作区外合成文件，补正回执并保存通过。证据为 `loop-review-final-host-external/installed-continue.json`。

两次 `errors` 为空，扩展宿主日志均记录退出码 0，对应 PID 已退出。夹具未单独追踪整个进程组，清理证据仅覆盖已确认的宿主进程。宿主验证后的两处提示措辞调整由最新专项测试覆盖。

### 结构与脚本校验

- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过，2 domains、193 rules。
- `python3 -m unittest discover -s scripts/tests -p test_verify_loop_plus.py` 13/13。
- `git diff --check` 通过。

## 失败分流与纠正

- 扩大到工作区外读取后，旧测试仍要求拒绝 `../`，属于断言过期。更新为检查真实读取结果或 `ENOENT`，重跑通过。
- 原生测试未显式设置 CLI 时发生 skip。最终两次主工作区专项均显式设置 Codex/Grok，零跳过。
- 宿主夹具的动态检查数量、主任务 progressEstimate、helper fenced JSON 解析与阶段名已按当前协议更新。
- `--recover-next-batch` 与 `--repair-scope` 组合注入互斥预期，改用独立 repair 场景。
- repair 场景日志断言混入 evidence 请求诊断，改为只选择带 eventRef 的 receipt 诊断，重跑通过。
- 统一检测首次启动时，外部 stdout 重定向占用了检测器自己生成的同名 `.log`，检测器拒绝启动。改用独立 driver 日志和全新报告路径，完整运行通过。

## 交付与验证边界

修复已进入当前工作区源码与 dist。验证候选包安装于隔离 profile。日常使用的扩展实例需更新到包含本修复的构建并重载后生效。

原生运行验证基于 macOS 和本地模型替身。Windows/Linux 原生、真实模型对实际业务交付的完整判断、全仓单测仍待对应环境验证。读取接口按普通 UTF-8 文本处理，目录和二进制返回读取错误。

## 收尾

所有本次验收项已完成，计划归档到 `completed/2026-12/`。
