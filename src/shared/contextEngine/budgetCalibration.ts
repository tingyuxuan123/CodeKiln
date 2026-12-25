/**
 * 本地上下文预算估算与按模型配置隔离的 usage 校准。
 *
 * 纯函数、无 Node 依赖：估算统一使用 UTF-8 JSON 字节数 / 3，真实样本按
 * `actual / local` 比例校准，最新有效样本优先于协议默认比例和纯本地估算。
 */

export const BUDGET_METHOD = 'utf8_json_bytes_div3_fixed_budget_v2';
export const WARNING_PERCENT = 80;
export const COMPRESSION_PERCENT = 90;
export const ESTIMATE_ERROR_PERCENT = 20;
export const MIN_MARGIN = 1024;
export const MAINTENANCE_RESERVE = 4000;
/**
 * 正常轮次在预算门禁中为单次输出预留的上限（与 pi-ai clampMaxTokensToContext 的
 * MIN_OUTPUT_WITH_RATIO_MARGIN 对齐）。模型目录里的 maxTokens（如 384K）表示单次
 * 输出天花板，发包时 pi-ai 会动态收缩到剩余窗口，不能全额抵扣输入容量。
 */
export const MAX_OUTPUT_RESERVE = 32_768;
/** 受限压缩轮次只需调用压缩/目录工具，使用更小的输出预留上限，避免压缩请求自己被卡死。 */
export const MAINTENANCE_OUTPUT_RESERVE = 8_192;
/** 任意模型输出预留不超过总上下文窗口的 25%，防止小窗口或倒挂配置把输入挤死。 */
export const MAX_OUTPUT_RESERVE_PERCENT = 25;
export const BUDGET_SAMPLE_LIMIT = 20;

export interface BudgetConfig {
  provider?: string;
  baseUrl?: string;
  model?: string;
  api?: string;
  contextWindow: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  /** 兼容模型目录的 maxTokens 命名，等价于 maxOutputTokens。 */
  maxTokens?: number;
  thinking?: unknown;
  /** 无有效样本时使用的协议默认比例（百分比）。 */
  estimatePercent?: number;
}

export interface BudgetSample {
  local: number;
  estimatedBeforeSend: number;
  actual: number;
}

export interface BudgetState {
  modelConfigIdentity: string;
  samples: BudgetSample[];
}

export type BudgetZone = 'normal' | 'warning' | 'high';
export type CalibrationStatus = 'calibrated' | 'fixed' | 'pending' | 'disabled';

export interface BudgetReport {
  method: string;
  localEstimate: number;
  calibrated: boolean;
  calibrationStatus: CalibrationStatus;
  calibrationNote: string;
  estimate: number;
  capacity: number;
  safetyMargin: number;
  toolReserve: number;
  occupancy: number;
  zone: BudgetZone;
  remaining: number;
  allowed: boolean;
}

type EstimateRatio =
  | { kind: 'sample'; actual: number; local: number }
  | { kind: 'protocol-default'; percent: number }
  | { kind: 'local' };

function finiteOrNull(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizeForIdentity(value: unknown): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (Array.isArray(value)) return value.map(normalizeForIdentity);
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const normalized: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const item = record[key];
      if (item !== undefined) normalized[key] = normalizeForIdentity(item);
    }
    return normalized;
  }
  return String(value);
}

