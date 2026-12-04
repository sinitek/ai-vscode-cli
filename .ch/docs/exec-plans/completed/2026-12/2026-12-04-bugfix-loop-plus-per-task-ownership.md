# Loop+ 创建时按任务领取执行权

- 日期：2026-12-04
- 类型：bugfix
- 状态：completed
- 负责人：Codex
- 关联计划：[交付摘要和群聊复制](../../active/2026-12-04-bugfix-loop-plus-checksum-and-copy.md) 涉及执行权文件名迁移。

## 背景与验收

已安装版本在创建新任务时遍历旧版所有权文件。只要其他任务的旧锁存在且不能回收，就报另一个窗口已领取当前主任务。现场另有 Java 扩展的配置刷新错误。修复应允许不同任务并行创建，且在两种已部署的文件名协议下保证同任务互斥、退出恢复及部分领取失败时释放自己的标记。

## 实施与验证

- [x] 对照已安装实现、发送事件和所有权报错定位根因。
- [x] 修改执行权领取、查询和释放，增加混合版本回归。
- [x] 运行构建、锁恢复测试及隔离真实宿主的创建和续跑验证。

## 验证结果

- 用同一个隔离目录中的无关旧锁加载已安装模块和候选模块，新任务领取结果分别为 false 和 true。实际用户数据只读。
- `npm run build` 通过。运行 `node --test dist/test/loop/loopTaskIdentityLockRecovery.test.js dist/test/loop/loopGroupChatCoordinator.test.js`，84 项通过，涵盖新旧锁互斥、领取冲突回滚、失联回收和群聊查询。
- macOS 隔离 Extension Development Host 复用 group-continue-panel 工作台场景，并预置一个无法回收的无关旧锁。真实面板提交、停止和续跑成功，重复确认只执行一次，退出时旧锁内容一致，隔离进程正常结束。模型使用本地 DSH 替身。
- 产品清单、宿主恢复设计、业务本体已同步。此修复未发布。
