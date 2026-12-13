# Pi 使用 API Key 选择 Codex OAuth 接口导致 accountId 解析失败

- 日期：2026-12-13
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-13
- claim_ttl：本轮任务
- handoff_to：无

## 背景

用户在 Pi Vibe 运行时收到 `Failed to extract accountId from token`。Pi 会话记录显示请求使用 `openai-codex-responses`，当前 provider 通过共享 API Key 认证。该协议需要包含 ChatGPT `chatgpt_account_id` claim 的 JWT。

## 目标

用隔离的 Pi Agent 和本机当前档案安全复现 API/凭据组合，并验证兼容 API Key 的 Pi Responses 协议能否成功运行。根据结果修复配置引导或运行配置根因，并补回归覆盖。

## 范围

- 只读当前失败模型的 Pi 档案 API、provider/model 字段和关联错误记录。
- 在 `~/work/tmp/20261213/` 生成权限受限的临时 Agent 副本并执行受控真实请求。
- 如确认需要修改产品行为，添加测试并更新 Pi 配置文案/验证及产品事实来源。

## 非目标

- 不改写 `~/.pi/agent`、Pi 档案、认证文件、Vibe/Loop 任务记录或原始日志。
- 不在仓库保存 API Key，不回显 token 或 endpoint 凭据。
- 不调整用户已有模型 API 选择，除非本次代码修复明确针对错误映射。

## 验收标准

- [x] 隔离 Agent 使用原始 API 组合可复现 `accountId` 提取错误。
- [x] 隔离副本改用 `openai-responses` 后 Pi 原生请求正常返回。
- [x] 模型 API 详情在使用 Codex Responses 与共享 API Key 时显示准确认证要求，并覆盖条件显隐回归。
- [x] build、Pi 配置页回归和 ontology 校验通过，文档/ontology 同步完成。

## 影响面

- 代码目录：`src/config/`、`media/config/assets/`、`src/test/config/`（以实验结论决定）
- 文档目录：`.ch/docs/product-specs/FEATURE_INVENTORY.md`、`.ch/docs/ontology/`（以行为变化决定）
- 配置与脚本：仅 `~/work/tmp/20261213/` 隔离验证配置

## 风险与缓解

- 风险：Pi 原生请求会访问已配置的模型服务。
- 缓解：用户已要求实测；使用用户当前档案但在隔离 Agent 副本中运行一次简短请求，关闭 tools/session，不修改原配置，并隐藏请求/密钥细节。

## 验证计划

- 最小相关验证：比较 `openai-codex-responses` 与 `openai-responses` 的真实 Pi CLI 结果。
- 单元自测命令：根据修复范围选 Pi native config、配置页和 Pi runner 相关测试。
- 扩展验证：`npm run build` 及必要的完整配置页面测试。

## 测试与清单同步

- 单元测试新增/更新：`src/test/config/piConfigPage.test.ts` 覆盖共享 API Key 配置下，显式选择及继承 `openai-codex-responses` 时显示说明，其它 API 类型隐藏说明。
- 单元自测结果：`npm run build` 通过；Pi 配置、Pi 配置页、Pi 快捷添加 23/23 通过；ontology validate 通过，ontology 单测 9/9 通过；`git diff --check` 与 `node --check media/config/assets/config-app-ui.js` 通过。
- 失败处理记录：首次定向测试中更改 fixture provider 默认 API 后，旧断言发现复制模型的 API 值预期也随 fixture 改变；显式恢复模型 API 后测试 23/23 通过。
- 功能清单：已更新 PI-14，记录模型 API 与共享凭据的兼容说明。
- 相关文档同步：已更新 `plugin.config_profile` 的 Pi 凭据/API 兼容规则。

## 任务列表

- [x] 核对 Vibe 错误记录与当前 Pi 模型的 API/凭据类型。
- [x] 在隔离 Pi Agent 中复现并验证兼容协议。
- [x] 同步事实来源并执行代码和 ontology 回归。

## 决策记录

- 2026-12-13：失败模型为 `openai-codex-responses` 且 provider 使用共享 API Key。实测确认 `openai-responses` 可用后，在模型 API 字段旁按共享凭据条件显示 OAuth JWT 要求，不自动改写用户选择的 API。

## 当前结论

已从相关会话确认同一错误：使用共享 API Key 的模型选择了 `openai-codex-responses`。原生 Pi 包源码显示 Codex Responses API 要从 JWT claim 提取 `chatgpt_account_id`。隔离 Agent 在原协议下稳定复现错误，保留相同共享 API Key 和模型/Base URL 改用 `openai-responses` 后返回正常响应。没有改写原 Pi 配置。测试中使用的临时模型凭据文件已清理，本地仅保留不含凭据的双场景结果。Pi 配置页条件提示、构建、23 项定向测试、ontology 校验和 9 项 ontology 测试全部通过。未运行 `npm run test:page` 或 Extension Development Host UI smoke，因为本次仅在 API 选择字段旁新增条件说明，DOM harness 直接验证条件显隐，真实 Pi API 请求已在上述隔离 CLI 实验覆盖。
