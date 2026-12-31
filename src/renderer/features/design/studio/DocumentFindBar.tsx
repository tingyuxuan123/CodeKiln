import { ArrowLeft, ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import type { DesignSession } from '../vetta/src/vetd/design-session';
import { type DesignMatch, findDesignMatches } from './document-tools';
import { frameTreeCache } from './frame-tree-cache';
import { StudioButton } from './StudioShell';
import { useStudioStrings } from './useStudioStrings';

interface FindProps {
  session: DesignSession;
  sourceRevision?: number;
  onLocate(hit: DesignMatch): void;
  onReturn?: () => void;
  onClose(): void;
}
export function DocumentFindBar({
  session,
  sourceRevision = 0,
  onLocate,
  onReturn,
  onClose,
}: FindProps) {
  const { t } = useStudioStrings();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<DesignMatch[]>([]);
  const [cursor, setCursor] = useState(-1);
  const [searching, setSearching] = useState(false);
  const [expanded, setExpanded] = useState(true);
  useEffect(() => input.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    const cache = frameTreeCache(session, sourceRevision);
    const ctrl = new AbortController();
    setCursor(-1);
    setHits([]);
    setSearching(!!query.trim());
    if (!query.trim()) return;
    const timer = setTimeout(() => {
      void findDesignMatches(
        session.manifest.frames,
        (id) => session.readFrameSource(id),
        query,
        ctrl.signal,
        cache
      ).then((result) => {
        if (ctrl.signal.aborted) return;
        setHits(result);
        setSearching(false);
      });
    }, 160);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [session, query, sourceRevision]);
  const select = (next: number) => {
    if (!hits.length) return;
    const index = (hits.length + next) % hits.length;
    setCursor(index);
    setExpanded(false);
    onLocate(hits[index]);
    input.current?.focus({ preventScroll: true });
  };
  return (
    <div
      data-document-find=""
      className="absolute top-3 right-3 z-40 w-[360px] max-w-[calc(100%-24px)] rounded-[8px] border border-border bg-popover p-1 text-xs text-popover-foreground shadow-lg"
    >
      <div className="flex items-center gap-0.5">
        <Search size={14} className="mx-1.5 shrink-0 text-muted-foreground" />
        <input
          ref={input}
          type="search"
          aria-label={t('Search design')}
          placeholder={t('Artboard, layer or text')}
          value={query}
          className="h-[30px] min-w-0 flex-1 select-text bg-transparent outline-none"
          onFocus={() => setExpanded(true)}
          onChange={(e) => {
            setExpanded(true);
            setQuery(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (['Enter', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
              e.preventDefault();
              e.stopPropagation();
              select(
                e.shiftKey || e.key === 'ArrowUp'
                  ? cursor < 0
                    ? hits.length - 1
                    : cursor - 1
                  : cursor + 1
              );
            }
          }}
        />
        <span aria-live="polite" className="px-1 tabular-nums text-muted-foreground">
          {searching ? '…' : hits.length ? `${cursor + 1}/${hits.length}` : ''}
        </span>
        <StudioButton
          title={t('Previous')}
          disabled={!hits.length}
          onClick={() => select(cursor < 0 ? hits.length - 1 : cursor - 1)}
        >
          <ChevronUp size={14} />
        </StudioButton>
        <StudioButton title={t('Next')} disabled={!hits.length} onClick={() => select(cursor + 1)}>
          <ChevronDown size={14} />
        </StudioButton>
        {onReturn && (
          <StudioButton title={t('Return to previous view')} onClick={onReturn}>
            <ArrowLeft size={14} />
          </StudioButton>
        )}
        <StudioButton title={t('Close')} onClick={onClose}>
          <X size={14} />
        </StudioButton>
      </div>
      {expanded && query.trim() && !searching && (
        <div className="max-h-56 overflow-y-auto overscroll-contain">
          {!hits.length && <p className="p-2 text-muted-foreground">{t('No design matches')}</p>}
          {hits.slice(0, 100).map((hit, index) => (
            <button
              type="button"
              key={`${hit.frameId}:${hit.source ?? ''}`}
              data-design-match=""
              onClick={() => select(index)}
              className={cn(
                'flex h-[30px] w-full items-center justify-between gap-3 rounded-[6px] px-2 text-left',
                index === cursor ? 'bg-selection text-selection-foreground' : 'hover:bg-accent'
              )}
            >
              <span className="truncate">{hit.label}</span>
              {hit.source && (
                <small className="max-w-32 truncate text-muted-foreground">{hit.title}</small>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
