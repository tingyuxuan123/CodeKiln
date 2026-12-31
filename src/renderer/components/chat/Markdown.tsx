import { chatInlineCodeTypographyStyle } from '@shared/chatTypography';
import { openCitationGestureKey } from '@shared/fileCitationGesture';
import {
  classifyFileReference,
  externalCitationPath,
  parseMarkdownHttpUrl,
  splitFileLineRef,
  toWorkspaceRelativePath,
} from '@shared/markdownLinks';
import { previewImageMime } from '@shared/markdownPreviewImage';
import { isBuiltinToolEnabledForProject } from '@shared/types/builtinTools';
import type { Element } from 'hast';
import { FolderOpen } from 'lucide-react';
import {
  lazy,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  Suspense,
  useContext,
  useMemo,
  useState,
} from 'react';
import { type Components, defaultUrlTransform } from 'react-markdown';
import { revealLabel } from '@/components/sidepanel/fileTreeMenu';
import { WorkspaceImagePreview } from '@/components/sidepanel/WorkspaceImagePreview';
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuPopup,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { addToast } from '@/components/ui/toast';
import { useI18n } from '@/i18n';
import {
  openSidePanelBrowserUrl,
  openSidePanelFile,
  openSidePanelFileCitation,
} from '@/lib/sidePanelDock';
import { cn } from '@/lib/utils';
import { type PluginSlotEntry, parsePluginFence, pluginMessageLeaf } from '@/plugins/registry';
import { PluginBlock, PluginMessageLeaf } from '@/plugins/slots';
import { usePluginSlotsVersion } from '@/plugins/usePluginSlots';
import { useSessionsStore } from '@/stores/sessions';
import { useSettingsStore } from '@/stores/settings';
import { CodeBlock } from './CodeBlock';
import {
  createMarkdownComponents,
  InlineCode,
  MarkdownBody,
  MarkdownCtx,
  type MarkdownTextProps,
} from './MarkdownBody';

import { MarkdownImage, MediaUnder } from './MediaBlocks';
import { MermaidRenderer } from './MermaidRenderer';
import { MarkdownLinkContext, type MarkdownLinkContextValue } from './markdownContext';
import { MediaClaims, MediaClaimsContext } from './markdownMedia';

// KaTeX、其样式与字体随首个公式懒加载，不进每条回复的渲染路径
const MathInlineLazy = lazy(() => import('./MathView').then((m) => ({ default: m.MathInline })));
const MathBlockLazy = lazy(() => import('./MathView').then((m) => ({ default: m.MathBlock })));

/** 仓库内文件路径判定（行内 code 渲染成 chip，聊天里点开 Files 面板，无链接上下文时复制）：需含目录分隔或 file.ext:line 形式 */
const FILE_PATH_RE =
  /^(?:[\w.@-]+\/)+[\w.@-]+\.\w{1,8}(?::\d+(?:-\d+)?)?$|^[\w.-]+\.\w{1,8}:\d+(?:-\d+)?$/;

// 上下文定义在 markdownContext.ts（断开与 MarkdownMedia 的循环导入）；此处保持原有导出面
export { MarkdownCtx } from './MarkdownBody';
export { MarkdownLinkContext, type MarkdownLinkContextValue } from './markdownContext';

function revealErrorDescription(error: string, t: (key: string) => string): string {
  switch (error) {
    case 'invalid-path':
      return t('The link is outside the current workspace.');
    case 'unsupported':
      return t('This link is not available on the local computer.');
    case 'unavailable':
      return t('The linked file or folder is unavailable.');
    case 'citation-unavailable':
      return t('This file citation could not be found in the saved conversation.');
    case 'protected-path':
      return t('This protected file cannot be opened from chat.');
    case 'user-action-required':
      return t('Click the file link to open it.');
    case 'unsupported-viewer':
      return t('This file format cannot be previewed inside CodeKiln.');
    case 'too-large':
      return t('The image is too large to preview.');
    case 'invalid-application':
      return t('The selected application path is invalid.');
    case 'application-unavailable':
      return t('VS Code is unavailable. Install it or select another application.');
    default:
      return error;
  }
}

