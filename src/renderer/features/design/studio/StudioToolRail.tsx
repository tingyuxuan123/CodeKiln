import { useTranslation } from '@vetta-org/plugin-sdk';
import {
  Eye,
  EyeOff,
  Frame,
  Hand,
  Maximize,
  MessageSquare,
  Minus,
  MousePointer2,
  Palette,
  Plus,
  Redo2,
  Undo2,
} from 'lucide-react';
import { useSyncExternalStore } from 'react';
import type { CanvasTool } from '../vetta/src/canvas/ControlBar';
import { StudioButton } from './StudioShell';
import { useStudioStrings } from './useStudioStrings';

interface Tools {
  tool: CanvasTool;
  hasLayerTools: boolean;
  canEdit: boolean;
  notesVisible: boolean;
  pending: number;
  canUndo: boolean;
  canRedo: boolean;
  onHistory(direction: 'undo' | 'redo'): void;
  onChange(tool: CanvasTool): void;
  onToggleNotes(): void;
  onDesignSystems(): void;
  toolsSlot(node: HTMLDivElement | null): void;
}

export function StudioToolRail(props: Tools) {
  const { t } = useTranslation();
  const { tool, onChange, canEdit, hasLayerTools, toolsSlot } = props;
  return (
    <aside
      data-studio-tools=""
      className="flex w-[44px] shrink-0 flex-col items-center gap-1 overflow-y-auto overscroll-contain border-r border-border bg-background py-2 [scrollbar-width:none]"
    >
      {!hasLayerTools && (
        <>
          <StudioButton
            title={`${t('controlbar.select')} (V)`}
            active={tool === 'select'}
            onClick={() => onChange('select')}
          >
            <MousePointer2 size={16} />
          </StudioButton>
          <StudioButton
            title={`${t('controlbar.hand')} (H)`}
            active={tool === 'hand'}
            onClick={() => onChange('hand')}
          >
            <Hand size={16} />
          </StudioButton>
        </>
      )}
      <div ref={toolsSlot} className="empty:hidden" />
      <StudioButton
        title={`${t('controlbar.frame')} (F)`}
        active={tool === 'frame'}
        disabled={!canEdit}
        onClick={() => onChange(tool === 'frame' ? 'select' : 'frame')}
      >
        <Frame size={16} />
      </StudioButton>
      <div className="my-1 h-px w-5 shrink-0 bg-border" />
      <StudioButton
        title={t('controlbar.undo')}
        disabled={!canEdit || !props.canUndo}
        onClick={() => props.onHistory('undo')}
      >
        <Undo2 size={15} />
      </StudioButton>
      <StudioButton
        title={t('controlbar.redo')}
        disabled={!canEdit || !props.canRedo}
        onClick={() => props.onHistory('redo')}
      >
        <Redo2 size={15} />
      </StudioButton>
      <div className="my-1 h-px w-5 shrink-0 bg-border" />
      <StudioButton
        title={t('controlbar.designSystems')}
        disabled={!canEdit}
        onClick={props.onDesignSystems}
      >
        <Palette size={16} />
      </StudioButton>
      <StudioButton
        title={`${t('controlbar.note')} (C)`}
        active={tool === 'note'}
        onClick={() => onChange(tool === 'note' ? 'select' : 'note')}
      >
        <MessageSquare size={15} />
        {props.pending > 0 && (
          <span className="absolute -top-0.5 -right-1 rounded-full bg-brand px-1 text-[10px] tabular-nums text-brand-foreground">
            {props.pending}
          </span>
        )}
      </StudioButton>
      <StudioButton
        title={`${t('controlbar.note')} (Shift+C)`}
        active={props.notesVisible}
        onClick={props.onToggleNotes}
      >
        {props.notesVisible ? <Eye size={15} /> : <EyeOff size={15} />}
      </StudioButton>
    </aside>
  );
}

export function StudioZoomBar({
  zoom,
  onZoom,
  onFit,
  onReset,
}: {
  zoom: { get(): number; subscribe(fn: () => void): () => void };
  onZoom(direction: 1 | -1): void;
  onFit(): void;
  onReset(): void;
}) {
  const value = useSyncExternalStore(zoom.subscribe, zoom.get);
  const { t } = useStudioStrings();
  const { t: vt } = useTranslation();
  return (
    <div
      data-studio-zoom=""
      className="absolute right-3 bottom-3 z-30 flex items-center rounded-full border border-border bg-popover p-1 shadow-sm"
      onPointerDown={(event) => event.stopPropagation()}
      onPointerMove={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
    >
      <StudioButton title={t('Fit all artboards')} onClick={onFit}>
        <Maximize size={14} />
      </StudioButton>
      <StudioButton title={vt('controlbar.zoomOut')} onClick={() => onZoom(-1)}>
        <Minus size={14} />
      </StudioButton>
      <button
        type="button"
        className="h-[28px] min-w-12 rounded-[6px] text-xs tabular-nums hover:bg-accent"
        title={vt('controlbar.zoomReset')}
        onClick={onReset}
      >
        {Math.round(value * 100)}%
      </button>
      <StudioButton title={vt('controlbar.zoomIn')} onClick={() => onZoom(1)}>
        <Plus size={14} />
      </StudioButton>
    </div>
  );
}
