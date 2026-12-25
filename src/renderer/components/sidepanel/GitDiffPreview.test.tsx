// @vitest-environment happy-dom
import type { CodeViewDiffItem, CodeViewReactOptions } from '@pierre/diffs/react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GitDiffPreview } from './GitDiffPreview';

vi.mock('@/hooks/useColorScheme', () => ({
  useCodeHighlightOptions: (options: unknown) => options,
}));
vi.mock('@/components/chat/codeHighlighter', () => ({
  CODE_THEME: { dark: 'github-dark', light: 'github-light' },
  ensureHighlighter: vi.fn(async () => {}),
}));
vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key,
  }),
}));

let capturedOptions: CodeViewReactOptions<undefined> | undefined;
vi.mock('@pierre/diffs/react', () => ({
  CodeView: ({
    items,
    options,
  }: {
    items: CodeViewDiffItem[];
    options?: CodeViewReactOptions<undefined>;
  }) => {
    capturedOptions = options;
    return <div data-testid="code-view" data-count={items.length} />;
  },
}));

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  capturedOptions = undefined;
  host = document.createElement('div');
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const sampleDiff = {
  ok: true as const,
  path: 'src/query.sql',
  oldText: 'SELECT a\nFROM t\n',
  newText: 'SELECT a, b\nFROM t\n',
};

it('configures a taller, always-visible horizontal scrollbar synchronized with CodeView metrics', async () => {
  await act(async () => {
    root.render(<GitDiffPreview result={sampleDiff} loading={false} />);
  });

  expect(host.querySelector('[data-testid="code-view"]')).not.toBeNull();
  const css = capturedOptions?.unsafeCSS ?? '';
  const heightMatch = css.match(/--diffs-scrollbar-gutter-override:\s*(\d+)px/);
  expect(heightMatch).not.toBeNull();

  const scrollbarHeight = Number(heightMatch?.[1]);
  expect(scrollbarHeight).toBeGreaterThanOrEqual(12);
  // Keep CodeView virtualized item height aligned with the taller horizontal scrollbar.
  expect(capturedOptions?.itemMetrics?.paddingBottom).toBe(scrollbarHeight);

  // Visible track + always-visible thumb + interactive hover/active states.
  expect(css).toContain('[data-code]::-webkit-scrollbar-track');
  expect(css).toContain('[data-code]::-webkit-scrollbar-thumb');
  expect(css).toContain('[data-diff]:hover [data-code]::-webkit-scrollbar-thumb:hover');
  expect(css).toContain('[data-diff]:hover [data-code]::-webkit-scrollbar-thumb:active');
  expect(css).not.toContain('#0000');
});

it('preserves the scrollbar configuration in unified diff mode', async () => {
  await act(async () => {
    root.render(<GitDiffPreview result={sampleDiff} loading={false} unified />);
  });

  expect(capturedOptions?.diffStyle).toBe('unified');
  expect(capturedOptions?.unsafeCSS).toContain('--diffs-scrollbar-gutter-override:');
  expect(capturedOptions?.itemMetrics?.paddingBottom).toBeGreaterThanOrEqual(12);
});
