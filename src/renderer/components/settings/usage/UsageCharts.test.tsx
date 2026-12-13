// @vitest-environment happy-dom
import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DailyTrendChart, SERIES_SWATCH } from './DailyTrendChart';
import { DistributionDonutCard } from './DistributionDonutCard';
import { HourlyHeatmap } from './HourlyHeatmap';
import { RequestLogsTable } from './RequestLogsTable';
import { StatCard } from './StatCard';

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

describe('usage design preserves data and controls', () => {
  const mounted: Array<{ root: ReturnType<typeof createRoot>; el: HTMLElement }> = [];

  afterEach(async () => {
    for (const item of mounted.splice(0)) {
      await act(async () => item.root.unmount());
      item.el.remove();
    }
    vi.unstubAllGlobals();
  });

  function mount(node: React.ReactElement) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const el = document.createElement('div');
    document.body.append(el);
    const root = createRoot(el);
    mounted.push({ root, el });
    act(() => {
      root.render(node);
    });
    return el;
  }

  it('displays Monday first without shifting the Sunday-indexed usage data', () => {
    const heatmap = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
    heatmap[3][10] = 2_100_000;
    const { document } = parseHTML(renderToStaticMarkup(createElement(HourlyHeatmap, { heatmap })));
    const cells = [...document.querySelectorAll('[title]')];
    expect(cells).toHaveLength(168);
    expect(cells[0].getAttribute('title')).toBe('Mon 00:00 · 0');
    expect(cells[2 * 24 + 10].getAttribute('title')).toBe('Wed 10:00 · 2.1M');
    expect(cells[6 * 24].getAttribute('title')).toBe('Sun 00:00 · 0');
  });

  it('switches HourlyHeatmap between Hourly and 26-week Calendar views', () => {
    const heatmap = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
    const onSelectDay = vi.fn();
    const el = mount(
      createElement(HourlyHeatmap, {
        heatmap,
        calendar: {
          days: [{ date: '2026-10-28', tokens: 5000, calls: 3 }],
          activeDays: 1,
          currentStreak: 1,
        },
        selectedDay: '',
        onSelectDay,
      })
    );
    const calBtn = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Calendar');
    expect(calBtn).toBeDefined();
    act(() => {
      calBtn?.click();
    });
    expect(el.textContent).toContain('26w active');
    expect(el.textContent).toContain('1d');
    const dayBtn = [...el.querySelectorAll('button[title]')].find((b) =>
      b.getAttribute('title')?.includes('5K')
    ) as HTMLButtonElement | undefined;
    expect(dayBtn).toBeDefined();
    act(() => {
      dayBtn?.click();
    });
    expect(onSelectDay).toHaveBeenCalledWith('2026-10-28');
  });

  it('keeps stacked series controls enabled by default and scales text outside the SVG', () => {
    const { document } = parseHTML(
      renderToStaticMarkup(
        createElement(DailyTrendChart, {
          daily: [
            {
              day: '2026-10-28',
              input: 20,
              output: 10,
              cache: 30,
              cost: 0.1,
              calls: 2,
              cacheHitRate: 60,
              avgTps: 120,
            },
          ],
        })
      )
    );
    expect(document.querySelectorAll('button[aria-pressed="true"]')).toHaveLength(3);
    const fills = [...document.querySelectorAll('svg g rect')]
      .slice(1)
      .map((rect) => rect.getAttribute('fill'));
    expect(fills).toEqual([
      'var(--usage-bar-cache)',
      'var(--usage-bar-in)',
      'var(--usage-bar-out)',
    ]);
    const swatches = [...document.querySelectorAll('button[aria-pressed] > span')].map((s) =>
      s.getAttribute('class')
    );
    for (const cls of Object.values(SERIES_SWATCH)) {
      expect(swatches.some((s) => s?.includes(cls))).toBe(true);
    }
    expect(document.querySelector('svg[role="img"] text')).toBeNull();
    expect(document.querySelector('svg[role="img"]')?.getAttribute('preserveAspectRatio')).toBe(
      'none'
    );
  });

  it('keeps the metric and its period comparison on separate lines', () => {
    const { document } = parseHTML(
      renderToStaticMarkup(createElement(StatCard, { label: 'Sessions', value: '2', delta: 'new' }))
    );
    expect([...document.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'Sessions',
      'New this period',
    ]);
    expect(document.querySelector('[title="2"]')?.textContent).toBe('2');
  });

  it('renders DistributionDonutCard and triggers filter callback on item click', () => {
    const onToggleFilter = vi.fn();
    const el = mount(
      createElement(DistributionDonutCard, {
        groupKey: 'model',
        title: 'Models',
        items: [
          {
            key: 'claude-opus-5',
            label: 'claude-opus-5',
            tokens: 800,
            calls: 4,
            cost: 1.2,
            shareTokens: 80,
            shareCalls: 80,
          },
          {
            key: 'Other',
            label: 'Other',
            tokens: 200,
            calls: 1,
            cost: 0.2,
            shareTokens: 20,
            shareCalls: 20,
          },
        ],
        activeFilter: '',
        onToggleFilter,
      })
    );
    expect(el.querySelectorAll('svg circle').length).toBeGreaterThanOrEqual(2);
    const modelBtn = [...el.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('claude-opus-5')
    );
    expect(modelBtn).toBeDefined();
    act(() => {
      modelBtn?.click();
    });
    expect(onToggleFilter).toHaveBeenCalledWith('claude-opus-5');
  });

  it('renders RequestLogsTable rows, expands detail drawer, and toggles session filter', () => {
    const onToggleSession = vi.fn();
    const el = mount(
      createElement(RequestLogsTable, {
        logs: {
          items: [
            {
              id: 'log-1',
              ts: Date.parse('2026-10-28T10:15:00Z'),
              day: '2026-10-28',
              model: 'claude-opus-5',
              provider: 'anthropic',
              project: 'EnsoCode',
              sessionId: 'sess-1',
              sessionTitle: 'Optimize usage panel',
              effort: 'high',
              isSubagent: false,
              input: 1200,
              output: 400,
              reasoning: 150,
              cacheRead: 9000,
              cacheWrite: 100,
              tokens: 10700,
              cacheHitRate: 87.4,
              cost: 0.05,
              durationSec: 4.2,
              tps: 95.2,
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
        logFilter: 'all',
        logSearch: '',
        selectedDay: '',
        logSessionId: '',
        onLogFilterChange: vi.fn(),
        onLogSearchChange: vi.fn(),
        onClearDay: vi.fn(),
        onToggleSession,
        onPageChange: vi.fn(),
        onPageSizeChange: vi.fn(),
      })
    );
    const rowBtn = el.querySelector('button[aria-expanded="false"]') as HTMLButtonElement | null;
    expect(rowBtn).not.toBeNull();
    act(() => {
      rowBtn?.click();
    });
    expect(el.textContent).toContain('Latency & speed');
    expect(el.textContent).toContain('Think 150');
    const sessionBtn = [...el.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Only this session')
    );
    act(() => {
      sessionBtn?.click();
    });
    expect(onToggleSession).toHaveBeenCalledWith('sess-1');
  });
});
