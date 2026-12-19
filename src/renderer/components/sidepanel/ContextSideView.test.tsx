// @vitest-environment happy-dom
import type { ContextProjectionView } from '@shared/contextMemoryIpc';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { ContextSideView } from './ContextSideView';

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

const projection: ContextProjectionView = {
  conversationId: 'c1',
  rawCount: 2,
  visibleCount: 1,
  activeBlockCount: 1,
  supersededBlockCount: 0,
  rawTokens: 2000,
  projectedTokens: 300,
  workingState: {
    revision: 2,
    goal: 'Build right pane',
    notes: 'Keep minimal',
    todos: [{ id: 't1', body: 'Open visualizer', status: 'open', before_delivery: true }],
  },
  blocks: [
    {
      id: 'b00001',
      start_ref: 'm00001',
      end_ref: 'm00001',
      topic: 'Phase 6 summary',
      summary: 'All done',
      supersedes: [],
    },
  ],
  blockStats: [],
  pieces: [],
  messages: [],
  calibration: { calibrated: true, sampleCount: 3 },
};

describe('ContextSideView', () => {
  it('displays todos, treemap ContextMapView, blocks, and opens the visualizer modal', async () => {
    h.conversations = {
      c1: {
        occupancy: {
          used: 25500,
          contextWindow: 128000,
          percent: 20,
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
        projection: vi.fn(async () => ({ ok: true as const, projection })),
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
    expect(host.textContent).toContain('b00001');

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
        projection: vi.fn(async () => ({
          ok: true as const,
          projection: {
            ...projection,
            workingState: { revision: 0, goal: '', notes: '', todos: [] },
          },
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
    const projectionFn = vi.fn();
    vi.stubGlobal('electronAPI', {
      contextEngine: { projection: projectionFn },
    });
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => {
      root.render(<ContextSideView conversationId="c-fresh" />);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(projectionFn).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Send a message to start tracking context.');
    expect(host.textContent).not.toContain('Conversation not found');
    await act(async () => {
      root.unmount();
    });
  });
});
