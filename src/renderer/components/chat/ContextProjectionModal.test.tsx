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
  rawCount: 4,
  visibleCount: 2,
  activeBlockCount: 1,
  supersededBlockCount: 1,
  workingState: {
    revision: 3,
    goal: 'Ship Phase 6 UI',
    notes: 'Keep theme tokens only',
    todos: [
      { id: 't1', body: 'Write modal tests', status: 'open', before_delivery: true },
      { id: 't2', body: 'Add i18n strings', status: 'done', before_delivery: false },
    ],
  },
  blocks: [
    {
      id: 'b00001',
      start_ref: 'm00001',
      end_ref: 'm00002',
      topic: 'Initial discovery',
      summary: 'Old summary details',
      supersedes: [],
    },
    {
      id: 'b00002',
      start_ref: 'm00001',
      end_ref: 'm00002',
      topic: 'Refined discovery',
      summary: 'Consolidated summary details',
      supersedes: ['b00001'],
    },
  ],
  messages: [
    {
      ref: 'm00001',
      role: 'user',
      realUser: true,
      archived: true,
      blockId: 'b00002',
      preview: 'Start investigating context engine',
    },
    {
      ref: 'm00003',
      role: 'assistant',
      realUser: false,
      archived: false,
      preview: 'Ready to render modal',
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
  it('renders working state, calibration, active/superseded blocks, and raw messages', async () => {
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
    const text = host.textContent ?? '';
    expect(text).toContain('Ship Phase 6 UI');
    expect(text).toContain('Keep theme tokens only');
    expect(text).toContain('Write modal tests');
    expect(text).toContain('before_delivery');
    expect(text).toContain('Calibrated');
    expect(text).toContain('1200');
    expect(text).toContain('1150');

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-projection-tab="blocks"]')?.click();
    });
    const blocksText = host.textContent ?? '';
    expect(blocksText).toContain('b00001');
    expect(blocksText).toContain('b00002');
    expect(blocksText).toContain('Superseded');
    expect(blocksText).toContain('Active');

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-projection-tab="messages"]')?.click();
    });
    const messagesText = host.textContent ?? '';
    expect(messagesText).toContain('m00001');
    expect(messagesText).toContain('Archived');
    expect(messagesText).toContain('Visible');
    expect(messagesText).toContain('Start investigating context engine');
    expect(messagesText).toContain('Ready to render modal');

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
