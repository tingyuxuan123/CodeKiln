// @vitest-environment happy-dom
import { useWorkerPool } from '@pierre/diffs/react';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { CodeEditorContent } from '../settings/CodeEditorContent';
import { CodeBlock } from './CodeBlock';
import { EditDiff } from './EditDiff';
import { ReadFileView } from './ReadFileView';

const pool = vi.hoisted(() => ({
  isWorkingPool: () => true,
  primeFileHighlightCache: vi.fn(async () => {}),
  getFileResultCache: () => undefined,
}));
const jobs = vi.hoisted(() => [] as { finish: (result: unknown) => void }[]);
vi.mock('./snippet.worker?worker', () => ({
  default: class {
    onmessage?: (e: unknown) => void;
    postMessage({ id }: { id: number }) {
      jobs.push({ finish: (result) => this.onmessage?.({ data: { id, result } }) });
    }
  },
}));
vi.mock('./inlineDiff.worker?worker', () => ({
  default: class {
    onmessage?: (e: unknown) => void;
    postMessage({ id }: { id: number }) {
      jobs.push({ finish: (result) => this.onmessage?.({ data: { id, result } }) });
    }
  },
}));
vi.mock('@/hooks/useColorScheme', () => ({ useCodeHighlightOptions: () => ({}) }));
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('./CopyButton', () => ({ CopyButton: () => <button type="button">copy</button> }));
vi.mock('./codeHighlighter', () => ({ CODE_THEME: {}, ensureHighlighter: async () => {} }));
vi.mock('./DiffWorkerPool', () => ({
  DiffWorkerPool: ({ children }: { children: ReactNode }) => <section>{children}</section>,
}));
vi.mock('@pierre/diffs/react', () => ({
  FileDiff: ({ fileDiff }: { fileDiff: { cacheKey: string } }) => <div>{fileDiff.cacheKey}</div>,
  File: ({
    file,
    disableWorkerPool,
    editorOptions,
  }: {
    file: { contents: string };
    disableWorkerPool?: boolean;
    editorOptions?: { onChange: (file: { contents: string }) => void };
  }) => (
    <button
      type="button"
      disabled={disableWorkerPool}
      onClick={() => editorOptions?.onChange({ contents: '输入' })}
    >
      {file.contents}
    </button>
  ),
  EditProvider: ({ children }: { children: ReactNode }) => children,
  Virtualizer: ({ children }: { children: ReactNode }) => children,
  useWorkerPool: vi.fn(() => undefined),
}));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
const host = document.createElement('div');
let root = createRoot(host);
afterEach(async () => {
  await act(async () => root.unmount());
  root = createRoot(host);
  vi.useRealTimers();
  jobs.length = 0;
});
it('keeps large read and editable files on the pool and forwards edits', async () => {
  const value = 'const x = 1;\n'.repeat(1200);
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      <>
        <ReadFileView path="x.ts" contents={value} />
        <CodeEditorContent
          fileName="x.ts"
          epoch={1}
          className=""
          loading={null}
          value={value}
          onChange={onChange}
        />
      </>
    )
  );
  expect(host.querySelectorAll('button:not([disabled])')).toHaveLength(2);
  expect(host.querySelector('section button')?.textContent).toBe(value);
  host.querySelector('section button')?.dispatchEvent(new Event('click', { bubbles: true }));
  expect(onChange).toHaveBeenCalledWith('输入');
});

it('shows only the latest language, ignores late replies and keeps live code plain', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', undefined);
  const code = 'hello\n'.repeat(220);
  async function render(language: string, streaming = false) {
    await act(async () =>
      root.render(<CodeBlock code={code} language={language} streaming={streaming} />)
    );
    await act(async () => vi.advanceTimersToNextFrame());
  }
  await render('ts');
  expect(host.querySelector('code')?.textContent).toBe(code);
  expect(host.textContent).toContain('copy');
  await render('py');
  expect(jobs).toHaveLength(2);
  await act(async () => jobs[1].finish('<pre><code>python</code></pre>'));
  await act(async () => jobs[0].finish('<pre><code>typescript</code></pre>'));
  expect(host.querySelector('code')?.textContent).toBe('python');
  await render('py', true);
  expect(host.querySelector('code')?.textContent).toBe(code);
  expect(host.textContent).not.toContain('copy');
  expect(jobs).toHaveLength(2);
});

