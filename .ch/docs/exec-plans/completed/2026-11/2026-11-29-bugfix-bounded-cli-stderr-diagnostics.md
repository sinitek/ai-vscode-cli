# 限制长运行 CLI 的 stderr 诊断缓冲

- 日期：2026-11-29
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-11-29
- claim_ttl：本轮任务
- handoff_to：无

## 背景

Loop、Loop+ 可并行启动并长时间保留多个 CLI runner。Codex app-server 与 Grok runner 将整个 stderr 流逐块复制并永久保存，诊断噪声持续输出时内存随时间线性增长，进程退出后才生成错误文本。

## 目标

为上述 runner 统一限制保留的 stderr 诊断尾部，并用大流量、多字节回归测试确保内存占用有固定上限。

## 范围

只限制 Codex app-server 和 Grok runner 内存中的 stderr 诊断尾部，保留最近 8 KiB；使用现有 UTF-8 有界文本 helper。

## 非目标

不改变 Loop/Loop+ 调度、CLI 输出展示、持久化会话消息上限或其它 runner 的生命周期行为；不基于当前证据推断 VS Code OOM 的唯一根因。

## 验收标准

- [x] Codex app-server 与 Grok stderr 的驻留字节均不超过 8 KiB。
- [x] 超限后错误信息保留最新多字节诊断尾部。
- [x] 相关回归测试和 `npm run build` 通过；不覆盖工作区已有修改。

## 影响面

- 代码目录：`src/interactive/`、`src/boundedText.ts`
- 文档目录：本计划；不改变用户可见功能，无需更新功能清单。
- 配置与脚本：无

## 风险与缓解

- 风险：诊断保留量降低会省略很长错误输出的早期部分。
- 缓解：保留最近 8 KiB，优先保留导致退出的尾部错误。
- 风险：Codex pool 源文件已有用户修改。
- 缓解：仅编辑独立的 stderr 字段、错误构造及监听器，不重排或覆盖其余改动。

## 验证计划

- 最小相关验证：Codex app-server pool 和 Grok runner 定向测试。
- 单元自测命令：`npm run build` 后执行上述两个编译测试文件。
- 扩展验证：通过在测试子进程/假 runner 注入超 200 KiB stderr，断言错误诊断不超过固定上限且保留尾部。

## 测试与清单同步

- 单元测试新增/更新：Codex app-server 与 Grok runner 大 stderr 回归。
- 单元自测结果：`npm run build` 通过；`node --test dist/test/interactive/codexAppServerPool.test.js dist/test/interactive/grokRunner.test.js` 57/57 通过；`node --test dist/test/shared/boundedText.test.js` 5/5 通过。
- 失败处理记录：首轮两条新增测试分别因 fixture 未等待 stderr flush、断言误匹配通用错误文本而失败；修正测试后通过，未发现实现失败。全量 `git diff --check` 报告既有 `src/test/extensionHost/loopPlusRuntimeAdmission.test.ts` 文件尾空行；本次四个代码/测试文件的定向检查通过，未修改该既有文件。
- 功能清单：仅内部诊断保留策略，不影响用户可见能力，无需更新。
- 相关文档同步：限制诊断缓冲不改变协议或运行流程；在计划内记录。

## 任务列表

- [x] 核查长运行及 Loop+ 执行相关 stderr 保留路径。
- [x] 限制诊断尾部并添加回归测试。
- [x] 运行目标测试和构建，记录边界并归档计划。

## 决策记录

- 2026-11-29：优先修复无限增长的 stderr chunk 数组；未将 NDJSON 行队列定性为泄漏，因为现有消费端按序同步读取，且多 runner 共用读取器，贸然加背压会改变协议消费语义。

## 当前结论

已将 Codex app-server 与 Grok runner 的 stderr 诊断尾部限制为 8 KiB，并以大流量回归覆盖。DSH/Kimi 原已有有界诊断，ZCode 已做尾部截断。Loop+ runtime 在完成/释放时删除运行对象；会话消息缓存有生命周期驱逐，摘要输出也有上限。未发现能仅凭代码确认的其它同类无界累积；这不能证明所有 OOM 都由本问题造成，也不等于对用户本机日志或所有 CLI 会话做过运行时剖析。未读取 `~/.sinitek_cli`，因为本任务未指定工作区、任务 ID 或会话 ID，且源码证据足以定位并验证上述缺陷。
