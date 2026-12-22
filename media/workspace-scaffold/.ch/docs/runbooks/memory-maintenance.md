# 热区记忆填写与维护指南

热区为跨会话任务提供需要优先知道的短记忆，每条记忆都应指回执行计划、规格、架构、测试或其他事实来源。完整规则见[记忆流转规则](../MEMORY.md)。

下面七份热区文件和[有效踩坑条目](./PITFALLS.md)提供可召回的项目内容。新项目从空内容区开始，确认了目标项目的事实后再填写。本页集中提供填写方法、留存规则和示例。

## 文件分工

- [滚动摘要](../memory/ROLLING_SUMMARY.md)（L1）压缩仍有跨会话价值的阶段信息，记录当前状态、保留原因、覆盖来源和下次复核点。
- [事件记忆](../memory/EVENT_MEMORY.md)（L2）记录会影响后续判断的失败原因、已验证方案、迁移、回滚、事故或关键决策，写清事件、结果或原因、可复用结论和来源。
- [项目上下文](../memory/PROJECT_CONTEXT.md)（L3）记录长期有效的项目目标、关键路径、核心命令、跨模块约束与事实来源。
- [用户偏好](../memory/USER_PREFERENCES.md)（L3）按编码、验证、沟通和工具记录用户明确表达且希望长期保持的偏好，并附上原始来源。
- [未完成事项](../memory/PENDING_ITEMS.md)记录跨会话仍开放的承诺和后续动作，写清状态、负责人、来源和下一步。
- [经验教训](../memory/LESSONS_LEARNED.md)（L4）记录已验证、值得复用的经验，写清场景、推荐动作和来源。
- [活跃风险](../memory/ACTIVE_RISKS.md)记录已经确认且仍有效的风险、影响、当前缓解措施和来源。

## 使用原则

- 将单次任务的背景、过程和验证记录留在执行计划中。热区保留短摘要及事实来源。
- 事项完成、风险关闭或偏好被替代后，清理对应条目。有历史价值的内容归入计划或历史文档，形成稳定规则后只保留必要的来源链接。
- 滚动摘要由人工或在任务收尾时按需维护。自动任务记录仅将可复用事件写入事件记忆。
- 正式使用热区文件时，将 front matter 中的 `last_verified_at` 更新为核验日期，并让 `source_of_truth` 指向负责事实的文档或归属。

## 填写示例

将实际事实写在对应主题标题下，也可以为独立事件或经验新增二级标题。下面是经验条目的字段示意。

```markdown
## <经验标题>

- 场景：<已验证的触发条件>
- 推荐动作：<可复用的做法>
- 来源：<验证记录、计划或代码路径>
```

在首条真实记录写入时，也可以用对应的表头建立表格。按下表中的字段顺序填写。

| 文件 | 表头字段 |
| --- | --- |
| `ROLLING_SUMMARY.md` | 时间窗口、摘要、覆盖来源、保留原因、下一次复核 |
| `EVENT_MEMORY.md` | 日期、类型、事件、结果/原因、可复用结论、来源 |
| `PENDING_ITEMS.md` | 事项、状态、Owner、来源、下一步 |
| `ACTIVE_RISKS.md` | 风险、影响、当前缓解、来源 |
| `LESSONS_LEARNED.md` | 场景、推荐动作、来源 |

## 体积控制

建议保持下面上限：

- `ROLLING_SUMMARY.md`：不超过 10 条阶段摘要
- `EVENT_MEMORY.md`：不超过 30 条重要事件
- `PROJECT_CONTEXT.md`：不超过 20 条有效要点
- `USER_PREFERENCES.md`：不超过 15 条明确偏好
- `PENDING_ITEMS.md`：不超过 20 条开放事项
- `LESSONS_LEARNED.md`：不超过 20 条稳定经验
- `ACTIVE_RISKS.md`：不超过 15 条有效风险

超过上限时，应先合并、提炼或清理，而不是继续堆叠。

## 推荐阅读顺序

复杂任务先按下面顺序建立上下文：

1. `ROLLING_SUMMARY.md`
2. `EVENT_MEMORY.md`
3. `PROJECT_CONTEXT.md`
4. `USER_PREFERENCES.md`
5. `ACTIVE_RISKS.md`
6. `PENDING_ITEMS.md`
7. 相关 `exec-plans/`、`runbooks/`、`product-specs/`、`ARCHITECTURE.md` 或规则文档

## 隐私边界

- 对只限当前会话的信息，优先留在会话中。需要在可索引文档中标记段落时，可使用 `<private>...</private>`、`<no-memory>...</no-memory>` 或 `<memory-private>...</memory-private>`，使用前核对读取工具对这些标记的支持。
- 当整份文档应排除在召回之外时，将它放在热区和 `PITFALLS.md` 之外。`memory_visibility: private` 或 `private: true` 可用于声明整文档的隐私要求，具体过滤效果取决于读取工具。
- 不要把密钥、令牌、生产地址、客户数据或运行时实例数据写入仓库。

## 与其他入口的边界

- `exec-plans/`：任务推进过程、阶段状态、验证和下一步。
- `product-specs/`：业务目标、范围、角色和验收。
- `ARCHITECTURE.md`：稳定架构、分层边界和扩展规则。
- `.ch/docs/TESTING.md`：测试规则和失败分流。
- `.ch/docs/SECURITY.md`：安全与可靠性规则。
- `.ch/docs/runbooks/`：可执行运行手册、排障记录和长期避坑动作。

热区记忆不是新的事实来源层级，而是这些事实来源的受控入口面。
