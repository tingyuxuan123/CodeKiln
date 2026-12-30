import { FileDiff } from '@pierre/diffs/react';
import type { ProjectedEditDiff } from '@shared/types/fileChanges';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useCodeHighlightOptions } from '@/hooks/useColorScheme';
import { useI18n } from '@/i18n';
import { reconstructOld } from '@/lib/sessionChanges';
import type { EditBlock } from '@/stores/sessions/timeline';
import { CODE_THEME } from './codeHighlighter';
import type { DiffInput, DiffResult } from './inlineDiff';
import DiffWorker from './inlineDiff.worker?worker';
import { scheduleVisible } from './nearViewport';
import { renderWorker } from './renderWorker';

const parseDiff = renderWorker<DiffInput, DiffResult>(() => new DiffWorker());

/** 主题跟随应用明暗，split 左右分栏 + 词级高亮，纯 JS 高亮器（免 WASM）；高亮走根部 DiffWorkerPool */
const DIFF_OPTIONS = {
  theme: CODE_THEME,
  diffStyle: 'split',
  lineDiffType: 'word',
  disableFileHeader: true,
  preferredHighlighter: 'shiki-js',
  // 聊天窄栏内长行必须换行:默认横向溢出会冲出卡片,且行尾的改动完全不可见
  overflow: 'wrap',
} as const;

type Props = { path: string; blocks: EditBlock[]; snapshot?: ProjectedEditDiff };

export function EditDiff({ path, blocks, snapshot }: Props) {
  if (snapshot) return <DiffView path={path} block={snapshot} />;
  return <LocalDiff path={path} blocks={blocks} />;
}

function LocalDiff({ path, blocks }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<{ path: string; blocks: EditBlock[]; full?: EditBlock }>();
  useEffect(() => {
    if (!ref.current) return;
    let alive = true;
    const cancel = scheduleVisible(ref.current, async () => {
      try {
        const current = await window.electronAPI.files.read(path);
        if (!alive) return;
        if (typeof current === 'string' && current.length <= 512_000 && blocks.length <= 64) {
          const old = reconstructOld(current, blocks);
          if (old != null) {
            setLoaded({ path, blocks, full: { oldText: old, newText: current } });
            return;
          }
        }
      } catch {
        /* 无本地文件系统时回退到逐块预览。 */
      }
      if (alive) setLoaded({ path, blocks });
    });
    return () => {
      alive = false;
      cancel();
    };
  }, [path, blocks]);
  return (
    <div ref={ref}>
      {loaded?.path !== path || loaded.blocks !== blocks ? (
        <Loading />
      ) : loaded.full ? (
        <DiffView path={path} block={loaded.full} />
      ) : (
        blocks.map((block, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: edits 随消息整体快照替换，无独立 id
          <DiffView key={index} path={path} block={block} />
        ))
      )}
    </div>
  );
}

function Loading() {
  const { t } = useI18n();
  return <div className="px-3 py-2 text-muted-foreground">{t('Loading diff…')}</div>;
}

function DiffView({ path, block }: { path: string; block: ProjectedEditDiff }) {
  const ref = useRef<HTMLDivElement>(null);
  const { t } = useI18n();
  const options = useCodeHighlightOptions(DIFF_OPTIONS);
  const { oldText, newText, stats, truncated } = block;
  const input = useMemo(
    () => ({ path, oldText, newText, stats, truncated }),
    [path, oldText, newText, stats, truncated]
  );
  const [loaded, setLoaded] = useState<{ input: DiffInput; result: DiffResult | null }>();
  useEffect(() => {
    if (!ref.current) return;
    const controller = new AbortController();
    const cancel = scheduleVisible(ref.current, async () => {
      const result = input.truncated ? null : await parseDiff(input, controller.signal);
      if (!controller.signal.aborted) setLoaded({ input, result });
    });
    return () => {
      cancel();
      controller.abort();
    };
  }, [input]);
  const result = loaded?.input === input ? loaded.result : undefined;
  const preview = result?.preview ?? input;
  return (
    <div ref={ref} className="border-t border-border/60 text-[calc(11rem/14)]">
      {result?.replacement && (
        <p className="px-3 py-1 text-muted-foreground">
          {t('Large rewrites are shown as a single replacement.')}
        </p>
      )}
      {result === undefined ? (
        <Loading />
      ) : result?.fileDiff ? (
        <FileDiff key={result.fileDiff.cacheKey} fileDiff={result.fileDiff} options={options} />
      ) : (
        <div className="px-3 py-2">
          <p className="text-muted-foreground">{t('Truncated preview')}</p>
          {preview.oldText && (
            <pre className="overflow-auto text-destructive">
              - {preview.oldText.slice(0, 32768)}
            </pre>
          )}
          {preview.newText && (
            <pre className="overflow-auto text-success">+ {preview.newText.slice(0, 32768)}</pre>
          )}
        </div>
      )}
    </div>
  );
}
