# Vibe 写入委派自动授权

- 日期：2026-12-31
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-31
- claim_ttl：本轮任务结束
- handoff_to：无

## 背景

普通 Vibe 目前只对只读委派自动执行。用户明确要求修改、实现或修复时，宿主仍发布待确认卡片，要求用户逐项指定写入目录。用户希望 Vibe 按当前用户消息自动授权写入子任务。

## 目标

对用户本轮明确要求执行的写入委派自动准入，写入范围限制在当前受信任工作区与父轮已核验写入权限的交集，并保持目标 CLI 的权限执行校验。用户明确要求先看方案或等待确认时，继续暂停执行。

## 范围

- 普通 Vibe 推断出的写入委派准入和写目录范围。
- 写入委派相关回归测试、使用说明、产品功能清单、设计文档和 ontology。

## 非目标

- 不扩大到工作区以外路径。
- 不为不受信任工作区或无法执行所需权限限制的 CLI 建立写入能力。
- 不改变用户明确要求先确认、预览或暂缓执行时的流程。

## 验收标准

- [x] 明确写入意图的 Vibe 委派不再显示待确认授权卡片，自动写入范围受当前可信工作区与已核验父轮写入权限共同约束。
- [x] 只读委派和明确要求先确认方案的委派保持原有行为。
- [x] 目标 CLI 无法执行工作区写入边界、工作区不可信或选项过期时拒绝执行。
- [x] 使用说明、功能清单、设计文档和 ontology 与运行时行为一致。
- [x] 相关定向测试和 `npm run build` 通过，`git diff --check` 通过。

## 影响面

- 代码目录：`src/vibeDelegationProtocol.ts`、`src/vibeDelegationRuntime.ts`、`src/extensionHost/`、`src/extension.ts`
- 文档目录：Vibe 使用说明、`.ch/docs/product-specs/FEATURE_INVENTORY.md`、`.ch/docs/design-docs/vscode-cli-extension-runtime.md`、`.ch/docs/ontology/`
- 配置与脚本：无

## 风险与缓解

- 风险：自动授权可能让子任务的写入范围宽于用户预期。
- 缓解：仅从当前用户提交识别写入意图，并由宿主解析当前可信工作区及父轮写入边界的交集，继续核对目标 CLI 的实际执行边界。
- 风险：显式要求先确认方案的请求被误识别为立即执行。
- 缓解：扩展即时执行意图判定并添加回归测试，确认预览/等待语义仍阻止自动准入。

## 验证计划

- 最小相关验证：Vibe delegation protocol、host、runtime、write scope、permissions 和 Webview 使用说明测试。
- 单元自测命令：`node --test dist/test/vibeDelegationProtocol.test.js dist/test/vibeDelegationRuntime.test.js dist/test/extensionHost/vibeDelegationHost.test.js dist/test/extensionHost/vibeDelegationWriteScope.test.js dist/test/extensionHost/vibeDelegationPermissions.test.js dist/test/webview/loopPlusModeHelp.test.js`。
- 扩展验证：`npm run build`、ontology validate 与 ontology tests、`git diff --check`。

## 测试与清单同步

- 单元测试新增/更新：覆盖自动写入授权、工作区边界、不可信工作区和明确等待确认。
- 单元自测结果：`npm run build` 通过；6 个定向编译后测试文件共 167 项通过，0 项失败。
- 其它验证：Ontology validate 通过；Ontology 单测 9 项通过；`git diff --check` 通过。
- 失败处理记录：首次定向运行发现旧测试仍断言“用户确认目录”文案，且确认流程夹具未明确要求等待方案；更新错误文案断言与用户提示后复跑全部定向测试通过。
- 功能清单：已更新普通 Vibe 跨 CLI 委派行为说明。
- 相关文档同步：已更新 Vibe 使用说明、执行门禁设计和相关 ontology。

## 任务列表

- [x] 核对当前自动只读与待确认写入的授权路径。
- [x] 实现写入意图自动准入及当前工作区范围绑定。
- [x] 更新回归测试、用户说明、产品规格、设计文档和 ontology。
- [x] 执行验证，完成审查并归档计划。

## 决策记录

- 2026-12-31：仅对本轮明确提出的写入委派自动准入，写入范围由宿主绑定到当前可信工作区；继续尊重显式等待确认和 CLI 权限执行能力。
- 2026-12-31：父轮未提供写入边界不能默认为可写。自动写范围要求父轮写入证据，按父边界与当前可信工作区取交集；缺失或只读时拒绝执行，不显示确认卡片。

## 当前结论

明确写入意图会在权限核验通过后自动批准，不再显示写入确认卡片。自动范围要求可信工作区和已核验父轮写入边界，父边界缺失或只读时返回 `NOT_AUTHORIZED`。用户明确要求先看方案或等待确认时仍走原确认流程。构建、167 项 Vibe 定向测试、Ontology 校验与单测、空白校验均通过。
