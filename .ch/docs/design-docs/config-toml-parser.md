# Grok、Kimi 与模型导入的 TOML 边界

`src/config/grokToml.ts` 复用已安装的 `@iarna/toml` 作为语法事实来源。Grok/Kimi 的普通配置数据入口及 Codex/Grok/Kimi 模型导入均使用它；`modelimportshared.parseToml` 不再先运行另一遍 `TOML.parse`。不保留自写词法解析、字符串/注释扫描或解析失败回退。

依赖 2.2.5 的公共 `parse` 包装器无法在构表前拦截禁止键，`[constructor]` 等路径可能访问继承属性。适配层复用该包已发布的 `lib/toml-parser` 类，在 assignment、table、array-table 的解码键回调中始终拒绝空键、`__proto__`、`prototype`、`constructor`；作为表路径的继承同名段继续拒绝，最终自有数据字段 `toString`、`hasOwnProperty`、`valueOf` 等合法旧键恢复接受。字符串值和注释中的同名文本不受影响。这里没有另写词法语法，也不修改全局原型或依赖文件；升级依赖时必须验证键回调、数组值聚合回调和无全局对象污染回归，不得直接改回无保护的公共包装器。

`parseGrokToml` 保持原 API 和 string/number/boolean/array/plain-table 表示，剥离依赖的表和数组 Symbol 标记；接受 BOM、空输入、合法旧档、引号键、嵌套表、数组表、多行字符串及句尾注释。最大数据嵌套为 64。日期/时间对象、bigint、不安全整数、非有限数等不能无损表示的值直接失败，不做字符串化或近似转换。错误只含固定文字及可用的行列，不回显配置行、键名或值。Grok/Kimi commit 失败保留上一份有效原文；Kimi 文件写入先验证，失败不覆盖旧文件。

公开入口保留旧契约的区别：Grok/Kimi 既存档案含 `[1, "two"]` 或 `[1, 2.5]` 时，`applyConfig(platform, { profileId })` 仍可应用并保留未知字段原值；源码 `saveConfig` 与模型导入仍拒绝这两类输入。`parseGrokToml` 默认采用旧配置数据策略接受混合数组，`parseGrokTomlSyntax` 默认及 `modelimportshared.parseToml` 显式采用依赖的同类型数组策略。它们使用同一 parser 类，所有元素、引号、分隔符、注释、表和多行字符串均由依赖解析；适配只在已解析值聚合到数组时按入口决定是否要求同类型，不按错误重试、不替换样例文本、不加第二解析器。serializer 允许普通值混合数组，保存门禁仍由严格语法入口执行，不以丢弃未知字段换取成功。

2026-12-06 公开入口回归纠正首轮结论：首轮“混合数组一律拒绝、Object.prototype 同名键一律拒绝”虽通过局部测试，但违背旧档案应用及自有字符串字段契约，不能作为有效兼容边界。基于 HEAD 549ed831 三模块、其它代码相同的旧新探针及公开 API 持久回归，恢复上述行为；原始证据保留在 `.tmp/combined-regression/run-20261206-01/`，新证据独立存于 `.tmp/config-toml-compatibility/run-20261206-01/`。不宣称完整 TOML 1.0 支持。

`parseGrokTomlSyntax` 用同一受保护的依赖解析器，供 Grok/Kimi 宿主源码格式检查使用。它只检查语法并原样保留文本，可接受原生日期等 TOML 值；调用可编辑普通数据 API 时仍执行上述表示限制。Codex 的一般源码格式检查及其它平台保持原有入口，只有 TOML 模型导入共享此适配层。

写回继续使用既有 `key = value`、双引号字符串、表头和空行风格；纯源码编辑及模型导入继续保留原文。修复空数组被误当数组表而丢失、数组表内子表丢失父路径、数字数组中整数样式导致混合类型的问题，保留负零。嵌套数组仍可读但明确拒绝序列化，不扁平化或丢弃；日期等外部传入的不可表示值同样拒绝写回。

生产调用计数以“依赖语法解析次数”计，不把数据规范化和序列化当作语法解析：非空 `parseGrokToml` / 导入 `parseToml` / Grok commit / Kimi commit 各一次；供应商读取、发现各一次。Grok/Kimi 导入应用三次（供应商读取、writer 读取、追加后校验），无新增模型时一次；Codex 导入应用一次。此前每次导入 `parseToml` 都叠加依赖解析和自写解析，对应 2/2/6 次语法遍历。写后校验仍用于保证追加表和旧配置没有冲突。

回归入口：`src/test/config/configService.test.ts`（公开档案读写、导入及真实隔离运行文件）、`src/test/config/grokConfigMapping.test.ts`、`kimiCodeConfig.test.ts`、`modelimport.test.ts`、`configSourceValidation.test.ts`；先执行 `npm run build`，再运行编译后的相关配置测试。测试只用合成数据和临时目录，不读取真实用户凭证。
