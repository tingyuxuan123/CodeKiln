import { parseHTML } from 'linkedom';
import {
  act,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  useEffect,
  useMemo,
} from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Conversation, useSessionsStore } from '@/stores/sessions';
import {
  applyAgentEvent,
  applyHistoryPage,
  emptyProjection,
  type SessionProjection,
} from '@/stores/sessions/reducer';
import { buildTimeline, completedEditWriteFingerprint } from '@/stores/sessions/timeline';
import { ChangesView } from './ChangesView';
import { FilesView } from './FilesView';

const harness = vi.hoisted(() => ({
  opener: null as ((rel: string, line?: number, viewer?: 'text' | 'markdown') => void) | null,
  pending: null as [string, undefined, 'markdown'] | null,
  editors: [] as { focus: ReturnType<typeof vi.fn> }[],
  read: vi.fn(),
  readImage: vi.fn(),
  write: vi.fn(),
  pinDock: vi.fn(),
  listDir: vi.fn(),
  reveal: vi.fn(),
  absPath: vi.fn(),
  openExternal: vi.fn(),
  copyPath: vi.fn(),
  openInApps: vi.fn(),
  addSidePanelBrowser: vi.fn(),
  navigate: vi.fn(),
  addToast: vi.fn(),
  watchListener: null as
    | ((event: { conversationId: string; rel: string; type: 'change' | 'rename' }) => void)
    | null,
  designEnabled: true,
  projectKind: 'local',
  workerPool: null as null | {
    isWorkingPool: () => boolean;
    getFileResultCache: ReturnType<typeof vi.fn>;
    primeFileHighlightCache: ReturnType<typeof vi.fn>;
  },
  fileRenders: [] as Array<{
    file: { name: string; contents: string; cacheKey?: string };
    disableWorkerPool?: boolean;
    edit?: boolean;
    editorOptions?: unknown;
    options?: { useTokenTransformer?: boolean; overflow?: string };
  }>,
  t: (key: string) => key,
  changes: vi.fn(),
}));
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: harness.t }) }));
vi.mock('@/stores/sessions', async () => {
  const { create } = await import('zustand');
  return {
    useSessionsStore: create(() => ({
      workspaceRevisionByConversation: {},
      conversations: { owner: { messages: [], status: 'idle' } },
    })),
  };
});
vi.mock('./GitChangesView', () => ({
  GitChangesView: ({ editWriteKey }: { editWriteKey: string }) => {
    harness.changes(editWriteKey);
    return <span data-edit-key={editWriteKey} />;
  },
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (state: unknown) => unknown) =>
    select({
      designEnabled: harness.designEnabled,
      projects: [{ id: 'project', path: 'C:/workspace', kind: harness.projectKind }],
    }),
}));
vi.mock('@/features/design/host/preview-files', () => ({
  isDesignPreviewRel: (rel: string) => /\.(vetd|vetdz)$/i.test(rel),
  openDesignDirectory: vi.fn(),
}));
vi.mock('@/features/design/mounts/DesignFilePreview', () => ({
  DesignFilePreview: ({ conversationId, rel }: { conversationId: string; rel: string }) => (
    <div data-viewer="design" data-owner={conversationId}>
      {rel}
    </div>
  ),
}));
vi.mock('@/stores/sessions/timeline', async (original) => {
  const timeline = await original<typeof import('@/stores/sessions/timeline')>();
  return {
    ...timeline,
    buildTimeline: vi.fn(timeline.buildTimeline),
    completedEditWriteFingerprint: vi.fn(timeline.completedEditWriteFingerprint),
  };
});
vi.mock('@/lib/sidePanelDock', () => ({
  pinSidePanelDock: harness.pinDock,
  addSidePanelBrowser: harness.addSidePanelBrowser,
  registerFilesTabCloser: () => vi.fn(),
  registerFilesOpener: (_owner: string, opener: NonNullable<typeof harness.opener>) => {
    harness.opener = opener;
    if (harness.pending) {
      opener(...harness.pending);
      harness.pending = null;
    }
    return () => {
      harness.opener = null;
    };
  },
}));
vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ setNodeRef: vi.fn(), listeners: {}, isDragging: false }),
}));
vi.mock('@pierre/diffs/edit', () => ({ Editor: class {} }));
vi.mock('@pierre/diffs/react', () => {
  const Wrap = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    EditProvider: Wrap,
    Virtualizer: Wrap,
    useWorkerPool: () => harness.workerPool,
    File: ({
      file,
      options,
      editorOptions,
      disableWorkerPool,
      edit,
    }: {
      file: { name: string; contents: string; cacheKey?: string };
      options?: { overflow?: string; useTokenTransformer?: boolean };
      editorOptions: { onAttach: (editor: unknown) => void };
      disableWorkerPool?: boolean;
      edit?: boolean;
    }) => {
      harness.fileRenders.push({ file, disableWorkerPool, edit, editorOptions, options });
      const editor = useMemo(() => ({ focus: vi.fn() }), []);
      useEffect(() => {
        if (!edit) return;
        harness.editors.push(editor);
        editorOptions.onAttach(editor);
      }, [edit, editor, editorOptions]);
      return (
        <pre
          data-viewer="source"
          data-overflow={options?.overflow}
          data-edit={String(Boolean(edit))}
        >
          {file.contents}
        </pre>
      );
    },
  };
});
vi.mock('@/components/chat/ConfirmDialog', () => ({ ConfirmDialog: () => null }));
vi.mock('@/components/chat/codeHighlighter', () => ({
  CODE_THEME: '',
  ensureHighlighter: () => Promise.resolve(),
}));
vi.mock('@/components/chat/composerMentionBridge', () => ({
  insertComposerMention: vi.fn(),
  requestFocusComposer: vi.fn(),
}));
vi.mock('@/components/ui/toast', () => ({
  addToast: (...args: unknown[]) => harness.addToast(...args),
}));
vi.mock('@/hooks/useColorScheme', () => ({
  useCodeHighlightOptions: (options: unknown) => options,
}));
vi.mock('@/components/ui/button', () => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<'button'> & { variant?: string; size?: string }) => <button {...props} />,
}));
vi.mock('@/components/ui/menu', () => {
  const Wrap = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Menu: Wrap,
    MenuPopup: Wrap,
    MenuSeparator: () => null,
    MenuGroup: Wrap,
    MenuGroupLabel: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    MenuTrigger: ({ children, ...props }: ComponentProps<'button'>) => (
      <button type="button" {...props}>
        {children}
      </button>
    ),
    MenuItem: ({
      children,
      onClick,
      disabled,
    }: {
      children?: ReactNode;
      onClick?: () => void;
      disabled?: boolean;
    }) => (
      <button type="button" disabled={disabled} onClick={onClick}>
        {children}
      </button>
    ),
  };
});
vi.mock('@/components/ui/context-menu', () => {
  const Wrap = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    ContextMenu: Wrap,
    ContextMenuPopup: Wrap,
    ContextMenuTrigger: ({ render }: { render: ReactElement<{ 'data-file-tab': string }> }) =>
      render,
    ContextMenuItem: ({ children, onClick }: ComponentProps<'button'>) => (
      <button type="button" role="menuitem" onClick={onClick}>
        {children}
      </button>
    ),
  };
});
vi.mock('./FilesSearchPane', () => ({ FilesSearchPane: () => null }));
vi.mock('./fileTreeMenu', () => ({
  isMarkdownRel: (rel: string) => /\.(md|markdown|mdx)$/i.test(rel),
  revealLabel: () => 'Reveal in Finder',
  FileTreeMenu: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock('./filePreviewMarkdown', () => ({
  FileMarkdownPreview: ({ text }: { text: string }) => (
    <article data-viewer="markdown">{text}</article>
  ),
}));

let root: Root;
let container: HTMLElement;
async function mount() {
  await act(async () => root.render(<FilesView conversationId="owner" projectId="project" />));
}
async function open(line?: number, viewer?: 'text' | 'markdown') {
  await act(async () => harness.opener?.('README.md', line, viewer));
}
async function toggle(label: string) {
  const button = container.querySelector(`button[aria-label="${label}"]`);
  expect(button).not.toBeNull();
  await act(async () => (button as HTMLButtonElement)?.click());
}

beforeEach(() => {
  const dom = parseHTML('<html><body><div id="root"></div></body></html>');
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  dom.window.HTMLElement.prototype.scrollIntoView = vi.fn();
  Object.assign(dom.window, {
    electronAPI: {
      workspaceFiles: {
        read: harness.read,
        readImage: harness.readImage,
        write: harness.write,
        listDir: harness.listDir,
        reveal: harness.reveal,
        absPath: harness.absPath,
        openExternal: harness.openExternal,
        copyPath: harness.copyPath,
        watchStart: vi.fn(async () => ({ ok: true })),
        watchStop: vi.fn(async () => ({ ok: true })),
        onChange: (
          listener: (event: {
            conversationId: string;
            rel: string;
            type: 'change' | 'rename';
          }) => void
        ) => {
          harness.watchListener = listener;
          return () => {
            if (harness.watchListener === listener) harness.watchListener = null;
          };
        },
      },
      projects: { openInApps: harness.openInApps },
      browser: { navigate: harness.navigate },
    },
  });
  harness.opener = null;
  harness.pending = null;
  harness.editors = [];
  harness.fileRenders = [];
  harness.workerPool = null;
  harness.designEnabled = true;
  harness.projectKind = 'local';
  harness.read.mockReset().mockResolvedValue({ ok: true, content: '# README\ncontent' });
  harness.readImage
    .mockReset()
    .mockResolvedValue({ ok: true, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' });
  harness.write.mockReset().mockResolvedValue({ ok: true });
  harness.addToast.mockReset();
  harness.watchListener = null;
  harness.listDir.mockReset().mockResolvedValue({ ok: true, entries: [] });
  harness.reveal.mockReset().mockResolvedValue({ ok: true });
  harness.absPath.mockReset();
  harness.openExternal.mockReset().mockResolvedValue({ ok: true });
  harness.copyPath.mockReset().mockResolvedValue({ ok: true });
  harness.openInApps.mockReset().mockResolvedValue([]);
  harness.addSidePanelBrowser.mockReset();
  harness.navigate.mockReset().mockResolvedValue({ ok: true });
  container = dom.document.getElementById('root') as unknown as HTMLElement;
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('FilesView 文件链接预览', () => {
  it('回收时文件读取仍在途，迟到结果不得再启动 watcher', async () => {
    const deferred = Promise.withResolvers<{ ok: true; content: string }>();
    harness.read.mockReturnValueOnce(deferred.promise);
    await mount();
    await open(1, 'text');
    await act(async () => root.render(null));
    await act(async () => deferred.resolve({ ok: true, content: 'late' }));
    expect(window.electronAPI.workspaceFiles.watchStart).not.toHaveBeenCalled();
  });

  it('编辑后保护所属 Dock，失败不解除，保存成功后解除', async () => {
    const unpin = vi.fn();
    harness.pinDock.mockReset().mockReturnValue(unpin);
    await mount();
    await open(1, 'text');
    const editor = harness.fileRenders.at(-1)?.editorOptions as {
      onChange(file: { contents: string }): void;
    };
    expect(harness.pinDock).not.toHaveBeenCalled();
    await act(async () => editor.onChange({ contents: 'changed' }));
    expect(harness.pinDock).toHaveBeenCalledExactlyOnceWith('owner');
    const save = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Save'
    );
    expect(save).toBeDefined();
    harness.write.mockResolvedValueOnce({ ok: false, error: 'failed' });
    await act(async () => save?.click());
    expect(unpin).not.toHaveBeenCalled();
    await act(async () => save?.click());
    expect(unpin).toHaveBeenCalledOnce();
  });

  it.each(['share.vetdz', 'legacy-share.vetd'])(
    '本地 %s 在文本读取之前分发到绑定owner的设计预览',
    async (rel) => {
      await mount();
      await act(async () => harness.opener?.(rel));
      expect(harness.read).not.toHaveBeenCalled();
      expect(container.querySelector('[data-viewer="design"]')?.getAttribute('data-owner')).toBe(
        'owner'
      );
      expect(container.querySelector('[data-viewer="design"]')?.textContent).toBe(rel);
    }
  );
  it.each(['disabled', 'ssh'])('%s 不挂载本地设计预览', async (mode) => {
    harness.designEnabled = mode !== 'disabled';
    harness.projectKind = mode === 'ssh' ? 'ssh' : 'local';
    await mount();
    await act(async () => harness.opener?.('share.vetdz'));
    expect(container.querySelector('[data-viewer="design"]')).toBeNull();
  });
  it('选中树中的文件后该行进入激活态，且预览 tab 也回指同一行', async () => {
    harness.listDir.mockResolvedValue({
      ok: true,
      entries: [
        { name: 'README.md', kind: 'file' },
        { name: 'notes.md', kind: 'file' },
      ],
    });
    await mount();
    const row = () => container.querySelector('button[aria-current="true"]');
    expect(row()).toBeNull();
    const readme = [...container.querySelectorAll('button')].find((el) =>
      el.textContent?.includes('README.md')
    );
    await act(async () => readme?.click());
    expect(row()?.textContent).toContain('README.md');
    expect(container.querySelectorAll('button[aria-current="true"]')).toHaveLength(1);
  });

  it('冷挂载 pending Markdown 默认预览并保留 View Source 切换', async () => {
    harness.pending = ['README.md', undefined, 'markdown'];
    await mount();
    expect(container.querySelector('[data-viewer="markdown"]')?.textContent).toContain('# README');
    expect(container.querySelector('[data-viewer="source"]')).toBeNull();
    await toggle('View Source');
    expect(container.querySelector('[data-viewer="source"]')?.textContent).toContain('# README');
  });

  it('source → preview → 行号回到源码并聚焦新 editor，不消费已卸载 editor', async () => {
    await mount();
    await open();
    const previous = harness.editors.at(-1);
    expect(previous).toBeDefined();
    await toggle('Preview');
    expect(container.querySelector('[data-viewer="markdown"]')).not.toBeNull();
    await open(12);
    expect(container.querySelector('[data-viewer="source"]')).not.toBeNull();
    expect(previous?.focus).not.toHaveBeenCalled();
    expect(harness.editors.at(-1)?.focus).toHaveBeenCalledWith({ lineNumber: 12 });
  });

  it.each([
    { rel: 'out/配图索引.html', tooLarge: false },
    { rel: 'out/INDEX.HTM', tooLarge: true },
  ])('从文件链接打开的本地 $rel 可以在内置浏览器预览', async ({ rel, tooLarge }) => {
    const fileUrl = new URL(rel, 'file:///C:/workspace/').href;
    harness.read.mockResolvedValue(
      tooLarge ? { ok: false, error: 'too-large' } : { ok: true, content: '<h1>配图索引</h1>' }
    );
    harness.absPath.mockResolvedValue({ ok: true, local: true, fileUrl });
    await mount();
    await act(async () => harness.opener?.(rel));
    await toggle('Preview');
    const tabId = `browser:file:owner:${rel}`;
    expect(harness.absPath).toHaveBeenCalledWith({
      conversationId: 'owner',
      projectId: 'project',
      rel,
    });
    expect(harness.addSidePanelBrowser).toHaveBeenCalledWith({
      conversationId: 'owner',
      tabId,
      title: rel.split('/').at(-1),
    });
    expect(harness.navigate).toHaveBeenCalledWith(tabId, 'owner', fileUrl);
  });

  it('标签菜单定位被右击的文件，而不是当前激活的文件', async () => {
    await mount();
    await act(async () => harness.opener?.('out/配图索引.html'));
    await open();
    const tab = container.querySelector('[data-file-tab="out/配图索引.html"]');
    const action = [
      ...(tab?.parentElement?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []),
    ].find((item) => item.textContent === 'Reveal in Finder');
    expect(action).toBeDefined();
    await act(async () => action?.click());
    expect(harness.reveal).toHaveBeenCalledWith({
      conversationId: 'owner',
      projectId: 'project',
      rel: 'out/配图索引.html',
    });
  });

  it('SSH 的 HTML 不提供本地浏览器预览或本地文件定位', async () => {
    harness.projectKind = 'ssh';
    await mount();
    await act(async () => harness.opener?.('report.html'));
    expect(container.querySelector('button[aria-label="Preview"]')).toBeNull();
    expect(container.textContent).not.toContain('Reveal in Finder');
  });

  it('过大文件不渲染编辑器，提供外部文件夹定位入口', async () => {
    harness.read.mockResolvedValue({ ok: false, error: 'too-large' });
    await mount();
    await act(async () => harness.opener?.('huge.apk'));
    expect(container.querySelector('[data-viewer="source"]')).toBeNull();
    expect(container.textContent).toContain('This file is too large to open in the editor.');
    const button = [...container.querySelectorAll('button')].find((el) =>
      el.textContent?.includes('Reveal in Finder')
    );
    expect(button).toBeDefined();
    await act(async () => button?.click());
    expect(harness.reveal).toHaveBeenCalledWith({
      conversationId: 'owner',
      projectId: 'project',
      rel: 'huge.apk',
    });
  });

  it('远程项目的过大文件不提供本地文件夹入口', async () => {
    harness.projectKind = 'ssh';
    harness.read.mockResolvedValue({ ok: false, error: 'too-large' });
    await mount();
    await act(async () => harness.opener?.('huge.apk'));
    expect(container.textContent).toContain('This file is too large to open in the editor.');
    expect(container.textContent).not.toContain('Reveal in Finder');
  });

  it('文件工具栏展示面包屑与 HTML 标题，支持自动换行切换和外部浏览器打开', async () => {
    harness.read.mockResolvedValue({
      ok: true,
      content: '<html><head><title>你的本命天赋罗盘</title></head><body>Hi</body></html>',
    });
    await mount();
    await act(async () => harness.opener?.('site/index.html'));

    const breadcrumb = container.querySelector('[data-slot="files-breadcrumb"]');
    expect(breadcrumb?.textContent).toContain('site');
    expect(breadcrumb?.textContent).toContain('index.html');
    expect(container.querySelector('[data-slot="files-html-title"]')?.textContent).toBe(
      '你的本命天赋罗盘'
    );

    const wrapBtn = container.querySelector('button[aria-label="Word wrap"]') as HTMLButtonElement;
    expect(wrapBtn).not.toBeNull();
    expect(wrapBtn.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[data-viewer="source"]')?.getAttribute('data-overflow')).toBe(
      'wrap'
    );
    await act(async () => wrapBtn.click());
    expect(wrapBtn.getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelector('[data-viewer="source"]')?.getAttribute('data-overflow')).toBe(
      'scroll'
    );

    const openBtn = container.querySelector(
      'button[aria-label="Open in External Browser"]'
    ) as HTMLButtonElement;
    expect(openBtn).not.toBeNull();
    await act(async () => openBtn.click());
    expect(harness.openExternal).toHaveBeenCalledWith({
      conversationId: 'owner',
      projectId: 'project',
      rel: 'site/index.html',
    });
  });

  it('SSH 的 HTML 不提供外部打开 Split Button', async () => {
    harness.projectKind = 'ssh';
    await mount();
    await act(async () => harness.opener?.('site/index.html'));
    expect(container.querySelector('button[aria-label="Preview"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Open in External Browser"]')).toBeNull();
  });

  it('启用 WorkerPool 高亮、传入稳定 cacheKey、先挂只读后接编辑并保持 editorOptions 稳定（无嵌套 button）', async () => {
    let resolvePrime!: () => void;
    const primePromise = new Promise<void>((resolve) => {
      resolvePrime = resolve;
    });
    const cache = new Map<string, unknown>();
    harness.workerPool = {
      isWorkingPool: () => true,
      getFileResultCache: vi.fn((file: { cacheKey?: string }) =>
        file.cacheKey ? cache.get(file.cacheKey) : undefined
      ),
      primeFileHighlightCache: vi.fn((file: { cacheKey?: string }) => {
        if (file.cacheKey) cache.set(file.cacheKey, { ok: true });
        return primePromise;
      }),
    };
    await mount();
    await open(2849);

    const firstRender = harness.fileRenders.at(-1);
    expect(firstRender?.disableWorkerPool).toBeUndefined();
    expect(firstRender?.options?.useTokenTransformer).toBe(true);
    expect(firstRender?.file.cacheKey).toBeTruthy();
    expect(firstRender?.edit).toBe(false);
    expect(harness.workerPool.primeFileHighlightCache).toHaveBeenCalledTimes(1);
    expect(harness.editors).toHaveLength(0);

    await act(async () => {
      resolvePrime();
      await primePromise;
    });
    expect(harness.fileRenders.at(-1)?.edit).toBe(true);
    expect(harness.editors.at(-1)?.focus).toHaveBeenCalledWith({ lineNumber: 2849 });

    // 关闭后再重新打开同一文件：命中缓存，首帧直接 edit=true，不再重新 prime
    const editorOptionsBefore = harness.fileRenders.at(-1)?.editorOptions;
    const closeBtn = container.querySelector('[data-file-tab="README.md"] button');
    expect(closeBtn).not.toBeNull();
    expect(container.querySelectorAll('button button, [role="tab"] button button')).toHaveLength(0);
    expect(container.querySelectorAll('button [role="tab"], button button')).toHaveLength(0);
    await act(async () => (closeBtn as HTMLButtonElement).click());

    await open();
    const reopenedRender = harness.fileRenders.at(-1);
    expect(reopenedRender?.edit).toBe(true);
    expect(reopenedRender?.editorOptions).toBe(editorOptionsBefore);
    expect(harness.workerPool.primeFileHighlightCache).toHaveBeenCalledTimes(1);
  });

  it('文件树点击位图图片通过 readImage 预览，不走文本读取也不弹出失败提示', async () => {
    harness.listDir.mockResolvedValue({
      ok: true,
      entries: [{ name: 'asset-10.png', kind: 'file' }],
    });
    harness.read.mockResolvedValue({ ok: false, error: 'binary' });
    await mount();
    const button = [...container.querySelectorAll('button')].find((el) =>
      el.textContent?.includes('asset-10.png')
    );
    expect(button).toBeDefined();
    await act(async () => button?.click());

    expect(harness.read).not.toHaveBeenCalled();
    expect(harness.readImage).toHaveBeenCalledWith({
      conversationId: 'owner',
      projectId: 'project',
      rel: 'asset-10.png',
    });
    expect(harness.addToast).not.toHaveBeenCalled();
    const img = container.querySelector('img[data-viewer="image"]') as HTMLImageElement | null;
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(container.querySelector('button[aria-current="true"]')?.textContent).toContain(
      'asset-10.png'
    );
    expect(container.querySelector('button[aria-label="Word wrap"]')).toBeNull();
  });

  it('外部入口打开位图图片走 readImage，Cmd+S 不会把空草稿写回磁盘', async () => {
    harness.readImage.mockResolvedValue({
      ok: true,
      dataUrl: 'data:image/webp;base64,UklGRg==',
    });
    await mount();
    await act(async () => harness.opener?.('boards/board-01/preview.webp'));

    expect(harness.read).not.toHaveBeenCalled();
    expect(harness.readImage).toHaveBeenCalledWith({
      conversationId: 'owner',
      projectId: 'project',
      rel: 'boards/board-01/preview.webp',
    });
    expect(container.querySelector('img[data-viewer="image"]')?.getAttribute('src')).toBe(
      'data:image/webp;base64,UklGRg=='
    );

    await act(async () => {
      const event = Object.assign(new window.Event('keydown'), { key: 's', metaKey: true });
      window.dispatchEvent(event);
    });
    expect(harness.write).not.toHaveBeenCalled();
  });

  it('图片解码失败时显示兜底文案；SVG 仅预览态按 Cmd+S 也不误写空文件', async () => {
    harness.readImage.mockResolvedValue({
      ok: true,
      dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    });
    await mount();
    await act(async () => harness.opener?.('icon.svg'));

    await act(async () => {
      const event = Object.assign(new window.Event('keydown'), { key: 's', metaKey: true });
      window.dispatchEvent(event);
    });
    expect(harness.write).not.toHaveBeenCalled();

    const img = container.querySelector('img[data-viewer="image"]');
    expect(img).not.toBeNull();
    await act(async () => {
      img?.dispatchEvent(new window.Event('error'));
    });
    expect(container.querySelector('img[data-viewer="image"]')).toBeNull();
    expect(container.textContent).toContain('Could not preview this image.');
  });

  it('磁盘文件变更时刷新已打开的图片预览，SSH 图片同样可预览且不显示本地定位', async () => {
    harness.projectKind = 'ssh';
    harness.readImage
      .mockResolvedValueOnce({ ok: true, dataUrl: 'data:image/png;base64,AAAA' })
      .mockResolvedValueOnce({ ok: true, dataUrl: 'data:image/png;base64,BBBB' });
    await mount();
    await act(async () => harness.opener?.('assets/shot.png'));
    expect(container.querySelector('img[data-viewer="image"]')?.getAttribute('src')).toBe(
      'data:image/png;base64,AAAA'
    );
    expect(container.textContent).not.toContain('Reveal in Finder');

    await act(async () => {
      harness.watchListener?.({
        conversationId: 'owner',
        rel: 'assets/shot.png',
        type: 'change',
      });
    });
    expect(harness.read).not.toHaveBeenCalled();
    expect(container.querySelector('img[data-viewer="image"]')?.getAttribute('src')).toBe(
      'data:image/png;base64,BBBB'
    );
  });

  it('过大图片展示过大占位与定位入口，不弹通用失败提示', async () => {
    harness.readImage.mockResolvedValue({ ok: false, error: 'too-large' });
    await mount();
    await act(async () => harness.opener?.('huge.png'));

    expect(harness.addToast).not.toHaveBeenCalled();
    expect(container.querySelector('img[data-viewer="image"]')).toBeNull();
    expect(container.textContent).toContain('This file is too large to open in the editor.');
    const button = [...container.querySelectorAll('button')].find((el) =>
      el.textContent?.includes('Reveal in Finder')
    );
    expect(button).toBeDefined();
    await act(async () => button?.click());
    expect(harness.reveal).toHaveBeenCalledWith({
      conversationId: 'owner',
      projectId: 'project',
      rel: 'huge.png',
    });
  });

  it('readImage 返回不匹配 MIME 的 data URL 时拒绝渲染并提示失败', async () => {
    harness.readImage.mockResolvedValue({
      ok: true,
      dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=',
    });
    await mount();
    await act(async () => harness.opener?.('fake.png'));

    expect(container.querySelector('img[data-viewer="image"]')).toBeNull();
    expect(harness.addToast).toHaveBeenCalled();
  });

  it('SVG 默认以 img 预览并支持切换查看源码与切回预览', async () => {
    harness.listDir.mockResolvedValue({
      ok: true,
      entries: [{ name: 'logo.svg', kind: 'file' }],
    });
    harness.readImage.mockResolvedValue({
      ok: true,
      dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    });
    harness.read.mockResolvedValue({ ok: true, content: '<svg></svg>' });
    await mount();
    const button = [...container.querySelectorAll('button')].find((el) =>
      el.textContent?.includes('logo.svg')
    );
    await act(async () => button?.click());

    expect(harness.read).not.toHaveBeenCalled();
    const img = container.querySelector('img[data-viewer="image"]');
    expect(img?.getAttribute('src')).toBe('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=');

    await toggle('View Source');
    expect(harness.read).toHaveBeenCalledWith({
      conversationId: 'owner',
      projectId: 'project',
      rel: 'logo.svg',
    });
    expect(container.querySelector('[data-viewer="source"]')?.textContent).toBe('<svg></svg>');

    await toggle('Preview');
    expect(container.querySelector('img[data-viewer="image"]')?.getAttribute('src')).toBe(
      'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='
    );
  });

  it('带行号打开 SVG 直接进入源码并聚焦目标行，空/损坏 SVG 自动回退源码编辑', async () => {
    harness.read.mockResolvedValue({ ok: true, content: '<svg>\n  <rect />\n</svg>' });
    await mount();
    await act(async () => harness.opener?.('icon.svg', 2));
    expect(container.querySelector('[data-viewer="source"]')).not.toBeNull();
    expect(harness.editors.at(-1)?.focus).toHaveBeenCalledWith({ lineNumber: 2 });

    harness.readImage.mockResolvedValueOnce({ ok: false, error: 'unsupported' });
    harness.read.mockResolvedValueOnce({ ok: true, content: '' });
    await act(async () => harness.opener?.('empty.svg'));
    expect(container.querySelector('[data-viewer="source"]')).not.toBeNull();
    expect(harness.addToast).not.toHaveBeenCalled();
  });
});

it('隐藏 Dock 跳过时间线，显示后按最新写入、补页及快照刷新，文本流不重算文件指纹', async () => {
  const identity = { sessionId: 'owner', generation: 'g' };
  const current = () => useSessionsStore.getState().conversations.owner;
  const publish = (projection: SessionProjection) =>
    act(async () => {
      const owner: Conversation = {
        id: 'owner',
        projectId: 'project',
        createdAt: 1,
        started: true,
        spawning: false,
        title: '',
        ...projection,
      };
      useSessionsStore.setState({ conversations: { owner } });
    });
  const show = (visible: boolean) =>
    act(async () =>
      root.render(
        <>
          <FilesView conversationId="owner" projectId="project" visible={visible} />
          <ChangesView conversationId="owner" projectId="project" visible={visible} />
        </>
      )
    );
  const upsert = (index: number, message: Conversation['messages'][number]) =>
    publish(
      applyAgentEvent(current(), 'owner', {
        type: 'message-upsert',
        identity,
        seq: current().lastSeq + 1,
        index,
        message,
      })
    );
  const stream = async () => {
    for (let i = 1; i <= 50; i++)
      await upsert(4, { role: 'assistant', content: [{ type: 'text', text: 'a'.repeat(i) }] });
  };
  const change = (name: string, id: string): Conversation['messages'] => [
    {
      role: 'assistant',
      content: [{ type: 'toolCall', id, name, arguments: { path: 'README.md', content: 'new' } }],
    },
    { role: 'toolResult', toolName: name, toolCallId: id, content: [{ type: 'text', text: 'ok' }] },
  ];
  const reset = () => {
    harness.changes.mockClear();
    harness.read.mockClear();
    vi.mocked(buildTimeline).mockClear();
  };
  await publish({ ...emptyProjection, status: 'running', historyBaseIndex: 4 });
  reset();
  vi.mocked(completedEditWriteFingerprint).mockClear();
  await show(false);
  await stream();
  const [edit, result] = change('edit', 'e');
  await upsert(5, edit);
  await upsert(6, result);
  const [hiddenWrite, hiddenReceipt] = change('write', 'hidden');
  await upsert(7, hiddenWrite);
  await upsert(8, hiddenReceipt);
  expect.soft(completedEditWriteFingerprint).not.toHaveBeenCalled();
  expect.soft(buildTimeline).not.toHaveBeenCalled();
  expect.soft(harness.changes).toHaveBeenCalledTimes(1);
  await open(1, 'text');
  reset();
  harness.listDir.mockClear();
  await show(true);
  expect(harness.listDir).toHaveBeenCalledOnce();
  expect(harness.read).toHaveBeenCalledOnce();
  expect(harness.changes).toHaveBeenLastCalledWith('2');
  reset();
  await stream();
  expect(buildTimeline).not.toHaveBeenCalled();
  expect(harness.changes).not.toHaveBeenCalled();
  const [write, receipt] = change('write', 'w');
  await upsert(9, write);
  expect(harness.read).not.toHaveBeenCalled();
  await upsert(10, receipt);
  expect(harness.read).toHaveBeenCalledOnce();
  expect(harness.changes).toHaveBeenLastCalledWith('3');
  await publish(applyHistoryPage(current(), { baseIndex: 2, messages: change('write', 'older') }));
  expect(harness.read).toHaveBeenCalledTimes(2);
  expect(harness.changes).toHaveBeenLastCalledWith('4');
  await publish(
    applyAgentEvent(current(), 'owner', {
      type: 'snapshot',
      sessions: [
        { identity, status: 'running', messages: change('edit', 'replacement'), commands: [] },
      ],
    })
  );
  expect(harness.read).toHaveBeenCalledTimes(3);
  expect(harness.changes).toHaveBeenLastCalledWith('5');
  expect(completedEditWriteFingerprint).not.toHaveBeenCalled();
});
