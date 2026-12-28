# Codex 运行配置完整性与故障定位

- 日期：2026-12-28
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-28
- claim_ttl：本轮任务结束
- handoff_to：无

## 背景

用户报告 Loop 执行时 Codex 配置突然损坏，随后在插件中重新切换 Codex 配置后恢复。`~/.sinitek_cli/logs/sinitek-cli.2026-12-28.log` 最早在 09:28:43（Asia/Shanghai）记录 `Codex 运行配置格式无效，已停止复用连接。`，之后多个 Codex 操作在 09:29、09:31、09:32 和 09:33 失败。用户提到的 09:32 Loop 在任务主体开始前停止，未创建子任务，因此它遇到的是已存在的无效配置。09:22–09:25 的日志还记录了另一个工作区使用同一个 `CODEX_HOME` 的 Codex runner，说明同期有并行使用，但没有配置写入证据可将它认定为写入者。恢复后 profile 对应的 `config.toml` 和 `auth.json` 均可解析，且当前 `auth.json` 与 profile 保存内容摘要一致。原故障文件已被切换配置覆盖，旧日志未区分解析失败的是 TOML 还是 JSON。

Loop runner 在会话启动时会向 `CODEX_HOME/config.toml` 写入 workspace trust。该文本更新逻辑对 table header 做整行匹配。合法 TOML table header 带尾随注释时无法命中已有 section，追加相同 section 会形成重复 table 并使 TOML 无效。现有日志未证明这就是本次历史故障的写入者，但该路径可复现地存在损坏风险。

## 目标

保护 Loop 启动时的 Codex 项目信任写入，避免插件把合法配置改写成无效 TOML，并让运行配置校验明确指出失败文件类型而不输出其内容。

## 范围

- `src/interactive/codexRuntimeConfig.ts` 的持久化 trust 更新及回归测试。
- `src/config/codexRuntimeConfigIdentity.ts` 的 TOML / JSON 分别解析诊断及回归测试。
- 记录日志证据边界，避免把可复现风险表述成本次已证实写入者。

## 非目标

- 不修改、恢复或备份用户 `~/.codex/` 文件。
- 不改 Loop 的任务调度、配置档案选择或 CLI 参数。
- 不从历史日志推断已经被覆盖的配置字节。

## 验收标准

- [x] 对合法但带尾随注释的既有 `[projects."..."]` table，trust 更新不会写入重复 table 或损坏文件。
- [x] 常规 Codex 配置的 trust 更新仍成功且结果可由 TOML parser 读取。
- [x] 运行时格式校验分别报告 `config.toml` 与 `auth.json`，错误中不含文件内容。
- [x] 相关单测通过，`npm run build` 通过。

## 影响面

- 代码目录：`src/interactive/`、`src/config/`
- 测试目录：`src/test/interactive/`、`src/test/config/`
- 文档目录：本计划；功能清单仅在用户可见行为或验收契约确有变化时更新。
- 配置与脚本：不触碰用户配置文件，不改测试脚本。

## 风险与缓解

- 风险：拒绝不安全的 trust 文本更新可能让持久化 trust 未写入。
- 缓解：runner 已通过 `--config` override 为当前 workspace 传递 trust。若持久化更新无法通过 TOML 校验，保留原文件并让 runner 继续既有启动流程。
- 风险：历史损坏文件已被 profile 切换覆盖，无法从当前文件还原写入者。
- 缓解：按日志、Loop 任务状态和当前可验证文件区分确定事实与未决来源。

## 验证计划

- 最小相关验证：Codex runtime config 与 runtime identity 对应单测。
- 单元自测命令：按 `.ch/docs/TESTING.md` 的现有命令确定并记录。
- 扩展验证：`npm run build`。

## 测试与清单同步

- 单元测试新增/更新：覆盖带尾随注释的重复 section 风险，以及分别损坏的 TOML / JSON 输入。
- 单元自测结果：`TMPDIR="$HOME/work/tmp/20261228" npm run build && node --test dist/test/interactive/codexRuntimeConfig.test.js dist/test/config/codexRuntimeConfigIdentity.test.js` 通过，13/13 tests。
- 失败处理记录：首次定向运行有一条新增用例的错误正则与实际诊断文案不一致。修正测试正则后，同一命令通过。
- 功能清单：预计无需更新，当前工作保护现有行为并改善错误定位。
- 相关文档同步：本计划记录历史证据和边界。

## 任务列表

- [completed] 从本地日志关联失败 Loop 任务与 runner 启动错误。
- [completed] 核对 Codex runtime config 写入路径并补充可复现保护。
- [completed] 运行针对性单测与 build，完成计划收尾。

## 决策记录

- 2026-12-28：日志最早的格式错误约早于用户提到的 Loop 四分钟，后续多个 Codex 操作连续失败。失败 Loop 在配置校验阶段停止，未创建子任务；不能把它当作已执行的配置写入者。
- 2026-12-28：已复现合法 table header 带尾随注释时，当前 trust 文本更新会追加重复 table 并导致 TOML 解析失败；将加入写前校验保护，但不声称该格式就是本次被覆盖的历史文件。
- 2026-12-28：runner 启动阶段会尝试持久化 workspace trust，且该错误被捕获后仍使用本次启动的 `--config` trust override 继续执行。成功的先前 Loop 启动理论上可触发此写路径；日志未记录配置写入内容，历史实际写入者无法确定。

## 当前结论

日志已定位到配置异常早于用户提到的 09:32 Loop；该任务只暴露了已存在的格式错误。插件的 Loop runner 在启动时会修改 `config.toml` 中的 workspace trust，因此即使任务主体只做普通工作，也存在此配置写路径。已确认其旧文本算法遇到带尾随注释的合法 table header 会追加重复 table，随后写出无效 TOML。写前 parser 校验现已阻止该类损坏，并将配置格式诊断拆分为 TOML 和 JSON。历史故障文件已被切回 profile 的动作覆盖，无法证明当时坏的是哪个文件，也无法把具体写入归于某个任务或进程。
