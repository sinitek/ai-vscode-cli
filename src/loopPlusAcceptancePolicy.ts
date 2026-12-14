export const LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V1 = 1 as const;
export const LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V2 = 2 as const;
export const LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V3 = 3 as const;
export const LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V4 = 4 as const;
export const LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V5 = 5 as const;
export const LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V6 = 6 as const;
export const LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION = LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V6;
/** 主任务每次普通验收可提交的最大事件数。 */
export const LOOP_PLUS_ACCEPTANCE_BATCH_MAX = 4;

export type LoopPlusAcceptancePolicyVersion = 1 | 2 | 3 | 4 | 5 | 6;
export type LoopPlusAcceptancePriority = "high" | "medium" | "low";

export type LoopPlusAcceptanceCriterionDefinition = {
  id: string;
  priority: LoopPlusAcceptancePriority;
  label: string;
  guidance: string;
};

export type LoopPlusAcceptanceCriterionResult = {
  id: string;
  priority: LoopPlusAcceptancePriority;
  passed: boolean;
  detail: string;
};

const V2_BASELINE_CRITERIA: Readonly<Record<string, readonly LoopPlusAcceptanceCriterionDefinition[]>> = {
  "dispatched work": [
    { id: "explicit_requirements", priority: "high", label: "用户与项目明确要求", guidance: "覆盖所有适用于本子任务的明确用户/项目要求；不得降为建议。" },
    { id: "required_delivery", priority: "high", label: "派发交付", guidance: "本子任务目标、范围及必要产物完整，缺失即失败。" },
    { id: "core_correctness_contracts", priority: "high", label: "核心正确性与契约", guidance: "核心行为、调用方契约和边界正确；适用但缺证不得通过。" },
    { id: "security_privacy_authorization", priority: "high", label: "安全、隐私与授权", guidance: "信任边界、敏感信息、隐私、权限及用户授权正确；不得降级。" },
    { id: "data_version_integrity", priority: "high", label: "数据与版本完整性", guidance: "持久化数据、版本标记、迁移和产物保持完整一致；不适用需说明依据。" },
    { id: "necessary_performance_usability", priority: "high", label: "必要性能与可用性", guidance: "适用的性能约束、关键可用性及错误恢复满足目标；实质阻断风险失败。" },
    { id: "fifo_recovery_fallback", priority: "high", label: "FIFO、恢复与回退", guidance: "适用的队列顺序、恢复、重试及回退路径正确且可验证。" },
    { id: "required_verification", priority: "high", label: "强制验证", guidance: "明确要求且适用的验证已实际完成；未验证或无证据不得通过。" },
    { id: "optional_coverage", priority: "low", label: "额外覆盖建议", guidance: "仅记录非强制且不影响正确性的额外覆盖建议。" },
  ],
  contracts: [
    { id: "explicit_requirements", priority: "high", label: "用户与项目明确要求", guidance: "遵循适用于本子任务的接口、行为及项目约束；不得降为建议。" },
    { id: "core_correctness_contracts", priority: "high", label: "核心正确性与契约", guidance: "被影响调用方、行为、边界及兼容契约正确；核心缺陷阻断。" },
    { id: "security_privacy_authorization", priority: "high", label: "安全、隐私与授权", guidance: "安全边界、隐私、敏感数据处理、权限和授权正确。" },
    { id: "data_version_integrity", priority: "high", label: "数据与版本完整性", guidance: "持久化结构、版本语义、迁移和兼容数据正确且可恢复。" },
    { id: "necessary_performance_usability", priority: "high", label: "必要性能与可用性", guidance: "适用的关键性能、交互可用性及错误恢复满足要求；非必要微优化不属此项。" },
    { id: "fifo_recovery_fallback", priority: "high", label: "FIFO、恢复与回退", guidance: "适用的依赖顺序、FIFO、崩溃恢复和安全回退正确。" },
    { id: "optional_clarity", priority: "low", label: "非阻断清晰度建议", guidance: "只记录不影响契约正确性的说明或可读性建议。" },
  ],
  tests: [
    { id: "explicit_verification", priority: "high", label: "明确要求的验证", guidance: "所有用户/项目明确指定且适用的 build、回归、启动或真实 CLI 证据已完成；适用但未验证即失败。" },
    { id: "core_correctness_contracts", priority: "high", label: "核心正确性与契约验证", guidance: "关键成功、失败及调用方契约有实际验证；仅计划或自述不算证据。" },
    { id: "security_privacy_authorization", priority: "high", label: "安全、隐私与授权验证", guidance: "适用的信任边界、敏感信息、权限和授权路径有充分验证。" },
    { id: "data_version_integrity", priority: "high", label: "数据与版本验证", guidance: "适用的数据完整性、版本兼容、迁移与历史记录行为有验证。" },
    { id: "necessary_performance_usability", priority: "high", label: "必要性能与可用性验证", guidance: "明确或关键的性能、可用性及错误恢复要求有验证；适用但未验证即失败。" },
    { id: "fifo_recovery_fallback", priority: "high", label: "FIFO、恢复与回退验证", guidance: "适用的 FIFO、依赖顺序、重启恢复、重试和回退场景均有验证。" },
    { id: "extra_coverage", priority: "low", label: "额外测试建议", guidance: "仅建议非强制且不影响正确性的额外测试。" },
  ],
  artifacts: [
    { id: "explicit_runtime_evidence", priority: "high", label: "明确运行证据", guidance: "用户/项目明确要求或改动影响启动路径时，必须有指定宿主启动、真实 CLI 或运行证据；适用但缺证即失败。" },
    { id: "required_delivery", priority: "high", label: "必要交付产物", guidance: "要求的文件、构建产物和交付范围完整，缺失即失败。" },
    { id: "core_correctness_contracts", priority: "high", label: "核心正确性与契约", guidance: "交付内容满足核心行为、调用方契约和边界要求。" },
    { id: "security_privacy_authorization", priority: "high", label: "安全、隐私与授权", guidance: "产物不泄露敏感信息，不扩大权限或信任边界。" },
    { id: "data_version_integrity", priority: "high", label: "数据与版本完整性", guidance: "交付、持久化数据、版本标记和恢复材料一致完整。" },
    { id: "necessary_performance_usability", priority: "high", label: "必要性能与可用性", guidance: "适用的关键性能、可读性、可用性及错误恢复要求满足。" },
    { id: "fifo_recovery_fallback", priority: "high", label: "FIFO、恢复与回退", guidance: "要求的队列状态、恢复数据、重试和安全回退产物齐备。" },
    { id: "optional_packaging", priority: "low", label: "非阻断产物建议", guidance: "只记录不影响可用性或正确性的包装、命名或微优化建议。" },
  ],
  "unauthorized changes": [
    { id: "explicit_scope", priority: "high", label: "用户授权与项目范围", guidance: "不得超出用户授权或降低用户/项目明确要求。" },
    { id: "core_correctness_contracts", priority: "high", label: "核心正确性与契约", guidance: "不得以范围外改动破坏核心行为、调用方或兼容契约。" },
    { id: "security_privacy_authorization", priority: "high", label: "安全、隐私与授权", guidance: "权限、信任边界、敏感数据、隐私及授权必须正确。" },
    { id: "data_version_integrity", priority: "high", label: "数据与版本完整性", guidance: "不得破坏数据、版本标记、迁移、回滚或恢复完整性。" },
    { id: "necessary_performance_usability", priority: "high", label: "必要性能与可用性", guidance: "不得引入实质性能回归或阻断关键可用性的变更。" },
    { id: "fifo_recovery_fallback", priority: "high", label: "FIFO、恢复与回退", guidance: "必要队列顺序、依赖顺序、恢复和安全回退必须正确。" },
    { id: "required_verification", priority: "high", label: "强制验证", guidance: "所有明确要求且适用的验证均须实际完成并有证据。" },
    { id: "optional_hygiene", priority: "low", label: "范围外整理建议", guidance: "仅记录不影响安全、正确性或维护边界的非必要整理。" },
  ],
  "omissions and regressions": [
    { id: "explicit_requirements", priority: "high", label: "用户与项目明确要求", guidance: "全部适用要求均满足；明确要求永不可降为建议。" },
    { id: "core_correctness_contracts", priority: "high", label: "核心正确性与契约", guidance: "无未解决核心正确性、调用方契约或兼容性失败。" },
    { id: "security_privacy_authorization", priority: "high", label: "安全、隐私与授权", guidance: "无未解决安全、隐私、敏感信息或授权问题。" },
    { id: "data_version_integrity", priority: "high", label: "数据与版本完整性", guidance: "无未解决数据丢失、版本错配、迁移或恢复完整性问题。" },
    { id: "necessary_performance_usability", priority: "high", label: "必要性能与可用性", guidance: "无实质性能回归或阻断目标使用的可用性问题。" },
    { id: "fifo_recovery_fallback", priority: "high", label: "FIFO、恢复与回退", guidance: "无未解决 FIFO、依赖、崩溃恢复、重试或安全回退问题。" },
    { id: "required_verification", priority: "high", label: "强制验证", guidance: "明确要求且适用的验证已经实际完成；缺证或未核实不得通过。" },
    { id: "nonblocking_edges", priority: "low", label: "非阻断边界建议", guidance: "仅记录不影响正确性的非必要边界覆盖建议。" },
  ],
};

