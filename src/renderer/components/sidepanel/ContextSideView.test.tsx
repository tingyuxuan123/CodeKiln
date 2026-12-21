// @vitest-environment happy-dom
import { evaluateBudget } from '@shared/contextEngine/budgetCalibration';
import type { ContextReportResult } from '@shared/contextMemoryIpc';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { ContextSideView } from './ContextSideView';
import { contextReportView } from './contextReportView';

const h = vi.hoisted(() => ({
  conversations: {} as Record<string, unknown>,
}));

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, string | number>) =>
      params ? key.replace(/\{\{(\w+)\}\}/g, (_, token: string) => String(params[token])) : key,
  }),
}));
vi.mock('@/stores/sessions', () => ({
  useSessionsStore: (selector: (s: { conversations: Record<string, unknown> }) => unknown) =>
    selector({ conversations: h.conversations }),
}));
vi.mock('@/components/chat/ContextProjectionModal', () => ({
  ContextProjectionModal: ({
    open,
    initialBlockId,
  }: {
    open: boolean;
    initialBlockId?: string | null;
  }) => (open ? <div data-slot="mock-modal">{initialBlockId ?? 'root'}</div> : null),
}));

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const loaded: Extract<ContextReportResult, { ok: true }> = {
  ok: true,
  report: {
    conversationId: 'c1',
    rawCount: 2,
    visibleCount: 1,
    activeBlockCount: 1,
    supersededBlockCount: 0,
    rawTokens: 2000,
    projectedTokens: 300,
    items: [
      { kind: 'definition', name: 'read', count: 1, tokens: 120 },
      { kind: 'call', name: 'read', count: 2, tokens: 100 },
      { kind: 'result', name: 'read', count: 2, tokens: 200 },
    ],
    largest: [{ ref: 'm00014', tokens: 2345 }],
    warnings: [],
    intentReminders: [],
    beforeDeliveryIntents: [
      { id: 't1', body: 'Open visualizer', status: 'open', before_delivery: true },
    ],
    series: [120, 200, 340],
    seriesSource: 'recorded',
    lastRequest: { actualInput: 150, cachedRead: 60, cacheWrite: 5 },
    calibration: { calibrated: true, sampleCount: 3 },
  },
  workingState: {
    revision: 2,
    goal: 'Build right pane',
    notes: 'Keep minimal',
    todos: [{ id: 't1', body: 'Open visualizer', status: 'open', before_delivery: true }],
  },
  blocks: [
    {
      id: 'b00001',
      topic: 'Phase 6 summary',
    },
  ],
};

