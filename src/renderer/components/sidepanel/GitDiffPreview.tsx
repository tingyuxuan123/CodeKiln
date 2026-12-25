import { CodeView } from '@pierre/diffs/react';
import type { GitFileDiffResult } from '@shared/types/git';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CODE_THEME, ensureHighlighter } from '@/components/chat/codeHighlighter';
import { useCodeHighlightOptions } from '@/hooks/useColorScheme';
import { useI18n } from '@/i18n';
import { buildChangeItems, type ChangeItemMemo } from '@/lib/changesItems';

const DIFF_SCROLLBAR_HEIGHT = 12;

/**
 * `@pierre/diffs` 默认把横向滚动条压成 6px（含 1px 透明边，实际滑块仅 4px）且平时透明、
 * 悬停只取极低对比的 `--diffs-bg-context`。在 Shadow DOM 的 `@layer unsafe` 中加高轨道并
 * 提高明暗/壁纸通用的对比度，同时把 `itemMetrics.paddingBottom` 与轨道高度对齐，避免虚拟化高度偏差。
 */
const DIFF_SCROLLBAR_CSS = `
:host {
  --diffs-scrollbar-gutter-override: ${DIFF_SCROLLBAR_HEIGHT}px;
}

[data-code]::-webkit-scrollbar-track {
  background-color: color-mix(in srgb, var(--diffs-mixer) 8%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--diffs-mixer) 10%, transparent);
}

[data-code]::-webkit-scrollbar-thumb {
  min-width: 32px;
  background-color: color-mix(in srgb, var(--diffs-mixer) 34%, transparent);
  background-clip: content-box;
  border: 2px solid transparent;
  border-radius: 999px;
}

[data-diff]:hover [data-code]::-webkit-scrollbar-thumb {
  background-color: color-mix(in srgb, var(--diffs-mixer) 44%, transparent);
}

[data-diff]:hover [data-code]::-webkit-scrollbar-thumb:hover,
[data-code]::-webkit-scrollbar-thumb:hover {
  background-color: color-mix(in srgb, var(--diffs-mixer) 58%, transparent);
}

[data-diff]:hover [data-code]::-webkit-scrollbar-thumb:active,
[data-code]::-webkit-scrollbar-thumb:active {
  background-color: color-mix(in srgb, var(--diffs-mixer) 72%, transparent);
}
`;

const OPTIONS = {
  theme: CODE_THEME,
  diffStyle: 'split',
  lineDiffType: 'word',
  preferredHighlighter: 'shiki-js',
  overflow: 'scroll',
  stickyHeaders: true,
  unsafeCSS: DIFF_SCROLLBAR_CSS,
  itemMetrics: { paddingBottom: DIFF_SCROLLBAR_HEIGHT },
} as const;
const STYLE = { height: '100%', overflow: 'auto' } as const;
const EXPANDED = new Set<string>();

export function GitDiffPreview({
  result,
  loading,
  results,
  unified = false,
}: {
  result: GitFileDiffResult | null;
  loading: boolean;
  results?: Extract<GitFileDiffResult, { ok: true }>[];
  unified?: boolean;
}) {
  const { t } = useI18n();
  const options = useCodeHighlightOptions(
    useMemo(
      () => ({ ...OPTIONS, diffStyle: unified ? ('unified' as const) : ('split' as const) }),
      [unified]
    )
  );
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const memo = useRef<ChangeItemMemo>(new Map());
  useEffect(() => {
    let alive = true;
    const finish = (success: boolean) => {
      if (!alive) return;
      alive = false;
      clearTimeout(timeout);
      if (success) setReady(true);
      else setFailed(true);
    };
    const timeout = setTimeout(() => finish(false), 15_000);
    void ensureHighlighter().then(
      () => finish(true),
      () => finish(false)
    );
    return () => {
      alive = false;
      clearTimeout(timeout);
    };
  }, []);
  const items = useMemo(
    () =>
      buildChangeItems(results ?? (result?.ok ? [result] : []), EXPANDED, memo.current, {
        ignoreLineEndings: true,
      }),
    [result, results]
  );
  const message = loading
    ? t('Loading...')
    : failed
      ? t('Could not load the diff viewer.')
      : !result
        ? t('Select a file to view its diff.')
        : !result.ok
          ? t(result.error)
          : !ready
            ? t('Loading...')
            : !results && result.oldText === result.newText
              ? t('No text changes to display.')
              : items.every((item) => item.fileDiff.hunks.length === 0)
                ? t('Only line endings changed.')
                : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {message ? (
        <div
          className="flex h-full items-center justify-center px-4 py-8 text-center text-[calc(11rem/14)] text-muted-foreground"
          role="status"
        >
          {message}
        </div>
      ) : (
        <CodeView className="min-h-0 w-full flex-1" items={items} style={STYLE} options={options} />
      )}
    </div>
  );
}
