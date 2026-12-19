// @vitest-environment happy-dom
import type { ContextProjectionView } from '@shared/contextMemoryIpc';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContextProjectionModal } from './ContextProjectionModal';

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/components/ui/dialog', () => {
  const Wrap = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div data-slot="dialog">{children}</div> : null,
    DialogPopup: Wrap,
    DialogHeader: Wrap,
    DialogTitle: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
    DialogDescription: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
    DialogPanel: Wrap,
    DialogFooter: Wrap,
  };
});

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const sampleProjection: ContextProjectionView = {
  conversationId: 'conv-1',
  rawCount: 3,
  visibleCount: 1,
  activeBlockCount: 1,
  supersededBlockCount: 0,
  rawTokens: 5200,
  projectedTokens: 600,
  workingState: {
    revision: 3,
    goal: 'Ship dual-track visualizer',
    notes: 'Matches ruagent layout',
    todos: [
      { id: 't1', body: 'Verify SVG ribbons', status: 'open', before_delivery: true },
      { id: 't2', body: 'Add i18n strings', status: 'done', before_delivery: false },
    ],
  },
  blocks: [
    {
      id: 'b00001',
      start_ref: 'm00001',
      end_ref: 'm00002',
      topic: 'Initial discovery summary',
      summary: 'Consolidated findings from investigation.',
      supersedes: [],
    },
  ],
  blockStats: [
    {
      blockId: 'b00001',
      rawTokens: 4800,
      summaryTokens: 200,
      messageCount: 2,
      pieceIndices: [0],
      superseded: false,
    },
  ],
  pieces: [
    {
      index: 0,
      startIndex: 0,
      endIndex: 1,
      startRef: 'm00001',
      endRef: 'm00002',
      blockId: 'b00001',
      hasSummary: true,
      rawTokens: 4800,
      projectedTokens: 200,
      rawClasses: [{ key: 'conversation', bytes: 16800 }],
      projectedClasses: [{ key: 'history', bytes: 700 }],
      messageCount: 2,
    },
    {
      index: 1,
      startIndex: 2,
      endIndex: 2,
      startRef: 'm00003',
      endRef: 'm00003',
      blockId: null,
      hasSummary: false,
      rawTokens: 400,
      projectedTokens: 400,
      rawClasses: [{ key: 'conversation', bytes: 1400 }],
      projectedClasses: [{ key: 'conversation', bytes: 1400 }],
      messageCount: 1,
    },
  ],
  messages: [
    {
      ref: 'm00001',
      role: 'user',
      realUser: true,
      archived: true,
      blockId: 'b00001',
      summaryBefore: true,
      preview: 'Start investigating context engine',
      rawTokens: 2400,
      projectedTokens: 0,
    },
    {
      ref: 'm00002',
      role: 'assistant',
      realUser: false,
      archived: true,
      blockId: 'b00001',
      preview: 'Read files and summarized',
      calls: [{ callId: 'c1', name: 'read_file' }],
      rawTokens: 2400,
      projectedTokens: 0,
    },
    {
      ref: 'm00003',
      role: 'user',
      realUser: true,
      archived: false,
      preview: 'Render dual tracks now',
      fullText: 'Full prompt text for m00003',
      rawTokens: 400,
      projectedTokens: 400,
    },
  ],
  calibration: {
    calibrated: true,
    sampleCount: 5,
    lastActual: 1200,
    lastLocal: 1150,
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

describe('ContextProjectionModal', () => {
  it('renders dual-track SVG canvas, KPIs, piece toolbar, member messages, summary and working state', async () => {
    const projectionFn = vi.fn(async () => ({ ok: true as const, projection: sampleProjection }));
    vi.stubGlobal('electronAPI', {
      contextEngine: { projection: projectionFn },
    });

    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <ContextProjectionModal open={true} onOpenChange={() => {}} conversationId="conv-1" />
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(projectionFn).toHaveBeenCalledWith('conv-1');
    expect(host.querySelector('[data-slot="projection-tracks"] svg')).not.toBeNull();
    const text = host.textContent ?? '';
    expect(text).toContain('600');
    expect(text).toContain('5,200');
    expect(text).toContain('b00001');
    expect(text).toContain('Initial discovery summary');
    expect(text).toContain('Consolidated findings from investigation.');
    expect(text).toContain('m00001');
    expect(text).toContain('read_file');

    // Toggle working state strip
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-projection-working-toggle]')?.click();
    });
    expect(host.textContent).toContain('Ship dual-track visualizer');
    expect(host.textContent).toContain('Verify SVG ribbons');
    expect(host.textContent).toContain('before_delivery');

    // Switch to uncompressed piece and expand message
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-projection-piece="1"]')?.click();
    });
    expect(host.textContent).toContain('Render dual tracks now');
    const expandBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent === 'Expand'
    );
    await act(async () => {
      expandBtn?.click();
    });
    expect(host.textContent).toContain('Full prompt text for m00003');

    await act(async () => {
      root.unmount();
    });
  });

  it('shows error message when projection IPC fails', async () => {
    vi.stubGlobal('electronAPI', {
      contextEngine: {
        projection: vi.fn(async () => ({ ok: false as const, error: 'projection unavailable' })),
      },
    });
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <ContextProjectionModal open={true} onOpenChange={() => {}} conversationId="conv-err" />
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(host.textContent).toContain('projection unavailable');
    await act(async () => {
      root.unmount();
    });
  });
});
