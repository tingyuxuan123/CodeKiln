// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarkdownLinkContext } from './markdownContext';
import { ProjectedMarkdown } from './ProjectedMarkdown';

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('./snippetHighlighter', () => ({
  cachedSnippet: () => undefined,
  codeToHtml: async () => null,
}));
// A projection must be importable without even initializing the chat host or action renderers.
vi.mock('@/stores/sessions', () => {
  throw new Error('projection imported the session store');
});
vi.mock('@/lib/sidePanelDock', () => {
  throw new Error('projection imported the main-window dock');
});
vi.mock('@/plugins/slots', () => {
  throw new Error('projection imported plugin slots');
});
vi.mock('./MediaBlocks', () => {
  throw new Error('projection imported media loaders');
});
vi.mock('./MermaidRenderer', () => {
  throw new Error('projection imported the diagram renderer');
});

let container: HTMLDivElement;
let root: Root;
const readImage = vi.fn();
const copy = vi.fn(async () => {});
async function render(text: string, streaming = false, searchQuery = '') {
  await act(async () => {
    root.render(
      <MarkdownLinkContext.Provider
        value={{ conversationId: 'main', projectId: 'p', cwd: '/repo' }}
      >
        <ProjectedMarkdown
          text={text}
          streaming={streaming}
          searchQuery={searchQuery}
          activeNth={0}
        />
      </MarkdownLinkContext.Provider>
    );
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', { workspaceFiles: { readImage } });
  vi.stubGlobal('navigator', { userAgent: 'test', clipboard: { writeText: copy } });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('read-only Markdown projection', () => {
  it.each([true, false])(
    'blocks implicit media, raw HTML, unsafe links and file citations (live=%s)',
    async (live) => {
      await render(
        [
          '![local](assets/a.png) ![remote](https://img.example/a.png) ![inline](data:image/png;base64,YQ==)',
          'MEDIA:assets/video.mp4',
          '`assets/a.png` [`src/file.ts:2`](file:///repo/src/file.ts) [external citation](/outside/file.ts)',
          '[script](javascript:alert(1)) [encoded](data:text/html,evil) [relative](//tracker.example/path) [internal](#section)',
          '<iframe src="https://tracker.example/"></iframe><img src="file:///tmp/secret"><script>alert(1)</script>',
          '[Web](https://example.org/page?q=1)',
        ].join('\n\n'),
        live
      );
      expect(
        container.querySelector(
          'iframe,img,video,audio,source,object,script,[src],[data-file-citation-action],button'
        )
      ).toBeNull();
      expect(container.textContent).toContain('local');
      expect(container.textContent).toContain('assets/a.png');
      expect(container.textContent).toContain('src/file.ts:2');
      expect(container.textContent).toContain('MEDIA:assets/video.mp4');
      expect(container.textContent).toContain('<script>alert(1)</script>');
      const links = container.querySelectorAll('a[href]');
      expect(links).toHaveLength(1);
      expect(links[0].getAttribute('href')).toBe('https://example.org/page?q=1');
      expect(links[0].getAttribute('target')).toBe('_blank');
      expect(links[0].getAttribute('rel')).toContain('noreferrer');
      expect(readImage).not.toHaveBeenCalled();
      expect(copy).not.toHaveBeenCalled();
    }
  );

  it('retains the chat typography, alerts, list, search marks, table alignment and copy action', async () => {
    const table = '| Name | Qty |\n| --- | ---: |\n| Item | 10 |';
    await render(
      ['## Result', 'find me', '- one\n- **two**', '> [!NOTE]\n> alert', table].join('\n\n'),
      false,
      'find'
    );
    expect(container.querySelector('[data-chat-typography] h2')?.textContent).toBe('Result');
    expect(container.querySelector('mark')?.textContent).toBe('find');
    expect(container.querySelectorAll('li')).toHaveLength(2);
    expect(container.querySelector('li strong')?.textContent).toBe('two');
    expect(container.querySelector('blockquote svg')).toBeTruthy();
    expect(container.querySelector('td:last-child')?.getAttribute('style')).toContain('right');
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[title="Copy"]')!.click()
    );
    expect(copy).toHaveBeenCalledExactlyOnceWith(table);
  });

  it.each(['ts filename="src/demo.ts"', 'some.plugin:action', 'mermaid', 'html', 'math'])(
    'keeps %s as copyable source, including across streamed completion',
    async (language) => {
      const fence = `\`\`\`${language}\n`;
      const code = '<img src="file:///local">';
      await render(`${fence}<img`, true);
      const block = container.querySelector('pre');
      expect(block).toBeTruthy();
      expect(container.querySelector('button[title="Copy"]')).toBeNull();
      await render(`${fence}${code}\n\`\`\``, false);
      expect(container.querySelector('pre')).toBe(block);
      expect(block?.textContent).toContain(code);
      expect(container.querySelector('img,svg[data-mermaid],iframe')).toBeNull();
      await act(async () =>
        container.querySelector<HTMLButtonElement>('button[title="Copy"]')!.click()
      );
      expect(copy).toHaveBeenCalledExactlyOnceWith(code);
    }
  );
});
