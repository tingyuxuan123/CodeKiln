import { useTranslation } from '@vetta-org/plugin-sdk';
import {
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Frame,
  Layers,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { useRef, useState } from 'react';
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
import { formatSize } from '../vetta/src/vetd/size-presets';
import { clamp, moveToGroup } from './layout';
import { SplitHandle, StudioButton, useStudioShell } from './StudioShell';
import { useStudioStrings } from './useStudioStrings';

interface RailProps {
  session: DesignSession;
  manifest: VetdManifest;
  selected: string[];
  activity: ReadonlyMap<string, FrameActivity>;
  editable: boolean;
  onLocate(id: string, additive: boolean): void;
  onRename(id: string, name: string): void;
  onFind(): void;
  onAdd(): void;
  layerSlot(node: HTMLDivElement | null): void;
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
}: RailProps) {
  const { t } = useStudioStrings();
  const { t: vt } = useTranslation();
  const shell = useStudioShell();
  const rail = useRef<HTMLElement>(null);
  const [split, setSplit] = useState(0.3);
  const [rename, setRename] = useState<{ kind: 'frame' | 'group'; id: string } | null>(null);
  const dragging = useRef<string | null>(null);
  const [drop, setDrop] = useState<string | null>(null);
  if (!shell?.left) return null;
  const groups = manifest.frameGroups ?? [];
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
      onDragOver(event: React.DragEvent) {
        if (!editable || !dragging.current) return;
        event.preventDefault();
        event.stopPropagation();
        setDrop(key);
      },
      onDrop(event: React.DragEvent) {
        const id = dragging.current;
        if (!editable || !id || !frames.has(id)) return;
        event.preventDefault();
        event.stopPropagation();
        setDrop(null);
        dragging.current = null;
        if (before === id) return;
        session.setFrameGroups(moveToGroup(groups, id, group, before));
        if (group === null) {
          const move = prepareFrameMove(manifest.frames, [id]);
          const index = before ? move.before.get(before) : move.before.size;
          const placements = index === undefined ? null : move.placements(index);
          if (placements) session.updateFramePlacements(placements, 'sort');
        }
      },
    };
  };
  const row = (frame: VetdFrameEntry, group: string | null) => {
    const { id, title } = frame;
    const active = selected.includes(id);
    const working = activity.get(id);
    return (
      <div
        key={id}
        {...dropZone(group, id)}
        className={cn(
          'relative min-w-0 rounded-[6px]',
          group && 'ml-3',
          drop === `f:${id}` && 'border-t-2 border-brand'
        )}
      >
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
            draggable={editable}
            onDragStart={(event) => {
              dragging.current = id;
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('text/plain', title || id);
            }}
            onDragEnd={() => {
              dragging.current = null;
              setDrop(null);
            }}
            onClick={(event) => onLocate(id, event.shiftKey || event.metaKey || event.ctrlKey)}
            onDoubleClick={() => {
              if (editable) setRename({ kind: 'frame', id });
            }}
            className={cn(
              'flex h-[30px] w-full items-center gap-2 rounded-[6px] px-2 text-left',
              active ? 'bg-selection text-selection-foreground' : 'hover:bg-accent'
            )}
          >
            <Frame size={13} className="shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{title || id}</span>
            {working && (
              <span
                className={cn(
                  'size-1.5 shrink-0 rounded-full bg-brand',
                  working !== 'updated' && 'motion-safe:animate-pulse'
                )}
                title={working}
              />
            )}
            <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
              {formatSize(frame)}
            </span>
          </button>
        )}
      </div>
    );
  };
  const height = rail.current?.clientHeight || 700;
  return (
    <aside
      ref={rail}
      data-studio-left=""
      className="relative flex min-h-0 shrink-0 flex-col border-r border-border bg-background text-xs"
      style={{ width: shell.left }}
    >
      <section
        className="relative flex min-h-[96px] shrink-0 flex-col border-b border-border"
        style={{ height: `${split * 100}%` }}
      >
        <header className="flex h-[40px] shrink-0 items-center gap-1 px-2">
          <h2 className="ml-1 mr-auto truncate font-semibold">
            {t('Artboards')}{' '}
            <span className="pl-1 font-normal tabular-nums text-muted-foreground">
              {frames.size}
            </span>
          </h2>
          <StudioButton title={t('Search design')} onClick={onFind}>
            <Search size={14} />
          </StudioButton>
          <StudioButton
            title={t('New group')}
            disabled={!editable}
            onClick={() => {
              const id = crypto.randomUUID();
              session.setFrameGroups([
                ...groups,
                { id, name: `${t('New group')} ${groups.length + 1}`, frameIds: [] },
              ]);
              setRename({ kind: 'group', id });
            }}
          >
            <FolderPlus size={15} />
          </StudioButton>
          <StudioButton title={t('Add artboard')} disabled={!editable} onClick={onAdd}>
            <Plus size={16} />
          </StudioButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-2">
          {groups.map((group) => (
            <section key={group.id}>
              <div
                {...dropZone(group.id)}
                className={cn(
                  'group flex h-[28px] items-center gap-1 rounded-[6px]',
                  drop === `g:${group.id}` ? 'bg-selection' : 'hover:bg-accent'
                )}
              >
                <StudioButton
                  title={group.name}
                  disabled={!editable}
                  onClick={() => update(group, { collapsed: !group.collapsed })}
                >
                  {group.collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                </StudioButton>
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
                    className="min-w-0 flex-1 truncate text-left font-medium"
                    disabled={!editable}
                    onClick={() => setRename({ kind: 'group', id: group.id })}
                  >
                    {group.name}
                  </button>
                )}
                <button
                  type="button"
                  className="invisible px-2 text-muted-foreground hover:text-foreground group-hover:visible group-focus-within:visible"
                  title={t('Remove grouping')}
                  disabled={!editable}
                  onClick={() => session.setFrameGroups(groups.filter((item) => item !== group))}
                >
                  <X size={13} />
                </button>
              </div>
              {!group.collapsed &&
                group.frameIds.map((id) => {
                  const frame = frames.get(id);
                  return frame && row(frame, group.id);
                })}
            </section>
          ))}
          {!!groups.length && (
            <div
              {...dropZone(null)}
              className={cn('px-2 py-2 text-muted-foreground', drop === 'g:' && 'bg-selection')}
            >
              {t('Ungrouped artboards')}
            </div>
          )}
          {ungrouped.map((frame) => row(frame, null))}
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
        <SplitHandle
          side="bottom"
          value={split * height}
          reset={0.3 * height}
          label={t('Resize frame section')}
          onChange={(n) => setSplit(clamp(n / height, 0.15, 0.75, 0.3))}
        />
      </section>
      <section className="flex min-h-0 flex-1 flex-col">
        <h2 className="flex h-[40px] shrink-0 items-center gap-2 px-3 font-semibold">
          <Layers size={14} />
          {vt('layer.layers')}
        </h2>
        <div ref={layerSlot} data-studio-layer-tree="" className="min-h-0 flex-1" />
        {selected.length !== 1 && (
          <p className="absolute px-3 pt-12 leading-relaxed text-muted-foreground">
            {t('Choose an artboard to see its layers.')}
          </p>
        )}
      </section>
      <SplitHandle
        side="right"
        value={shell.left}
        reset={240}
        label={t('Resize frame list')}
        onChange={(n) => shell.resize('left', n)}
      />
    </aside>
  );
}
