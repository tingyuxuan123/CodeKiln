import { useTranslation } from '@vetta-org/plugin-sdk';
import {
  ChevronRight,
  ChevronsDownUp,
  Folder,
  FolderPlus,
  Frame,
  ListFilter,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { type DragEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { prepareFrameMove } from '../vetta/src/canvas/arrange';
import type { FrameActivity } from '../vetta/src/canvas/design-runtime';
import { FrameTitleInput } from '../vetta/src/canvas/FrameTitleInput';
import type { DesignSession } from '../vetta/src/vetd/design-session';
import type {
  VetdFrameEntry,
  VetdFrameGroup,
  VetdManifest,
} from '../vetta/src/vetd/manifest-types';
import { studioAction } from './controls/StudioSection';
import { matchingLabel } from './document-tools';
import { FrameTreeRows } from './FrameTreeRows';
import { type FrameTree, frameTreeCache } from './frame-tree-cache';
import { moveToGroup } from './layout';
import { useLeftRailStrings } from './left-rail-strings';
import { type InactiveLayerAction, useRailSettings } from './StudioLayerTreeProvider';
import { SplitHandle, StudioButton, useStudioShell } from './StudioShell';
import { ThemeTokensPanel } from './ThemeTokensPanel';

interface RailProps {
  session: DesignSession;
  manifest: VetdManifest;
  selected: string[];
  activity: ReadonlyMap<string, FrameActivity>;
  editable: boolean;
  onLocate(id: string, additive: boolean, fit?: boolean): void;
  onRename(id: string, name: string): void;
  onFind(): void;
  onAdd(): void;
  layerSlot(node: HTMLDivElement | null): void;
  sourceRevision?: number;
  variablesRequest?: number;
  activeFrameId?: string | null;
  activeLayerTargets?: readonly string[];
  onOpenDesignSystem?(): void;
  onPickLayer?(id: string, target: string, fit: boolean): void;
  onFitLayer?(): void;
}

function toggle(ids: ReadonlySet<string>, id: string, open = !ids.has(id)) {
  const next = new Set(ids);
  if (open) next.add(id);
  else next.delete(id);
  return next;
}

function useFrameTrees(session: DesignSession, revision: number, ids: string[]) {
  const cache = useMemo(() => frameTreeCache(session, revision), [session, revision]);
  const [loaded, setLoaded] = useState<{
    cache: typeof cache;
    trees: Map<string, FrameTree | null>;
  }>();
  const keys = JSON.stringify(ids);
  useEffect(() => {
    let live = true;
    const pending: string[] = JSON.parse(keys);
    // DesignSession serializes reads with writes; never queue a whole document ahead of a user edit.
    async function load() {
      const trees = new Map<string, FrameTree | null>();
      for (const id of pending) {
        const tree = await cache.read(id);
        if (!live) return;
        trees.set(id, tree);
        if (trees.size === pending.length || trees.size % 12 === 0)
          setLoaded({ cache, trees: new Map(trees) });
      }
    }
    void load();
    return () => {
      live = false;
    };
  }, [keys, cache]);
  return loaded?.cache === cache ? loaded.trees : undefined;
}

export function StudioLeftRail({
  session,
  manifest,
  selected,
  activity,
  editable,
  onLocate,
  onRename,
  onFind,
  onAdd,
  layerSlot,
  activeFrameId,
  activeLayerTargets,
  onPickLayer,
  onFitLayer,
  onOpenDesignSystem,
  sourceRevision = 0,
  variablesRequest = 0,
}: RailProps) {
  const { t } = useLeftRailStrings();
  const { t: vt } = useTranslation();
  const shell = useStudioShell();
  const { query, setQuery, simple, setSimple, setCollapse, fit, request, liveMatch } =
    useRailSettings();
  const [variables, setVariables] = useState(false);
  const [rename, setRename] = useState<{ kind: 'frame' | 'group'; id: string } | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [groupState, setGroupState] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const dragging = useRef<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [drop, setDrop] = useState<string | null>(null);
  const groups = manifest.frameGroups ?? [];
  const needle = query.trim().toLowerCase();
  const liveId =
    activeFrameId === undefined && editable && selected.length === 1 ? selected[0] : activeFrameId;
  const selectionKey = JSON.stringify(activeLayerTargets ?? []);
  const activeGroup = groups.find((group) => liveId && group.frameIds.includes(liveId))?.id;
  const groupVisible = (group: VetdFrameGroup) => groupState.get(group.id) ?? !group.collapsed;
  const collapsedFrames = new Set(
    groups.filter((g) => !groupVisible(g)).flatMap((g) => g.frameIds)
  );
  const ids = manifest.frames
    .filter(({ id }) => needle || (id !== liveId && expanded.has(id) && !collapsedFrames.has(id)))
    .map(({ id }) => id);
  const trees = useFrameTrees(session, sourceRevision, shell?.left && !variables ? ids : []);
  const rail = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    fit.current = onFitLayer;
    return () => {
      fit.current = undefined;
    };
  }, [fit, onFitLayer]);
  useEffect(() => {
    if (variablesRequest) setVariables(true);
  }, [variablesRequest]);
  useLayoutEffect(() => {
    if (!liveId) return;
    setExpanded((old) => (old.has(liveId) ? old : toggle(old, liveId, true)));
    if (activeGroup) setGroupState((old) => new Map(old).set(activeGroup, true));
    if (selectionKey !== '[]') setVariables(false);
  }, [liveId, selectionKey, activeGroup]);
  useEffect(() => {
    if (!liveId || variables || needle || !expanded.has(liveId) || selectionKey !== '[]') return;
    rail.current
      ?.querySelector('[data-studio-frame][aria-pressed=true]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [liveId, variables, needle, expanded, selectionKey]);
  useEffect(() => {
    const cancel = () => {
      request.current = null;
    };
    window.addEventListener('pointerdown', cancel, true);
    window.addEventListener('keydown', cancel, true);
    return () => {
      cancel();
      window.removeEventListener('pointerdown', cancel, true);
      window.removeEventListener('keydown', cancel, true);
    };
  }, [request]);

  if (!shell?.left) return null;
  const frames = new Map(manifest.frames.map((frame) => [frame.id, frame]));
  const grouped = new Set(groups.flatMap((group) => group.frameIds));
  const ungrouped = prepareFrameMove(manifest.frames, []).ordered.filter(
    (frame) => !grouped.has(frame.id)
  );
  const update = (group: VetdFrameGroup, patch: Partial<VetdFrameGroup>) => {
    session.setFrameGroups(groups.map((item) => (item === group ? { ...item, ...patch } : item)));
  };
  const dropZone = (group: string | null, before?: string) => {
    const key = before ? `f:${before}` : `g:${group ?? ''}`;
    return {
      onDragOver(event: DragEvent) {
        if (!editable || !dragging.current || needle) return;
        event.preventDefault();
        event.stopPropagation();
        setDrop(key);
      },
      onDrop(event: DragEvent) {
        const id = dragging.current;
        if (!editable || !id || !frames.has(id) || needle) return;
        event.preventDefault();
        event.stopPropagation();
        setDrop(null);
        dragging.current = null;
        setDraggingId(null);
        if (before === id) return;
        session.setFrameGroups(moveToGroup(groups, id, group, before));
        if (group === null) {
          const move = prepareFrameMove(manifest.frames, [id]);
          const index = before ? move.before.get(before) : move.before.size;
          const placements = index === undefined ? null : move.placements(index);
          if (placements) session.updateFramePlacements(placements, 'sort');
        } else setGroupState((state) => new Map(state).set(group, true));
      },
    };
  };
  const matches = (id: string) => {
    const frame = frames.get(id);
    return (
      !needle ||
      (id === liveId && liveMatch === needle) ||
      !!matchingLabel(needle, frame?.title, id) ||
      !!trees
        ?.get(id)
        ?.labels.some(({ name, text, aliases }) => matchingLabel(needle, name, text, ...aliases))
    );
  };
  const row = (frame: VetdFrameEntry, group: string | null) => {
    const { id, title } = frame;
    const live = id === liveId;
    const active = selected.includes(id);
    const working = activity.get(id);
    const hit = matches(id);
    if (!hit && !live) return null;
    const open = !!needle || expanded.has(id);
    const toggleLabel = t(open ? 'Collapse artboard' : 'Expand artboard');
    const precise = active && !(live && activeLayerTargets?.length);
    const pick = (target: string, zoom: boolean, action?: InactiveLayerAction) => {
      const sourceVersion = trees?.get(id)?.version;
      request.current =
        action && sourceVersion
          ? { target, action, revision: sourceRevision, sourceVersion, frameId: id }
          : null;
      if (onPickLayer) onPickLayer(id, target, zoom);
      else onLocate(id, false, zoom);
    };
    return (
      <div
        key={id}
        data-frame-branch={id}
        className={cn(
          'min-w-0 rounded-[6px]',
          group && 'ml-3',
          active && 'bg-selection/30',
          !hit && 'hidden'
        )}
      >
        <div
          {...dropZone(group, id)}
          className={cn(
            'flex h-[28px] min-w-0 items-center gap-0.5 rounded-[6px] pl-0.5 pr-2',
            precise ? 'bg-selection text-selection-foreground' : 'hover:bg-accent',
            drop === `f:${id}` && 'border-t-2 border-brand'
          )}
        >
          <button
            type="button"
            data-expand-frame={id}
            aria-expanded={open}
            aria-label={toggleLabel}
            title={toggleLabel}
            className={cn(studioAction, 'w-4')}
            disabled={!!needle}
            onClick={() => setExpanded((old) => toggle(old, id))}
          >
            <ChevronRight
              size={13}
              className={cn('motion-safe:transition-transform', open && 'rotate-90')}
            />
          </button>
          {rename?.kind === 'frame' && rename.id === id ? (
            <FrameTitleInput
              initial={title}
              onCancel={() => setRename(null)}
              onCommit={(value) => {
                setRename(null);
                onRename(id, value);
              }}
            />
          ) : (
            <button
              type="button"
              title={title || id}
              data-studio-frame={id}
              aria-pressed={active}
              draggable={editable && !needle}
              className="flex h-full min-w-0 flex-1 items-center gap-2 text-left font-medium"
              onDragStart={(event) => {
                if (!editable || needle) return;
                dragging.current = id;
                setDraggingId(id);
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', title || id);
              }}
              onDragEnd={() => {
                dragging.current = null;
                setDraggingId(null);
                setDrop(null);
              }}
              onClick={(event) =>
                onLocate(id, event.shiftKey || event.metaKey || event.ctrlKey, false)
              }
            >
              <Frame
                size={14}
                className={cn('shrink-0', !active && 'text-muted-foreground')}
                onDoubleClick={() => onLocate(id, false, true)}
              />
              <span
                className="min-w-0 flex-1 truncate"
                onDoubleClick={() => {
                  if (editable) setRename({ kind: 'frame', id });
                }}
              >
                {title || id}
              </span>
              {working && (
                <span
                  className={cn(
                    'size-1.5 shrink-0 rounded-full bg-brand',
                    working !== 'updated' && 'motion-safe:animate-pulse'
                  )}
                  title={working}
                />
              )}
            </button>
          )}
        </div>
        {live ? (
          <div
            ref={layerSlot}
            data-studio-layer-tree={id}
            data-revision={sourceRevision}
            className={cn('min-w-0', !open && 'hidden')}
          />
        ) : (
          open && (
            <FrameTreeRows
              key={sourceRevision}
              frame={trees?.get(id)}
              editable={editable}
              query={needle}
              simple={simple}
              onPick={pick}
            />
          )
        )}
      </div>
    );
  };
  const addGroup = () => {
    const id = crypto.randomUUID();
    setQuery('');
    setVariables(false);
    session.setFrameGroups([
      ...groups,
      { id, name: `${t('New group')} ${groups.length + 1}`, frameIds: [] },
    ]);
    setRename({ kind: 'group', id });
  };
  const collapseAll = () => {
    setQuery('');
    setExpanded(new Set());
    setGroupState(new Map(groups.map((g) => [g.id, false])));
    setCollapse((n) => n + 1);
  };
  return (
    <aside
      data-studio-left=""
      className="relative flex min-h-0 shrink-0 flex-col border-r border-border bg-background text-xs"
      style={{ width: shell.left }}
    >
      <header className="flex h-[40px] shrink-0 items-center gap-0.5 border-b border-border/60 px-2">
        <div role="tablist" className="mr-auto flex h-full min-w-0 items-stretch gap-3 pl-1">
          {(['layers', 'variables'] as const).map((tab) => {
            const active = variables === (tab === 'variables');
            return (
              <button
                type="button"
                key={tab}
                role="tab"
                data-studio-tab={tab}
                aria-selected={active}
                onClick={() => setVariables(tab === 'variables')}
                className={cn(
                  'min-w-0 truncate border-b-2 px-0.5 font-medium outline-none focus-visible:ring-1 focus-visible:ring-ring',
                  active
                    ? 'border-brand text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                )}
              >
                {tab === 'variables' ? t('Variables') : vt('layer.layers')}
              </button>
            );
          })}
        </div>
        <StudioButton title={t('Add artboard')} disabled={!editable} onClick={onAdd}>
          <Plus size={16} />
        </StudioButton>
        <StudioButton title={t('New group')} disabled={!editable} onClick={addGroup}>
          <FolderPlus size={15} />
        </StudioButton>
      </header>
      {variables && (
        <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <ThemeTokensPanel
            session={session}
            editable={editable}
            onOpenDesignSystem={onOpenDesignSystem}
          />
        </div>
      )}
      <div role="tabpanel" className={cn('min-h-0 flex-1 flex-col', variables ? 'hidden' : 'flex')}>
        <div className="flex shrink-0 items-center gap-0.5 p-2">
          <div className="mr-1 flex h-[30px] min-w-0 flex-1 items-center gap-1.5 rounded-[6px] bg-muted/65 px-2 text-muted-foreground hover:bg-muted focus-within:ring-1 focus-within:ring-brand">
            <button
              type="button"
              title={t('Search design')}
              aria-label={t('Search design')}
              className="shrink-0 hover:text-foreground"
              onClick={onFind}
            >
              <Search size={13} />
            </button>
            <input
              type="search"
              value={query}
              aria-label={vt('layer.search')}
              placeholder={t('Search layers…')}
              className="h-full min-w-0 flex-1 select-text bg-transparent text-foreground outline-none"
              onChange={(e) => setQuery(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (!e.nativeEvent.isComposing && e.key === 'Escape' && query) {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery('');
                }
              }}
            />
          </div>
          <StudioButton
            title={vt('layer.simplify')}
            active={simple}
            onClick={() => setSimple(!simple)}
          >
            <ListFilter size={15} />
          </StudioButton>
          <StudioButton title={t('Collapse all')} onClick={collapseAll}>
            <ChevronsDownUp size={15} />
          </StudioButton>
        </div>
        <div
          ref={rail}
          data-frame-tree=""
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-4"
        >
          {ungrouped.map((frame) => row(frame, null))}
          {groups.map((group) => {
            const hasLive = !!liveId && group.frameIds.includes(liveId);
            const show = !needle || group.frameIds.some(matches);
            if (!show && !hasLive) return null;
            const open = !!needle || groupVisible(group);
            return (
              <section
                key={group.id}
                className={cn('mt-1 border-t border-border/60 pt-1', !show && 'hidden')}
              >
                <div
                  {...dropZone(group.id)}
                  className={cn(
                    'group flex h-[28px] min-w-0 items-center gap-1 rounded-[6px] pl-0.5',
                    drop === `g:${group.id}` ? 'bg-selection' : 'hover:bg-accent'
                  )}
                >
                  <button
                    type="button"
                    className={cn(studioAction, 'w-4')}
                    title={group.name}
                    aria-expanded={open}
                    disabled={!!needle}
                    onClick={() => {
                      setGroupState((old) => new Map(old).set(group.id, !open));
                      if (editable) update(group, { collapsed: open });
                    }}
                  >
                    <ChevronRight
                      size={13}
                      className={cn('motion-safe:transition-transform', open && 'rotate-90')}
                    />
                  </button>
                  <Folder size={14} className="mr-1 shrink-0 text-muted-foreground" />
                  {rename?.kind === 'group' && rename.id === group.id ? (
                    <FrameTitleInput
                      initial={group.name}
                      onCancel={() => setRename(null)}
                      onCommit={(name) => {
                        setRename(null);
                        if (name.trim()) update(group, { name });
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="h-full min-w-0 flex-1 truncate text-left font-medium"
                      onDoubleClick={() => {
                        if (editable) setRename({ kind: 'group', id: group.id });
                      }}
                    >
                      {group.name}
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={t('Remove grouping')}
                    title={t('Remove grouping')}
                    disabled={!editable}
                    className={cn(
                      studioAction,
                      'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                    )}
                    onClick={() => session.setFrameGroups(groups.filter((item) => item !== group))}
                  >
                    <X size={13} />
                  </button>
                </div>
                <div className={cn(!open && 'hidden')}>
                  {group.frameIds.map((id) => {
                    const frame = frames.get(id);
                    return frame && (open || id === liveId) && row(frame, group.id);
                  })}
                </div>
              </section>
            );
          })}
          {needle && trees && ids.every((id) => trees.has(id) && !matches(id)) && (
            <p className="p-2 text-muted-foreground">{vt('layer.noMatches')}</p>
          )}
          {!!groups.length && !needle && (
            <div
              {...dropZone(null)}
              title={t('Ungrouped artboards')}
              className={cn(
                'min-h-7 rounded-md p-1 text-center text-muted-foreground',
                drop === 'g:' && 'bg-selection'
              )}
            >
              {draggingId && t('Ungrouped artboards')}
            </div>
          )}
          {!frames.size && (
            <button
              type="button"
              disabled={!editable}
              onClick={onAdd}
              className="flex w-full items-center gap-2 rounded-[6px] p-2 text-muted-foreground hover:bg-accent"
            >
              <Plus size={14} />
              {t('Add artboard')}
            </button>
          )}
        </div>
      </div>
      <SplitHandle
        side="right"
        value={shell.left}
        reset={260}
        label={t('Resize frame list')}
        onChange={(n) => shell.resize('left', n)}
      />
    </aside>
  );
}
