# Classic Loop 路由阻断与等待恢复

- 日期：2027-01-02
- 类型：feature
- 状态：completed
- 负责人：Codex
- 关联计划：2027-01-02-feature-classic-loop-failure-and-receipts.md（复用共享失败证据）

## 目标与范围

在 Classic Loop 子任务结算、派发和继续入口接入设计第 5 节的路由保护。复用共用失败契约和路由守卫，保留旧任务兼容。群聊投影及 Loop+ 调度由各自任务处理。

## 验收标准

- [x] 同一父任务的 code 与路由指纹只占一个历史键，保留首次 attempt 并累计真实失败。
- [x] 同路由继续等待，活动兄弟任务继续运行。预检拒绝无 runner 调用和新报告。
- [x] 有效路由变化后直接恢复原子任务，历史保留，普通错误继续沿用现有重试。

## 风险与缓解

父状态与失败记录同次提交，重读核查 attempt 身份。停等使用独立原因，原状态与旧记录格式继续兼容。持久化历史保留在父任务内。回滚时撤除 Classic 的准入与恢复处理，旧任务字段仍可读取。

## 验证与同步

- `npm run build` 通过。
- `node --test` 定向覆盖 Classic 批次、路由指纹、任务存储、回执、宿主恢复和共享 Loop+ 入口，通过 956 项。新增用例覆盖兄弟任务独立结算、重复失败幂等、未启动成员、凭据轮换、同档案协议切换、旧路由再次阻断以及旧记录冷读。
- `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=classic-group-continue-restart` 在独立 VS Code 宿主通过原群聊重启后续跑，使用本地 DSH 夹具。Grok 协议切换由宿主编排单测覆盖。
- 更新运行手册、功能清单及本体，本体验证通过。

## 当前进展

Classic 失败结算、派发和原批次恢复已验证。群聊展示由对应任务交付。
