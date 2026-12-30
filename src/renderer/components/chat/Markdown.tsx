import { chatBodyTypographyStyle, chatInlineCodeTypographyStyle } from '@shared/chatTypography';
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
import {
  Check,
  FolderOpen,
  Info,
  Lightbulb,
  type LucideIcon,
  MessageSquareWarning,
  OctagonAlert,
  Table2,
  TriangleAlert,
} from 'lucide-react';
import type { Root } from 'mdast';
import {
  createContext,
  lazy,
  type MouseEvent,
  memo,
  type ReactElement,
  type ReactNode,
  Suspense,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import ReactMarkdown, { type Components, defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { visit } from 'unist-util-visit';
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
import { CopyButton } from './CopyButton';
import { highlightNode } from './highlightQuery';
import { MarkdownImage, MediaUnder } from './MediaBlocks';
import { MermaidRenderer } from './MermaidRenderer';
import { type MarkdownChunks, splitMarkdownChunks } from './markdownChunks';
import { MarkdownLinkContext, type MarkdownLinkContextValue } from './markdownContext';
import { normalizeMathDelimiters, remarkMath } from './markdownMath';
import { MediaClaims, MediaClaimsContext } from './markdownMedia';
import { prefersReducedMotion } from './streamPacer';
import { createWordReveal, initialWordRevealState } from './streamWords';

// KaTeX、其样式与字体随首个公式懒加载，不进每条回复的渲染路径
const MathInlineLazy = lazy(() => import('./MathView').then((m) => ({ default: m.MathInline })));
const MathBlockLazy = lazy(() => import('./MathView').then((m) => ({ default: m.MathBlock })));

/** 文件名只用作纯文本标签，不将围栏元数据转成可点击的文件引用。 */
function parseFenceInfo(info?: string, meta?: unknown): { language?: string; filename?: string } {
  if (!info) return {};
  if (parsePluginFence(info)) return { language: info };
  const range = /^\d+:\d+:(.+)$/.exec(info);
  const path = range?.[1] ?? info;
  const ext = /\.(\w+)$/.exec(path)?.[1];
  if (range || ext) {
    const language = /(?:^|[/\\])Dockerfile$/i.test(path) ? 'dockerfile' : ext?.toLowerCase();
    return { language, filename: path };
  }
  const match =
    typeof meta === 'string' &&
    /(?:^|\s)(?:filename|title)=(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(meta);
  return {
    language: /^[\w+#-]+$/.test(info) ? info : undefined,
    filename: match ? (match[1] ?? match[2] ?? match[3]) : undefined,
  };
}

const ALERT_STYLES: Record<
  string,
  { label: string; icon: LucideIcon; surface: string; text: string }
> = {
  note: {
    label: 'Note',
    icon: Info,
    surface: 'border-info bg-info/[0.06] dark:bg-info/10',
    text: 'text-info',
  },
  tip: {
    label: 'Tip',
    icon: Lightbulb,
    surface: 'border-success bg-success/[0.06] dark:bg-success/10',
    text: 'text-success',
  },
  important: {
    label: 'Important',
    icon: MessageSquareWarning,
    surface: 'border-brand bg-brand/[0.06] dark:bg-brand/10',
    text: 'text-foreground [&_svg]:text-brand',
  },
  warning: {
    label: 'Warning',
    icon: TriangleAlert,
    surface: 'border-warning bg-warning/[0.06] dark:bg-warning/10',
    text: 'text-warning',
  },
  caution: {
    label: 'Caution',
    icon: OctagonAlert,
    surface: 'border-destructive bg-destructive/[0.06] dark:bg-destructive/10',
    text: 'text-destructive',
  },
};

/** GitHub alerts（> [!NOTE] 等）：摘掉标记文本，把类型标到 blockquote 的 data-alert */
function remarkGithubAlerts() {
  return (tree: Root) => {
    visit(tree, 'blockquote', (node) => {
      const first = node.children[0];
      if (first?.type !== 'paragraph') return;
      const text = first.children[0];
      if (text?.type !== 'text') return;
      const match = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i.exec(text.value);
      if (!match) return;
      text.value = text.value.slice(match[0].length);
      // 标记后正文为空时去掉空 text 节点
      if (!text.value) first.children.shift();
      const kind = match[1].toLowerCase();
      node.data = {
        ...node.data,
        hProperties: {
          ...node.data?.hProperties,
          'data-alert': kind,
          dataAlert: kind,
        },
      };
    });
  };
}

/** 仓库内文件路径判定（行内 code 渲染成 chip，聊天里点开 Files 面板，无链接上下文时复制）：需含目录分隔或 file.ext:line 形式 */
const FILE_PATH_RE =
  /^(?:[\w.@-]+\/)+[\w.@-]+\.\w{1,8}(?::\d+(?:-\d+)?)?$|^[\w.-]+\.\w{1,8}:\d+(?:-\d+)?$/;

const LIVE_PLUGINS = [remarkGfm, remarkGithubAlerts];
const REMARK_PLUGINS = [...LIVE_PLUGINS, remarkMath];

/** 导出给 Files 面板 Markdown 预览复用（`filePreviewMarkdown.tsx`），聊天渲染路径不受影响 */
export const MarkdownCtx = createContext<{
  text: string;
  streaming: boolean;
  searchQuery: string;
  activeNth: number;
  leafSlot?: { messageIndex: number; sessionId: string | null; entry: PluginSlotEntry } | null;
}>({ text: '', streaming: false, searchQuery: '', activeNth: -1 });

// 上下文定义在 markdownContext.ts（断开与 MarkdownMedia 的循环导入）；此处保持原有导出面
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

/** 模块级稳定引用：react-markdown 按组件类型协调子树，内联对象每帧都会拆掉 CodeBlock */
const headingStyle = { fontWeight: 'var(--chat-headings-weight, 600)' };
const headingSizeStyle = {
  fontSize: 'calc(1em * var(--chat-headings-scale, 1) * var(--chat-font-compensation, 1))',
};
const smallHeadingSizeStyle = {
  fontSize: 'calc(1em * var(--chat-small-heading-relative-scale, 1))',
};
const listClass =
  'my-2.5 space-y-1.5 pl-5 leading-[1.7] marker:text-muted-foreground first:mt-0 last:mb-0 [&_ul]:my-1 [&_ol]:my-1 [&_ul]:list-[circle] [&_li_li_ul]:list-[square] [&_li_li]:mb-0.5 [&_li_li:last-child]:mb-0';
export const markdownComponents: Components = {
  p: ({ children, node }) => {
    const { searchQuery, activeNth } = useContext(MarkdownCtx);
    return (
      <>
        <p className="my-2.5 leading-[1.7] first:mt-0 last:mb-0">
          {searchQuery.trim()
            ? highlightNode(children, searchQuery, activeNth, { n: 0 })
            : children}
        </p>
        <MediaUnder node={node} />
      </>
    );
  },
  a: MarkdownAnchor,
  img: MarkdownImage,
  strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
  input: ({ type, checked }) =>
    type === 'checkbox' ? (
      <span className="relative inline-flex size-[1em] align-[-0.12em]">
        <input
          type="checkbox"
          disabled
          readOnly
          checked={checked}
          className="size-full appearance-none rounded-[4px] border border-foreground/30 bg-muted/30 checked:border-brand checked:bg-brand"
        />
        {checked && (
          <Check
            aria-hidden="true"
            strokeWidth={3}
            className="pointer-events-none absolute inset-[10%] size-[80%] text-brand-foreground"
          />
        )}
      </span>
    ) : null,
  li: ({ children, node, className }) => (
    <li className={cn(className, className?.includes('task-list-item') && 'list-none')}>
      {children}
      <MediaUnder node={node} />
    </li>
  ),
  ul: ({ children, className }) => (
    <ul
      className={cn(
        listClass,
        className?.includes('contains-task-list') ? 'list-none pl-1' : 'list-disc',
        className
      )}
    >
      {children}
    </ul>
  ),
  ol: ({ children, start }) => (
    <ol start={start} className={cn(listClass, 'list-decimal marker:tabular-nums')}>
      {children}
    </ol>
  ),
  // 内层缩放保留宿主已有 h1-h3 的级别字号覆盖。
  h1: ({ children }) => (
    <h1
      className="mt-5 mb-2.5 text-base font-semibold leading-snug tracking-[-0.02em] first:mt-0"
      style={headingStyle}
    >
      <span style={headingSizeStyle}>{children}</span>
    </h1>
  ),
  h2: ({ children }) => (
    <h2
      className="mt-5 mb-2 text-base font-semibold leading-snug tracking-[-0.015em] first:mt-0"
      style={headingStyle}
    >
      <span style={headingSizeStyle}>{children}</span>
    </h2>
  ),
  h3: ({ children }) => (
    <h3
      className="mt-4 mb-1.5 text-sm font-semibold leading-snug tracking-[-0.01em] first:mt-0"
      style={headingStyle}
    >
      <span style={headingSizeStyle}>{children}</span>
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="mt-3 mb-1 font-semibold leading-snug first:mt-0" style={headingStyle}>
      <span style={smallHeadingSizeStyle}>{children}</span>
    </h4>
  ),
  h5: ({ children }) => (
    <h5
      className="mt-3 mb-1 text-[0.967em] font-semibold leading-snug first:mt-0"
      style={headingStyle}
    >
      <span style={smallHeadingSizeStyle}>{children}</span>
    </h5>
  ),
  h6: ({ children }) => (
    <h6
      className="mt-3 mb-1 text-[0.933em] font-semibold leading-snug text-muted-foreground first:mt-0"
      style={headingStyle}
    >
      <span style={smallHeadingSizeStyle}>{children}</span>
    </h6>
  ),
  blockquote: ({ children, node }) => {
    const { t } = useI18n();
    const props = node?.properties as Record<string, unknown> | undefined;
    const kind = String(props?.dataAlert ?? props?.['data-alert'] ?? '');
    const alert = ALERT_STYLES[kind];
    if (alert) {
      return (
        <blockquote
          className={cn(
            'my-3 rounded-r-[8px] border-l-[3px] px-3.5 py-2.5 first:mt-0 last:mb-0',
            alert.surface
          )}
        >
          <div
            className={cn(
              'mb-1 flex items-center gap-1.5 font-semibold leading-normal',
              alert.text
            )}
          >
            <alert.icon aria-hidden="true" className="size-[1.1em] shrink-0" />
            {t(alert.label)}
          </div>
          <div>{children}</div>
        </blockquote>
      );
    }
    return (
      <blockquote className="my-3 rounded-r-[8px] border-l-[3px] border-foreground/20 bg-muted/35 px-3.5 py-2.5 text-muted-foreground first:mt-0 last:mb-0 [&>:first-child]:mt-0 [&>:last-child]:mb-0">
        {children}
      </blockquote>
    );
  },
  code: ({ children, className }) => {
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
    return (
      <code
        style={chatInlineCodeTypographyStyle}
        className="mx-0.5 rounded-[5px] border border-border/50 bg-muted/70 px-1.5 py-px font-mono text-[calc(11rem/14)] [box-decoration-break:clone]"
      >
        {children}
      </code>
    );
  },
  pre: ({ node }) => {
    const { streaming } = useContext(MarkdownCtx);
    const codeNode = node?.children?.[0];
    const props =
      codeNode && 'properties' in codeNode
        ? (codeNode.properties as { className?: string[] })
        : undefined;
    const info = /language-(\S+)/.exec(props?.className?.join(' ') ?? '')?.[1];
    const textNode = codeNode && 'children' in codeNode ? codeNode.children?.[0] : undefined;
    const raw = textNode && 'value' in textNode ? String(textNode.value) : '';
    const source = raw.replace(/\n$/, '');
    const { language, filename } = parseFenceInfo(
      info,
      codeNode?.type === 'element' ? codeNode.data?.meta : undefined
    );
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
    const fallback = (
      <CodeBlock code={source} language={language} filename={filename} streaming={streaming} />
    );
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
  table: ({ children, node }) => {
    const { t } = useI18n();
    const { text, streaming } = useContext(MarkdownCtx);
    const start = node?.position?.start?.offset;
    const end = node?.position?.end?.offset;
    const raw = start !== undefined && end !== undefined ? text.slice(start, end) : null;
    return (
      <>
        <div className="my-3 min-w-0 max-w-full overflow-hidden rounded-[8px] border border-border/80 first:mt-0 last:mb-0">
          <div className="flex min-h-8 items-center gap-1.5 border-b border-border/60 bg-muted/30 px-2.5 text-[calc(12rem/14)] text-muted-foreground">
            <Table2 className="size-[1em]" aria-hidden="true" />
            {t('Table')}
            {raw && !streaming && (
              <CopyButton
                text={raw}
                className="ml-auto rounded-[6px] p-1.5 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring [.t-stream-live_&]:hidden"
              />
            )}
          </div>
          <div className="overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch]">
            <table
              style={{
                fontSize: 'calc(1em * var(--chat-table-relative-scale, 1))',
                fontWeight: 'var(--chat-table-weight, 400)',
              }}
              className="w-max min-w-full border-collapse leading-[1.6] tabular-nums [&_thead]:bg-muted/50 [&_tbody_tr:hover]:bg-muted/30 [&_tbody_tr:last-child_td]:border-b-0"
            >
              {children}
            </table>
          </div>
        </div>
        <MediaUnder node={node} />
      </>
    );
  },
  th: ({ children, style }) => (
    <th
      style={{ ...style, fontWeight: 'var(--chat-table-header-weight, 500)' }}
      className="max-w-md min-w-16 border-b border-border px-3 py-2 text-left text-[calc(13em/14)] font-medium whitespace-normal break-words"
    >
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td
      style={style}
      className="max-w-md min-w-16 border-b border-border/50 px-3 py-2 align-top whitespace-normal break-words"
    >
      {children}
    </td>
  ),
  hr: () => <hr className="my-5 border-border/60" />,
};

/**
 * 流式增量渲染：长回复切成 settled 前缀块 + live 尾块，每次 token 到达只重解析尾块。
 * 文本只增长时 settled 块原样复用（memo 挡住重渲染），DOM 与滚动高度保持稳定。
 */
function MarkdownStream({
  text,
  streaming,
  searchQuery,
  activeNth,
  urlTransform,
}: {
  text: string;
  streaming: boolean;
  searchQuery: string;
  activeNth: number;
  urlTransform: (value: string, key: string) => string;
}) {
  const previous = useRef<MarkdownChunks>(undefined);
  const current = useMemo(() => splitMarkdownChunks(text, previous.current), [text]);
  useLayoutEffect(() => {
    previous.current = current;
  }, [current]);
  return (
    <>
      {current.chunks.map((chunk, i) => (
        <MarkdownChunk
          // biome-ignore lint/suspicious/noArrayIndexKey: 按位置是刻意的——尾块 settle 时留在原索引，其已渲染的块不重建
          key={i}
          text={chunk}
          fence={streaming && i === current.chunks.length - 1 ? current.openFence : undefined}
          live={streaming && i === current.chunks.length - 1}
          searchQuery={searchQuery}
          activeNth={activeNth}
          urlTransform={urlTransform}
        />
      ))}
    </>
  );
}

/** 选中时维持包装边界。Chrome 在修改纯文本或定稿删除 span 时仍可能折叠选区，
 * 仅当原文前缀没变时，按 UTF-16 偏移在提交后恢复这两个端点。 */
function captureSelection(container: HTMLElement | null) {
  if (!container) return;
  const selection = window.getSelection?.();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return;
  if (!selection.getRangeAt(0).intersectsNode(container)) return;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  if (!anchorNode || !focusNode) return;

  const capture = (node: Node, offset: number) => {
    if (!container.contains(node)) return () => (node.isConnected ? { node, offset } : null);
    const range = document.createRange();
    range.selectNodeContents(container);
    range.setEnd(node, offset);
    const prefix = range.toString();
    return () => {
      if (!container.textContent?.startsWith(prefix)) return null;
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      let remaining = prefix.length;
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const length = text.textContent?.length ?? 0;
        if (remaining <= length) return { node: text, offset: remaining };
        remaining -= length;
      }
      return null;
    };
  };
  const anchor = capture(anchorNode, anchorOffset);
  const focus = capture(focusNode, focusOffset);
  return () => {
    if (
      anchorNode.isConnected &&
      focusNode.isConnected &&
      selection.anchorNode === anchorNode &&
      selection.anchorOffset === anchorOffset &&
      selection.focusNode === focusNode &&
      selection.focusOffset === focusOffset
    )
      return;
    const a = anchor();
    const f = focus();
    if (a && f) selection.setBaseAndExtent(a.node, a.offset, f.node, f.offset);
  };
}

/** 以提交后的文本长度为揭示起点。搜索、减弱动效、定稿只关闭变换，始终复用组件树。 */
const MarkdownChunk = memo(function MarkdownChunk({
  text,
  fence,
  live,
  searchQuery,
  activeNth,
  urlTransform,
}: {
  text: string;
  fence?: MarkdownChunks['openFence'];
  live: boolean;
  searchQuery: string;
  activeNth: number;
  urlTransform: (value: string, key: string) => string;
}) {
  const normalized = useMemo(() => (live ? text : normalizeMathDelimiters(text)), [text, live]);
  const ctx = useMemo(
    () => ({ text: normalized, streaming: live, searchQuery, activeNth, leafSlot: null }),
    [normalized, live, searchQuery, activeNth]
  );
  // 仅解析开围栏行及其前文，把缓存值填回同一个 code 节点。保留原有语言、
  // 文件名、插件和 pre 组件映射，闭合或定稿后自然恢复完整解析。
  const plugins = useMemo(() => {
    if (!live) return REMARK_PLUGINS;
    if (!fence) return LIVE_PLUGINS;
    return [
      ...LIVE_PLUGINS,
      () => (tree: Root) => {
        const code = tree.children.at(-1);
        if (code?.type === 'code') code.value = fence.value;
      },
    ];
  }, [live, fence]);
  const container = useRef<HTMLDivElement>(null);
  const committed = useRef(initialWordRevealState());
  const next = { ...committed.current };
  const reveal = live && !searchQuery.trim() && !prefersReducedMotion();
  const restoreSelection = captureSelection(container.current);
  useLayoutEffect(() => {
    committed.current = { ...next, shown: next.count };
    restoreSelection?.();
  });
  return (
    <MarkdownCtx.Provider value={ctx}>
      <div
        ref={container}
        className="markdown-chunk not-first:mt-2.5"
        data-stream-tail={live ? '' : undefined}
      >
        <ReactMarkdown
          remarkPlugins={plugins}
          rehypePlugins={[() => createWordReveal(next, reveal, !!restoreSelection)]}
          components={markdownComponents}
          urlTransform={urlTransform}
        >
          {fence?.header ?? normalized}
        </ReactMarkdown>
      </div>
    </MarkdownCtx.Provider>
  );
});

/** assistant 正文的 markdown 渲染，样式内联为 Tailwind（项目未引入 typography 插件） */
function MarkdownView({
  text,
  streaming = false,
  searchQuery = '',
  activeNth = -1,
  leafSlot = null,
}: {
  text: string;
  streaming?: boolean;
  searchQuery?: string;
  activeNth?: number;
  leafSlot?: { messageIndex: number; sessionId: string | null; entry: PluginSlotEntry } | null;
}) {
  const linkContext = useContext(MarkdownLinkContext);
  const allowLocalMarkdownLinks = linkContext !== null;
  // 流结束后保留分块树；直接打开历史或提供插件叶节点时使用整篇偏移。
  const hasStreamed = useRef(false);
  useLayoutEffect(() => {
    if (streaming) hasStreamed.current = true;
  }, [streaming]);
  const chunked = (streaming || hasStreamed.current) && !leafSlot;
  // 分块前保留原文，定稿块自行归一化，避免每次追加都重扫历史。
  const normalized = useMemo(
    () => (chunked || streaming ? text : normalizeMathDelimiters(text)),
    [text, chunked, streaming]
  );
  const ctx = useMemo(
    () => ({ text: normalized, streaming, searchQuery, activeNth, leafSlot }),
    [normalized, streaming, searchQuery, activeNth, leafSlot]
  );
  const urlTransform = useMemo(
    () => (value: string, key: string) => markdownUrlTransform(value, key, allowLocalMarkdownLinks),
    [allowLocalMarkdownLinks]
  );
  // 每条消息一份图片挂载权登记：同路径只在首个提到的块下展示一次
  const [claims] = useState(() => new MediaClaims());
  return (
    <MediaClaimsContext.Provider value={claims}>
      <MarkdownCtx.Provider value={ctx}>
        <div
          data-chat-typography=""
          style={chatBodyTypographyStyle}
          className={streaming ? 't-stream-live' : undefined}
        >
          {chunked ? (
            <MarkdownStream
              text={normalized}
              streaming={streaming}
              searchQuery={searchQuery}
              activeNth={activeNth}
              urlTransform={urlTransform}
            />
          ) : (
            <ReactMarkdown
              remarkPlugins={streaming ? LIVE_PLUGINS : REMARK_PLUGINS}
              components={leafSlot ? leafMarkdownComponents : markdownComponents}
              urlTransform={urlTransform}
            >
              {normalized}
            </ReactMarkdown>
          )}
        </div>
      </MarkdownCtx.Provider>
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
