# Loop 与 Loop+ 补充需求支持粘贴附件

- 日期：2026-12-09
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-09
- claim_ttl：本轮
- handoff_to：无

## 背景

Loop / Loop+ 群聊的补充需求使用多行输入框，但与 AI 对话面板的提示词输入框不同，粘贴的图片/文件无法上传并插入本机路径。

## 目标

在经典 Loop 与 Loop+ 的补充需求弹窗中支持粘贴图片和文件，复用 AI 对话的附件大小/数量校验和本机上传存储，上传完成后将 `@路径` 插入提示词。

## 范围

- 群聊 Webview 补充需求输入框的剪贴板文件读取、状态、校验与路径插入。
- 群聊面板到宿主既有 `saveUploadedFiles` 保存能力的请求/回执。
- 针对成功、失败、限制和迟到回执的测试，以及功能清单更新。

## 非目标

- 不修改任务持久化格式、调度语义、CLI 附件参数或 AI 对话面板附件流程。
- 不新增附件服务、语言包或依赖。

## 验收标准

- [x] Loop 与 Loop+ 补充需求框粘贴图片/文件后上传并插入 `@路径`，含空格路径正确引用。
- [x] 普通文本粘贴保持原生行为；取消弹窗后的迟到回执不会改变新草稿。
- [x] 上传中阻止提交并显示状态；失败/超限保留草稿并显示可理解错误。
- [x] 构建和相关单测通过，功能清单记录此行为。

## 影响面

- 代码目录：`src/webview/loopGroupChatPanel.ts`、`src/webview/loopGroupChatPanelTypes.ts`
- 文档目录：`.ch/docs/product-specs/FEATURE_INVENTORY.md`
- 配置与脚本：无

## 风险与缓解

- 迟到上传回执可能落入后续弹窗；使用请求 ID、任务 ID 和弹窗代次共同验证。
- 大文件可能在客户端编码前占用内存；先复用 AI 面板现有文件数和大小上限。

## 验证计划

- 最小相关验证：群聊面板 HTML / 消息处理器单测及完整群聊 Chromium 烟测。
- 单元自测命令：`npm run build && node --test dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopPlusGroupChatPanel.test.js`
- 扩展验证：Loop 与 Loop+、260px / 1280px 下的成功粘贴、光标插入、大小/数量超限、宿主失败、普通文本粘贴、取消后迟到回执均覆盖。

## 测试与清单同步

- 单元测试新增/更新：`src/test/loop/loopGroupChatPanel.test.ts`；`scripts/loop_plus_continue_refresh_smoke.cjs`。
- 单元自测结果：`npm run build` 通过；两个群聊面板单测文件 138/138 通过；Chromium 群聊套件 36/36 通过。
- 失败处理记录：首次浏览器回归有 1 项测试时序竞争（FileReader 请求尚未发出便读取上次请求）；修正 smoke 等待本次上传消息后完整重跑，36/36 通过。实现缺陷检查通过。
- 功能清单：已更新 Loop 群聊用户任务能力描述。
- 相关文档同步：更新 `.ch/docs/ontology/domains/cli-plugin-runtime.json` 补充需求规则，并通过 ontology 校验及 9 项 ontology 单测。

## 任务列表

- [completed] 接入群聊附件请求、宿主保存和输入框路径插入。
- [completed] 补充 UI/宿主回归覆盖并更新功能清单与 ontology。
- [completed] 执行构建、相关单测、ontology 校验与 Chromium 验证。

## 决策记录

- 2026-12-09：复用普通上传临时目录、大小/数量校验与 `@路径` 格式，与 AI 对话面板一致；不复制保存或校验逻辑。

## 当前结论

Loop 与 Loop+ 共用的补充需求弹窗现支持粘贴上传附件，路径按当前光标插入。任务/请求/弹窗身份校验、超限和失败反馈均已通过定向单测与 Chromium 回归。