const V2_ADDITIONAL_CRITERIA: Readonly<Record<string, readonly LoopPlusAcceptanceCriterionDefinition[]>> = {
  maintainability: [
    { id: "explicit_requirements", priority: "high", label: "明确维护约束", guidance: "满足用户/项目明确的结构、边界与可维护性要求；不得降级。" },
    { id: "safe_maintenance", priority: "high", label: "可安全维护性", guidance: "严重职责边界问题或无法安全维护的问题阻断；没有此类问题需给范围证据。" },
    { id: "polish", priority: "medium", label: "命名与格式建议", guidance: "一般命名、格式与非关键可读性改进仅作建议，不阻断。" },
  ],
  performance: [
    { id: "explicit_requirements", priority: "high", label: "明确性能要求", guidance: "满足用户/项目明确的性能与资源约束；不得降级。" },
    { id: "blocking_regression", priority: "high", label: "实质性能风险", guidance: "实证阻塞、无界增长或热路径回归阻断；没有此类问题需给证据。" },
    { id: "micro_optimization", priority: "medium", label: "微优化建议", guidance: "非热点、非阻塞的微优化仅作建议，不阻断。" },
  ],
  ui_aesthetics: [
    { id: "explicit_requirements", priority: "high", label: "明确界面要求", guidance: "满足用户明确的布局、视觉及交互要求；不得以审美偏好覆盖要求。" },
    { id: "usable_interaction", priority: "high", label: "可用与可恢复交互", guidance: "适用的键盘/焦点、关键操作反馈、错误理解与恢复、目标宽度可读/可用性问题阻断。" },
    { id: "decorative_polish", priority: "low", label: "装饰润色建议", guidance: "不影响理解与操作的装饰、对齐和视觉润色仅作建议，不阻断。" },
  ],
  security: [
    { id: "explicit_requirements", priority: "high", label: "明确安全要求", guidance: "满足用户/项目明确的安全与授权要求；不得降级。" },
    { id: "security_privacy_authorization", priority: "high", label: "安全、隐私与授权边界", guidance: "真实安全、隐私、授权、信任边界或敏感数据问题阻断；按防御性审查提供证据。" },
    { id: "data_version_integrity", priority: "high", label: "数据与版本完整性", guidance: "与安全审查相关的数据处理、持久化和版本语义须完整一致。" },
    { id: "defense_in_depth", priority: "medium", label: "纵深防御建议", guidance: "仅建议不改变当前安全正确性的额外纵深防御。" },
  ],
  other: [
    { id: "explicit_requirement", priority: "high", label: "所选附加要求", guidance: "完整满足“其它”文本中的用户明确要求；永不可降为建议。" },
    { id: "nonblocking_refinement", priority: "medium", label: "非阻断改进建议", guidance: "不影响该明确要求、正确性、安全或可用性的改进仅作建议。" },
  ],
};

