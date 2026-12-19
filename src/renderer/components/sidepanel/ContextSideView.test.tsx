// @vitest-environment happy-dom
import type { ContextProjectionView } from '@shared/contextMemoryIpc';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { ContextSideView } from './ContextSideView';

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/sessions', () => ({
  useSessionsStore: (selector: (s: { conversations: Record<string, unknown> }) => unknown) =>
    selector({ conversations: {} }),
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
  it('displays todos, context composition, blocks, and opens the visualizer modal', async () => {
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

    expect(host.textContent).toContain('Open visualizer');
    expect(host.textContent).toContain('Build right pane');
    expect(host.textContent).toContain('300');
    expect(host.textContent).toContain('2,000');
    expect(host.textContent).toContain('b00001');

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-context-side-block="b00001"]')?.click();
    });
    expect(host.querySelector('[data-slot="mock-modal"]')?.textContent).toBe('b00001');

    await act(async () => {
      root.unmount();
    });
  });
});
