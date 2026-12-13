// @vitest-environment happy-dom
import type { UsageSummary } from '@shared/usage/types';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UsageSettings } from './UsageSettings';

const mocks = vi.hoisted(() => ({
  providers: [
    {
      id: 'anthropic-oauth',
      name: 'Claude Subscription',
      enabled: true,
      oauthAccountKey: 'anthropic',
      models: [],
    },
  ],
  summary: vi.fn(),
  oauthAccountUsage: vi.fn(),
}));

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      providers: mocks.providers,
      usageModelPricing: {},
      setUsageModelPricing: vi.fn(),
    }),
}));
vi.mock('@/stores/modelDirectory/useProviders', () => ({
  useMaterializedProviders: () => [],
}));

function makeSummary(): UsageSummary {
  return {
    days: 7,
    range: '7d',
    isHourly: false,
    generatedAtMs: Date.parse('2026-10-28T12:00:00Z'),
    rangeStart: Date.parse('2026-10-22T00:00:00Z'),
    rangeEnd: Date.parse('2026-10-29T00:00:00Z'),
    totals: {
      cost: 1.25,
      input: 1000,
      output: 500,
      cacheRead: 8500,
      cacheWrite: 0,
      tokens: 10000,
      sessions: 3,
      messages: 12,
      activeMs: 120_000,
    },
    previous: {
      cost: 1.0,
      input: 800,
      output: 400,
      cacheRead: 6800,
      cacheWrite: 0,
      tokens: 8000,
      sessions: 2,
      messages: 10,
      activeMs: 90_000,
    },
    kpis: {
      reasoning: 150,
      cacheHitRate: 89.5,
      avgTps: 110,
      avgDurationSec: 3.5,
      errorCount: 1,
      slowCount: 0,
      prevReasoning: 100,
      prevCacheHitRate: 85,
      prevAvgTps: 95,
    },
    daily: [
      {
        day: '2026-10-28',
        input: 1000,
        output: 500,
        cache: 8500,
        cost: 1.25,
        calls: 12,
        cacheHitRate: 89.5,
        avgTps: 110,
      },
    ],
    hourly: [],
    heatmap: Array.from({ length: 7 }, () => Array<number>(24).fill(0)),
    heatmapCalls: Array.from({ length: 7 }, () => Array<number>(24).fill(0)),
    calendar: {
      days: [{ date: '2026-10-28', tokens: 10000, calls: 12 }],
      activeDays: 1,
      currentStreak: 1,
    },
    filterOptions: {
      models: ['claude-opus-5'],
      projects: ['EnsoCode'],
      efforts: ['high'],
      hasSubagent: false,
    },
    distributions: {
      model: [
        {
          key: 'claude-opus-5',
          label: 'claude-opus-5',
          tokens: 10000,
          calls: 12,
          cost: 1.25,
          shareTokens: 100,
          shareCalls: 100,
        },
      ],
      project: [
        {
          key: 'EnsoCode',
          label: 'EnsoCode',
          tokens: 10000,
          calls: 12,
          cost: 1.25,
          shareTokens: 100,
          shareCalls: 100,
        },
      ],
      effort: [
        {
          key: 'high',
          label: 'high',
          tokens: 10000,
          calls: 12,
          cost: null,
          shareTokens: 100,
          shareCalls: 100,
        },
      ],
      tokenType: [
        {
          key: 'cacheRead',
          label: 'cacheRead',
          tokens: 8500,
          calls: 0,
          cost: null,
          shareTokens: 85,
          shareCalls: 0,
        },
      ],
      source: [
        {
          key: 'main',
          label: 'main',
          tokens: 10000,
          calls: 12,
          cost: 1.25,
          shareTokens: 100,
          shareCalls: 100,
        },
      ],
    },
    logs: {
      items: [
        {
          id: 'req-1',
          ts: Date.parse('2026-10-28T10:00:00Z'),
          day: '2026-10-28',
          model: 'claude-opus-5',
          provider: 'anthropic',
          project: 'EnsoCode',
          sessionId: 's1',
          sessionTitle: 'Build dashboard',
          effort: 'high',
          isSubagent: false,
          input: 1000,
          output: 500,
          reasoning: 150,
          cacheRead: 8500,
          cacheWrite: 0,
          tokens: 10000,
          cacheHitRate: 89.5,
          cost: 1.25,
          durationSec: 3.5,
          tps: 110,
        },
      ],
      totalMatched: 1,
      totalAll: 1,
      errorCount: 0,
      slowCount: 0,
      page: 1,
      pageSize: 20,
      totalPages: 1,
    },
    byModel: [
      {
        model: 'claude-opus-5',
        cost: 1.25,
        tokens: 10000,
        messages: 12,
        share: 1,
        pricing: null,
      },
    ],
    byProject: [{ project: 'EnsoCode', cost: 1.25, tokens: 10000, sessions: 3 }],
    unpricedModels: [],
    pricing: {},
  };
}

describe('UsageSettings', () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    mocks.summary.mockResolvedValue({ ok: true, summary: makeSummary() });
    mocks.oauthAccountUsage.mockResolvedValue({
      key: 'anthropic',
      windows: [{ label: '5-hour', usedPercent: 24, resetsAt: Date.now() + 3600_000 }],
    });
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        usage: { summary: mocks.summary },
        providers: { oauthAccountUsage: mocks.oauthAccountUsage },
      },
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders filter bar, 6 KPIs, quota strip, charts, 4 donuts, and request logs', async () => {
    await act(async () => {
      root.render(<UsageSettings />);
    });

    expect(mocks.summary).toHaveBeenCalledWith(expect.objectContaining({ range: '7d' }));
    expect(container.querySelector('[data-slot="usage-filterbar"]')).not.toBeNull();
    expect(container.querySelector('[data-slot="usage-kpi-row"]')).not.toBeNull();
    expect(container.querySelector('[data-slot="usage-quota-strip"]')?.textContent).toContain(
      'Claude Subscription'
    );
    expect(container.querySelector('[data-slot="usage-trend"]')).not.toBeNull();
    expect(container.querySelector('[data-slot="usage-heatmap"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-slot^="usage-donut-"]')).toHaveLength(4);
    expect(container.querySelector('[data-slot="usage-logs"]')?.textContent).toContain(
      'Build dashboard'
    );

    const todayBtn = [
      ...container.querySelectorAll<HTMLButtonElement>('[data-slot="usage-filterbar"] button'),
    ].find((b) => b.textContent === 'Today');
    expect(todayBtn).toBeDefined();
    await act(async () => {
      todayBtn?.click();
    });
    expect(mocks.summary).toHaveBeenLastCalledWith(expect.objectContaining({ range: 'today' }));
  });
});
