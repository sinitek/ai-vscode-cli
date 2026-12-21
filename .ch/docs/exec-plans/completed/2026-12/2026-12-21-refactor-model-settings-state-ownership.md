# 为模型设置宿主封装按状态所有权提交

- 日期：2026-12-21
- 类型：refactor
- 关联计划：无
- 状态：completed
- 负责人：Loop+ 子任务
- owner：refactor-model-settings-state-ownership

## 背景与目标

`modelSettings.ts` 为 host getter/setter 状态提供快照、深克隆、按字段提交、外部并发更新保护及异步 keyed lock，逻辑横跨 `HostState`、字段 switch、快照同步和 `wrap`。目标是抽取一个职责明确、类型可搜索的 owned-state commit coordinator，缩小模型设置业务文件中的并发机制范围。

## 范围与非目标

- 范围：`src/extensionHost/modelSettings.ts`、一个纯通用协调器模块 `src/extensionHost/modelSettingsStateOwnership.ts` 和独立定向测试。
- 保持现有 host API、每字段 getter/setter 事实来源和同步函数返回类型。
- 非目标：迁移业务状态、持久化、重命名外部概念或更改 modelStore、workspace、prompt history、OpenCode thinking 的所有权。

## 验收、风险与验证

- [x] 捕获时读取并克隆本操作声明拥有的键；同步内部镜像值的既有身份不变量保持。
- [x] 正常完成与拒绝时都按键提交本操作已变更值，仅当外部当前值仍等于本操作初始快照；不恢复或覆盖无关并发写入。
- [x] 重叠异步操作对共同键保序，互不相交键仍可并发；拒绝总能释放锁。
- [x] coordinator 不导入 VS Code 或领域运行时。测试覆盖 clone/equality 提交、外部改写冲突、拒绝收口、共同键锁和独立键并行。
- [x] `createModelSettingsHost` 对外返回表面以及现有并发刷新、配置身份隔离、回滚测试通过。

风险为 coordinator 忽略拒绝时的业务写入，或串行全部字段导致无必要阻塞。仅执行原有 per-key ownership 协调，不跨键合并锁集。

## 测试和收尾

- 定向：`npm run build`，再执行新增 coordinator 测试、`dist/test/extensionHost/cliModelSelectionStrategies.test.js`、`dist/test/extensionHost/opencodethinkingrefreshstate.test.js`、`dist/test/extensionHost/opencodethinkingintegration.test.js`。
- 无产品可见行为、权限、流程或验收变化，FEATURE_INVENTORY 无需修改。领域含义不变，主任务收尾时核对 ontology 是否只需补充实现路径。
- 记录 coordinator 行为、定向结果及未覆盖的平台范围。

## 完成交付与验证

- `src/extensionHost/modelSettingsStateOwnership.ts` 承接 12 个宿主字段的快照、深克隆、结构比较、按键提交与 keyed lock；`modelSettings.ts` 保留业务校验和公开 host surface。设计细节保留于运行时设计文档 `### modelSettings 状态所有权`。
- 已执行 `npm run build`，退出码 0。
- 已执行 `node --test dist/test/extensionHost/interactiveTurnTracePresenter.test.js dist/test/extensionHost/modelSettingsStateOwnership.test.js dist/test/cli/openCodeRunOutput.test.js`，31/31 通过。coordinator 测试覆盖外部改写冲突、正常和拒绝提交、共同键顺序及独立键并行。
- 已执行 `node --test dist/test/extensionHost/cliModelSelectionStrategies.test.js dist/test/extensionHost/opencodethinkingrefreshstate.test.js dist/test/extensionHost/opencodethinkingintegration.test.js dist/test/extensionHost/interactiveTurnGrok.test.js dist/test/extensionHost/interactiveTurnStrategy.test.js dist/test/cli/commandRunnerCoreBranches.test.js`，45/45 通过，包含宿主并发读取与 stale OpenCode 结果回归。
- 整体回归 `npm run test:unit` 退出码 1，6818 通过、15 失败、21 跳过。15 项均为范围外 `promptSessionHealth` vm 夹具缺少 `workspaceSettings`，复现命令 `node --test dist/test/extensionHost/promptSessionHealth.test.js` 为 12 通过、15 失败。
- 未执行真实 VS Code Extension Host、Windows、真实 CLI/provider、浏览器或发布脚本验证。FEATURE_INVENTORY 无产品可见行为变化，未同步。