it('drops stale same-path diffs and falls back to a labelled preview on failure', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', undefined);
  async function render(newText: string) {
    const snapshot = { oldText: 'before', newText };
    await act(async () =>
      root.render(<EditDiff path="x.ts" blocks={[snapshot]} snapshot={snapshot} />)
    );
    await act(async () => vi.advanceTimersToNextFrame());
  }
  await render('a');
  await render('b');
  expect(jobs).toHaveLength(2);
  await act(async () => jobs[1].finish({ fileDiff: { cacheKey: 'current' } }));
  await act(async () => jobs[0].finish({ fileDiff: { cacheKey: 'stale' } }));
  expect(host.textContent).toBe('current');
  await render('fallback');
  expect(host.textContent).not.toContain('current');
  await act(async () => jobs[2].finish(null));
  expect(host.textContent).toContain('Truncated preview');
  expect(host.textContent).toContain('fallback');
});

it('primes the initial editor contents in an existing pool before entering edit mode', async () => {
  vi.mocked(useWorkerPool).mockReturnValue(pool as unknown as ReturnType<typeof useWorkerPool>);
  const value = 'const x = 1;\n'.repeat(1200);
  await act(async () =>
    root.render(
      <CodeEditorContent
        fileName="x.ts"
        epoch={1}
        className=""
        loading={null}
        value={value}
        onChange={() => {}}
      />
    )
  );
  expect(pool.primeFileHighlightCache).toHaveBeenCalledWith(
    expect.objectContaining({ contents: value, cacheKey: expect.any(String) })
  );
  expect(host.querySelector('button')?.textContent).toBe(value);
});

it('paints dense token HTML over multiple frames without losing plain text or flashing stale lines', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', undefined);
  const line = 'const a = 42;';
  const code = Array(1500).fill(line).join('\n');
  const token = `<span class="line">${[...line].map((c) => `<span style="color:inherit">${c}</span>`).join('')}</span>`;
  const html = `<pre class="shiki"><code>${Array(1500).fill(token).join('\n')}</code></pre>`;
  await act(async () => root.render(<CodeBlock code={code} language="js" />));
  await act(async () => vi.advanceTimersToNextFrame());
  await act(async () => jobs[0].finish(html));
  expect(host.querySelector('code')?.textContent).toBe(code);
  expect(host.querySelectorAll('.line').length).toBeGreaterThan(0);
  expect(host.querySelectorAll('.line').length).toBeLessThan(1500);
  await act(async () => root.render(<CodeBlock code="changed" language="js" />));
  await act(async () => vi.advanceTimersToNextFrame());
  expect(host.querySelector('code')?.textContent).toBe('changed');
});

it('isolates read views across same-name revisions while an older pool task is pending', async () => {
  await act(async () => root.render(<ReadFileView path="a/x.ts" contents="before" />));
  const old = host.querySelector('button');
  await act(async () => root.render(<ReadFileView path="a/x.ts" contents="after" />));
  expect(host.textContent).toBe('after');
  expect(host.querySelector('button')).not.toBe(old);
});

it('never stores aborted live edits and reuses a completed alias immediately on remount', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', undefined);
  const code = 'const cancelMe = 0;';
  const render = async (streaming = false) => {
    await act(async () =>
      root.render(<CodeBlock code={code} language="ts" streaming={streaming} />)
    );
    await act(async () => vi.advanceTimersToNextFrame());
  };
  await render();
  await render(true);
  await act(async () => jobs[0].finish('<pre><code>aborted</code></pre>'));
  await render();
  expect(jobs).toHaveLength(2);
  expect(host.querySelector('code')?.textContent).toBe(code);
  await act(async () => jobs[1].finish('<pre><code>complete</code></pre>'));
  await act(async () => root.render(null));
  await act(async () => root.render(<CodeBlock code={code} language="typescript" />));
  expect(host.querySelector('code')?.textContent).toBe('complete');
  expect(jobs).toHaveLength(2);
});