// Each V3 criterion has one owner across the baseline and all optional reviews.
type CriteriaTable = Readonly<Record<string, readonly LoopPlusAcceptanceCriterionDefinition[]>>;

const BASELINE_CRITERIA: CriteriaTable = {
  "dispatched work": [
    { id: "required_delivery", priority: "high", label: "需求与交付", guidance: "对照本次派发及补充要求，确认承诺的功能、文件和产物齐全。专项要求由对应细则记录。" },
  ],
  contracts: [
    { id: "core_correctness_contracts", priority: "high", label: "行为与调用契约", guidance: "核对改动后的输入、输出、错误行为及受影响调用方的兼容性。" },
    { id: "data_version_integrity", priority: "high", label: "数据与版本完整性", guidance: "涉及持久化或格式变更时，核对数据完整、旧版本读取及迁移结果。" },
  ],
  tests: [
    { id: "required_verification", priority: "high", label: "必需测试与构建", guidance: "记录明确要求或证明改动所需的测试、构建和检查的范围与实际结果。启动与真实 CLI 另归运行证据。" },
  ],
  artifacts: [
    { id: "explicit_runtime_evidence", priority: "high", label: "运行证据", guidance: "明确要求实际运行或影响启动、集成路径时，核对目标宿主、CLI 或交付产物的实际运行结果。" },
  ],
  "unauthorized changes": [
    { id: "explicit_scope", priority: "high", label: "改动范围", guidance: "核对实际差异是否限于派发范围和必要的配套修改。" },
    { id: "security_privacy_authorization", priority: "high", label: "安全、隐私与权限", guidance: "核对敏感信息处理、信任边界和权限授予是否符合授权。" },
  ],
  "omissions and regressions": [
    { id: "necessary_performance_usability", priority: "high", label: "关键使用场景回归", guidance: "检查受影响的既有场景和边界，关注实质性能退化或阻断用户完成操作的问题。" },
    { id: "fifo_recovery_fallback", priority: "high", label: "执行顺序与恢复", guidance: "涉及队列或故障恢复时核对 FIFO、依赖顺序、重试、重启和回退路径。" },
  ],
};

