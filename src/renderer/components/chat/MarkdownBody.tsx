import { chatBodyTypographyStyle, chatInlineCodeTypographyStyle } from '@shared/chatTypography';
import {
  Check,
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
  type ComponentType,
  createContext,
  memo,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
} from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { visit } from 'unist-util-visit';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import type { PluginSlotEntry } from '@/plugins/registry';
import { CodeBlock } from './CodeBlock';
import { CopyButton } from './CopyButton';
import { highlightNode } from './highlightQuery';
import { type MarkdownChunks, splitMarkdownChunks } from './markdownChunks';
import { normalizeMathDelimiters, remarkMath } from './markdownMath';
import { prefersReducedMotion } from './streamPacer';
import { createWordReveal, initialWordRevealState } from './streamWords';

/** 文件名只用作纯文本标签，不将围栏元数据转成可点击的文件引用。 */
function parseFenceInfo(
  info?: string,
  meta?: unknown,
  pluginFence?: MarkdownHost['pluginFence']
): { language?: string; filename?: string } {
  if (!info) return {};
  if (pluginFence?.(info)) return { language: info };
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
interface MarkdownHost {
  anchor: NonNullable<Components['a']>;
  image: NonNullable<Components['img']>;
  MediaUnder?: ComponentType<{ node?: unknown }>;
  inlineCode?: Components['code'];
  pluginFence?(info: string): boolean;
  renderFence?(props: {
    info?: string;
    language?: string;
    source: string;
    streaming: boolean;
    fallback: ReactNode;
  }): ReactNode;
}

export function InlineCode({ children }: { children?: ReactNode }) {
  return (
    <code
      style={chatInlineCodeTypographyStyle}
      className="mx-0.5 rounded-[5px] border border-border/50 bg-muted/70 px-1.5 py-px font-mono text-[calc(11rem/14)] [box-decoration-break:clone]"
    >
      {children}
    </code>
  );
}

/** Bind host capabilities once, not per token. No workspace, action or media fallback. */
export function createMarkdownComponents({
  anchor,
  image,
  MediaUnder = () => null,
  inlineCode = InlineCode,
  pluginFence,
  renderFence,
}: MarkdownHost): Components {
  return {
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
    a: anchor,
    img: image,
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
    code: inlineCode,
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
        codeNode?.type === 'element' ? codeNode.data?.meta : undefined,
        pluginFence
      );
      const fallback = (
        <CodeBlock code={source} language={language} filename={filename} streaming={streaming} />
      );
      return renderFence ? renderFence({ info, language, source, streaming, fallback }) : fallback;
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
}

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
  components,
  math,
}: {
  text: string;
  streaming: boolean;
  searchQuery: string;
  activeNth: number;
  urlTransform: (value: string, key: string) => string;
  components: Components;
  math: boolean;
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
          components={components}
          math={math}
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
  components,
  math,
}: {
  text: string;
  fence?: MarkdownChunks['openFence'];
  live: boolean;
  searchQuery: string;
  activeNth: number;
  urlTransform: (value: string, key: string) => string;
  components: Components;
  math: boolean;
}) {
  const normalized = useMemo(
    () => (live || !math ? text : normalizeMathDelimiters(text)),
    [text, live, math]
  );
  const ctx = useMemo(
    () => ({ text: normalized, streaming: live, searchQuery, activeNth, leafSlot: null }),
    [normalized, live, searchQuery, activeNth]
  );
  // 仅解析开围栏行及其前文，把缓存值填回同一个 code 节点。保留原有语言、
  // 文件名、插件和 pre 组件映射，闭合或定稿后自然恢复完整解析。
  const plugins = useMemo(() => {
    if (!live) return math ? REMARK_PLUGINS : LIVE_PLUGINS;
    if (!fence) return LIVE_PLUGINS;
    return [
      ...LIVE_PLUGINS,
      () => (tree: Root) => {
        const code = tree.children.at(-1);
        if (code?.type === 'code') code.value = fence.value;
      },
    ];
  }, [live, fence, math]);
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
          components={components}
          urlTransform={urlTransform}
        >
          {fence?.header ?? normalized}
        </ReactMarkdown>
      </div>
    </MarkdownCtx.Provider>
  );
});

/** assistant 正文的 markdown 渲染，样式内联为 Tailwind（项目未引入 typography 插件） */
export interface MarkdownTextProps {
  text: string;
  streaming?: boolean;
  searchQuery?: string;
  activeNth?: number;
}
export function MarkdownBody({
  text,
  streaming = false,
  searchQuery = '',
  activeNth = -1,
  leafSlot = null,
  components,
  urlTransform,
  math = false,
}: MarkdownTextProps & {
  components: Components;
  urlTransform: (value: string, key: string) => string;
  math?: boolean;
  leafSlot?: { messageIndex: number; sessionId: string | null; entry: PluginSlotEntry } | null;
}) {
  // 流结束后保留分块树；直接打开历史或提供插件叶节点时使用整篇偏移。
  const hasStreamed = useRef(false);
  useLayoutEffect(() => {
    if (streaming) hasStreamed.current = true;
  }, [streaming]);
  const chunked = (streaming || hasStreamed.current) && !leafSlot;
  // 分块前保留原文，定稿块自行归一化，避免每次追加都重扫历史。
  const normalized = useMemo(
    () => (chunked || streaming || !math ? text : normalizeMathDelimiters(text)),
    [text, chunked, streaming, math]
  );
  const ctx = useMemo(
    () => ({ text: normalized, streaming, searchQuery, activeNth, leafSlot }),
    [normalized, streaming, searchQuery, activeNth, leafSlot]
  );
  return (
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
            components={components}
            math={math}
          />
        ) : (
          <ReactMarkdown
            remarkPlugins={streaming || !math ? LIVE_PLUGINS : REMARK_PLUGINS}
            components={components}
            urlTransform={urlTransform}
          >
            {normalized}
          </ReactMarkdown>
        )}
      </div>
    </MarkdownCtx.Provider>
  );
}
