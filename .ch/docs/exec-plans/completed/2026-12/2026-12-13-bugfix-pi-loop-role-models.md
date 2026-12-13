# 修复 Pi 的 Loop 模型与思考力度选择

- 日期：2026-12-13
- 类型：bugfix
- 状态：completed
- 负责人：Codex

Pi 原先只在普通对话会话中提供模型候选，Loop 和 Loop+ 的配置快照缺少 Pi 档案，通用思考力度归一化也会将 Pi 的 xhigh 和 max 降到 high。

- [x] 从当前 Pi 档案加载 Loop 模型，显示模型标签并保留完整 provider/model 引用。
- [x] 支持经典 Loop 主子、Loop+ 全栈和分离角色，以及群聊切模型。
- [x] 对话面板按模型能力启用 Codex 六档，未选时沿用 Pi 配置，ultra 启动时映射为 Pi 原生 max。
- [x] 同步功能清单、运行时设计和 ontology。

## 验证

- `npm run build` 通过。
- `node --test dist/test/{extensionHost/{piSessionOptions,cliModelSelectionStrategies,interactiveLaunchStrategy,loopModelSwitchResume},config/configuredModelRepository,loop/{loopModelSwitch,loopSubtaskThinking,continueModelChoice},webview/{clipagescriptruntimecoverage,loopPlusFullstackMode}}.test.js` 通过 370 项。
- Chromium 在 320px 和 1280px 跑通经典子、全栈和前端角色选择，检验模型名、不支持思考时禁用、焦点和选择事件。隔离 Pi 1.10.0 使用真实启动参数，RPC 回读模型和 xhigh、max，没有发送模型请求。记录在 `~/work/tmp/20261213/pi-loop-selectors/result.json`。
- 更新新增 Pi 读取路径的宿主夹具、ultra 旧断言和 Webview 脚本截取夹具后重跑通过。
- macOS 本机验证覆盖 Chromium Webview 和原生 Pi 进程。未运行完整 VS Code Extension Development Host 或 Windows/Linux 原生宿主。