const ADDITIONAL_CRITERIA: CriteriaTable = {
  maintainability: [{ id: "safe_maintenance", priority: "high", label: "维护成本", guidance: "核对模块职责、依赖和重复实现带来的维护风险。" }],
  performance: [{ id: "resource_efficiency", priority: "high", label: "资源与热点分析", guidance: "按所选专项检查热点、规模增长和资源开销，给出对应分析或测量。" }],
  ui_aesthetics: [{ id: "interaction_quality", priority: "high", label: "交互体验", guidance: "按所选体验要求检查布局、文案、反馈、键盘焦点及目标宽度下的操作。" }],
  security: [{ id: "defensive_review", priority: "high", label: "专项防御性审查", guidance: "按所选安全要求深入审查受影响的输入、数据流及防护措施，只记录新增发现或引用已覆盖的证据。" }],
  other: [{ id: "custom_requirement", priority: "high", label: "自定义审查", guidance: "核对用户填写的专项内容，已由其它细则覆盖的部分直接引用其结论。" }],
};

const V4_BASELINE_CRITERIA: CriteriaTable = {
  "dispatched work": [
    { id: "required_delivery", priority: "high", label: "实现完整性", guidance: "对照本次派发及补充要求，确认承诺的功能、文件和产物齐全。" },
  ],
  tests: [
    { id: "required_verification", priority: "high", label: "测试验证", guidance: "按任务与项目要求记录必要测试、构建和检查的实际范围与结果。" },
  ],
  artifacts: [
    { id: "explicit_runtime_evidence", priority: "high", label: "产物可运行性", guidance: "明确要求实际运行或改动影响启动路径时，核对目标宿主、CLI 或产物的运行结果。" },
  ],
};

const V5_BASELINE_CRITERIA: CriteriaTable = {
  "dispatched work": V4_BASELINE_CRITERIA["dispatched work"],
  tests: V4_BASELINE_CRITERIA.tests,
};

const V6_BASELINE_CRITERIA: CriteriaTable = {
  "dispatched work": [
    { ...V5_BASELINE_CRITERIA["dispatched work"][0], guidance: "按本次派单核对功能和产物，可依据源码、差异及交付物判断。开发阶段不因未跑测试或构建判失败。明确要求本项交付的测试或验证结果仍须核对，整体回归留到收尾。" },
  ],
};

export function usesLoopPlusAcceptanceCriteria(version: unknown): version is Exclude<LoopPlusAcceptancePolicyVersion, 1> {
  return version === LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V2 || version === LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V3
    || version === LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V4 || version === LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V5
    || version === LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V6;
}

