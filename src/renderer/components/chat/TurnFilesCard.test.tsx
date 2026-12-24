// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { openSidePanelFile, openSidePanelTurnDiff } from '@/lib/sidePanelDock';
import { TurnFilesCard, TurnFilesContext, TurnFilesFooter } from './TurnFilesCard';
import type { TurnFileSummary } from './turnFileChanges';

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      key.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values?.[name] ?? '')),
  }),
}));
vi.mock('@/lib/sidePanelDock', () => ({
  openSidePanelFile: vi.fn(),
  openSidePanelTurnDiff: vi.fn(),
}));

const summary = (count: number): TurnFileSummary => {
  const files = Array.from({ length: count }, (_, i) => ({
    path: `src/dir${i}/file${i}.ts`,
    added: 10 - i,
    removed: i === 0 ? 2 : 0,
  }));
  return {
    added: files.reduce((s, f) => s + f.added, 0),
    removed: files.reduce((s, f) => s + f.removed, 0),
    files,
  };
};

describe('TurnFilesCard', () => {
  it('行查看单文件，卡头查看全部，源码按钮独立定位首改行而不打开 Diff', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const data = summary(4);
    const host = document.createElement('div');
    const root = createRoot(host);
    const file = data.files[1];
    file.firstChangedLine = 26001;
    try {
      await act(async () => root.render(<TurnFilesCard conversationId="c" summary={data} />));
      host.querySelectorAll<HTMLButtonElement>('[data-turn-file]')[1].click();
      expect(openSidePanelTurnDiff).toHaveBeenCalledWith('c', data.files, file.path);
      expect(openSidePanelFile).not.toHaveBeenCalled();
      host.querySelector<HTMLButtonElement>('[data-turn-files-all]')?.click();
      expect(openSidePanelTurnDiff).toHaveBeenLastCalledWith('c', data.files);
      host.querySelectorAll<HTMLButtonElement>('[data-turn-source]')[1]?.click();
      expect(openSidePanelFile).toHaveBeenCalledExactlyOnceWith('c', file.path, 26001);
      expect(openSidePanelTurnDiff).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it('同一大文件多次编辑，只按工具引用查询，卡片显示净统计和最终首改行', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const refs = [
      { toolCallId: 'a', index: 0 },
      { toolCallId: 'b', index: 1 },
    ];
    const files = [{ path: 'i18n.ts', added: 3, removed: 2, refs }];
    const prefix = 'long line\n'.repeat(26000);
    const readTurnDiff = vi.fn().mockResolvedValue({
      ok: true,
      files: [{ oldText: `${prefix}old`, newText: `${prefix}new` }],
    });
    vi.stubGlobal('electronAPI', { agent: { readTurnDiff } });
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(<TurnFilesCard conversationId="c" summary={{ files, added: 3, removed: 2 }} />)
      );
      expect(readTurnDiff).toHaveBeenCalledExactlyOnceWith({ conversationId: 'c', files: [refs] });
      expect(host.querySelector('[data-turn-file]')?.textContent).toContain('+1-1');
      host.querySelector<HTMLButtonElement>('[data-turn-source]')?.click();
      expect(openSidePanelFile).toHaveBeenLastCalledWith('c', 'i18n.ts', 26001);
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it('标题给出文件数与总增删；默认只列前 3 个，其余收进「还有 N 个文件」', () => {
    const html = renderToStaticMarkup(
      createElement(TurnFilesCard, { conversationId: 'c', summary: summary(7) })
    );
    expect(html).toContain('7 files changed');
    expect(html).toContain('+49');
    expect(html).toContain('-2');
    expect(html.match(/data-turn-file=/g)).toHaveLength(3);
    expect(html).toContain('4 more files');
    expect(html).toContain('src/dir0/');
    expect(html).toContain('file0.ts');
    expect(html).not.toContain('file3.ts');
  });

  it('不超过 3 个文件时没有「还有」入口', () => {
    const html = renderToStaticMarkup(
      createElement(TurnFilesCard, { conversationId: 'c', summary: summary(2) })
    );
    expect(html).not.toContain('data-turn-files-more');
    expect(html.match(/data-turn-file=/g)).toHaveLength(2);
  });

  it('每个文件行用 Material 类型图标，与文件树、Git 面板同一套', () => {
    const html = renderToStaticMarkup(
      createElement(TurnFilesCard, { conversationId: 'c', summary: summary(2) })
    );
    expect(html.match(/<img[^>]+typescript\.svg/g)).toHaveLength(2);
    for (const img of html.match(/<img[^>]+>/g) ?? []) {
      expect(img).toContain('alt=""');
      expect(img).toContain('aria-hidden="true"');
    }
  });

  it('Footer 只在主聊天提供数据、且该轮有改动时渲染', () => {
    expect(renderToStaticMarkup(createElement(TurnFilesFooter, { messageIndex: 5 }))).toBe('');
    const withData = (index: number) =>
      renderToStaticMarkup(
        createElement(
          TurnFilesContext.Provider,
          { value: { conversationId: 'c', summaries: new Map([[5, summary(1)]]) } },
          createElement(TurnFilesFooter, { messageIndex: index })
        )
      );
    expect(withData(5)).toContain('data-turn-files');
    expect(withData(6)).toBe('');
  });
});
