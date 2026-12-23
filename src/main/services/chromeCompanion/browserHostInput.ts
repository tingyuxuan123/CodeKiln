import { parseBrowserKey } from '@shared/browser/interactionScripts';
import { PAGE_SETTLE_FRAMES_SCRIPT } from '@shared/browser/pageScripts';
import type { BrowserPage } from './browserHostPage';
import { isRecord } from './browserHostRequest';

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };

const KEY_CODES = new Map(
  Object.entries({
    Enter: 13,
    Tab: 9,
    Escape: 27,
    Backspace: 8,
    Delete: 46,
    Space: 32,
    ArrowUp: 38,
    ArrowDown: 40,
    ArrowLeft: 37,
    ArrowRight: 39,
    Home: 36,
    End: 35,
    PageUp: 33,
    PageDown: 34,
  })
);
const MODIFIERS = new Map(Object.entries({ alt: 1, control: 2, meta: 4, shift: 8 }));

function coordinates(x: unknown, y: unknown): Point {
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < 0 ||
    y < 0
  ) {
    throw new Error('Invalid Chrome pointer coordinates');
  }
  return { x, y };
}

// elementFromPoint and activeElement are local to a shadow root / frame. Check every
// enclosing root and convert to top-level CSS coordinates, including iframe borders.
const EDITABLE = `el.isContentEditable || (!el.readOnly && (el.tagName === 'TEXTAREA' ||
  (el.tagName === 'INPUT' && !/^(file|hidden|checkbox|radio|button|submit|reset|image)$/.test(el.type))))`;
const BOX_SCRIPT = `
  if (editable && !(${EDITABLE})) return 'not-editable';
  if (scroll) el.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
  const rect=el.getBoundingClientRect();
  let {x,y,width,height}=rect;
  if (!(width>0 && height>0)) return 'covered';
  for (let current=el; current;) {
    const root=current.getRootNode();
    if (hitTest) {
      const hit=root.elementFromPoint(x+width/2,y+height/2);
      if (!current.isConnected || current.matches(':disabled,[aria-disabled="true"]') ||
          !(hit===current || current.contains(hit))) return 'covered';
    }
    if (root.host) { current=root.host; continue; }
    if (root===document) break;
    const frame=current.ownerDocument.defaultView?.frameElement;
    if (!frame) return 'stale';
    const r=frame.getBoundingClientRect();
    const sx=frame.offsetWidth ? r.width/frame.offsetWidth : 1;
    const sy=frame.offsetHeight ? r.height/frame.offsetHeight : 1;
    x=r.x+(x+frame.clientLeft)*sx;
    y=r.y+(y+frame.clientTop)*sy;
    width*=sx; height*=sy;
    current=frame;
  }
  if (hitTest && document.visibilityState==='hidden') return 'covered';
  return hitTest ? {x:x+width/2,y:y+height/2} : {x,y,width,height};`;

const CHECK_FOCUS = `
  if (!(${EDITABLE}) || el.matches(':disabled,[aria-disabled="true"]')) return 'not-editable';
  if (document.visibilityState === 'hidden' || !document.hasFocus()) return 'no-focus';
  for (let current=el; current;) {
    const root=current.getRootNode();
    if (root.activeElement!==current) return 'no-focus';
    if (root===document) break;
    current=root.host || current.ownerDocument.defaultView?.frameElement;
    if (!current) return 'stale';
  }
  const value = el.isContentEditable ? el.innerText : el.value;`;

export class BrowserInput {
  constructor(
    private readonly page: BrowserPage,
    private readonly assistantName: string
  ) {}

  async box(ref: string): Promise<Box> {
    const result = await this.page.bound(
      ref,
      `const scroll=false,hitTest=false,editable=false;${BOX_SCRIPT}`
    );
    if (
      !isRecord(result) ||
      typeof result.width !== 'number' ||
      typeof result.height !== 'number' ||
      typeof result.x !== 'number' ||
      typeof result.y !== 'number'
    ) {
      throw new Error('Chrome element has no visible bounding box');
    }
    return { x: result.x, y: result.y, width: result.width, height: result.height };
  }

  private async point(ref: string, scroll: boolean, editable = false): Promise<Point> {
    const result = await this.page.bound(
      ref,
      `const scroll=${scroll},hitTest=true,editable=${editable};${BOX_SCRIPT}`
    );
    if (result === 'not-editable') throw new Error('Input is not editable');
    if (!isRecord(result)) throw new Error('Element is covered or not visible');
    return coordinates(result.x, result.y);
  }

  private async verifyPoint(point: Point, ref?: string, editable = false) {
    if (ref) {
      const current = await this.point(ref, false, editable);
      if (current.x !== point.x || current.y !== point.y)
        throw new Error('Chrome target moved before input; run browser_snapshot.');
    } else if (
      (await this.page.request.evaluate(
        `document.visibilityState !== 'hidden' && !!document.elementFromPoint(${point.x},${point.y})`
      )) !== true
    ) {
      throw new Error('No visible target at Chrome coordinates');
    }
  }

  private mouse(
    type: 'mouseMoved' | 'mousePressed' | 'mouseReleased',
    point: Point,
    dragging = false
  ) {
    const move = type === 'mouseMoved';
    return this.page.request.cdp(
      'Input.dispatchMouseEvent',
      {
        type,
        ...point,
        button: move && !dragging ? 'none' : 'left',
        buttons: dragging || type === 'mousePressed' ? 1 : 0,
        clickCount: move ? 0 : 1,
      },
      true
    );
  }