/** cyrb53：无 Node 依赖的稳定同步指纹，仅作内部缓存标识。 */
function cyrb53(text: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

function effectiveMaxOutputTokens(config: BudgetConfig): number {
  return config.maxOutputTokens ?? config.maxTokens ?? 0;
}

/** provider + baseUrl + model + api + contextWindow + maxTokens + thinking 的稳定联合身份。 */
export function modelConfigIdentity(config: BudgetConfig): string {
  const payload = {
    provider: config.provider ?? '',
    baseUrl: config.baseUrl ?? '',
    model: config.model ?? '',
    api: config.api ?? '',
    contextWindow: finiteOrNull(config.contextWindow),
    maxTokens: finiteOrNull(effectiveMaxOutputTokens(config)),
    maxInputTokens: finiteOrNull(config.maxInputTokens),
    thinking: config.thinking ?? null,
  };
  const canonical = JSON.stringify(normalizeForIdentity(payload));
  // v2 counted SDK envelopes; v3 counted image base64 as text. Neither
  // denominator is comparable with the current replay/vision estimate.
  return `budget-config-v4:${cyrb53(canonical, 0)}.${cyrb53(canonical, 1)}`;
}

export function estimateLocalTokens(value: unknown): number {
  const json = JSON.stringify(value);
  const bytes = new TextEncoder().encode(json === undefined ? 'null' : json).length;
  return Math.ceil(bytes / 3);
}

/**
 * 预算门禁实际扣除的输出预留：取模型 maxOutputTokens、模式上限与窗口 25% 三者最小值。
 * 这样既保留思考与回答余量，又不会让 384K 等高输出天花板或倒挂配置把输入容量挤空。
 */
export function effectiveOutputReserve(config: BudgetConfig, recovery = false): number {
  const contextWindow = config.contextWindow;
  const maxOutputTokens = effectiveMaxOutputTokens(config);
  if (
    !Number.isSafeInteger(contextWindow) ||
    !(contextWindow > 0) ||
    !Number.isSafeInteger(maxOutputTokens) ||
    maxOutputTokens < 0
  ) {
    throw new Error(
      'InvalidArguments: expected positive contextWindow and non-negative output limit'
    );
  }
  const cap = recovery ? MAINTENANCE_OUTPUT_RESERVE : MAX_OUTPUT_RESERVE;
  const shareCap = Math.floor((contextWindow * MAX_OUTPUT_RESERVE_PERCENT) / 100);
  return Math.min(maxOutputTokens, cap, shareCap);
}

function capacityOf(config: BudgetConfig, recovery = false): number {
  const contextWindow = config.contextWindow;
  const maxInputTokens = config.maxInputTokens ?? contextWindow;
  const outputReserve = effectiveOutputReserve(config, recovery);
  if (!Number.isSafeInteger(maxInputTokens) || !(maxInputTokens > 0)) {
    throw new Error('InvalidArguments: maxInputTokens must be positive');
  }
  const available = contextWindow - outputReserve;
  if (!(available > 0)) {
    throw new Error(
      'InvalidArguments: context window must leave positive input capacity after output reservation'
    );
  }
  return Math.min(available, maxInputTokens);
}

function isValidSample(sample: BudgetSample): boolean {
  return (
    Number.isSafeInteger(sample.local) &&
    sample.local > 0 &&
    Number.isSafeInteger(sample.actual) &&
    sample.actual > 0 &&
    Number.isSafeInteger(sample.estimatedBeforeSend) &&
    sample.estimatedBeforeSend > 0
  );
}

function protocolDefaultPercent(config: BudgetConfig): number | undefined {
  const percent = config.estimatePercent;
  return typeof percent === 'number' && Number.isFinite(percent) && percent > 0
    ? percent
    : undefined;
}

function calibrationSampleFor(state: BudgetState, config: BudgetConfig): BudgetSample | undefined {
  if (state.modelConfigIdentity.length === 0) return undefined;
  if (state.modelConfigIdentity !== modelConfigIdentity(config)) return undefined;
  return state.samples.findLast(isValidSample);
}

/** 记录一个真实 usage 样本；配置身份变化时清空旧样本，仅保留最近 20 个有效样本。 */
export function recordBudgetSample(
  state: BudgetState,
  config: BudgetConfig,
  sample: BudgetSample
): BudgetState {
  const modelConfigIdentityValue = modelConfigIdentity(config);
  const samples =
    state.modelConfigIdentity === modelConfigIdentityValue
      ? state.samples.filter(isValidSample).map((sample) => ({ ...sample }))
      : [];
  if (isValidSample(sample)) {
    samples.push({
      local: sample.local,
      estimatedBeforeSend: sample.estimatedBeforeSend,
      actual: sample.actual,
    });
  }
  return {
    modelConfigIdentity: modelConfigIdentityValue,
    samples: samples.slice(-BUDGET_SAMPLE_LIMIT),
  };
}

function estimateMargin(estimate: number, measured: number): number {
  const unmeasured = Math.max(0, estimate - measured);
  return Math.max(MIN_MARGIN, Math.ceil((unmeasured * ESTIMATE_ERROR_PERCENT) / 100));
}

function largestEstimate(room: number, measured: number): number | null {
  if (!Number.isFinite(room) || room < MIN_MARGIN) return null;
  const floor = room - MIN_MARGIN;
  const proportional = Math.floor(
    (room * 100 + ESTIMATE_ERROR_PERCENT * measured) / (100 + ESTIMATE_ERROR_PERCENT)
  );
  return Math.min(floor, proportional);
}

function estimateRatioFor(
  state: BudgetState,
  config: BudgetConfig
): { ratio: EstimateRatio; calibratedEnabled: boolean } {
  const sample = calibrationSampleFor(state, config);
  if (sample) {
    return {
      ratio: { kind: 'sample', actual: sample.actual, local: sample.local },
      calibratedEnabled: true,
    };
  }
  const percent = protocolDefaultPercent(config);
  if (percent !== undefined) {
    return {
      ratio: { kind: 'protocol-default', percent },
      calibratedEnabled: state.modelConfigIdentity.length > 0,
    };
  }
  return { ratio: { kind: 'local' }, calibratedEnabled: state.modelConfigIdentity.length > 0 };
}

function measuredTokens(state: BudgetState, config: BudgetConfig): number {
  return calibrationSampleFor(state, config)?.actual ?? 0;
}

function calibrationStatusFor(ratio: EstimateRatio, configured: boolean): CalibrationStatus {
  if (ratio.kind === 'sample') return 'calibrated';
  if (ratio.kind === 'protocol-default') return 'fixed';
  return configured ? 'pending' : 'disabled';
}

function calibrationNoteFor(ratio: EstimateRatio, configured: boolean): string {
  if (ratio.kind === 'sample') return 'previous actual/local ratio';
  if (ratio.kind === 'protocol-default') {
    return configured
      ? `protocol default estimate at ${ratio.percent}% of local; no valid usage sample yet`
      : `protocol default estimate at ${ratio.percent}% of local; usage calibration disabled`;
  }
  return configured
    ? 'no valid paired usage sample; local estimate only'
    : 'usage calibration disabled; local estimate only';
}

export function evaluateBudget(
  state: BudgetState,
  config: BudgetConfig,
  localTokens: number,
  recovery = false
): BudgetReport {
  if (!Number.isSafeInteger(localTokens) || localTokens < 0) {
    throw new Error('InvalidArguments: localTokens must be a non-negative safe integer');
  }
  const capacity = capacityOf(config, recovery);
  const { ratio, calibratedEnabled } = estimateRatioFor(state, config);
  let estimate: number;
  if (ratio.kind === 'sample') {
    estimate = Math.ceil((localTokens * ratio.actual) / ratio.local);
  } else if (ratio.kind === 'protocol-default') {
    estimate = Math.ceil((localTokens * ratio.percent) / 100);
  } else {
    estimate = localTokens;
  }
  const measured = measuredTokens(state, config);
  const safetyMargin = estimateMargin(estimate, measured);
  const defaultReserve = Math.min(8192, Math.max(1024, Math.ceil((capacity * 8) / 100)));
  const toolReserve = recovery ? MAINTENANCE_RESERVE : defaultReserve;
  const upper = estimate + safetyMargin;
  const occupancy = upper / capacity;
  const remaining = capacity - estimate - safetyMargin - toolReserve;
  let zone: BudgetZone;
  if (upper * 100 < capacity * WARNING_PERCENT) zone = 'normal';
  else if (upper * 100 <= capacity * COMPRESSION_PERCENT) zone = 'warning';
  else zone = 'high';
  return {
    method: BUDGET_METHOD,
    localEstimate: localTokens,
    calibrated: ratio.kind !== 'local',
    calibrationStatus: calibrationStatusFor(ratio, calibratedEnabled),
    calibrationNote: calibrationNoteFor(ratio, calibratedEnabled),
    estimate,
    capacity,
    safetyMargin,
    toolReserve,
    occupancy,
    zone,
    remaining,
    allowed: remaining >= 0,
  };
}

/** 在保留压缩工具预留的前提下，可追加给额外结果的本地估算 token 数。 */
export function availableLocalResultTokens(
  state: BudgetState,
  config: BudgetConfig,
  baseLocalTokens: number
): number {
  if (!Number.isSafeInteger(baseLocalTokens) || baseLocalTokens < 0) {
    throw new Error('InvalidArguments: baseLocalTokens must be a non-negative safe integer');
  }
  const capacity = capacityOf(config, false);
  const tailored = largestEstimate(capacity - MAINTENANCE_RESERVE, measuredTokens(state, config));
  if (tailored === null) {
    throw new Error('BudgetExceeded: estimation margin exhausts input capacity');
  }
  const { ratio } = estimateRatioFor(state, config);
  let localUnits: number;
  let actualUnits: number;
  if (ratio.kind === 'sample') {
    localUnits = ratio.local;
    actualUnits = ratio.actual;
  } else if (ratio.kind === 'protocol-default') {
    localUnits = 100;
    actualUnits = ratio.percent;
  } else {
    localUnits = 1;
    actualUnits = 1;
  }
  const limit = Math.floor((tailored * localUnits) / actualUnits);
  if (baseLocalTokens > limit) {
    throw new Error('BudgetExceeded: known input already exceeds result capacity');
  }
  return limit - baseLocalTokens;
}

/** 同一轮并发只读工具平分剩余结果预算。 */
export function splitResultBudget(available: number, unansweredToolCalls: number): number {
  if (!Number.isFinite(available) || available <= 0) return 0;
  const count =
    Number.isFinite(unansweredToolCalls) && unansweredToolCalls > 1
      ? Math.floor(unansweredToolCalls)
      : 1;
  return Math.floor(available / Math.max(1, count));
}

const BUDGET_HIGH_SUFFIX =
  ' Occupancy is above 90%: compress settled ranges before growing the context further; if the request no longer fits, the program sends a restricted request that carries only the compression tools instead.';

function budgetWarning(upper: string, capacity: string, whole: string, fraction: string): string {
  return `Context occupancy is about ${whole}.${fraction}% (input upper bound about ${upper} / effective input capacity ${capacity} tokens; input upper bound = input prediction + estimation error). Choose complete ranges that are settled and of low marginal value to the current task, compress them, then continue the same task; do not end early or simplify the task because of the budget.`;
}

const BUDGET_PLACEHOLDER =
  budgetWarning('9'.repeat(20), '9'.repeat(20), '9'.repeat(22), '99') + BUDGET_HIGH_SUFFIX;
const BUDGET_PLACEHOLDER_BYTES = new TextEncoder().encode(BUDGET_PLACEHOLDER).length;

function nonNegativeBigInt(value: number, label: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`InvalidArguments: budget ${label} must be a non-negative safe integer`);
  }
  return BigInt(value);
}