async function openFileLinkContext(
  context: MarkdownLinkContextValue,
  file: string,
  itemId: string,
  t: (key: string) => string
): Promise<void> {
  try {
    const rel = toWorkspaceRelativePath(file, context.cwd);
    if (rel === null) throw new Error('invalid-path');
    const result = await window.electronAPI.workspaceFiles.openContext({
      conversationId: context.conversationId,
      projectId: context.projectId,
      rel,
      itemId,
    });
    if (!result.ok) throw new Error(result.error);
  } catch (error: unknown) {
    addToast({
      type: 'error',
      title: t('Could not open local file link'),
      description: revealErrorDescription(
        error instanceof Error ? error.message : String(error),
        t
      ),
    });
  }
}

function FileLinkContextMenu({
  context,
  file,
  extra,
  children,
}: {
  context: MarkdownLinkContextValue | null;
  file: string;
  extra?: ReactNode;
  children: ReactElement;
}) {
  const { t } = useI18n();
  const configured = useSettingsStore((state) => state.contextMenuOpen);
  const ssh = useSshProject(context);
  const items = context
    ? configured.filter((item) => item.enabled && !(ssh && item.target === 'reveal'))
    : [];
  if (items.length === 0 && !extra) return children;
  return (
    <ContextMenu>
      <ContextMenuTrigger render={children} onContextMenu={(event) => event.stopPropagation()} />
      <ContextMenuPopup className="min-w-48">
        {extra}
        {items.map((item) => {
          const name =
            item.target === 'application'
              ? (item.applicationPath.split(/[/\\]/).at(-1) ?? item.applicationPath).replace(
                  /\.(?:exe|app)$/i,
                  ''
                )
              : 'VS Code';
          return (
            <ContextMenuItem
              key={item.id}
              closeOnClick
              onClick={() => context && void openFileLinkContext(context, file, item.id, t)}
            >
              {item.target === 'reveal' ? t(revealLabel()) : t('Open in {{app}}', { app: name })}
            </ContextMenuItem>
          );
        })}
      </ContextMenuPopup>
    </ContextMenu>
  );
}

/** `[`path`](path)` 形式：链接只含一段 inline code 时取其文本，用于把定位按钮并入代码框 */
function soleInlineCodeText(node: unknown): string | null {
  const kids = (node as { children?: unknown[] } | undefined)?.children;
  if (kids?.length !== 1) return null;
  const code = kids[0] as { tagName?: string; children?: { type?: string; value?: unknown }[] };
  const text = code.tagName === 'code' && code.children?.length === 1 ? code.children[0] : null;
  return text?.type === 'text' && typeof text.value === 'string' ? text.value : null;
}

function useSshProject(context: MarkdownLinkContextValue | null) {
  return useSettingsStore(
    (state) =>
      context !== null &&
      state.projects.some((project) => project.id === context.projectId && project.kind === 'ssh')
  );
}

