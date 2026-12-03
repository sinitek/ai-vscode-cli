# Loop+ reviewer 回执生成与逐项恢复

- 日期：2026-12-03
- 类型：bugfix
- 状态：completed
- 负责人：Codex

## 背景

12 月 3 日 15:32 的单项批次依次记录 `receipt-json`、`invalid-receipt` 和主任务接管。当时由并行 reviewer 手写整个槽位的 JSON 数组，任一项的语法错误都可能让宿主丢弃同一回复中的有效回执。历史日志只保留了错误类别。当天另一个批次的 `provider-response-invalid` 发生在供应商响应校验阶段，历史记录不足以还原具体字段。

## 实现与验收

- [x] Codex 和 Grok 的正式 V1/V2/V3 reviewer 按冻结事件填写结论与证据。宿主中继以标准输入调用固定 Node 脚本，由脚本绑定批次、快照、事件和 attempt，校验后生成 JSON。旧式数组按事件身份读取，可独立解析和核验的项继续生效。
- [x] 回执格式、字段、数量或身份错误时，仅向该 reviewer 追加一次该事件的纠错请求，带上错误原因和本事件已读证据。二次失败仅将该项交普通验收，同槽及其他槽的有效报告按冻结顺序提交。日志按 `eventRef`、`repairAttempt` 以及可取得的字段名、JSON 错误位置关联首次错误和纠错结果。
- [x] 校验脚本与回执接收端共同检查事件归属。取消、冻结快照或路由失效时丢弃过期结果。供应商未交付最终答复时记录传输原因。当前批次的局部失败允许下一批重新尝试并行。

## 验证记录

- `npm run build` 通过。构建后使用 `node --test` 运行回执、runner、Codex/Grok 原生传输、编排、调度、主任务 helper 和日志等定向用例，603 项通过，跳过 0 项。覆盖字面引号和反斜杠、身份不匹配、损坏数组的有效兄弟项、纠错成功与耗尽、取消和过期响应。
- 原生 Codex 测试按指定顺序交付 `item/completed` 与 `turn/start` 响应，复现旧实现的归属误判。修复后等待响应与完成通知均到达，校验线程、回合和最终文本。正序、换序、错误身份及缺失响应均有回归覆盖。首次广泛检测还发现普通 Node 导入 reviewer 时会加载宿主 logger，以及两个 VM 夹具缺少启动 tracker。拆分回执字段和 JSON 诊断模块、补齐夹具后，三项相关用例单独复跑通过。
- `python3 verify_mac.py --report .tmp/review-helper-final.Pr2Qv4/mac-final.json` 在 macOS arm64 通过。范围内 1,901 项回归全部通过，跳过 0 项。真实 Codex 进程池交接 3/3 轮及公共 runner 交接通过。
- `node scripts/fixtures/loop_plus_installed_review.cjs` 在三个独立的 VS Code 1.149.0 宿主安装同一份 VSIX，以原生 Codex 对接本地合成 Responses 供应商。`--broken-slot` 将四项按 2、1、1 分配，只有第一项收到一次纠错并进入普通验收，其余三项都持久化了 `parallelReviewed`。`--recover-next-batch` 验证首批纠错耗尽后第二批重新走并行。`--recover-next-batch --review-phases` 验证仅有 commentary 时记录 `provider-message-count`，下一批仍可并行。
- 安装验证包为当前工作区的 1.10.11，SHA-256 为 `7bcaece9948b362e432333968a0b978186c4372cd681c7ad014bd27ca28d0249`。包内 398 个运行时 JS 与工作区编译结果逐字节一致。平台实测限于 macOS，供应商故障由夹具控制。
- Ontology 校验、9 项 ontology 单测和 22 项打包测试通过。功能清单、并行验收设计、调度设计和排障手册已同步。复验入口及诊断字段见[并行验收设计](../../../../../docs/LOOP_PLUS_PARALLEL_CLONE_REVIEW.md#本地诊断)。