describe('ContextSideView', () => {
  it('uses a measured autonomous preview rather than allocating results from stale base buckets', () => {
    const preview: NonNullable<typeof loaded.report.nextPreview> = {
      revision: 'rev',
      restricted: false,
      budget: evaluateBudget(
        { modelConfigIdentity: '', samples: [] },
        { contextWindow: 8000, estimatePercent: 75 },
        1000
      ),
      partitions: [
        { name: 'tools', tokens: 100 },
        { name: 'conversation', tokens: 200 },
        { name: 'results', tokens: 500 },
        { name: 'memory', tokens: 200 },
      ],
      largest: [],
    };
    const { contextMap } = contextReportView(
      { ...loaded.report, nextPreview: preview },
      undefined,
      (key) => key
    );
    expect(contextMap.estimate).toBe(750);
    expect(contextMap.capacity).toBe(8000);
    expect(contextMap.classes.find((c) => c.key === 'results')?.tokens).toBe(375);
    expect(contextMap.classes.find((c) => c.key === 'memory')?.tokens).toBe(150);
  });
  it('keeps calls and results visible when the provider anchor leaves no room for history', () => {
    const input = {
      used: 10,
      contextWindow: 128000,
      estimated: false,
      compactedMessageCount: 0,
      compactionModelMismatch: false,
      buckets: {
        system: 4532,
        instructions: 0,
        skills: 636,
        tools: 17626,
        conversation: 0,
        compaction: 0,
        projectMemory: 0,
        reminders: 0,
      },
    };
    const { contextMap, warnings } = contextReportView(loaded.report, input, (key) => key);
    expect(contextMap.classes.find((item) => item.key === 'results')?.tokens).toBe(200);
    expect(contextMap.classes.find((item) => item.key === 'conversation')?.tokens).toBe(100);
    expect(contextMap.estimate).toBe(4532 + 636 + 17626 + 300);
    expect(warnings).toHaveLength(1);
    expect(input.used).toBe(10);
  });

  it('displays todos, treemap ContextMapView, blocks, and opens the visualizer modal', async () => {
    h.conversations = {
      c1: {
        occupancy: {
          used: 25500,
          contextWindow: 128000,
          percent: 20,
          compactionModelMismatch: true,
          buckets: {
            system: 10000,
            instructions: 2000,
            skills: 1000,
            tools: 8000,
            conversation: 4000,
            compaction: 0,
            projectMemory: 500,
            reminders: 0,
          },
        },
        messages: [],
      },
    };
    vi.stubGlobal('electronAPI', {
      contextEngine: {
        report: vi.fn(async () => loaded),
      },
    });
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => {
      root.render(<ContextSideView conversationId="c1" />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      host.querySelector('[data-slot="context-side-view"]')?.classList.contains('bg-background')
    ).toBe(true);
    expect(host.querySelector('[data-slot="context-map-treemap"]')).not.toBeNull();
    expect(host.textContent).toContain('Todos (rev 2)');
    expect(host.textContent).toContain('Open visualizer');
    expect(host.textContent).toContain('Build right pane');
    expect(host.textContent).toContain('System & policy');
    expect(host.textContent).toContain('25,500');
    expect(host.textContent).toContain('40%');
    expect(host.textContent).toContain('Last actual input 150');
    expect(host.textContent).toContain('b00001');
    expect(host.textContent).toContain('Largest items');
    expect(host.textContent).toContain('m00014');
    expect(host.textContent).toContain('2,345');
    expect(host.textContent).toContain('Current summary was produced by another model family');
    expect(host.textContent).toContain('Intent reminders');
    expect(host.textContent).toContain('Before-delivery intents');
    expect(host.querySelector('[data-slot="before-delivery-intents"]')?.textContent).toContain(
      'Open visualizer'
    );
    const details = host.querySelector('details')!;
    expect(details.querySelector('pre')).toBeNull();
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });
    const json = JSON.parse(details.querySelector('pre')!.textContent!);
    expect(json.series).toEqual([120, 200, 340]);
    expect(json.contextMap.estimate).toBe(25500);
    expect(
      json.contextMap.classes.reduce((n: number, item: { tokens: number }) => n + item.tokens, 0)
    ).toBe(25500);
    expect(json.contextMap.classes.find((c: { key: string }) => c.key === 'results').tokens).toBe(
      2667
    );
    expect(json.warnings).toHaveLength(1);
    expect(json).not.toHaveProperty('messages');

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-context-side-block="b00001"]')?.click();
    });
    expect(host.querySelector('[data-slot="mock-modal"]')?.textContent).toBe('b00001');

    await act(async () => {
      root.unmount();
    });
  });

  it('uses "No todos" instead of the colliding "None" i18n key when empty', async () => {
    h.conversations = {};
    vi.stubGlobal('electronAPI', {
      contextEngine: {
        report: vi.fn(async () => ({
          ...loaded,
          report: {
            ...loaded.report,
            conversationId: 'c2',
            beforeDeliveryIntents: [],
            lastRequest: undefined,
            calibration: { ...loaded.report.calibration, lastActual: 9876 },
          },
          workingState: { revision: 0, goal: '', notes: '', todos: [] },
        })),
      },
    });
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => {
      root.render(<ContextSideView conversationId="c2" />);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(host.textContent).toContain('No todos');
    expect(host.textContent).toContain('Tool results');
    expect(host.textContent).toContain('420');
    expect(host.textContent).not.toContain('Last actual input 9,876');
    expect(host.textContent).not.toContain('None');
    await act(async () => {
      root.unmount();
    });
  });

  it('shows a calm empty hint without firing IPC on a brand-new unstarted conversation', async () => {
    h.conversations = {
      'c-fresh': {
        started: false,
        messages: [],
      },
    };
    const report = vi.fn();
    vi.stubGlobal('electronAPI', {
      contextEngine: { report },
    });
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => {
      root.render(<ContextSideView conversationId="c-fresh" />);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(report).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Send a message to start tracking context.');
    expect(host.textContent).not.toContain('Conversation not found');
    await act(async () => {
      root.unmount();
    });
  });

  it('discards responses for the previous conversation and refreshes the current report', async () => {
    h.conversations = { c1: { started: true }, c2: { started: true } };
    const slow = Promise.withResolvers<ContextReportResult>();
    const next = {
      ...loaded,
      report: { ...loaded.report, conversationId: 'c2', largest: [{ ref: 'm00123', tokens: 45 }] },
    };
    const report = vi
      .fn()
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce(next)
      .mockResolvedValueOnce({ ...next, report: { ...next.report, largest: [] } });
    vi.stubGlobal('electronAPI', { contextEngine: { report } });
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => root.render(<ContextSideView conversationId="c1" />));
    await act(async () => root.render(<ContextSideView conversationId="c2" />));
    await act(async () => slow.resolve(loaded));
    expect(host.textContent).toContain('m00123');
    expect(host.textContent).not.toContain('m00014');
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!.click()
    );
    expect(host.textContent).not.toContain('m00123');
    expect(report).toHaveBeenLastCalledWith('c2');
    await act(async () => root.unmount());
  });
});
