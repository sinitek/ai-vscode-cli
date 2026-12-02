# 三分钟巡检与 Loop+ 主任务重试通知

- 日期：2026-11-28
- 类型：bugfix
- 状态：completed
- 负责人：Codex
- 关联计划：`2026-11-28-bugfix-loop-subtask-resume-chat-status.md`（复用运行身份和群聊状态投影）

## 范围与验收

- 当前宿主持有的经典 Loop、Loop+ 任务复用三分钟巡检。确认失联后交给原主任务检查现有产物，不能凭进程退出推断成功。
- Loop+ 主任务意外退出恢复和协议纠错不设累计次数上限；保留用户停止、身份不匹配、未知退出和无法确认权威状态等安全门禁。
- 保留准备、重试、收尾、活跃同级和主动中断的语义；不读取全局历史来启动冷任务，不跨部门 Owner 边界。
- 一个三分钟巡检时钟合并 Loop / Loop+ 的相关检查；不另设一分钟或五分钟巡检。群聊在主任务发起重试时推送序号与原因，重读记录时仍可查看。

## 验证与交接

- [x] 用 CodeGraph 和当前源码定位现有巡检、守卫、完成回执与群聊更新入口。
- [x] 接入单一共享巡检、失联后主任务复核、群聊面板补刷新及调度回归；不保留独立五分钟巡检。
- [x] 验证 Loop+ 主任务恢复与协议纠错超过旧阈值仍继续，并保留权威状态与用户停止门禁；新增五次空回复、重复续跑幂等和停止门禁的确定性 smoke。
- [x] 复用已有隔离构建及 411 项 Node 测试结果；同步产品清单、恢复设计和本体规则。
- [x] 核对 Tab 手动续跑期间仍由当前 runner/会话身份投影状态，并为确认退出增加一轮宽限及 OpenCode 结果消费标记。
- [x] 补充经典 Loop 同批失联成员与活动成员并存回归；隔离编译及相关 15 项巡检测试通过。
- [x] `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=protocol-unbounded-recovery` 通过；`PLAYWRIGHT_MODULE=/tmp/zq-playwright-smoke/node_modules/playwright CHROMIUM_PATH="$HOME/Library/Caches/ms-playwright/chromium-1208/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" node --test scripts/loop_plus_continue_refresh_smoke.cjs` 13 项通过；本体验证及 9 项本体测试通过，相关差异 `git diff --check` 通过。
- [x] 按补充需求将共享周期从 60 秒改为 180 秒。可重试调用失败、协议纠错以及通过发送门禁的意外退出续跑分别记录原因；序号按当前任务控制器递增，不参与调度。不可恢复或已停止的回合不会仅因巡检生成重试气泡。
- [x] `npm run build` 已通过。定向 Node 测试通过 52 项（巡检及群聊解析 38、主任务编排 13、本机子进程失联 1）；另验证 `protocol-unbounded-recovery`、14 项 Chromium 群聊回归（含打开页面实时出现气泡）、本体校验及 9 项本体单测。未发布插件，未将定向测试视为全仓测试结果。
