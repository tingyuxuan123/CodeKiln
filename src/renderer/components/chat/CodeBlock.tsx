import { chatCodeBlockTypographyStyle } from '@shared/chatTypography';
import { ChevronDown, ChevronRight, WrapText } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { CopyButton } from './CopyButton';
import { scheduleVisible } from './nearViewport';
import { highlightPolicy } from './renderBudget';
import { snippetLanguage } from './snippetGrammar';
import { cachedSnippet, codeToHtml } from './snippetHighlighter';

const headerAction =
  'inline-flex size-6 shrink-0 items-center justify-center rounded-[6px] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-selection aria-pressed:text-selection-foreground';

/** 无语言标记时的轻量猜测（缩进代码块常见）；猜错也只是配色不同 */
function guessLanguage(code: string): string {
  const head = code.trimStart();
  if (/^<[a-zA-Z!/]/.test(head)) return 'html';
  if (/^[{[]/.test(head)) return 'json';
  if (/^[$#] /.test(head)) return 'shellscript';
  return 'text';
}

// Shiki 每一行都是完整的 span。限制每次插入的 HTML，避免大量 token
// 即使在 Worker 中生成，仍因一次解析和布局数万个节点形成长任务。
const HTML_BATCH = 96_000;

function ProgressiveCode({ html, code }: { html: string; code: string }) {
  const batches = useMemo(() => {
    const start = html.indexOf('<code>');
    const end = html.lastIndexOf('</code>');
    if (start < 0 || end < start) return [];
    const lines = html.slice(start + 6, end).split('\n');
    const plain = code.split(/\r?\n/);
    if (lines.length !== plain.length) return [];
    const parts = [];
    for (let i = 0; i < lines.length; ) {
      const first = i;
      let length = 0;
      while (i < lines.length && length < HTML_BATCH) length += lines[i++].length;
      // 组间换行留给外层 pre，避免块级元素在复制时额外插入换行。
      while (i < lines.length && !plain[i - 1]) i++;
      parts.push({
        first,
        markup: { __html: lines.slice(first, i).join('\n') },
        text: plain.slice(first, i).join('\n'),
      });
    }
    return parts;
  }, [code, html]);
  const [paint, setPaint] = useState({ batches, count: 1 });
  const count = paint.batches === batches ? paint.count : 1;
  useEffect(() => {
    if (count >= batches.length) return;
    const id = requestAnimationFrame(() => setPaint({ batches, count: count + 1 }));
    return () => cancelAnimationFrame(id);
  }, [batches, count]);
  return (
    <pre className="shiki">
      <code>
        {batches.length === 0
          ? code
          : batches.map(({ first, markup, text }, index) => (
              <Fragment key={first}>
                {first > 0 && '\n'}
                {index < count ? (
                  // biome-ignore lint/security/noDangerouslySetInnerHtml: 仅使用 Shiki 生成的完整行
                  <span className="inline-block align-top" dangerouslySetInnerHTML={markup} />
                ) : (
                  <span className="inline-block align-top">{text}</span>
                )}
              </Fragment>
            ))}
      </code>
    </pre>
  );
}

/** markdown 代码块的语法高亮；语言取自 ```lang 标记，未标记做轻量猜测 */
export function CodeBlock({
  code,
  language,
  filename,
  streaming = false,
  embedded = false,
}: {
  code: string;
  language?: string;
  filename?: string;
  /** 流式中内容还在变，不写高亮缓存、不显示复制按钮 */
  streaming?: boolean;
  /** 嵌入工具详情卡内部时去掉外边框与上下留白，避免双层框嵌套 */
  embedded?: boolean;
}) {
  const { t } = useI18n();
  const [wrap, setWrap] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const displayLanguage = language?.trim() || guessLanguage(code);
  const lineCount = useMemo(() => {
    if (embedded || streaming) return 0;
    let count = 1;
    for (let i = code.indexOf('\n'); i >= 0; i = code.indexOf('\n', i + 1)) count++;
    return count;
  }, [code, embedded, streaming]);
  const canCollapse = lineCount > 30;
  const hidden = canCollapse && collapsed;
  const lang = useMemo(
    () =>
      highlightPolicy(code, streaming) === 'worker' ? snippetLanguage(displayLanguage) : undefined,
    [code, streaming, displayLanguage]
  );
  const [highlight, setHighlight] = useState<{ code: string; lang: string; html: string }>();
  const html =
    lang &&
    (highlight?.code === code && highlight.lang === lang
      ? highlight.html
      : cachedSnippet(code, lang));
  const markup = useMemo(() => (html ? { __html: html } : null), [html]);

  useEffect(() => {
    if (!body.current || !lang || html || hidden) return;
    const controller = new AbortController();
    const cancel = scheduleVisible(body.current, () => {
      void codeToHtml(code, lang, true, controller.signal).then((result) => {
        if (result && !controller.signal.aborted) setHighlight({ code, lang, html: result });
      });
    });
    return () => {
      cancel();
      controller.abort();
    };
  }, [code, lang, html, hidden]);

  const floatingCopy = embedded && !streaming && (
    <CopyButton
      text={code}
      className="absolute top-1.5 right-1.5 rounded-[6px] border bg-background/80 p-1.5 text-muted-foreground opacity-0 backdrop-blur transition-opacity group-hover/code:opacity-100"
    />
  );

  const headerBar = !embedded && (
    <div
      className={cn(
        'flex min-h-8 items-center gap-1 bg-muted/50 px-2.5 text-[calc(12rem/14)] text-muted-foreground',
        !(canCollapse && collapsed) && 'border-b border-border/60'
      )}
    >
      {canCollapse && (
        <button
          type="button"
          aria-expanded={!collapsed}
          title={collapsed ? t('Expand') : t('Collapse')}
          className={headerAction}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
        </button>
      )}
      <div className="flex min-w-0 flex-1 select-none items-baseline gap-2 font-mono">
        {filename && (
          <span className="truncate text-foreground" title={filename}>
            {filename}
          </span>
        )}
        <span className="truncate">{displayLanguage}</span>
        {canCollapse && collapsed && (
          <span className="shrink-0 font-sans tabular-nums text-muted-foreground/80">
            {t('{{count}} lines', { count: lineCount })}
          </span>
        )}
      </div>
      {!streaming && (
        <>
          <button
            type="button"
            aria-pressed={wrap}
            title={t('Word wrap')}
            className={headerAction}
            onClick={() => setWrap(!wrap)}
          >
            <WrapText className="size-3.5" />
          </button>
          <CopyButton text={code} className={headerAction} />
        </>
      )}
    </div>
  );

  return (
    <div
      data-enso="code-block"
      className={cn(
        'group/code relative',
        !embedded &&
          'my-3 min-w-0 overflow-hidden rounded-[8px] border border-border/80 first:mt-0 last:mb-0'
      )}
    >
      {headerBar}
      <div
        ref={body}
        data-chat-code=""
        data-chat-snippet={embedded ? undefined : ''}
        hidden={hidden}
        style={chatCodeBlockTypographyStyle}
        className={cn(
          'leading-relaxed [&_pre]:m-0 [&_pre]:overflow-x-auto [&_pre]:overscroll-x-contain [&_pre]:p-3 [&_pre]:font-mono',
          wrap && !embedded && '[&_pre]:whitespace-pre-wrap [&_pre]:[overflow-wrap:anywhere]',
          embedded && 'bg-background/50 dark:bg-background/25 [&_pre]:!bg-transparent'
        )}
      >
        {markup == null ? (
          <pre>
            <code>{code}</code>
          </pre>
        ) : markup.__html.length > HTML_BATCH ? (
          <ProgressiveCode code={code} html={markup.__html} />
        ) : (
          // biome-ignore lint/security/noDangerouslySetInnerHtml: shiki 输出的受控 HTML（本地生成，无用户注入）
          <div dangerouslySetInnerHTML={markup} />
        )}
      </div>
      {floatingCopy}
    </div>
  );
}
