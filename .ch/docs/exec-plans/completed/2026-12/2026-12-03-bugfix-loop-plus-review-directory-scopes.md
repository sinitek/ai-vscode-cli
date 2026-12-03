# Loop+ 恢复后按沟通报告并行验收

- 日期：2026-12-03
- 类型：bugfix
- 状态：completed

派发把 `writeFiles` 用作建议写入范围。恢复验收曾逐项解析该字段并预读 Git 和文件，合法的目录声明 `/**` 导致已完成交付在启动 reviewer 前退回普通验收。

宿主按已确认的 attempt 取任务记录中的沟通报告路径，把正文、派发要求及验收标准发送给对应 reviewer。模型按需核对当前工作区和任务沟通目录内的文件。校验批次、事件、模型绑定、取消与已读文件版本，沿用个人报告的验收与入库流程。

通过真实文件系统回归覆盖报告路径、历史完成凭据、拒绝访问和版本变化。使用隔离 VS Code、已打包插件和本机 Codex 配置执行恢复验收，在实际文件中写入仅 reviewer 读取后才能知道的校验编号，核对最终保存结果。

## 验证记录

- 使用 `CODEX_REVIEW_TEST_EXECUTABLE` 与 `GROK_REVIEW_TEST_EXECUTABLE` 指向本机 CLI，运行验收、调度、传输和消息入口的 19 个编译后测试文件。698 项通过，失败与跳过均为 0。供应商传输回归使用测试响应。
- 在隔离 VS Code 安装本次 VSIX，运行 `node scripts/fixtures/loop_plus_installed_review.cjs <VSIX> <结果目录> --live-review --queued --report-evidence`。保存的中断任务、子任务的报告和主任务答复用夹具生成。两项带 `/**` 的交付各启动一个原生 Codex reviewer，以本机配置的 `gpt-6.1-sol` 实际取证。两份个人报告均引用了各自测试文件中的随机编号，各含六项检查，正确判为失败并写入返工指引。主任务收到了两个结论。
- 同一安装包运行 `--queued --mixed`，模型用本地测试响应。四项交付中三个完成项进入独立 reviewer，一个未确认项交主任务，顺序及最终入库断言通过。
- 主工作区执行 `python3 verify_mac.py --report .tmp/loopplus-report-mac/verification.json`，构建成功，79 个文件、1884 项回归全部通过，三轮原生交接和公共 runner 交接通过。业务本体验证与 9 项工具测试通过。
- 真实验收日志与汇总保存在本地 `.tmp/loopplus-report-live-final/`，混合队列记录在 `.tmp/loopplus-report-mixed/`。本次原生验证平台为 macOS。
