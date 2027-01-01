import { useTranslation } from '@vetta-org/plugin-sdk';
import {
  ChevronRight,
  Circle,
  Eye,
  EyeOff,
  Group,
  Image,
  LockOpen,
  Minus,
  Shapes,
  Square,
  Type,
} from 'lucide-react';
import { type DragEvent, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import type { DropPosition } from '../vetta/src/vetd/layer-structure';
import { studioAction } from './controls/StudioSection';
import { type FrameTree, filterFrameTree } from './frame-tree-cache';
import { useLeftRailStrings } from './left-rail-strings';
import type { InactiveLayerAction } from './StudioLayerTreeProvider';

export function FrameTreeRows({
  frame,
  editable,
  simple,
  query,
  onPick,
}: {
  frame: FrameTree | null | undefined;
  editable: boolean;
  simple: boolean;
  query: string;
  onPick(target: string, fit: boolean, action?: InactiveLayerAction): void;
}) {
  const { t } = useLeftRailStrings();
  const { t: vt } = useTranslation();
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const pending = useRef<AbortController | null>(null);
  const drag = useRef<{ from: string; frame: FrameTree } | null>(null);
  const [drop, setDrop] = useState<{ target: string; where: DropPosition } | null>(null);
  const endDrag = () => {
    drag.current = null;
    setDrop(null);
  };
  // A first click mounts the live portal, replacing this row. Defer only mouse clicks on
  // the inactive label/icon long enough to let their native dblclick reach the same row.
  useEffect(() => () => pending.current?.abort(), []);
  if (!frame?.rows.length)
    return (
      <div className="h-7 truncate pl-8 leading-7 text-muted-foreground">
        {frame === undefined ? '…' : t(frame ? 'No layers' : 'Could not read layers')}
      </div>
    );
  const branches = new Set(frame.rows.flatMap((row) => row.parents));
  const rows = filterFrameTree(frame.rows, query, simple, folded);
  return rows.map((row) => {
    const { name, target, text, tag, depth, hidden, movable, container, parents, drawing } = row;
    const branch = branches.has(target);
    const icon = tag === 'svg';
    const kind =
      tag === 'img' ? 'image' : branch ? 'group' : text ? 'text' : (drawing?.shape ?? 'shape');
    const Icon = icon
      ? Shapes
      : { image: Image, group: Group, text: Type, shape: Square, ellipse: Circle, line: Minus }[
          kind
        ];
    const label =
      name ||
      text ||
      (icon ? t('Icon') : `${vt(`layer.${kind}`)}${drawing ? ` ${drawing.ordinal}` : ''}`);
    const expanded = !folded.has(target);
    const pick = (fit = false, action?: InactiveLayerAction) => {
      pending.current?.abort();
      onPick(target, fit, action);
    };
    const insertion = (event: DragEvent) => {
      const moving = drag.current;
      if (
        !editable ||
        query ||
        !moving ||
        moving.frame !== frame ||
        moving.from === target ||
        parents.includes(moving.from)
      )
        return null;
      const rect = event.currentTarget.getBoundingClientRect();
      const ratio = (event.clientY - rect.top) / Math.max(1, rect.height);
      const where: DropPosition =
        container && ratio >= 0.25 && ratio < 0.75 ? 'inside' : ratio < 0.5 ? 'before' : 'after';
      if (!movable && where !== 'inside') return null;
      event.preventDefault();
      event.stopPropagation();
      return { target, where };
    };
    return (
      <div
        key={target}
        className="group relative flex h-[28px] min-w-0 items-center rounded-md pr-1 hover:bg-accent"
        style={{ paddingLeft: 14 + Math.min(7, depth) * 12 }}
        draggable={editable && !!movable && !query}
        onDragStart={(event) => {
          if (!editable || !movable || query) return;
          drag.current = { from: target, frame };
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('application/x-vetd-layer', target);
        }}
        onDragOver={(event) => setDrop(insertion(event))}
        onDragEnd={endDrag}
        onDrop={(event) => {
          const boundary = insertion(event);
          const from = drag.current?.from;
          endDrag();
          if (from && boundary) onPick(from, false, { moveTo: target, where: boundary.where });
        }}
        onContextMenu={(event) => {
          if (!editable) return;
          event.preventDefault();
          event.stopPropagation();
          pick(false, { x: event.clientX, y: event.clientY });
        }}
      >
        {drop?.target === target && (
          <div
            data-insertion={drop.where}
            className={cn(
              'pointer-events-none absolute inset-x-0 z-10',
              drop.where === 'inside'
                ? 'inset-y-0 rounded-md bg-selection/40 ring-1 ring-brand ring-inset'
                : cn('h-0.5 bg-brand', drop.where === 'before' ? 'top-0' : 'bottom-0')
            )}
          />
        )}
        {branch && !query ? (
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={vt(expanded ? 'layer.collapseBranch' : 'layer.expandBranch')}
            className={cn(studioAction, 'w-4')}
            onClick={() => {
              const next = new Set(folded);
              if (expanded) next.add(target);
              else next.delete(target);
              setFolded(next);
            }}
          >
            <ChevronRight
              size={13}
              className={cn('motion-safe:transition-transform', expanded && 'rotate-90')}
            />
          </button>
        ) : (
          <span className="w-4 shrink-0" />
        )}
        <button
          type="button"
          title={label}
          data-layer-target={target}
          className={cn(
            'flex h-full min-w-0 flex-1 items-center gap-2 text-left',
            hidden && 'opacity-45'
          )}
          onClick={(e) => {
            if (!e.detail) return pick();
            pending.current?.abort();
            if (e.detail !== 1) return;
            const controller = new AbortController();
            pending.current = controller;
            const timer = setTimeout(() => pick(), 280);
            const cancel = () => controller.abort();
            controller.signal.addEventListener('abort', () => clearTimeout(timer));
            window.addEventListener('pointerdown', cancel, {
              capture: true,
              signal: controller.signal,
            });
            window.addEventListener('keydown', cancel, {
              capture: true,
              signal: controller.signal,
            });
          }}
          onDoubleClick={() => pick(false, editable ? 'rename' : undefined)}
        >
          <Icon
            size={14}
            className="shrink-0 text-muted-foreground"
            onDoubleClick={(event) => {
              event.stopPropagation();
              pick(true);
            }}
          />
          <span className="min-w-0 truncate">{label}</span>
        </button>
        {editable && (
          <>
            <button
              type="button"
              className={cn(
                studioAction,
                'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
              )}
              aria-label={vt('layer.lock')}
              title={vt('layer.lock')}
              data-static-action="lock"
              onClick={() => pick(false, 'lock')}
            >
              <LockOpen size={13} />
            </button>
            <button
              type="button"
              className={cn(
                studioAction,
                !hidden && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
              )}
              aria-label={vt(hidden ? 'layer.show' : 'layer.hide')}
              title={vt(hidden ? 'layer.show' : 'layer.hide')}
              data-static-action="visibility"
              onClick={() => pick(false, 'visibility')}
            >
              {hidden ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </>
        )}
      </div>
    );
  });
}
