/**
 * 数学公式视图：随首个公式懒加载（KaTeX 与其字体样式不进主 bundle）。
 * 渲染失败回退源码；块级公式带浅底卡片与悬浮复制 LaTeX。
 */
import 'katex/dist/katex.min.css';
import { useMemo } from 'react';
import { cn } from '@/lib/utils';
import { CopyButton } from './CopyButton';
import { renderMathHtml } from './mathRender';

function MathHtml({
  tex,
  display,
  className,
}: {
  tex: string;
  display: boolean;
  className?: string;
}) {
  const html = useMemo(() => renderMathHtml(tex, display), [tex, display]);
  if (html === null) return <code className="font-mono text-[0.9em]">{tex}</code>;
  return (
    <span
      // biome-ignore lint/security/noDangerouslySetInnerHtml: KaTeX 本地生成的受控 HTML（trust 默认关闭，无用户注入）
      dangerouslySetInnerHTML={{ __html: html }}
      className={cn('katex-host', className)}
    />
  );
}

/** 行内公式；$$ 行内形式用 display 排版但仍嵌在行内 */
export function MathInline({ tex, display = false }: { tex: string; display?: boolean }) {
  return (
    <MathHtml
      tex={tex}
      display={display}
      className={display ? 'block max-w-full overflow-x-auto py-0.5' : undefined}
    />
  );
}

/** 独占一行的公式：浅底卡片、横向可滚、悬浮复制 LaTeX */
export function MathBlock({ tex }: { tex: string }) {
  return (
    <div className="group/math relative my-3 max-w-full overflow-x-auto rounded-[8px] border border-border/80 bg-muted/35 px-3 py-2 first:mt-0 last:mb-0">
      <MathHtml tex={tex} display />
      <CopyButton
        text={tex}
        className="absolute top-0.5 right-0.5 rounded-md border bg-background/80 p-1.5 text-muted-foreground opacity-0 backdrop-blur transition-opacity group-hover/math:opacity-100"
      />
    </div>
  );
}
