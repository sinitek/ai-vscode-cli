# CLI 回合输出、回答恢复与角色选择存储重构

- 日期　2026-12-04
- 类型　refactor
- 状态　completed
- 负责人　Loop+ 主任务

## 选题与验收

| 功能 | 现有维护成本 | 交付与验收 |
| --- | --- | --- |
| DSH、Kimi 的流式回合 | 两个 runner 的 beginTurn、文本、工具及计划处理各维护相同的五份状态。迟到事件的修正需要同时落在两处。 | 每个实例组合独立的回合输出状态对象，两种 runner 共用旧 ID 退役及增量去重规则。通过两个 runner 的连续回合、迟到事件、取消和 Kimi 回放用例。 |
| OpenCode 最终回答恢复 | parseOpenCodeExportStdout 把导出部件拼成 JSONL，再让 stdout 解析器逐行解析。维护者须从两层文本转换推断最终回答的判定依据。 | 导出文档和 stdout 各自适配为记录，复用同一套终态汇总逻辑。核对两种输入的等价结果和各自的降级路径。 |
| Loop 配置档案中的角色选择 | 三组 CLI 读写和两组思考力度读写分别复制取桶、写入及删除规则。更改一条规则容易漏掉另一个角色。 | 用类型约束存储字段，保留现有 Facade 及落盘结构。验证角色、配置、模型隔离，旧数据，清除默认值及最后一个条目。 |

调查来自 CodeGraph 调用者查询及当前源码。现有 Loop+ 调度和群聊有进行中的工作；这三个方向都可独立修改、验证及回退。文档判断以实际交付为准。预期外部行为与持久化协议一致，所以功能清单暂无需变更。

## 风险及验证

- Runner 实例复用会暴露跨回合污染。测试应让同一实例连续执行，用旧 ID、新 ID 及无 ID 消息验证，保留两种 CLI 的差异。
- OpenCode 的工具过程可能被误当作最终回答。比较实际结果的全部字段，覆盖消息 ID、停止原因、思考标签、ANSI 回退和导出歧义。
- 存储适配不能改变正规化时机、缺省模型键或大小写匹配。用旧快照从公共存取函数读写，核对相邻字段及传入对象。
- 三项并行修改各自的源码和用例。各执行者在独立构建目录验证交付，共享工作区最终构建由单一执行者串行负责。
- 构建入口为 `npm run build`；相关单测从编译后的 `dist/test/interactive/{dshRunner,kimiRunner,kimiReplayStream}.test.js`、`dist/test/cli/{openCodeRunOutput,opencodeCommandRunner,grokmodelselection}.test.js`、`dist/test/loop/loopPlusSubtaskMode.test.js` 和 `dist/test/core/modelSelectionStoreNormalization.test.js` 选择，新增用例随所属方向运行。逐项记录真实命令、结果及未覆盖边界。

## 进展

- 角色配置存储已完成源码复核。十个 Facade 函数各自传入对应字段；三组 CLI 和两组 thinking 映射分别共用读写算法。旧实现与新实现使用同一组测试，分别 41/41 通过。主审核对了两次构建日志、测试计数和三份交付文件与隔离副本的一致性。
- DSH/Kimi 回合输出已完成源码复核。两个 runner 分别持有一个状态对象；原协议回调及各自的缺失 ID 回退仍可从调用点核对。主审确认五份源码与隔离副本相同，使用 Node 复跑五个编译后测试文件，113/113 通过。执行者曾误在实际仓库构建一次，输出落在未跟踪的 `dist/`，此次构建不计入隔离测试或合并验收。
- OpenCode 两种输入已共用记录汇总，首轮交付的两组定向测试经主审复跑 76/76 通过。性能复核发现，无已知消息 ID 时，选择器先索引所有 assistant，再判定歧义。用相同的 1,500 条历史回答对照，旧版写入 0 个消息 ID 映射，新版写入 1,500 个，返回值一致。该方向按原 ID 返工。合并验证须使用修正后的源码。
- 主审在交付后核对可维护性、性能和用户体验适用边界，按实际变化核对架构说明、ontology 与功能清单，验收完成后归档。

### 12 月 5 日返修复核

OpenCode 选择器在无已知 ID 时遇到第二条 assistant 消息即判歧义。主审在新隔离副本构建并运行两组测试，76/76 通过。1,500 条不同 ID 的输入得到空四字段，Map 写入为 0。另核对了重复 ID、最后已知位置后的首个 stop、未知 ID 与单条回退。

首轮联调的十个文件共 230 项通过。那次构建早于 OpenCode 返修，主审据此退回联调，并要求负责人校订架构文档中的解析器行数。

## 最终验收 · 2026-12-05

联调负责人在实际仓库用 macOS arm64、Node v24.22.2 构建返修后的源码，随后从同一份 `dist` 运行十个指定测试文件。两条命令均退出 0。共 230 项通过，失败、取消和跳过均为 0。主审核对了构建日志、测试输出及相关源码和用例的更新时间。

```sh
npm run build
node --test \
  dist/test/interactive/dshRunner.test.js dist/test/interactive/kimiRunner.test.js \
  dist/test/interactive/kimiReplayStream.test.js dist/test/interactive/dshAppServerProtocol.test.js \
  dist/test/interactive/kimiAppServerProtocol.test.js dist/test/cli/openCodeRunOutput.test.js \
  dist/test/cli/opencodeCommandRunner.test.js dist/test/cli/grokmodelselection.test.js \
  dist/test/loop/loopPlusSubtaskMode.test.js dist/test/core/modelSelectionStoreNormalization.test.js
```

本轮日志位于 `.tmp/round-6-integrated-build.log` 和 `.tmp/round-6-integrated-tests.log`。测试覆盖 ACP 取消和迟到输出、OpenCode 回答恢复和歧义历史，以及 Loop 角色和配置档案隔离。此前 ACP 执行者误启动过一次共享构建，OpenCode 返修执行者也曾中断一次误启动的共享构建。最终联调使用独立记录的第六轮构建。

`ARCHITECTURE.md` 已记录三个模块的职责。主审用 `wc -l` 核对了 OpenCode 解析器 1089 行、命令外观 291 行，文档通过 `git diff --check -- ARCHITECTURE.md`。用户仍通过既有 runner、命令和设置入口操作，角色配置沿用原持久化键。此次内部拆分无需更新功能清单和业务本体。业务本体引用通过 `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 校验。

验证范围限于上述平台和定向用例。全仓测试、Windows/Linux 原生验证、真实模型 CLI 和 VS Code 图形宿主端到端均未运行。