/** Worktree IPC continues to receive only relative paths; citation IPC receives only an identifier. */
function useLocalFileOpen(path: string | null, line?: number, allowCitation = false) {
  const { t } = useI18n();
  const linkContext = useContext(MarkdownLinkContext);
  const ssh = useSshProject(linkContext);
  const [imagePreview, setImagePreview] = useState<{ rel: string; dataUrl: string } | null>(null);
  const rel = linkContext && path !== null ? toWorkspaceRelativePath(path, linkContext.cwd) : null;
  const external =
    allowCitation && !ssh && rel === null && path !== null ? externalCitationPath(path) : null;

  const fail = (error: string) => {
    addToast({
      type: 'error',
      title: t('Could not open local file link'),
      description: revealErrorDescription(error, t),
    });
  };

  const openLocal = async (reveal: boolean) => {
    if (!linkContext || path === null || (reveal && ssh)) return;
    if (rel == null) {
      if (!external) {
        fail(ssh ? 'unsupported' : 'invalid-path');
        return;
      }
      try {
        const result = await window.electronAPI.workspaceFiles.openCitation({
          conversationId: linkContext.conversationId,
          projectId: linkContext.projectId,
          path: external,
          action: reveal ? 'reveal' : 'preview',
        });
        if (!result.ok) fail(result.error);
        else if (!reveal && result.target === 'text') {
          openSidePanelFileCitation(linkContext.conversationId, result.citationId, {
            path: result.path,
            content: result.content,
            revision: result.revision,
            line,
          });
        }
      } catch {
        fail('unavailable');
      }
      return;
    }
    if (!reveal && line) {
      openSidePanelFile(linkContext.conversationId, rel, line);
      return;
    }
    const req = {
      conversationId: linkContext.conversationId,
      projectId: linkContext.projectId,
      rel,
    };
    try {
      if (reveal) {
        const result = await window.electronAPI.workspaceFiles.reveal(req);
        if (!result.ok) fail(result.error);
        return;
      }
      const result = await window.electronAPI.workspaceFiles.open(req);
      if (!result.ok) {
        fail(result.error);
        return;
      }
      if (result.target === 'handled') return;
      if (result.viewer === 'image') {
        const mime = previewImageMime(result.rel);
        if (!mime) {
          fail('unsupported-viewer');
          return;
        }
        const image = await window.electronAPI.workspaceFiles.readImage({
          ...req,
          rel: result.rel,
        });
        if (!image.ok) {
          fail(image.error);
          return;
        }
        const prefix = `data:${mime};base64,`;
        if (
          !image.dataUrl.startsWith(prefix) ||
          !/^[A-Za-z0-9+/=]+$/.test(image.dataUrl.slice(prefix.length))
        ) {
          fail('unsupported-viewer');
          return;
        }
        setImagePreview({ rel: result.rel, dataUrl: image.dataUrl });
      } else if (result.viewer === 'markdown') {
        openSidePanelFile(linkContext.conversationId, result.rel, undefined, 'markdown');
      } else {
        openSidePanelFile(linkContext.conversationId, result.rel);
      }
    } catch (error: unknown) {
      fail(error instanceof Error ? error.message : String(error));
    }
  };

  const preview = (
    <WorkspaceImagePreview image={imagePreview} onClose={() => setImagePreview(null)} />
  );
  return { linkContext, openLocal, preview, ssh, external };
}

