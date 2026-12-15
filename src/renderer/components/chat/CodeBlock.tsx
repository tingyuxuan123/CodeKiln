import { chatCodeBlockTypographyStyle } from '@shared/chatTypography';
import { ChevronDown, ChevronRight, WrapText } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { CopyButton } from './CopyButton';
import { codeToHtml } from './snippetHighlighter';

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
  const [highlight, setHighlight] = useState<{
    code: string;
    language?: string;
    markup: { __html: string };
  } | null>(null);
  // 复用同一 markup 对象，切换换行/折叠时 React 不会重写整棵 Shiki 子树。
  const markup =
    !streaming && highlight?.code === code && highlight.language === language
      ? highlight.markup
      : null;

  useEffect(() => {
    if (streaming) {
      setHighlight(null);
      return;
    }
    let alive = true;
    codeToHtml(code, language ?? guessLanguage(code), true).then((out) => {
      if (alive) setHighlight(out ? { code, language, markup: { __html: out } } : null);
    });
    return () => {
      alive = false;
    };
  }, [code, language, streaming]);

  const displayLanguage = language?.trim() || guessLanguage(code);
  const lineCount = !embedded && !streaming ? code.split('\n').length : 0;
  const canCollapse = lineCount > 30;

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
        data-chat-code=""
        data-chat-snippet={embedded ? undefined : ''}
        hidden={canCollapse && collapsed}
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
        ) : (
          // biome-ignore lint/security/noDangerouslySetInnerHtml: shiki 输出的受控 HTML（本地生成，无用户注入）
          <div dangerouslySetInnerHTML={markup} />
        )}
      </div>
      {floatingCopy}
    </div>
  );
}
