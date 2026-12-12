# 经典 Loop 子任务汇报唤醒顺序

- 日期：2026-12-12
- 类型：bugfix
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-12-bugfix-loop-persisted-wake-recovery.md`，同一唤醒入口的冷宿主恢复已完成。
- 状态：completed
- 负责人：Codex

## 背景与目标

经典 Loop 的完成信号在主模型调用中设置 `wakePending`。`completed` 和 `blocked` 因此在决策提交前提前返回，连当前轮已经处理的汇报也未确认。用现有持久报告水位在同一原子更新内提交决策结论、已读水位和非终态父任务，然后唤醒原主循环。

## 范围与验收标准

- [x] 主调用和 JSON 纠错期间的完成汇报延后处理，当前有效决策结论先写入，报告队列未清空前父任务保持运行。
- [x] 等待中的主控制器即时唤醒。进入等待时已持久化的汇报能合并进下一次调用，成功提交后只确认本次已收到的汇报。
- [x] 已纳入本轮的完成信号不制造额外调用。终态提交与群聊收束须通过未读汇报及真实活动成员门禁。
- [x] 补充需求、显式停止与 Loop+ 的调度边界保持原契约。

## 影响面与风险

涉及经典主控制器、宿主提交、决策水位、内置主任务规则及群聊记录。复用持久子任务汇报和已有观察者，避免在确认前清空报告或新增一份容易漂移的队列。终态业务结论、已读水位及父任务 running 状态通过同一次任务记录更新提交，避免暴露瞬时终态。已派成员的真实执行占位、同 ID 的未读报告和用户停止继续参与提交校验。

## 验证与收尾

- `npm run build`，经典决策解析、等待巡检、状态机及恢复相关 Node 回归。
- Ontology 完整性及规则单测，功能清单和运行时设计同步。

## 任务列表

- [completed] 定位提前拦截和报告水位的关系
- [completed] 实现提交后检查持久队列
- [completed] 回归并归档

## 验证记录

- 定向回归：六个编译后 Node 测试文件 232/232 通过，覆盖经典决策解析、等待巡检、状态机、宿主崩溃恢复、任务存储持久化和决策回执。最终隔离 TypeScript 编译无本次改动文件诊断。临时编译与测试资料位于 `~/work/tmp/20261212/loop-child-wake/`。
- Ontology：`python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过；Ontology 单测 9/9 通过。
- 格式：`git diff --check` 通过。
- `npm run build`：仍被工作区未完成的 Pi CLI 接入类型错误阻断，错误位于配置/CLI 策略与其相关宿主及夹具；本次 `loopOrchestration.ts` 和回归测试没有 TypeScript 诊断。隔离编译用 `--noEmitOnError false` 输出到上述任务临时目录以运行定向 Node 回归，退出码受同一 Pi CLI 错误影响。
- 首次隔离回归缺少源码路径映射，状态机源码契约测试报 ENOENT；为隔离目录补充只读源码链接后重跑，232 项全部通过。回归也验证了晚到报告与终态决策同次原子写入，不短暂发布 completed/needs-review 后再恢复。无活动子任务时 `waiting` 漏确认已读报告的问题也已修复。
- 文档：已更新功能清单、运行时设计、Ontology 和 `media/prompt-rules/loop/main.md`。
