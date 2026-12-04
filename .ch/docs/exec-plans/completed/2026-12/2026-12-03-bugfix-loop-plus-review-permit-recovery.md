# Loop+ 冷恢复后的并行验收许可

- 日期：2026-12-03
- 类型：bugfix
- 状态：completed

## 背景与验收

主任务原生回合结束后，首次签发材料许可可能遇到绑定探测或归属读取失败。旧版忽略签发结果。后续准入即使核验了同一路由，冻结仍会因缺许可失败。

- [x] 宿主取得原主会话的原生终态后保留签发依据，记录首次签发的具体结果。
- [x] 准入已核验路由且材料仅缺许可时，同一冻结前缀最多补签一次，用原请求重新冻结。任务、主 Tab、会话、路由、方案或取消状态变化时拒绝过期结果。
- [x] 混合批次中两项原生完成交付进入并行验收，两项未确认交付保留给主审。耗尽、取消和身份变化有回归断言。
- [x] 可从本地 INFO 日志关联原生回合、补签、影响事件和最终原因。

## 影响面与验证

范围为主回合适配、并行准入、材料签发及验收诊断。沿用当前已核验主路由、材料权限、冻结 FIFO 和原生完成记录，普通验收负责接手无法授权的交付。用户任务运行目录仅作定向只读取证。验收结果写入、供应商回执及发布属于独立流程。

先运行新增的宿主和材料回归，再执行相关测试组与 `npm run build`。在隔离 VS Code 宿主用本地供应商夹具检查混合批次，记录真实入口结果。同步并行验收设计、功能清单及 ontology，校验引用和规则。

### 完成与交接（2026-12-04）

- 根因修复保留首次许可签发失败原因。仅当原准入已核验、冻结批次只缺许可时，才在同一绑定上补签一次，并用原请求重建材料。父任务、工作区、主 Tab、会话、runner、CLI 路由、验收方案或取消状态变化都会拒绝过期许可。补签失败仍由普通验收接手。
- 按 `npm run vscode:prepublish`（`npm run clean && npm run build`）构建后打包，`standalone-export.log` 的 VSIX 清单检查和 darwin-arm64 平台资源检查均通过。包为 `sinitek-cli-tools@1.10.11`，SHA-256 为 `20a77f7ece5b4946663bacac56a3dd2f8a3f667479454884d1f237191e004b39`。工件为 `.tmp/loop-plus-permit.TnginB/sinitek-loop-plus-permit-darwin-arm64.vsix`。
- 定向回归 `.tmp/loop-plus-permit.TnginB/standalone-regression.log` 为 534 项、533 通过、0 失败、1 跳过；`.tmp/loop-plus-permit.TnginB/shared-final-tests.log` 为 484 项全部通过。更新构建后的 `.tmp/round-9-review/final.log` 另有 72 项全部通过。08:48 的窄范围原生回归记录在 `.tmp/round-9-review/native.log`，当时 20 项中有 2 项回执断言失败；08:50 的最终回归记录通过，单独保留早期失败证据，不将其计入通过数。
- 在隔离源码工作树执行 `node --test dist/test/extensionHost/loopPlusReviewPermit.test.js dist/test/extensionHost/loopPlusOrchestrationCloneReview.test.js dist/test/extensionHost/loopPlusRuntimeIntegration.test.js dist/test/extensionHost/loopPlusRuntimeWiring.test.js dist/test/extensionHost/loopPlusReviewMaterials.test.js dist/test/extensionHost/loopPlusGrokReviewTransport.test.js dist/test/loop/loopplusclonereviewcodextransport.test.js`，198 项中 185 项通过、0 失败、13 项因未设置 `CODEX_REVIEW_TEST_EXECUTABLE` 而跳过。原生 reviewer 场景另由 72 项、0 跳过的更新构建回归覆盖。
- 使用 `CODEX_REVIEW_TEST_EXECUTABLE="$(command -v codex)" node scripts/fixtures/loop_plus_installed_review.cjs <VSIX> .tmp/confirm-recovery-2026-12-04 --permit-recovery` 对打包产物重跑真实 Extension Host。VS Code 1.149.0 激活扩展后，夹具点击“继续”，观测到首次 `provider-unavailable`、一次 `permit-retry-requested`、随后 `permit-issued`；两项交付进入并行验收，另外两项进入普通验收。错误列表为空，结果 `passed=true`，SHA 与包一致。记录在 `.tmp/loop-plus-permit.TnginB/source/.tmp/confirm-recovery-2026-12-04/`。
- Ontology 校验通过（2 domains、18 concepts、16 relations、186 rules、2 workflows），9 项 ontology 单测通过。
- 本次宿主证据只覆盖 macOS arm64 和本地模拟 Responses 供应商。Windows/Linux 原生宿主、真实上游模型、用户现有 VS Code profile 安装和发布流程均未执行。后续若需用户环境验证，从上述 VSIX 安装并重载扩展，再用实际任务复测；发布仍按独立流程处理。
