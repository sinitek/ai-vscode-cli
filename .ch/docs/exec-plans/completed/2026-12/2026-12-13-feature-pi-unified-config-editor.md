# Pi 统一可视化配置编辑器

- 日期：2026-12-13
- 类型：feature
- 状态：completed
- 负责人：Codex
- 关联计划：[Pi 配置复用 Grok 交互](2026-12-13-feature-pi-config-shared-editor.md)

## 目标与验收

- [x] Pi 和 Grok 共用左侧模型列表与右侧详情布局，窄屏保留双栏。
- [x] 同一份可视化草稿同时编辑 models.json 与 settings.json，源码模式提供逐文件编辑。
- [x] 移除 Pi 配置中心 MCP 入口与状态查询，保留已有档案的原生 MCP 文档。

## 验证计划

- 构建、Pi/Grok 配置测试、页面回归与 ontology 校验。
- 在宽屏和窄屏验证双栏、统一编辑、源码切换与保存。

## 验证结果

- `npm run test:page` 包含构建，580 项通过。Grok 配置、Pi 档案及配置桥接定向测试另有 28 项通过。Ontology 校验及 9 项测试通过。
- Chromium 加载实际 Webview 页面，在 320 和 1280px 确认双栏和横向尺寸，快捷添加及模型新增弹窗通过。结果见本机 `~/work/tmp/20261213/pi-config-unified/result.json`。
- 真实 macOS VS Code 1.149.0 扩展宿主从聊天配置按钮进入，在 320、390、1280px 核对左右位置、无横向溢出和键盘切换。源码非法值阻止保存，放弃后可继续编辑。注入一次保存失败后保留草稿，重试成功，读回模型名、xhigh 和原样保留的 MCP 配置。宿主正常退出，进程组已排空。结果见本机 `~/work/tmp/20261213/pi-config-unified/host-normal-entry-result.json`。
