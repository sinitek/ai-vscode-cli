# 配置卡片全局 Skills 能力修复

- 日期：2026-12-10
- 类型：bugfix
- 状态：completed
- 负责人：Codex

## 背景与目标

全局 Skills 服务支持七个 CLI。配置卡片独立维护载入门禁和弹层接线，遗漏 DSH 与 ZCode。由服务集合派生两种选择器及卡片能力，复用现有管理接口。

## 范围与验收

- 保持两种选择器的既有顺序、标签、目录和安装错误语义。
- 七张卡片在保存前显示 Skills，DSH 和 ZCode 可加载、打开全局目录、复制和删除。
- 档案切换后列表与操作结果归于正确的档案。安装完成仍按目标刷新。
- 在独立 worktree 构建、运行定向单测与既有配置页 Chromium 冒烟，再交付验证过的任务文件。
- 影响面为配置面板原生 ZIP 选择器、Webview 的平台数据、全局 Skills 管理弹层和相关测试。继续使用按 CLI 持久化的服务与既有请求动作。
- 回归风险集中在各入口排序和异步响应归属。保留各入口顺序，用档案归属和请求代次隔开旧响应。若需回滚，只撤回本计划在宿主选择器、页面数据、卡片和对应测试上的改动。

## 验证与进展

- [x] 核对调用链、历史和产品契约。
- [x] 统一平台能力和卡片接线。
- [x] 构建、配置目录 919 项测试与 1280/320 Chromium 验证通过。
- [x] 已应用验证过的代码，11 个交付文件与隔离验证版本逐字节相符。
- [x] 已同步[功能清单](../../../product-specs/FEATURE_INVENTORY.md)、[配置中心设计](../../../design-docs/config-center-request-commands.md)与 `plugin.config_profile` 来源引用，在共享仓库归档。
- [x] 同批 Skills、OpenCode、Loop+ 与抓取时工作区的其余源码在同一份隔离快照中运行 `npm run build`，退出 0。

## 结果与记录

- 单项隔离验证运行 `npm run build` 和 `node --test dist/test/config/*.test.js`。构建通过，919 项测试全通过。日志为验证工作树上层的 `build.log` 和 `config-suite-final.tap`。旧夹具绑定硬编码平台或源码标记，更新后通过。
- 按[配置中心设计](../../../design-docs/config-center-request-commands.md)提供 Playwright 和证据目录，运行 `node scripts/config_webview_bridge_smoke.cjs`。Chromium 在 1280px 窗口和 320px 模态均通过，每种尺寸 62 个宿主请求，最终结果 `chromium-final/result.json` 的错误列表为空。
- Monaco 快速切换文档时的取消可在原版资产复现。冒烟在旧桥接场景导航到 Claude 之前执行 Skills 卡片场景，保留错误检查。
- 浏览器使用真实生成页面和模拟宿主。真实市场、VS Code 原生选择器以及 Windows/Linux 的扩展宿主未验证。
