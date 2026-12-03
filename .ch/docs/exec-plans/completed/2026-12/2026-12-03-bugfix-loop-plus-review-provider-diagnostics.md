# Loop+ reviewer 供应商响应诊断

- 日期：2026-12-03
- 类型：bugfix
- 状态：completed
- 负责人：Codex

## 背景与范围

线上版本把多个响应校验和取证异常汇总为 `provider-response-invalid`，普通验收回退后难以追查首个失败条件。本次目标是将故障原因、结构证据与槽位上下文记录到日志，覆盖 Codex 和 Grok 的供应商适配、槽位诊断与宿主日志。验收条件、重试和并发沿用现有实现，诊断随修改后的扩展代码加载生效。

补充复核发现 Responses SSE 的 `error` / `response.failed` 事件虽然已有失败分类，但没有读取事件内结构化供应商 `type`、`code` 和 `param`，可能继续丢失有效根因。本次补充范围是仅提取白名单结构字段并覆盖回归测试。

为未预期的内部异常补充受限源码帧定位，只记录白名单扩展源码文件名和行号，不记录异常消息、绝对路径或完整堆栈。

## 验收结果

- [x] Codex 与 Grok 供应商适配为响应拒绝分类，并将协议、阶段、字段、结构计数、状态码及取证调用序号传到槽位诊断日志。
- [x] 覆盖流中断、HTTP、解码、JSON、状态、输出结构、拒答、空文本、超限、模型与取证失败；槽位仍保留原回退行为。
- [x] 日志对供应商错误正文限时 300 毫秒、最多读取 16 KiB，仅保留白名单错误类型、代码和参数；回归测试验证正文、凭据与自由文本不进入日志。
- [x] HTTP、JSON 错误对象、SSE 顶层及嵌套错误提取白名单类型、代码和参数。Responses 未完成时记录供应商给出的受控原因。
- [x] 内部异常可保留白名单扩展模块名和行号。诊断过滤供应商响应正文、自由文本和绝对路径。
- [x] 使用本机 Codex app-server、Grok CLI 和本地合成供应商夹具验证协议失败路径与成功路径。

## 验证计划

- 运行 `npm run build` 和编译后定向 `node --test`，覆盖各协议失败、响应限制、取消、成功路径和槽位关联。
- 对照产品清单、调度设计和 ontology 更新诊断说明，并校验文档引用与差异。

## 实施结果

新增稳定错误原因及受限诊断结构，Responses JSON/SSE、Chat Completions、Messages、Codex/Grok relay 和取证读取均在失败源头分类。群聊显示对应中文错误分类，日志事件保留任务引用、批次、槽位和取证调用轮次。普通 `Error` 也记录固定类型名，异常消息和供应商正文不会落盘。`provider-response-invalid` 保留给旧记录兼容。

补齐结构日志白名单，确保消息阶段错误、`max_tokens`、不支持的内容类型等有效原因不会被误脱敏。诊断接线实测在关闭 debug 日志时仍写入常规日志。

HTTP 错误体和 Responses 终止事件使用同一套允许记录的错误码和参数。即使 HTTP 返回 200，也能识别正文或流事件内的拒绝。响应读取或取消错误体停滞时，限时后仍可记录 HTTP 状态。取证后的后续供应商请求携带同一槽位和递增调用序号。

## 测试与文档同步

- `npm run build` 通过。
- 在最终源码上，12 个编译后定向测试文件共 471 项通过，群聊面板另有 34 项通过，合计 505 项通过，0 失败、0 跳过。覆盖原生 Codex reviewer 取证后的第二次供应商调用、三个原生 Grok 分叉、协议解析、回退接线和关闭 debug 的真实日志文件。测试使用本机 CLI 和隔离供应商夹具。
- `npm run validate:whitespace`、`git diff --check` 通过。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过，Ontology 单测 9 项通过。并行 reviewer 规则已补充槽位诊断的关联方式、原因定义和日志实现入口。
- 第一次 Codex transport 定向运行暴露一条测试断言错误地要求网络失败也有 HTTP 状态字段。实现提供的是 `fetch` 字段，修正断言后所有定向测试通过。
- 已更新 `.ch/docs/design-docs/loop-plus-scheduling.md` 与 `.ch/docs/product-specs/FEATURE_INVENTORY.md`。

在 macOS 或 Linux 的仓库根目录可复跑最终测试。

```bash
npm run build
CODEX_REVIEW_TEST_EXECUTABLE="$(command -v codex)" GROK_REVIEW_TEST_EXECUTABLE="$(command -v grok)" \
node --test dist/test/core/logger.test.js \
  dist/test/extensionHost/{loopPlusReviewProvider,loopPlusReviewMessagePhases,loopPlusReviewMaterials,loopPlusGrokReviewTransport}.test.js \
  dist/test/extensionHost/{loopplusclonereviewintegration,loopplusclonereviewproductionwiring,loopPlusOrchestration,loopPlusRuntimeIntegration,loopPlusRuntimeWiring}.test.js \
  dist/test/loop/{loopplusclonereviewcodextransport,loopplusclonereviewrunner}.test.js
node --test dist/test/loop/loopPlusGroupChatPanel.test.js
```

## 任务列表

- [completed] 在 Codex 和 Grok 响应失败处生成稳定错误分类与结构诊断
- [completed] 将诊断关联到 reviewer 槽位并持久记录到扩展日志
- [completed] 补齐 SSE 上游错误事件与内部异常位置的安全诊断并验证落盘
- [completed] 更新验证记录、事实来源和执行计划

## 当前结论

源码和 macOS 隔离验证已完成。新诊断在加载此构建的扩展宿主中生效。历史日志仅能证实 reviewer 的失败与交接时间。原任务的具体响应缺陷仍需带新增诊断的复现记录才能判定。
