import { describe, expect, it } from 'vitest';
import {
  availableLocalResultTokens,
  type BudgetConfig,
  type BudgetReport,
  type BudgetState,
  checkedBudgetLine,
  effectiveOutputReserve,
  estimateLocalTokens,
  evaluateBudget,
  MAINTENANCE_OUTPUT_RESERVE,
  MAX_OUTPUT_RESERVE,
  modelConfigIdentity,
  recordBudgetSample,
  renderBudgetLine,
  splitResultBudget,
} from './budgetCalibration';
import { parseContextEntry } from './types';

const testConfig: BudgetConfig = {
  provider: 'openai',
  baseUrl: 'https://api.example.com/v1',
  model: 'gpt-test',
  api: 'responses',
  contextWindow: 110_000,
  maxInputTokens: 100_000,
  maxOutputTokens: 10_000,
  thinking: { mode: 'off' },
};

function stateFor(config: BudgetConfig, samples: BudgetState['samples'] = []): BudgetState {
  return { modelConfigIdentity: modelConfigIdentity(config), samples };
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

describe('modelConfigIdentity', () => {
  it.each([2, 3])('不复用旧分母（v%i 的 SDK 元数据或图片 base64）校准新预算', (version) => {
    const legacy = {
      modelConfigIdentity: modelConfigIdentity(testConfig).replace(
        /^budget-config-v\d+:/,
        `budget-config-v${version}:`
      ),
      samples: [{ local: 2_136_415, actual: 249_044, estimatedBeforeSend: 251_602 }],
    };
    expect(evaluateBudget(legacy, testConfig, 80_000)).toMatchObject({
      calibrationStatus: 'pending',
      estimate: 80_000,
    });
    const next = { local: 80_000, actual: 60_000, estimatedBeforeSend: 80_000 };
    expect(recordBudgetSample(legacy, testConfig, next).samples).toEqual([next]);
  });

  it('稳定标识完整模型配置，任一配置字段变化都会改变身份', () => {
    const base = { ...testConfig };
    const identity = modelConfigIdentity(base);
    expect(identity).toBe(modelConfigIdentity({ ...base, thinking: { mode: 'off' } }));
    expect(identity).not.toBe(modelConfigIdentity({ ...base, provider: 'anthropic' }));
    expect(identity).not.toBe(modelConfigIdentity({ ...base, baseUrl: 'https://other/v1' }));
    expect(identity).not.toBe(modelConfigIdentity({ ...base, model: 'gpt-other' }));
    expect(identity).not.toBe(modelConfigIdentity({ ...base, api: 'chat-completions' }));
    expect(identity).not.toBe(modelConfigIdentity({ ...base, contextWindow: 200_000 }));
    expect(identity).not.toBe(modelConfigIdentity({ ...base, maxOutputTokens: 20_000 }));
    expect(identity).not.toBe(modelConfigIdentity({ ...base, thinking: { mode: 'high' } }));
  });

  it('maxTokens 与 maxOutputTokens 归一为同一有效输出上限', () => {
    const a: BudgetConfig = { ...testConfig, maxOutputTokens: 4096, maxTokens: undefined };
    const b: BudgetConfig = { ...testConfig, maxOutputTokens: undefined, maxTokens: 4096 };
    expect(modelConfigIdentity(a)).toBe(modelConfigIdentity(b));
  });

  it('身份指纹不泄露带密钥的 baseUrl 明文', () => {
    const secretUrl = 'https://user:sk-secret@api.example.com/v1?api_key=sk-secret';
    const identity = modelConfigIdentity({ ...testConfig, baseUrl: secretUrl });
    expect(identity).not.toContain('sk-secret');
    expect(identity).not.toContain('user:');
    expect(identity).not.toContain('api.example.com');
    expect(identity).toBe(modelConfigIdentity({ ...testConfig, baseUrl: secretUrl }));
    expect(identity).not.toBe(
      modelConfigIdentity({ ...testConfig, baseUrl: 'https://user:sk-other@api.example.com/v1' })
    );
  });
});

describe('estimateLocalTokens', () => {
  it('按 UTF-8 JSON 字节数除以 3 向上取整', () => {
    expect(estimateLocalTokens({ a: 1 })).toBe(3);
    expect(estimateLocalTokens('你好')).toBe(3);
    expect(estimateLocalTokens({ text: '你好' })).toBe(Math.ceil(utf8Bytes('{"text":"你好"}') / 3));
  });
});

describe('recordBudgetSample', () => {
  it('纯函数追加有效样本且不修改入参', () => {
    const before = stateFor(testConfig);
    const next = recordBudgetSample(before, testConfig, {
      local: 1000,
      estimatedBeforeSend: 1200,
      actual: 900,
    });
    expect(next).not.toBe(before);
    expect(before.samples).toEqual([]);
    expect(next.modelConfigIdentity).toBe(modelConfigIdentity(testConfig));
    expect(next.samples).toEqual([{ local: 1000, estimatedBeforeSend: 1200, actual: 900 }]);
  });

  it('保留最近 20 个有效样本并逐出最旧样本', () => {
    let state = stateFor(testConfig);
    for (let i = 1; i <= 25; i += 1) {
      state = recordBudgetSample(state, testConfig, {
        local: 1000 + i,
        estimatedBeforeSend: 1000 + i,
        actual: i,
      });
    }
    expect(state.samples).toHaveLength(20);
    expect(state.samples[0]?.actual).toBe(6);
    expect(state.samples[19]?.actual).toBe(25);
  });

  it('只接受三个值均为正安全整数的样本', () => {
    const base = stateFor(testConfig, [{ local: 100, estimatedBeforeSend: 100, actual: 100 }]);
    for (const sample of [
      { local: 0, estimatedBeforeSend: 0, actual: 100 },
      { local: 100, estimatedBeforeSend: 100, actual: 0 },
      { local: 100, estimatedBeforeSend: 0, actual: 100 },
      { local: -1, estimatedBeforeSend: 100, actual: 100 },
      { local: 100, estimatedBeforeSend: 100, actual: Number.NaN },
      { local: 100, estimatedBeforeSend: Number.POSITIVE_INFINITY, actual: 100 },
      { local: 1.5, estimatedBeforeSend: 100, actual: 100 },
      { local: 100, estimatedBeforeSend: 0.5, actual: 100 },
      { local: 100, estimatedBeforeSend: 100, actual: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      const next = recordBudgetSample(base, testConfig, sample);
      expect(next.samples).toHaveLength(1);
      expect(next.samples[0]).toEqual({ local: 100, estimatedBeforeSend: 100, actual: 100 });
    }
  });

  it('写入时过滤历史坏样本，结果可通过 types.ts 持久化恢复', () => {
    const polluted: BudgetState = {
      modelConfigIdentity: modelConfigIdentity(testConfig),
      samples: [
        { local: 100, estimatedBeforeSend: 100, actual: 100 },
        { local: 100, estimatedBeforeSend: 0, actual: 100 },
        { local: 0, estimatedBeforeSend: 10, actual: 10 },
        { local: 10, estimatedBeforeSend: 10, actual: 10.5 },
        { local: 200, estimatedBeforeSend: 200, actual: 150 },
      ],
    };
    const next = recordBudgetSample(polluted, testConfig, {
      local: 300,
      estimatedBeforeSend: 300,
      actual: 250,
    });
    expect(next.samples).toEqual([
      { local: 100, estimatedBeforeSend: 100, actual: 100 },
      { local: 200, estimatedBeforeSend: 200, actual: 150 },
      { local: 300, estimatedBeforeSend: 300, actual: 250 },
    ]);
    expect(parseContextEntry('enso.budget-calibration', { version: 1, ...next })).toEqual({
      type: 'enso.budget-calibration',
      data: { version: 1, ...next },
    });

    const invalidWrite = recordBudgetSample(polluted, testConfig, {
      local: 1,
      estimatedBeforeSend: 0,
      actual: 1,
    });
    expect(invalidWrite.samples).toEqual([
      { local: 100, estimatedBeforeSend: 100, actual: 100 },
      { local: 200, estimatedBeforeSend: 200, actual: 150 },
    ]);
  });

  it('模型配置身份变化时清空旧样本，即使本次样本无效也不复用旧身份', () => {
    const state = stateFor(testConfig, [{ local: 100, estimatedBeforeSend: 100, actual: 50 }]);
    const other: BudgetConfig = { ...testConfig, model: 'gpt-other' };
    const reset = recordBudgetSample(state, other, {
      local: 100,
      estimatedBeforeSend: 100,
      actual: 80,
    });
    expect(reset.modelConfigIdentity).toBe(modelConfigIdentity(other));
    expect(reset.samples).toEqual([{ local: 100, estimatedBeforeSend: 100, actual: 80 }]);

    const invalidReset = recordBudgetSample(state, other, {
      local: 0,
      estimatedBeforeSend: 0,
      actual: 0,
    });
    expect(invalidReset.modelConfigIdentity).toBe(modelConfigIdentity(other));
    expect(invalidReset.samples).toEqual([]);
  });
});

describe('evaluateBudget', () => {
  it('输出预留封顶且受窗口比例限制，不把高 maxTokens 天花板全额抵扣输入容量', () => {
    const narrow = evaluateBudget(stateFor(testConfig), testConfig, 10, false);
    expect(narrow.capacity).toBe(100_000);

    // 高 maxTokens（如 DeepSeek 384K / 512K 窗口）正常轮封顶 32K，压缩恢复轮封顶 8K
    const deepseek512k: BudgetConfig = {
      ...testConfig,
      contextWindow: 512_000,
      maxInputTokens: undefined,
      maxOutputTokens: undefined,
      maxTokens: 384_000,
    };
    expect(effectiveOutputReserve(deepseek512k, false)).toBe(MAX_OUTPUT_RESERVE);
    expect(effectiveOutputReserve(deepseek512k, true)).toBe(MAINTENANCE_OUTPUT_RESERVE);
    expect(evaluateBudget(stateFor(deepseek512k), deepseek512k, 10, false).capacity).toBe(
      512_000 - MAX_OUTPUT_RESERVE
    );
    expect(evaluateBudget(stateFor(deepseek512k), deepseek512k, 10, true).capacity).toBe(
      512_000 - MAINTENANCE_OUTPUT_RESERVE
    );

    // maxInputTokens 仍作为硬上限生效
    const wideConfig: BudgetConfig = {
      ...testConfig,
      contextWindow: 262_144,
      maxInputTokens: 200_000,
      maxOutputTokens: 128_000,
    };
    expect(evaluateBudget(stateFor(wideConfig), wideConfig, 10, false).capacity).toBe(200_000);

    // 倒挂配置（maxTokens >= contextWindow）按窗口 25% 封顶输出预留，不抛错打死会话
    const inverted: BudgetConfig = {
      ...testConfig,
      contextWindow: 128_000,
      maxInputTokens: undefined,
      maxOutputTokens: undefined,
      maxTokens: 384_000,
    };
    expect(effectiveOutputReserve(inverted, false)).toBe(32_000);
    expect(evaluateBudget(stateFor(inverted), inverted, 10, false).capacity).toBe(96_000);
    expect(evaluateBudget(stateFor(inverted), inverted, 10, true).capacity).toBe(
      128_000 - MAINTENANCE_OUTPUT_RESERVE
    );
  });

  it('非法配置（非正窗口、负输出上限或非正输入上限）显式抛错', () => {
    for (const invalid of [
      { ...testConfig, contextWindow: 0 },
      { ...testConfig, contextWindow: -100 },
      { ...testConfig, maxOutputTokens: -1 },
      { ...testConfig, maxInputTokens: 0 },
    ]) {
      expect(() => evaluateBudget(stateFor(invalid), invalid, 10, false)).toThrow();
    }
  });

  it('最新有效样本比例优先于协议默认比例，且不封顶大于 1 的比例', () => {
    const withDefault: BudgetConfig = { ...testConfig, estimatePercent: 35 };
    const state = recordBudgetSample(stateFor(withDefault), withDefault, {
      local: 100_000,
      estimatedBeforeSend: 35_000,
      actual: 50_000,
    });
    const report = evaluateBudget(state, withDefault, 80_000, false);
    // ceil(80000 * 50000 / 100000) = 40000，而非协议默认 28000。
    expect(report.estimate).toBe(40_000);
    expect(report.calibrated).toBe(true);
    expect(report.calibrationStatus).toBe('calibrated');
    expect(report.calibrationNote).toContain('actual/local');

    const aboveOne = recordBudgetSample(stateFor(withDefault), withDefault, {
      local: 1_000,
      estimatedBeforeSend: 1_000,
      actual: 2_000,
    });
    const ratioReport = evaluateBudget(aboveOne, withDefault, 500, false);
    expect(ratioReport.estimate).toBe(1_000);
  });

  it('尾部的 0 值坏样本不遮蔽之前的有效样本，且最新有效样本生效', () => {
    const config: BudgetConfig = { ...testConfig, estimatePercent: 35 };
    let state = stateFor(config);
    state = recordBudgetSample(state, config, {
      local: 100_000,
      estimatedBeforeSend: 35_000,
      actual: 50_000,
    });
    state = recordBudgetSample(state, config, {
      local: 100_000,
      estimatedBeforeSend: 35_000,
      actual: 80_000,
    });
    expect(evaluateBudget(state, config, 80_000, false).estimate).toBe(64_000);

    const polluted: BudgetState = {
      ...state,
      samples: [...state.samples, { local: 0, estimatedBeforeSend: 0, actual: 0 }],
    };
    const report = evaluateBudget(polluted, config, 80_000, false);
    expect(report.estimate).toBe(64_000);
    expect(report.calibrationStatus).toBe('calibrated');

    const badEstimatedTail: BudgetState = {
      ...state,
      samples: [...state.samples, { local: 100_000, estimatedBeforeSend: 0, actual: 20_000 }],
    };
    expect(evaluateBudget(badEstimatedTail, config, 80_000, false).estimate).toBe(64_000);
  });

  it('无有效样本时依次回退协议默认比例和纯本地估算，并区分状态', () => {
    const withDefault: BudgetConfig = { ...testConfig, estimatePercent: 35 };
    const fixed = evaluateBudget(stateFor(withDefault), withDefault, 80_000, false);
    expect(fixed.estimate).toBe(28_000);
    expect(fixed.calibrationStatus).toBe('fixed');
    expect(fixed.calibrationNote).toContain('no valid usage sample');

    const disabledDefault = evaluateBudget(
      { modelConfigIdentity: '', samples: [] },
      withDefault,
      80_000,
      false
    );
    expect(disabledDefault.estimate).toBe(28_000);
    expect(disabledDefault.calibrationStatus).toBe('fixed');
    expect(disabledDefault.calibrationNote).toContain('usage calibration disabled');

    const disabledLocal = evaluateBudget(
      { modelConfigIdentity: '', samples: [] },
      testConfig,
      80_000,
      false
    );
    expect(disabledLocal.estimate).toBe(80_000);
    expect(disabledLocal.calibrated).toBe(false);
    expect(disabledLocal.calibrationStatus).toBe('disabled');

    const pending = evaluateBudget(stateFor(testConfig), testConfig, 80_000, false);
    expect(pending.estimate).toBe(80_000);
    expect(pending.calibrated).toBe(false);
    expect(pending.calibrationStatus).toBe('pending');
  });

  it('配置身份不匹配或身份为空时忽略已存样本', () => {
    const state = stateFor(testConfig, [{ local: 100, estimatedBeforeSend: 100, actual: 200 }]);
    const other: BudgetConfig = { ...testConfig, model: 'other' };
    const mismatch = evaluateBudget(state, other, 1000, false);
    expect(mismatch.estimate).toBe(1000);
    expect(mismatch.calibrated).toBe(false);

    const disabled = evaluateBudget({ ...state, modelConfigIdentity: '' }, testConfig, 1000, false);
    expect(disabled.estimate).toBe(1000);
    expect(disabled.calibrationStatus).toBe('disabled');
  });

  it('计算 20% 误差余量（下限 1024）和工具预留', () => {
    const config: BudgetConfig = { ...testConfig, estimatePercent: undefined };
    const state = recordBudgetSample(stateFor(config), config, {
      local: 50_000,
      estimatedBeforeSend: 50_000,
      actual: 60_000,
    });
    const report = evaluateBudget(state, config, 75_000, false);
    // ceil(75000 * 60000 / 50000) = 90000，measured 60000，余量 ceil(30000 * 0.2) = 6000。
    expect(report.estimate).toBe(90_000);
    expect(report.safetyMargin).toBe(6_000);
    expect(report.toolReserve).toBe(8_000);
    expect(report.zone).toBe('high');
    expect(report.remaining).toBe(100_000 - 90_000 - 6_000 - 8_000);
    expect(report.allowed).toBe(false);
    expect(report.occupancy).toBeCloseTo(96_000 / 100_000, 12);

    const smallCapacity: BudgetConfig = {
      ...testConfig,
      contextWindow: 6_000,
      maxOutputTokens: 1_000,
      maxInputTokens: 100_000,
    };
    const small = evaluateBudget(stateFor(smallCapacity), smallCapacity, 100, false);
    expect(small.capacity).toBe(5_000);
    expect(small.toolReserve).toBe(1_024);
  });

  it('工具预留默认按容量 8% 夹在 1024 与 8192 之间，recovery 固定 4000', () => {
    const huge: BudgetConfig = {
      ...testConfig,
      contextWindow: 210_000,
      maxOutputTokens: 10_000,
      maxInputTokens: 200_000,
    };
    const normal = evaluateBudget(stateFor(huge), huge, 1000, false);
    expect(normal.capacity).toBe(200_000);
    expect(normal.toolReserve).toBe(8_192);
    const recovery = evaluateBudget(stateFor(huge), huge, 1000, true);
    expect(recovery.toolReserve).toBe(4_000);
    const smallRecovery = evaluateBudget(stateFor(testConfig), testConfig, 1000, true);
    expect(smallRecovery.toolReserve).toBe(4_000);
  });

  it('80% 与 90% 分区边界精确且 remaining 按工具预留计算', () => {
    const config: BudgetConfig = { ...testConfig, estimatePercent: undefined };
    const state = stateFor(config, [
      { local: 100_000, estimatedBeforeSend: 100_000, actual: 100_000 },
    ]);
    const at = (local: number) => evaluateBudget(state, config, local, false);
    // 比例为 1，余量下限 1024；capacity 100000。
    expect(at(78_975).zone).toBe('normal'); // upper = 79999
    expect(at(78_976).zone).toBe('warning'); // upper = 80000 (80%)
    expect(at(88_976).zone).toBe('warning'); // upper = 90000 (90%)
    expect(at(88_977).zone).toBe('high'); // upper = 90001 (>90%)
    expect(at(78_976).remaining).toBe(100_000 - 78_976 - 1_024 - 8_000);
    expect(at(78_976).allowed).toBe(true);
    expect(at(99_000).allowed).toBe(false);
  });

  it('样本校准决定的估算占用可以改变分区与发送门禁', () => {
    const config: BudgetConfig = {
      ...testConfig,
      estimatePercent: 35,
    };
    const state = recordBudgetSample(stateFor(config), config, {
      local: 50_000,
      estimatedBeforeSend: 17_500,
      actual: 60_000,
    });
    const report = evaluateBudget(state, config, 75_000, false);
    expect(report.estimate).toBe(90_000);
    expect(report.zone).toBe('high');
    expect(report.allowed).toBe(false);

    const defaultOnly = evaluateBudget(stateFor(config), config, 75_000, false);
    expect(defaultOnly.estimate).toBe(26_250);
    expect(defaultOnly.zone).toBe('normal');
    expect(defaultOnly.allowed).toBe(true);
  });
});

describe('availableLocalResultTokens', () => {
  it('拒绝负输出预留、非整数容量与不安全的本地用量', () => {
    const minimal = { contextWindow: 32000 };
    const state = stateFor(minimal);
    expect(evaluateBudget(state, minimal, 0)).toMatchObject({ capacity: 32000, estimate: 0 });
    expect(estimateLocalTokens(undefined)).toBe(2);
    for (const config of [
      { ...minimal, maxOutputTokens: -1 },
      { contextWindow: 1.5 },
      { ...minimal, maxInputTokens: Infinity },
      { ...minimal, maxOutputTokens: NaN },
    ]) {
      expect(() => evaluateBudget(state, config, 0)).toThrow();
    }
    for (const amount of [NaN, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => evaluateBudget(state, minimal, amount)).toThrow();
      expect(() => availableLocalResultTokens(state, minimal, amount)).toThrow();
    }
    const report = evaluateBudget(state, minimal, 31000);
    expect(() => renderBudgetLine({ ...report, capacity: Infinity })).toThrow();
    expect(() =>
      renderBudgetLine({ ...report, zone: 'invalid' as BudgetReport['zone'] })
    ).toThrow();
  });

  it('思考配置递归规范化，不受键顺序或无值字段影响', () => {
    const thinking = [{ depth: 2, enabled: false, skip: undefined }, Infinity, 1n];
    expect(modelConfigIdentity({ ...testConfig, thinking })).toBe(
      modelConfigIdentity({ ...testConfig, thinking: [{ enabled: false, depth: 2 }, Infinity, 1n] })
    );
  });
  const config: BudgetConfig = { ...testConfig, estimatePercent: undefined };

  it('按样本比例反推可追加本地预算并贴合边界', () => {
    const state = stateFor(config, [
      { local: 80_000, estimatedBeforeSend: 80_000, actual: 80_000 },
    ]);
    const fits = availableLocalResultTokens(state, config, 0);
    expect(fits).toBe(93_333);
    const fitReport = evaluateBudget(state, config, fits, false);
    expect(fitReport.estimate + fitReport.safetyMargin).toBeLessThanOrEqual(96_000);
    const overflowReport = evaluateBudget(state, config, fits + 1, false);
    expect(overflowReport.estimate + overflowReport.safetyMargin).toBeGreaterThan(96_000);
    expect(availableLocalResultTokens(state, config, 1_000)).toBe(92_333);
  });

  it('协议默认比例和纯本地回退都保留压缩工具预留', () => {
    const withDefault: BudgetConfig = { ...config, estimatePercent: 50 };
    const defaultState = stateFor(withDefault);
    expect(availableLocalResultTokens(defaultState, withDefault, 0)).toBe(160_000);
    const rawState = stateFor(config);
    expect(availableLocalResultTokens(rawState, config, 0)).toBe(80_000);
  });

  it('基础本地输入超过上限或容量不足时抛错', () => {
    const state = stateFor(config);
    expect(() => availableLocalResultTokens(state, config, 80_001)).toThrow();
    const tooSmall: BudgetConfig = {
      ...config,
      contextWindow: 5_000,
      maxOutputTokens: 1_000,
      maxInputTokens: 4_000,
    };
    expect(() => availableLocalResultTokens(stateFor(tooSmall), tooSmall, 0)).toThrow();
  });
});

describe('splitResultBudget', () => {
  it('并发只读工具平分剩余预算，向下取整且不为负', () => {
    expect(splitResultBudget(1000, 3)).toBe(333);
    expect(splitResultBudget(5, 2)).toBe(2);
    expect(splitResultBudget(1000, 1)).toBe(1000);
    expect(splitResultBudget(1000, 0)).toBe(1000);
    expect(splitResultBudget(1000, -1)).toBe(1000);
    expect(splitResultBudget(0, 3)).toBe(0);
    expect(splitResultBudget(-50, 2)).toBe(0);
  });
});

describe('renderBudgetLine', () => {
  it('占位符是最大形态，normal 不渲染，warning/high 不超占位符字节数', () => {
    const placeholder = renderBudgetLine('placeholder');
    expect(typeof placeholder).toBe('string');
    if (placeholder === null) throw new Error('placeholder must render');
    expect(utf8Bytes(placeholder)).toBeGreaterThan(0);
    expect(checkedBudgetLine(placeholder)).toBe(placeholder);
    expect(() => checkedBudgetLine('中'.repeat(placeholder.length))).toThrow();

    const config: BudgetConfig = { ...testConfig, estimatePercent: undefined };
    const normalReport = evaluateBudget(stateFor(config), config, 10_000, false);
    expect(normalReport.zone).toBe('normal');
    expect(renderBudgetLine(normalReport)).toBeNull();

    const warningReport = evaluateBudget(
      stateFor(config, [{ local: 100_000, estimatedBeforeSend: 100_000, actual: 100_000 }]),
      config,
      78_976,
      false
    );
    const highReport = evaluateBudget(
      stateFor(config, [{ local: 100_000, estimatedBeforeSend: 100_000, actual: 100_000 }]),
      config,
      88_977,
      false
    );
    const warningLine = renderBudgetLine(warningReport);
    const highLine = renderBudgetLine(highReport);
    expect(warningLine).toContain('Context occupancy is about');
    expect(warningLine).toContain('80.00%');
    expect(highLine).toContain('above 90%');
    expect(utf8Bytes(warningLine ?? '')).toBeLessThanOrEqual(utf8Bytes(placeholder));
    expect(utf8Bytes(highLine ?? '')).toBeLessThanOrEqual(utf8Bytes(placeholder));
  });

  it('极端数值的真实报告行也不超过占位符字节数', () => {
    const placeholder = renderBudgetLine('placeholder');
    if (placeholder === null) throw new Error('placeholder must render');
    const base: BudgetReport = {
      method: 'utf8_json_bytes_div3_fixed_budget_v2',
      localEstimate: 1,
      calibrated: false,
      calibrationStatus: 'pending',
      calibrationNote: '',
      estimate: 1,
      capacity: 100,
      safetyMargin: 1,
      toolReserve: 1,
      occupancy: 0,
      zone: 'warning',
      remaining: 0,
      allowed: true,
    };
    const max = Number.MAX_SAFE_INTEGER;
    for (const report of [
      { ...base, zone: 'warning' as const },
      { ...base, zone: 'high' as const, estimate: max, safetyMargin: max, capacity: 1 },
      { ...base, zone: 'high' as const, estimate: max, safetyMargin: max, capacity: max },
      { ...base, zone: 'warning' as const, estimate: max, safetyMargin: 1024, capacity: max },
    ]) {
      const line = renderBudgetLine(report);
      expect(line).not.toBeNull();
      if (line === null) continue;
      expect(utf8Bytes(line)).toBeLessThanOrEqual(utf8Bytes(placeholder));
      expect(line.endsWith('compression tools instead.')).toBe(report.zone === 'high');
    }
  });

  it('拒绝超过占位符容量的异常超大值', () => {
    const base: BudgetReport = {
      method: 'utf8_json_bytes_div3_fixed_budget_v2',
      localEstimate: 1,
      calibrated: false,
      calibrationStatus: 'pending',
      calibrationNote: '',
      estimate: 1,
      capacity: 100,
      safetyMargin: 1,
      toolReserve: 1,
      occupancy: 0,
      zone: 'warning',
      remaining: 0,
      allowed: true,
    };
    for (const report of [
      { ...base, zone: 'warning' as const, estimate: Number.MAX_VALUE },
      { ...base, zone: 'high' as const, estimate: 1e30, safetyMargin: 1e30, capacity: 1 },
      { ...base, zone: 'warning' as const, estimate: 1e22, capacity: 1 },
    ]) {
      expect(() => renderBudgetLine(report)).toThrow();
    }
  });
});
