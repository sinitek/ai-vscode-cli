# Loop+ 巡检恢复诊断日志

- 日期：2026-12-02
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-02
- claim_ttl：本轮任务
- handoff_to：无

## 背景

两个 Loop+ 任务意外中断后，五分钟巡检未恢复，现有日志缺少候选扫描、任务读取、owner 竞争和恢复准入的原因，且诊断日志受调试开关影响。此前巡检实现还可能在任务读取抛错后因诊断闭包未初始化而再次抛错。

## 目标

为 Loop+ 宿主生命周期、五分钟恢复巡检准入/拒绝、owner 竞争及恢复启动补充受控且脱敏的常驻诊断日志，便于下次复现时定位真正中断点。

## 范围

- 增加仅对白名单事件和字段开放、关闭调试日志后仍写入的日志入口。
- 记录巡检无候选及排除计数、恢复延迟原因、owner PID/锁龄、运行态重整和恢复提交结果。
- 修复诊断异常路径，增加回归测试并更新 Loop+ 停止诊断手册。

## 非目标

- 不读取或修改 `~/.sinitek_cli` 中现有任务数据。
- 不修复用户指定的两个历史任务，不修改 Loop+ 调度准入策略或恢复期限。
- 不写入会话 ID、提示/回复正文、异常正文、路径、owner 标记或 token。

## 验收标准

- [ ] 关闭调试日志时恢复诊断仍可持久化，且非白名单字段和事件不写入。
- [ ] 巡检关键跳过、读取/扫描异常、owner 竞争及恢复提交阶段能按 taskId 关联并限频。
- [ ] 任务读取失败不会被诊断代码二次异常遮蔽。
- [ ] 定向构建、logger / orchestration / owner 测试通过，排查手册说明新增事件字段。

## 影响面

- 代码目录：`src/logger.ts`、`src/extension.ts`、`src/extensionHost/loopPlusOrchestration.ts`、`src/extensionHost/promptRunRuntime.ts`、`src/loopPlusHostOwnership.ts`
- 文档目录：`.ch/docs/runbooks/loop-plus-stop-diagnosis.md`
- 配置与脚本：无

## 风险与缓解

- 风险：宿主运行态日志可能携带敏感输入。
- 缓解：独立事件白名单与字段白名单，异常只保留类型，日志限频并测试敏感字段剔除。

## 验证计划

- 最小相关验证：`npm run build`
- 单元自测命令：`node --test dist/test/core/logger.test.js dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/loop/loopTaskIdentityLockRecovery.test.js`
- 扩展验证：只读复核手册字段与事件、运行 ontology validate。

## 测试与清单同步

- 单元测试新增/更新：logger 脱敏与关闭调试持久化；巡检任务读取异常与空候选诊断。
- 单元自测结果：`npm run build` 通过；定向 Node 测试 303 项通过；ontology 校验通过。
- 失败处理记录：首次 logger 测试发现恢复诊断仍被调试开关抑制，已调整专用 append 入口并复验通过。
- 功能清单：无需更新，用户可见能力、调度行为和验收流程没有变化，仅新增本地诊断事件。
- 相关文档同步：更新 Loop+ 停止诊断 runbook。

## 任务列表

- [completed] 核对诊断规则、当前巡检证据来源和已有工作区改动
- [completed] 增加受控常驻日志并补齐恢复巡检诊断分支
- [completed] 添加日志回归测试并更新诊断 runbook
- [completed] 完成定向构建、回归测试和 ontology 校验

## 决策记录

- 2026-12-02：新增专用恢复诊断入口，只接受有限事件/字段白名单，且不受调试日志开关抑制。
- 2026-12-02：巡检相同 taskId、阶段和原因 15 分钟内限频；日志只描述恢复控制元数据，不记录 CLI 内容。

## 当前结论

代码、测试和 runbook 已更新。构建、定向 303 项测试、ontology 校验及差异空白检查均通过。
