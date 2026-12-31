import { useTranslation } from '@vetta-org/plugin-sdk';
import {
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { LayerBox } from '../vetta/src/canvas/layer-gestures';
import { layerTargets, solveLayerDraw } from '../vetta/src/canvas/layer-snapping';
import { SnapGuides } from '../vetta/src/canvas/SnapGuides';
import type { SnapRect } from '../vetta/src/canvas/snap';
import type { ViewportController } from '../vetta/src/canvas/use-viewport';
import { notify } from '../vetta/src/plugin-context';
import type { EditableLayer } from '../vetta/src/vetd/layer-source';
import type { VetdFrameEntry } from '../vetta/src/vetd/manifest-types';
import type { CreationTool } from './StudioTopBar';

export type TextDraftIntent = {
  left: number;
  top: number;
  width?: number;
  height?: number;
  sizing: 'hug' | 'wrap';
};

export type StudioCommand = { frameId: string } & (
  | { type: 'draw'; tool: CreationTool; box: LayerBox }
  | { type: 'draftText'; draft: TextDraftIntent }
  | { type: 'icon'; data: unknown }
  | { type: 'image'; file: File }
  | { type: 'group' | 'ungroup' | 'autoLayout' }
);

interface Stroke {
  frame: VetdFrameEntry;
  pointer: number;
  x: number;
  y: number;
  clientX: number;
  clientY: number;
  zoom: number;
  tool: CreationTool;
  targets: SnapRect[];
}

// The frame's live surface may not exist until after pointerup. Capture on the stable
// canvas and pass an immutable, frame-scoped intent to the editor, never replay DOM events.
export function useStudioCreation({
  enabled,
  active,
  frames,
  view,
  snap,
  select,
}: {
  enabled: boolean;
  active: string | null;
  frames: readonly VetdFrameEntry[];
  view: ViewportController;
  snap: boolean;
  select(id: string, additive: boolean): void;
}) {
  const { t } = useTranslation();
  const [tool, setTool] = useState<CreationTool>();
  const [command, setCommand] = useState<StudioCommand>();
  const [preview, setPreview] = useState<ReturnType<typeof solveLayerDraw>>();
  const [icons, setIcons] = useState(false);
  const layers = useRef<readonly EditableLayer[]>([]);
  const gesture = useRef<Stroke | null>(null);
  const lastFrame = useRef<string | null>(null);
  const assetTarget = useRef<string | null>(null);
  const { containerRef } = view;
  const cancel = useCallback(() => {
    const down = gesture.current;
    gesture.current = null;
    if (down && containerRef.current?.hasPointerCapture?.(down.pointer))
      containerRef.current.releasePointerCapture(down.pointer);
    assetTarget.current = null;
    setPreview(undefined);
    setCommand(undefined);
    setIcons(false);
    setTool(undefined);
  }, [containerRef]);
  useLayoutEffect(() => {
    if (active) lastFrame.current = active;
    const target = gesture.current?.frame.id ?? command?.frameId ?? assetTarget.current;
    if (!enabled || (target && (target !== active || !frames.some((f) => f.id === target))))
      cancel();
  }, [active, enabled, command, frames, cancel]);
  useEffect(() => {
    const blur = () => {
      if (gesture.current) cancel();
    };
    window.addEventListener('blur', blur);
    return () => window.removeEventListener('blur', blur);
  }, [cancel]);
  const choose = (next: CreationTool) => {
    cancel();
    if (!frames.length) return notify({ variant: 'info', message: t('studio.needFrame') });
    setTool(next);
  };
  const prepare = (icon: boolean) => {
    cancel();
    const frame = frames.find((item) => item.id === (active ?? lastFrame.current)) ?? frames[0];
    if (!frame) {
      notify({ variant: 'info', message: t('studio.needFrame') });
      return false;
    }
    if (active !== frame.id) select(frame.id, false);
    assetTarget.current = frame.id;
    setIcons(icon);
    return true;
  };
  const asset = (data: { type: 'icon'; data: unknown } | { type: 'image'; file: File }) => {
    const frameId = assetTarget.current;
    if (enabled && frameId && frameId === active) setCommand({ ...data, frameId });
    assetTarget.current = null;
  };
  const press = (event: PointerEvent<HTMLDivElement>) => {
    if (
      !tool ||
      !enabled ||
      event.button !== 0 ||
      !event.currentTarget.contains(event.target as Node)
    )
      return false;
    if (
      event.target instanceof Element &&
      event.target.closest('button,textarea,input,[role=dialog],[role=menu],[data-layer-panel]')
    )
      return false;
    event.preventDefault();
    event.stopPropagation();
    if (gesture.current || command) return true;
    const { x, y } = view.toWorld(event.clientX, event.clientY);
    const frame = frames.findLast(
      (f) => x >= f.x && y >= f.y && x <= f.x + f.width && y <= f.y + f.height
    );
    if (!frame) return true;
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = {
      frame,
      tool,
      pointer: event.pointerId,
      x: x - frame.x,
      y: y - frame.y,
      clientX: event.clientX,
      clientY: event.clientY,
      zoom: view.viewportRef.current.zoom,
      targets: snap
        ? layerTargets(active === frame.id ? layers.current : [], new Set(), frame)
        : [],
    };
    if (active !== frame.id) select(frame.id, false);
    return true;
  };
  const drag = (event: PointerEvent<HTMLDivElement>, finish = false) => {
    const down = gesture.current;
    if (!down || event.pointerId !== down.pointer) return false;
    event.preventDefault();
    event.stopPropagation();
    const dx = event.clientX - down.clientX;
    const dy = event.clientY - down.clientY;
    if (down.tool === 'text') {
      if (Math.hypot(dx, dy) < 3) {
        if (finish) {
          gesture.current = null;
          setPreview(undefined);
          setCommand({
            type: 'draftText',
            frameId: down.frame.id,
            draft: { left: Math.round(down.x), top: Math.round(down.y), sizing: 'hug' },
          });
        } else setPreview(undefined);
        return true;
      }
      const raw = solveLayerDraw(down.tool, down.x, down.y, dx, dy, down.zoom, event, down.targets);
      const box = {
        ...raw.box,
        width: Math.max(16, raw.box.width),
        height: Math.max(22, raw.box.height),
      };
      if (finish) {
        gesture.current = null;
        setPreview(undefined);
        setCommand({
          type: 'draftText',
          frameId: down.frame.id,
          draft: {
            left: box.left,
            top: box.top,
            width: box.width,
            height: box.height,
            sizing: 'wrap',
          },
        });
      } else setPreview({ ...raw, box });
      return true;
    }
    const result = solveLayerDraw(
      down.tool,
      down.x,
      down.y,
      dx,
      dy,
      down.zoom,
      event,
      down.targets
    );
    if (finish) {
      gesture.current = null;
      setPreview(undefined);
      setCommand({ type: 'draw', frameId: down.frame.id, tool: down.tool, box: result.box });
    } else setPreview(result);
    return true;
  };
  const lost = (event: PointerEvent<HTMLDivElement>) => {
    if (gesture.current?.pointer === event.pointerId) cancel();
  };
  const frame = gesture.current?.frame;
  const overlay = preview && frame && (
    <div className="pointer-events-none absolute z-30" style={{ left: frame.x, top: frame.y }}>
      <div
        data-layer-creation=""
        className="absolute vetd-marquee-fill"
        style={{
          ...preview.box,
          outline: 'calc(1px * var(--vetd-lscale)) solid var(--vetd-selected)',
          borderRadius: tool === 'ellipse' ? '50%' : 0,
        }}
      />
      {preview.snap && (
        <SnapGuides {...preview.snap} studio scale={1 / view.viewportRef.current.zoom} />
      )}
    </div>
  );
  return {
    tool,
    choose,
    cancel,
    prepare,
    asset,
    icons,
    closeIcons: useCallback(() => setIcons(false), []),
    layers,
    command,
    setCommand,
    press,
    drag,
    lost,
    overlay,
  };
}
