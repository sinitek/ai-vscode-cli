# 合并 DSH 与 Kimi 的 ACP 子进程生命周期接线

- 日期：2026-12-05
- 类型：refactor
- 状态：completed
- 归档日期：2026-12-06
- 负责人：Loop+ 主审及 ACP 执行者
- 关联计划：[Loop+ 启动投影](2026-12-05-perf-loop-plus-launch-projection.md)。同批独立交付，分别记录验证结果。

## 背景与范围

提交 419f301a 分别修过两个 runner 的退出流程。基线 792f3bda 中，两个 launch 仍分别组装终止控制器、监听 error/close、创建 close 等待对象并接入 stdout。后续一个生命周期修正仍需要两处接线。以现有 processTermination 和 NDJSON reader 为基础，归并同义职责。会话协议、各自错误类型、Kimi 重放和压缩继续归对应 runner 所有。

## 验收与验证

- [x] 在两个真实入口使用同一份生命周期接线。报告删除了哪些重复职责、保留哪些提供方差异。
- [x] 用原测试验证双重 dispose、exit 早于 close、POSIX 升级、Windows 终止、异常退出及诊断。另覆盖 spawn 抛错和缺少 stdout；监听器由同一 helper 组装，close 等待不因 error/exit 提前完成。
- [x] 运行 npm run build 及 dist/test/interactive/{dshRunner,kimiRunner}.test.js、dist/test/cli/processTermination.test.js 对应的 Node 测试。覆盖平台模拟与真实 macOS 当前进程平台的边界已记入 attempt 报告。

## 完成结论

已由 `src/interactive/acpRunnerLifecycle.ts` 统一创建 child-close 等待、termination controller、error/close 回调及可选 stdout reader。DSH/Kimi 仍各自提供终止策略与错误回调，继续持有启动异常、缺少 stdout 的 provider 错误、协议/会话行为及 Kimi 回放与压缩。原记录的指定构建与 84 项测试通过。2026-12-06 归档时核对两个 runner 均调用共享 helper，按已完成的职责归并及原有定向验证收口。Windows 为模拟覆盖，真实进程验证仅覆盖原记录的 macOS 环境；本轮文档整理未重跑运行时测试。功能清单与 ontology 无需更新：本次重构没有改变用户可见行为或业务状态机。
