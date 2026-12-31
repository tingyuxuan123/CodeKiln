import type { VetdFrameGroup } from '../vetta/src/vetd/manifest-types';

export interface StudioWidths {
  left: number;
  right: number;
  ai: number;
  leftOpen: boolean;
  rightOpen: boolean;
}
export interface EscapeOwners {
  popup: boolean;
  find: boolean;
  editing: boolean;
  tool: boolean;
  layer: boolean;
  frame: boolean;
}
type StudioKey = Pick<
  KeyboardEvent,
  'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'repeat' | 'isComposing'
> & { keyCode?: number };
export const initialWidths: StudioWidths = {
  left: 260,
  right: 260,
  ai: 340,
  leftOpen: true,
  rightOpen: true,
};
export function clamp(value: number, min: number, max: number, fallback: number) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

// This decides which panels occupy space. Never subtract their widths from client
// coordinates: useViewport measures the remaining flex item directly.
export function canvasRegion(
  width: number,
  prefs: StudioWidths,
  open: boolean,
  windowWidth = width,
  floating = false
) {
  const ai = clamp(prefs.ai, 300, 480, initialWidths.ai);
  const inspector = clamp(prefs.right, 240, 340, initialWidths.right);
  const rail = clamp(prefs.left, 180, 420, initialWidths.left);
  const right = prefs.rightOpen && width - inspector >= 320 ? inspector : 0;
  const left = prefs.leftOpen && width - right - rail >= 320 ? rail : 0;
  const docked = open && !floating && windowWidth >= 1440 && width - left - right - ai >= 400;
  return { left, right, ai, docked };
}

export function togglePanel(
  width: number,
  prefs: StudioWidths,
  side: 'left' | 'right'
): StudioWidths {
  const visible = canvasRegion(width, prefs, false);
  const opening = visible[side] === 0;
  const next = { ...prefs, [`${side}Open`]: opening };
  if (opening && next.leftOpen && next.rightOpen && width - next.left - next.right < 320) {
    if (side === 'left') next.rightOpen = false;
    else next.leftOpen = false;
  }
  return next;
}

export function moveToGroup(
  groups: VetdFrameGroup[],
  id: string,
  group: string | null,
  before?: string
) {
  if (id === before || (group !== null && !groups.some((item) => item.id === group))) return groups;
  return groups.map((item) => {
    const frameIds = item.frameIds.filter((frame) => frame !== id);
    if (item.id === group) {
      const index = before ? frameIds.indexOf(before) : -1;
      frameIds.splice(index < 0 ? frameIds.length : index, 0, id);
    }
    return { ...item, frameIds };
  });
}

const order: (keyof EscapeOwners)[] = ['popup', 'find', 'editing', 'tool', 'layer', 'frame'];
export function studioEscape(owners: EscapeOwners) {
  return order.find((owner) => owners[owner]) ?? null;
}
export function studioShortcut(event: StudioKey, editing: boolean) {
  if (editing || event.altKey || event.isComposing || event.keyCode === 229 || event.repeat)
    return null;
  const key = event.key.toLowerCase();
  if (event.metaKey || event.ctrlKey) {
    if (key === '+' || key === '=') return 'zoomIn';
    if (event.shiftKey) return null;
    switch (key) {
      case '-':
        return 'zoomOut';
      case '0':
        return 'actual';
      case 'k':
        return 'ask';
      case 'j':
        return 'chat';
      case 'f':
        return 'find';
      case '1':
        return 'fit';
      case '2':
        return 'focus';
      default:
        return null;
    }
  }
  if (event.shiftKey) return key === 'c' ? 'notes' : null;
  switch (key) {
    case 'r':
      return 'rect';
    case 'o':
      return 'ellipse';
    case 'l':
      return 'line';
    case 't':
      return 'text';
    case 'i':
      return 'icon';
    case 'v':
      return 'select';
    case 'h':
      return 'hand';
    case 'f':
      return 'frame';
    case 'c':
      return 'note';
    default:
      return null;
  }
}