export function isLoopPlusAcceptancePolicyVersion(value: unknown): value is LoopPlusAcceptancePolicyVersion {
  return value === LOOP_PLUS_ACCEPTANCE_POLICY_VERSION_V1 || usesLoopPlusAcceptanceCriteria(value);
}

export function getLoopPlusDefaultAcceptanceCriteria(
  name: string, version: LoopPlusAcceptancePolicyVersion = LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
): readonly LoopPlusAcceptanceCriterionDefinition[] {
  const criteria = version === 6 ? V6_BASELINE_CRITERIA : version === 5 ? V5_BASELINE_CRITERIA : version === 4 ? V4_BASELINE_CRITERIA
    : version === 3 ? BASELINE_CRITERIA : V2_BASELINE_CRITERIA;
  return criteria[name] ?? [];
}

export function getLoopPlusAdditionalAcceptanceCriteria(
  key: string, version: LoopPlusAcceptancePolicyVersion = LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
): readonly LoopPlusAcceptanceCriterionDefinition[] {
  return (version >= 3 ? ADDITIONAL_CRITERIA : V2_ADDITIONAL_CRITERIA)[key] ?? [];
}

export function normalizeLoopPlusAcceptanceCriterionResults(
  value: unknown,
  definitions: readonly LoopPlusAcceptanceCriterionDefinition[],
): LoopPlusAcceptanceCriterionResult[] | null {
  if (!Array.isArray(value) || definitions.length === 0 || value.length !== definitions.length) return null;
  const seen = new Set<string>();
  const results: LoopPlusAcceptanceCriterionResult[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const raw = value[index];
    const expected = definitions[index];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const criterion = raw as Record<string, unknown>;
    const id = typeof criterion.id === "string" ? criterion.id.trim() : "";
    const detail = typeof criterion.detail === "string" ? criterion.detail.trim() : "";
    if (id !== expected.id || seen.has(id) || criterion.priority !== expected.priority
      || typeof criterion.passed !== "boolean" || !detail) return null;
    seen.add(id);
    results.push({ id, priority: expected.priority, passed: criterion.passed, detail });
  }
  return results;
}

export function deriveLoopPlusAcceptanceItemPassed(criteria: readonly LoopPlusAcceptanceCriterionResult[]): boolean {
  const blocking = criteria.filter((criterion) => criterion.priority === "high");
  return blocking.length > 0 && blocking.every((criterion) => criterion.passed);
}

export function buildLoopPlusAcceptancePriorityPromptLines(
  defaultCheckNames: readonly string[],
  additionalCheckKeys: readonly string[],
  version: LoopPlusAcceptancePolicyVersion = LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
): string[] {
  const renderCriteria = (name: string, definitions: readonly LoopPlusAcceptanceCriterionDefinition[]): string =>
    `${name}: ${definitions.map(({ id, priority, label, guidance }) => `${id} [${priority}] ${label} — ${guidance}`).join("; ")}`;
  return [
    `验收分级策略 V${version}：每个基线 checks 项和每个已选 acceptancePlanResults 项都必须提供 criteria 数组，逐项填写固定 id、priority、passed 与非空 detail；不得新增、遗漏、重复或改级。detail 必须给出实际证据；不适用需说明范围并给证据，适用但未验证必须 passed=false。`,
    ...(version >= 3 ? [
      "每条细则只在所属检查填写一次。任一细则失败即验收失败。组级结论与说明由宿主从细则汇总，同一事件的其它专项可引用已有证据。一般建议有发现时可附在说明中。",
    ] : [
      "每项 passed 只由其全部 high 条件决定。任一 high 失败必须使该检查/附加项及事件失败；medium/low 失败只作非阻断建议。",
    ]),
    `${defaultCheckNames.length} 项基线 criteria：`,
    ...defaultCheckNames.map((name) => renderCriteria(name, getLoopPlusDefaultAcceptanceCriteria(name, version))),
    ...(additionalCheckKeys.length ? [
      "所选附加审查 criteria：",
      ...additionalCheckKeys.map((key) => renderCriteria(key, getLoopPlusAdditionalAcceptanceCriteria(key, version))),
    ] : []),
    "在 reviews[i].checks 与 reviews[i].acceptancePlanResults 中原样输出以上 criteria 结构；不要只填写聚合 passed。",
  ];
}