/** 预算尾部行：占位符为固定最大形态，normal 区域不渲染。 */
export function renderBudgetLine(slot: 'placeholder' | BudgetReport): string | null {
  if (slot === 'placeholder') return BUDGET_PLACEHOLDER;
  if (slot.zone === 'normal') return null;
  if (slot.zone !== 'warning' && slot.zone !== 'high') {
    throw new Error(`InvalidArguments: unknown budget zone ${String(slot.zone)}`);
  }
  const high = slot.zone === 'high';
  const upper =
    nonNegativeBigInt(slot.estimate, 'estimate') +
    nonNegativeBigInt(slot.safetyMargin, 'safetyMargin');
  if (!Number.isSafeInteger(slot.capacity)) {
    throw new Error('InvalidArguments: budget capacity must be a safe integer');
  }
  const capacity = BigInt(Math.max(1, slot.capacity));
  const hundredths = (upper * 10000n) / capacity;
  const whole = hundredths / 100n;
  const fraction = String(hundredths % 100n).padStart(2, '0');
  const line = budgetWarning(upper.toString(), capacity.toString(), whole.toString(), fraction);
  return checkedBudgetLine(high ? line + BUDGET_HIGH_SUFFIX : line);
}

/** The second pass may use fewer bytes, never more than the projection measured. */
export function checkedBudgetLine(output: string): string {
  if (new TextEncoder().encode(output).length > BUDGET_PLACEHOLDER_BYTES) {
    throw new Error('InvalidArguments: budget report exceeds placeholder capacity');
  }
  return output;
}
