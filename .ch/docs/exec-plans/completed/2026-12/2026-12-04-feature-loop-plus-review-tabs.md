# Loop+ 并行验收子任务标签

- 日期：2026-12-04
- 类型：feature
- 状态：completed
- 负责人：Codex

## 背景与范围

Codex 与 Grok 的并行验收各自启动原生 fork，并通过同一个 runner 处理冻结材料。将每个实际执行验收的 fork 呈现在聊天面板的子任务标签栏，沿用现有标签切换、运行状态和自动关闭交互。主任务的验收决策与批次提交继续由原编排入口负责。

## 验收标准

- 一个运行中的 reviewer 对应一个以 🏥 开头的后台子任务标签，可识别该会话负责的验收项。
- 多路并行、单路完成、取消、失败和回退均按实际会话更新和回收标签。主任务和执行子任务可以继续使用各自的标签。
- 面板重载可重建活动视图，宿主重启从任务记录恢复待审工作。原生临时会话的标签在其运行期间可用。

## 影响面与验证计划

- 核对 reviewer runner、Loop+ 宿主接线、会话标签状态和 Webview 展示。同步功能清单、并行验收设计与 ontology。
- 重点风险是将验收会话误用为执行 attempt，或在回退、停止及重开面板时残留运行态。通过并发、取消、选择标签与临时会话持久化边界的回归验证。
- 运行标准构建、定向 Node 单测、隔离宿主或 Chromium 场景，以及 ontology 校验。

## 任务列表

- [completed] 核对编排和会话入口
- [completed] 接入 reviewer 标签、运行内容与收尾
- [completed] 运行回归、同步事实来源并归档

## 实现与恢复

Codex 与 Grok 共用的验收 runner 在校验分叉会话和交付材料后，为实际执行的会话创建一个后台 🏥 标签。打开标签可查看所分配的交付和逐项回执核对消息。停止按钮绑定当前分叉。结束、失败、取消或超时均沿子任务关页流程回收标签。若用户正在查看该标签，焦点回到所属主任务。

验收标签只存放在当前宿主内存中。重开面板可显示运行中的验收，切换到验收标签时工作区仍保存主会话。已同步功能清单、并行验收设计文档和运行时 ontology。

## 验证记录

- `npm run build` 通过。13 个定向测试文件共 260 项通过，涵盖 Codex 和 Grok 分叉、回执、独立停止、会话切换、输入限制和关闭。标签核心回归可通过 `node --test dist/test/loop/loopplusclonereviewrunner.test.js dist/test/session/sessionTabCliSwitch.test.js dist/test/session/sessionMessageActionsCoreCoverage.test.js dist/test/session/conversationTabLock.test.js` 复验。
- macOS 隔离安装包实测使用真实 VS Code、原生 Codex 和本地模拟模型服务。`--review-tabs` 场景启动三个 🏥 标签，各处理三项交付。标签显示的交付与原生请求一致，全部完成后标签关闭，主任务重新获得焦点。`--stop-review-tab` 在界面停止其中一路，另外两路继续完成六项，主任务通过普通验收接手被停止的三项。复验命令见 `docs/LOOP_PLUS_PARALLEL_CLONE_REVIEW.md`，本地记录在 `.tmp/parallel-review-tabs/final-host/` 与 `.tmp/parallel-review-tabs/final-stop/`。
- `python3 verify_mac.py --report .tmp/parallel-review-tabs/mac-native/verification.json` 通过，包含 79 个文件、1926 项回归、三轮原生池会话交接和一轮公共 runner 交接。图形宿主实测范围为 macOS 与 Codex，Grok 覆盖到本机原生 CLI 传输和定向回归。
- `git diff --check`、`npm run validate:whitespace`、ontology 结构校验及其 9 项单测通过。