/** 卡片的越界路径仅可复制，不扩大工作区权限，也不导航到磁盘 URL。 */
export function LocalFileTrigger({ path, children }: { path: string; children: ReactElement }) {
  const { t } = useI18n();
  // mention 是磁盘路径而非 URL：不能解码 %20，也不能截掉文件名内的 # / ?。
  const reference = /^(.*)#L([1-9]\d*)(?:-L[1-9]\d*)?$/.exec(path);
  const candidate = reference ? reference[1] : path;
  const line =
    reference && Number.isSafeInteger(Number(reference[2])) ? Number(reference[2]) : undefined;
  const protocol = /^[a-z][a-z\d+.-]*:/i.test(candidate) && !/^[a-z]:[\\/]/i.test(candidate);
  const file = protocol || candidate.includes('\0') ? null : candidate;
  const { linkContext, openLocal, preview, ssh } = useLocalFileOpen(file, line);
  const revealConfigured = useSettingsStore((state) =>
    state.contextMenuOpen.some((item) => item.enabled && item.target === 'reveal')
  );
  const inWorkspace =
    linkContext !== null &&
    file !== null &&
    toWorkspaceRelativePath(file, linkContext.cwd) !== null;
  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(path);
      addToast({ type: 'success', title: t('Copied') });
    } catch (error: unknown) {
      addToast({
        type: 'error',
        title: t('Copy failed'),
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };
  const extra = (
    <>
      {inWorkspace && !ssh && !revealConfigured && (
        <ContextMenuItem closeOnClick onClick={() => void openLocal(true)}>
          {t(revealLabel())}
        </ContextMenuItem>
      )}
      <ContextMenuItem closeOnClick onClick={() => void copyPath()}>
        {t('Copy Path')}
      </ContextMenuItem>
    </>
  );
  return (
    <>
      <FileLinkContextMenu
        context={inWorkspace ? linkContext : null}
        file={file ?? path}
        extra={extra}
      >
        <span
          role={inWorkspace ? 'link' : undefined}
          tabIndex={inWorkspace ? 0 : undefined}
          className={inWorkspace ? 'cursor-pointer' : undefined}
          onClick={() => {
            if (inWorkspace) void openLocal(false);
          }}
          onKeyDown={(event) => {
            if (inWorkspace && event.key === 'Enter') {
              event.preventDefault();
              void openLocal(false);
            }
          }}
        >
          {children}
        </span>
      </FileLinkContextMenu>
      {preview}
    </>
  );
}

function MarkdownAnchor({
  children,
  href,
  node,
}: {
  children?: ReactNode;
  href?: string;
  node?: unknown;
}) {
  const { t } = useI18n();
  const { classification, line } = classifyFileReference(href ?? '');
  const { linkContext, openLocal, preview, ssh, external } = useLocalFileOpen(
    classification.kind === 'local' ? classification.path : null,
    line,
    true
  );
  const browserEnabled = useSettingsStore(
    (state) =>
      state.openLinksInBuiltinBrowser === true &&
      isBuiltinToolEnabledForProject(
        state.disabledBuiltinTools,
        state.projects,
        linkContext?.projectId,
        'browser'
      )
  );
  const hasConversation = useSessionsStore(
    (state) =>
      linkContext !== null &&
      state.conversations[linkContext.conversationId]?.projectId === linkContext.projectId
  );
  const local = classification.kind === 'local' && linkContext !== null;
  const codeText = local ? soleInlineCodeText(node) : null;
  const citationGesture = (action: 'preview' | 'reveal') =>
    linkContext && external
      ? {
          'data-file-citation-action': 'open',
          'data-file-citation-key': openCitationGestureKey({
            conversationId: linkContext.conversationId,
            projectId: linkContext.projectId,
            path: external,
            action,
          }),
          ...(action === 'preview' ? { title: external } : {}),
        }
      : {};

  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (classification.kind === 'external') {
      // 保留 Cmd/Ctrl、其它修饰键及非主键点击的原有系统浏览器行为。
      if (
        !browserEnabled ||
        !hasConversation ||
        !linkContext ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const url = parseMarkdownHttpUrl(href ?? '');
      if (!url) return;
      event.preventDefault();
      void openSidePanelBrowserUrl(linkContext.conversationId, url).catch((error: unknown) => {
        addToast({
          type: 'error',
          title: t('Could not open link in built-in browser'),
          description: error instanceof Error ? error.message : String(error),
        });
      });
      return;
    }
    event.preventDefault();
    if (local) void openLocal(false);
  };

  const anchorElement = (
    <a
      {...citationGesture('preview')}
      href={classification.kind === 'external' ? href || undefined : undefined}
      className={cn(
        // chip 内（`[`path`](path)`）已经是可点控件，颜色和常态下划线会让一行里的路径结成色块
        codeText !== null
          ? 'text-inherit no-underline transition-colors hover:text-brand'
          : 'text-brand underline decoration-brand/40 underline-offset-2 transition-colors hover:decoration-brand',
        local && 'cursor-pointer break-all'
      )}
      role={local ? 'link' : undefined}
      tabIndex={local ? 0 : undefined}
      {...(classification.kind === 'external' ? { target: '_blank', rel: 'noreferrer' } : {})}
      onClick={onClick}
      onKeyDown={(event) => {
        if (local && event.key === 'Enter') {
          event.preventDefault();
          void openLocal(false);
        }
      }}
    >
      {codeText ?? children}
    </a>
  );
  if (!local || classification.kind !== 'local' || !linkContext) return anchorElement;
  const anchor = (
    <FileLinkContextMenu
      context={external ? null : linkContext}
      file={classification.path}
      extra={
        external ? (
          <ContextMenuItem
            {...citationGesture('reveal')}
            closeOnClick
            onClick={() => void openLocal(true)}
          >
            {t(revealLabel())}
          </ContextMenuItem>
        ) : undefined
      }
    >
      {anchorElement}
    </FileLinkContextMenu>
  );

  if (codeText !== null) {
    return (
      <span
        style={chatInlineCodeTypographyStyle}
        className="mx-0.5 inline-flex max-w-full items-center gap-0.5 rounded-[5px] border border-border/60 bg-muted/70 py-px pr-0.5 pl-1 align-baseline font-mono text-[calc(11rem/14)]"
      >
        {anchor}
        {!ssh && (
          <button
            {...citationGesture('reveal')}
            type="button"
            className="inline-flex shrink-0 rounded-[3px] p-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
            aria-label={t(revealLabel())}
            title={t(revealLabel())}
            onClick={() => void openLocal(true)}
          >
            <FolderOpen className="h-3 w-3" />
          </button>
        )}
        {preview}
      </span>
    );
  }

  return (
    <span className="inline">
      {anchor}
      {!ssh && (
        <button
          {...citationGesture('reveal')}
          type="button"
          className="ml-1 inline-flex rounded p-0.5 align-middle text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label={t(revealLabel())}
          title={t(revealLabel())}
          onClick={() => void openLocal(true)}
        >
          <FolderOpen className="h-3.5 w-3.5" />
        </button>
      )}
      {preview}
    </span>
  );
}

/**
 * 在保留 react-markdown 默认安全协议过滤的基础上，仅放行待点击的本地链接。
 *
 * Preserve react-markdown's default safe-protocol filter and only additionally allow local links that are handled on click.
 */
export function markdownUrlTransform(value: string, key?: string, allowLocal = true): string {
  const transformed = defaultUrlTransform(value);
  if (transformed || (key !== 'href' && key !== 'src')) return transformed;
  return allowLocal && classifyFileReference(value).classification.kind === 'local' ? value : '';
}

export const markdownComponents: Components = createMarkdownComponents({
  anchor: MarkdownAnchor,
  image: MarkdownImage,
  MediaUnder,
  pluginFence: (info) => parsePluginFence(info) !== null,
  inlineCode: ({ children, className }) => {
    const { t } = useI18n();
    const linkContext = useContext(MarkdownLinkContext);
    const value = typeof children === 'string' ? children : '';
    // 行内公式（remarkMath 标记）：懒加载 KaTeX，加载期先显示源码
    if (className?.includes('language-math')) {
      const display = className.includes('language-math-display');
      return (
        <Suspense fallback={<code style={chatInlineCodeTypographyStyle}>{value}</code>}>
          <MathInlineLazy tex={value} display={display} />
        </Suspense>
      );
    }
    if (value && FILE_PATH_RE.test(value)) {
      const { path, line } = splitFileLineRef(value);
      const onClick = () => {
        if (!linkContext) {
          void navigator.clipboard.writeText(path);
          return;
        }
        const rel = toWorkspaceRelativePath(path, linkContext.cwd);
        if (!rel) {
          addToast({
            type: 'error',
            title: t('Could not open local file link'),
            description: t('The link is outside the current workspace.'),
          });
          return;
        }
        openSidePanelFile(linkContext.conversationId, rel, line);
      };
      const chip = (
        <button
          type="button"
          data-slot="inline-file-chip"
          onClick={onClick}
          title={value}
          style={chatInlineCodeTypographyStyle}
          className="mx-0.5 inline-flex max-w-full items-center rounded-[5px] border border-border/60 bg-muted/70 px-1 py-px align-baseline font-mono text-[calc(11rem/14)] text-foreground transition-colors hover:bg-muted hover:text-brand"
        >
          <span className="truncate">{value}</span>
        </button>
      );
      return linkContext ? (
        <FileLinkContextMenu context={linkContext} file={path}>
          {chip}
        </FileLinkContextMenu>
      ) : (
        chip
      );
    }
    return <InlineCode>{children}</InlineCode>;
  },
  renderFence: ({ info, language, source, streaming, fallback }) => {
    // 扩展名只用于高亮；文件片段即使叫 foo.math 或 foo.mermaid 也应保留源码。
    if (info === 'math' && !streaming) {
      return (
        <Suspense fallback={<CodeBlock code={source} language={undefined} streaming={streaming} />}>
          <MathBlockLazy tex={source} />
        </Suspense>
      );
    }
    if (info?.toLowerCase() === 'mermaid') {
      return <MermaidRenderer code={source} streaming={streaming} />;
    }
    // 插件代码块：语言标记形如 `pluginId:lang`，只有该插件已启用并注册时才接管渲染。
    const fence = language ? parsePluginFence(language) : null;
    return fence ? (
      <PluginBlock
        pluginId={fence.pluginId}
        lang={fence.lang}
        source={source}
        streaming={streaming}
        fallback={fallback}
      />
    ) : (
      fallback
    );
  },
});

function MarkdownView({
  leafSlot = null,
  ...props
}: MarkdownTextProps & {
  leafSlot?: { messageIndex: number; sessionId: string | null; entry: PluginSlotEntry } | null;
}) {
  const allowLocalMarkdownLinks = useContext(MarkdownLinkContext) !== null;
  const urlTransform = useMemo(
    () => (value: string, key: string) => markdownUrlTransform(value, key, allowLocalMarkdownLinks),
    [allowLocalMarkdownLinks]
  );
  // 每条消息一份图片挂载权登记：同路径只在首个提到的块下展示一次
  const [claims] = useState(() => new MediaClaims());
  return (
    <MediaClaimsContext.Provider value={claims}>
      <MarkdownBody
        {...props}
        leafSlot={leafSlot}
        math
        components={leafSlot ? leafMarkdownComponents : markdownComponents}
        urlTransform={urlTransform}
      />
    </MediaClaimsContext.Provider>
  );
}
function LeafAddon({ node }: { node?: Element }) {
  const { text, streaming, leafSlot } = useContext(MarkdownCtx);
  if (!leafSlot) return null;
  const children = node?.children ?? [];
  const blockAt = children.findIndex(
    (child) =>
      child.type === 'element' &&
      [
        'p',
        'ul',
        'ol',
        'pre',
        'table',
        'blockquote',
        'div',
        'li',
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
      ].includes(child.tagName)
  );
  const inline = blockAt < 0 ? children : children.slice(0, blockAt);
  const start = inline[0]?.position?.start.offset;
  const end = inline.at(-1)?.position?.end.offset;
  if (start == null || end == null) return null;
  const source = text.slice(start, end);
  if (!source.trim()) return null;
  const final = !streaming || (node?.position?.end.offset ?? end) < text.trimEnd().length;
  return (
    <div className="empty:hidden whitespace-normal">
      <PluginMessageLeaf
        {...leafSlot}
        source={source}
        final={final}
        Markdown={LeafTranslationMarkdown}
      />
    </div>
  );
}
function LeafTranslationMarkdown({ text }: { text: string }) {
  return <MarkdownView text={text} />;
}
/** Keep all fork rendering/link behavior, adding only leaf addons to the existing elements. */
const leafMarkdownComponents: Components = { ...markdownComponents };
const leafComponentMap = leafMarkdownComponents as Record<
  string,
  React.ComponentType<Record<string, unknown>>
>;
for (const tag of ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'th', 'td'] as const) {
  const Base = markdownComponents[tag] as React.ComponentType<Record<string, unknown>>;
  leafComponentMap[tag] = (
    props: Record<string, unknown> & { node?: Element; children?: ReactNode }
  ) => {
    if (tag === 'li' || tag === 'th' || tag === 'td') {
      const Tag = tag;
      return Base ? (
        <Base {...props}>
          {props.children}
          <LeafAddon node={props.node} />
        </Base>
      ) : (
        <Tag>
          {props.children}
          <LeafAddon node={props.node} />
        </Tag>
      );
    }
    return (
      <>
        {Base ? <Base {...props} /> : null}
        <LeafAddon node={props.node} />
      </>
    );
  };
}
function MarkdownLeafHost({
  leaf,
  ...props
}: {
  text: string;
  streaming?: boolean;
  searchQuery?: string;
  activeNth?: number;
  leaf: { messageIndex: number; sessionId: string | null };
}) {
  usePluginSlotsVersion();
  const entry = pluginMessageLeaf();
  const leafSlot = useMemo(
    () => (entry ? { messageIndex: leaf.messageIndex, sessionId: leaf.sessionId, entry } : null),
    [entry, leaf.messageIndex, leaf.sessionId]
  );
  return <MarkdownView {...props} leafSlot={leafSlot} />;
}
export function Markdown({
  leaf,
  ...props
}: {
  text: string;
  streaming?: boolean;
  searchQuery?: string;
  activeNth?: number;
  leaf?: { messageIndex: number; sessionId: string | null };
}) {
  return leaf ? <MarkdownLeafHost {...props} leaf={leaf} /> : <MarkdownView {...props} />;
}
