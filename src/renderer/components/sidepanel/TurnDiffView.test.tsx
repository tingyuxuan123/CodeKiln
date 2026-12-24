// @vitest-environment happy-dom
import type { CodeViewDiffItem } from '@pierre/diffs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ensureHighlighter } from '@/components/chat/codeHighlighter';
import { openSidePanelFile, type TurnDiffPanelParams } from '@/lib/sidePanelDock';
import { TurnDiffPanel } from './TurnDiffView';

vi.mock('@/lib/sidePanelDock', () => ({ openSidePanelFile: vi.fn() }));
vi.mock('@/hooks/useColorScheme', () => ({
  useCodeHighlightOptions: (options: unknown) => options,
}));
vi.mock('@/components/chat/codeHighlighter', () => ({
  CODE_THEME: {},
  ensureHighlighter: vi.fn(async () => {}),
}));
vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: (key: string, values?: { count: number }) => key.replace('{{count}}', String(values?.count)),
  }),
}));
// Exercise the real buildChangeItems and Pierre parser; only replace the virtualized DOM.
vi.mock('@pierre/diffs/react', () => ({
  CodeView: ({ items, options }: { items: CodeViewDiffItem[]; options: { diffStyle: string } }) => (
    <div data-mode={options.diffStyle}>
      {items.map(({ id, fileDiff }) => (
        <div
          key={id}
          data-diff={id}
          data-lines={
            fileDiff.hunks[0]?.hunkContent.find((x) => x.type === 'change')?.additionLineIndex
          }
        >
          {fileDiff.deletionLines.at(-1)} → {fileDiff.additionLines.at(-1)}
        </div>
      ))}
    </div>
  ),
}));

let host: HTMLElement;
let root: Root;
const readTurnDiff = vi.fn();
const refs = [{ toolCallId: 'patch', index: 1 }];
const params: TurnDiffPanelParams = {
  conversationId: 'source',
  requestId: 1,
  selectedPath: 'large.ts',
  files: [
    {
      path: 'new.ts',
      added: 1,
      removed: 0,
      snapshot: { oldText: '', newText: 'added\n' },
      firstChangedLine: 1,
    },
    { path: 'large.ts', added: 1, removed: 1, refs, firstChangedLine: 26001 },
    {
      path: 'removed.ts',
      added: 0,
      removed: 1,
      snapshot: { oldText: 'removed\n', newText: '' },
      firstChangedLine: 1,
    },
  ],
};
const render = (over: Partial<TurnDiffPanelParams> = {}) =>
  act(async () => root.render(<TurnDiffPanel params={{ ...params, ...over }} />));
const click = async (label: string) => {
  const button = [...host.querySelectorAll('button')].find(
    (x) => x.getAttribute('aria-label') === label || x.textContent === label
  );
  expect(button, label).toBeDefined();
  await act(async () => button?.click());
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', { agent: { readTurnDiff } });
  host = document.createElement('div');
  root = createRoot(host);
  const prefix = 'unchanged\n'.repeat(26_000);
  readTurnDiff.mockResolvedValue({
    ok: true,
    files: [{ oldText: `${prefix}old\n`, newText: `${prefix}new\n` }],
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('reads only referenced bytes, shows the exact late hunk, switches modes and reviews the full turn', async () => {
  await render();
  expect(readTurnDiff).toHaveBeenCalledExactlyOnceWith({ conversationId: 'source', files: [refs] });
  expect(host.querySelector('[data-mode]')?.getAttribute('data-mode')).toBe('split');
  expect(host.querySelectorAll('[data-diff]')).toHaveLength(1);
  const diff = host.querySelector('[data-diff="diff:large.ts"]');
  expect(diff?.getAttribute('data-lines')).toBe('26000');
  expect(diff?.textContent).toMatch(/old\s+→ new/);
  await click('Open in Files');
  expect(openSidePanelFile).toHaveBeenCalledWith('source', 'large.ts', 26001);
  await click('Unified diff');
  expect(host.querySelector('[data-mode]')?.getAttribute('data-mode')).toBe('unified');
  await click('All files');
  expect(host.textContent).toContain('Turn Diff · 3 files');
  expect(host.querySelectorAll('[data-diff]')).toHaveLength(3);
  expect(host.querySelector('[data-diff="diff:new.ts"]')?.textContent).toContain('added');
  expect(host.querySelector('[data-diff="diff:removed.ts"]')?.textContent).toContain('removed');
  await click('new.ts');
  expect(host.querySelectorAll('[data-diff]')).toHaveLength(1);
  expect(host.querySelector('[data-diff="diff:new.ts"]')).not.toBeNull();
  await render({ requestId: 2, selectedPath: null });
  expect(host.querySelectorAll('[data-diff]')).toHaveLength(3);
});

it('does not read large siblings for a small selection or replay old responses into a new turn', async () => {
  await render({ selectedPath: 'new.ts' });
  expect(host.querySelector('[data-diff="diff:new.ts"]')).not.toBeNull();
  expect(readTurnDiff).not.toHaveBeenCalled();
  let resolve!: (value: unknown) => void;
  readTurnDiff.mockReturnValueOnce(
    new Promise((r) => {
      resolve = r;
    })
  );
  await render({ requestId: 2 });
  expect(host.textContent).toContain('Loading...');
  await render({
    requestId: 3,
    files: [
      { path: 'large.ts', added: 0, removed: 0, snapshot: { oldText: 'same', newText: 'same' } },
    ],
  });
  await act(async () => resolve({ ok: true, files: [{ oldText: 'stale', newText: 'late' }] }));
  expect(host.textContent).toContain('No text changes to display.');
  expect(host.textContent).not.toContain('stale');
});

it('keeps available files on partial failure and stops loading on timeout', async () => {
  readTurnDiff.mockRejectedValueOnce(new Error('no IPC'));
  await render({ selectedPath: null });
  expect(host.querySelectorAll('[data-diff]')).toHaveLength(2);
  expect(host.textContent).toContain('Some file snapshots are unavailable.');
  vi.useFakeTimers();
  readTurnDiff.mockReturnValueOnce(new Promise(() => {}));
  await render({ requestId: 2 });
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(host.textContent).not.toContain('Loading...');
  expect(host.textContent).toContain('The file snapshot for this turn is unavailable.');
});

it('stops loading even if highlighter initialization never settles', async () => {
  vi.useFakeTimers();
  vi.mocked(ensureHighlighter).mockReturnValueOnce(new Promise(() => {}));
  await render({ selectedPath: 'new.ts' });
  expect(host.textContent).toContain('Loading...');
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(host.textContent).toContain('Could not load the diff viewer.');
});