  private async pointer(point: Point, ref: string | undefined, kind: 'click' | 'fill' | 'move') {
    const label = kind === 'move' ? '悬停元素…' : kind === 'fill' ? '正在输入…' : '正在点击…';
    await this.page.request.overlay({
      assistantName: this.assistantName,
      label,
      pointer: { ...point, kind },
    });
    if (ref) this.page.ref(ref);
    await this.mouse('mouseMoved', point);
    if (kind === 'move') return;
    // Hover handlers may mount dialogs or reflow the target after the visual cue.
    await this.page.request.evaluate(PAGE_SETTLE_FRAMES_SCRIPT);
    if (ref) await this.verifyPoint(point, ref, kind === 'fill');
    else await this.checkCoordinateTarget(point, false);
    await this.mouse('mousePressed', point);
    await this.mouse('mouseReleased', point);
  }

  async click(ref: string, hover = false): Promise<void> {
    await this.pointer(await this.point(ref, true), ref, hover ? 'move' : 'click');
  }

  async clickXY(x: unknown, y: unknown): Promise<void> {
    const point = coordinates(x, y);
    await this.checkBounds(point);
    await this.checkCoordinateTarget(point, true);
    await this.pointer(point, undefined, 'click');
  }

  private async checkBounds(...points: Point[]): Promise<void> {
    const { width, height } = await this.page.viewport();
    if (points.some(({ x, y }) => x >= width || y >= height)) {
      throw new Error(`Outside Chrome CSS viewport: 0 <= x < ${width}, 0 <= y < ${height}.`);
    }
  }

  private async checkCoordinateTarget(point: Point, remember: boolean): Promise<void> {
    const result = await this.page.request.evaluate(`(() => {
      const target = document.elementFromPoint(${point.x},${point.y});
      if (!target || document.visibilityState==='hidden') return false;
      if (${remember}) {
        window.__ensoCompanionHit = new WeakRef(target);
        return true;
      }
      const previous = window.__ensoCompanionHit?.deref();
      delete window.__ensoCompanionHit;
      return previous===target;
    })()`);
    if (result !== true) throw new Error('Chrome coordinate target changed or is covered.');
  }

  async drag(params: Record<string, unknown>): Promise<void> {
    const fromRef = params.fromRef === undefined ? undefined : this.page.ref(params.fromRef);
    const toRef = params.toRef === undefined ? undefined : this.page.ref(params.toRef);
    const from = fromRef
      ? await this.point(fromRef, false)
      : coordinates(params.fromX, params.fromY);
    const to = toRef ? await this.point(toRef, false) : coordinates(params.toX, params.toY);
    // Even a mouse move can trigger a hover handler. Never guess a scale or clamp a bad target.
    if (!fromRef || !toRef) await this.checkBounds(from, to);
    await this.mouse('mouseMoved', from);
    await this.verifyPoint(to, toRef);
    await this.verifyPoint(from, fromRef);
    await this.mouse('mousePressed', from);
    await this.mouse('mouseMoved', to, true);
    await this.mouse('mouseReleased', to);
  }

  async key(raw: string, selectAll = false): Promise<void> {
    const { keyCode, modifiers } = parseBrowserKey(raw);
    if (typeof keyCode !== 'string' || !keyCode) throw new Error('Invalid Chrome key');
    // The shared parser normalizes ArrowLeft to Electron's Left, unlike CDP.
    const name = /^(Up|Down|Left|Right)$/.test(keyCode) ? `Arrow${keyCode}` : keyCode;
    const key = name === 'Space' ? ' ' : name;
    const code = /^[a-z]$/i.test(name)
      ? `Key${name.toUpperCase()}`
      : /^\d$/.test(name)
        ? `Digit${name}`
        : name;
    const mask = modifiers.reduce((m, mod) => m | (MODIFIERS.get(mod) ?? 0), 0);
    const vk = KEY_CODES.get(name) ?? (name.length === 1 ? name.toUpperCase().charCodeAt(0) : 0);
    const event = {
      key,
      code,
      modifiers: mask,
      ...(vk ? { windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk } : {}),
    };
    const send = (params: Record<string, unknown>) =>
      this.page.request.cdp('Input.dispatchKeyEvent', params, true);
    await send({ ...event, type: 'rawKeyDown', ...(selectAll ? { commands: ['selectAll'] } : {}) });
    if (key.length === 1 && mask === 0)
      await send({ type: 'char', text: key, unmodifiedText: key });
    await send({ ...event, type: 'keyUp' });
  }

  private async verifyInput(ref: string, expected?: string): Promise<boolean> {
    const check =
      expected === undefined
        ? `return value ? 'nonempty' : 'empty';`
        : `return value === ${JSON.stringify(expected)} ? 'ok' : 'mismatch';`;
    const result = await this.page.bound(ref, `${CHECK_FOCUS}\n${check}`);
    if (expected === undefined && (result === 'empty' || result === 'nonempty'))
      return result === 'empty';
    if (expected !== undefined && result === 'ok') return true;
    throw new Error('Could not verify Chrome input focus or value. Do not retry blindly.');
  }

  async type(ref: string, text: string, submit: boolean): Promise<void> {
    await this.pointer(await this.point(ref, true, true), ref, 'fill');
    if (!(await this.verifyInput(ref))) {
      // On macOS raw Meta+A alone does not execute AppKit selectAll.
      await this.key(process.platform === 'darwin' ? 'Meta+a' : 'Control+a', true);
      await this.verifyInput(ref);
      await this.key('Backspace');
      await this.verifyInput(ref, '');
    }
    if (text.length) await this.page.request.cdp('Input.insertText', { text }, true);
    await this.page.request.evaluate(PAGE_SETTLE_FRAMES_SCRIPT);
    await this.verifyInput(ref, text);
    if (submit) await this.key('Enter');
  }
}
