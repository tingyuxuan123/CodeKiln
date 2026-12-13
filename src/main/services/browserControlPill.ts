import { type Locale, translate } from '@shared/i18n';
import type { BrowserAutomation } from '@shared/types/browser';
import { type MouseInputEvent, type Rectangle, WebContentsView } from 'electron';

interface PillState {
  tabId: string;
  conversationId: string;
  phase: BrowserAutomation['phase'];
  checking?: boolean;
  locale: Locale;
  dark: boolean;
  progress: string;
}

type Point = Pick<Rectangle, 'x' | 'y'>;
const gap = 8;
const height = 58;
const buttonWidth = 90;
const chrome = 14;
const clamp = (value: number, min: number, max: number) =>
  Math.round(Math.min(max, Math.max(min, value)));

/** Coordinates are window DIP, not device-emulated page coordinates. */
export function controlBounds(page: Rectangle, locale: Locale, at?: Point): Rectangle | null {
  if (page.width < 218 || page.height < height + 2 * gap) return null;
  const width = Math.min(page.width - 2 * gap, locale === 'zh' ? 286 : 318);
  return {
    width,
    height,
    x: clamp(
      at?.x ?? page.x + (page.width - width) / 2,
      page.x + gap,
      page.x + page.width - width - gap
    ),
    y: clamp(
      at?.y ?? page.y + page.height - height - 14,
      page.y + gap,
      page.y + page.height - height - gap
    ),
  };
}

// No preload, bridge, external resources, page script or guest-supplied content. The
// tiny native hit area and the HTML button share their geometry and never cover the page.
const html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>
*{box-sizing:border-box}body{margin:0;user-select:none;font:500 13px/1.25 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#312d2a;--paper:#fffefbf7;--rule:#27180b1f;--ink:#302b28;--label:#fff;--accent:#ed682b}
body.dark{--paper:#272422f7;--ink:#fffaf4;--label:#2f211b;--rule:#ffffff30;--accent:#ff995f;color:#fff9f2}
main{display:flex;align-items:center;gap:8px;position:absolute;inset:7px 8px 9px;padding:0 6px 0 11px;border-radius:23px;background:var(--paper);box-shadow:0 2px 7px #26190a24,0 0 0 1px var(--rule),inset 0 1px #ffffff45;cursor:grab}
main:active{cursor:grabbing}#label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;letter-spacing:.01em}
svg{width:19px;height:19px;flex:none;color:var(--accent)}#count{font-size:11px;opacity:.7;font-variant-numeric:tabular-nums}#count:empty{display:none}
button{flex:none;margin-left:auto;width:${buttonWidth}px;height:30px;color:var(--label);background:var(--ink);border:0;border-radius:18px;cursor:pointer;font:600 12px/1 system-ui;transition:transform 100ms ease,opacity 130ms ease}
button:hover{opacity:.88}button:active{transform:scale(.96)}button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
body.manual svg{color:currentColor}body.manual button{background:#b94719;color:white}
@media(max-width:265px){main{gap:5px;padding-left:8px}svg{width:15px;height:15px}}
@media(prefers-reduced-motion:no-preference){main{animation:enter .2s ease-out}body.busy svg{animation:breathe 1.6s ease-in-out infinite alternate}@keyframes breathe{to{transform:scale(.85);opacity:.66}}@keyframes enter{from{opacity:0;transform:translateY(4px)}}}
</style></head><body><main><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"><path d="M12 2v5m0 10v5M2 12h5m10 0h5M4.9 4.9l3.5 3.5m7.2 7.2 3.5 3.5M4.9 19.1l3.5-3.5m7.2-7.2 3.5-3.5"/></svg><span id="label" role="status"></span><span id="count"></span><button type="button"></button></main></body></html>`;

/** One app-owned view above the foreground guest, never an element of a remote site. */
export class BrowserControlPill {
  private view?: WebContentsView;
  private model?: PillState;
  private page?: Rectangle;
  private bounds?: Rectangle;
  private offset?: Point;
  private press?: { button: boolean; start: Point };
  private paintKey = '';
  private ready = false;
  private interactive = false;

  constructor(
    private readonly toggle: (target: {
      tabId: string;
      conversationId: string;
      manual: boolean;
    }) => void,
    private readonly returnFocus?: (tabId: string) => void
  ) {}

  private create() {
    const view = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        focusOnNavigation: false,
        partition: 'kiln-browser-control',
      },
    });
    view.setBackgroundColor('#00000000');
    view.setVisible(false);
    const wc = view.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (event) => event.preventDefault());
    wc.on('before-mouse-event', (_, mouse) => {
      if (this.view === view) this.mouse(mouse);
    });
    wc.on('before-input-event', (event, key) => {
      if (this.view !== view || !this.interactive || key.type !== 'keyDown' || key.isAutoRepeat)
        return;
      if (key.key === 'Enter' || key.key === ' ') {
        event.preventDefault();
        const target = this.model;
        void wc
          .executeJavaScript(
            'document.hasFocus() && document.activeElement === document.querySelector("button")'
          )
          .then((focused: unknown) => {
            if (focused === true && this.model === target && this.view === view && !this.press)
              this.activate();
          })
          .catch(() => {});
      }
    });
    wc.on('blur', () => {
      this.press = undefined;
    });
    wc.on('render-process-gone', () => {
      if (this.view === view) this.dispose();
    });
    void wc
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
      .then(() => {
        if (this.view !== view) return;
        this.ready = true;
        this.paint();
      })
      .catch(() => {
        if (this.view === view) this.dispose();
      });
    return view;
  }

  show(page: Rectangle, model: PillState): WebContentsView | undefined {
    const last = this.model;
    if (last?.tabId !== model.tabId || last.conversationId !== model.conversationId) {
      this.hide();
      this.offset = undefined;
    }
    const bounds = controlBounds(
      page,
      model.locale,
      this.offset && { x: page.x + this.offset.x, y: page.y + this.offset.y }
    );
    if (!bounds) {
      this.hide();
      return;
    }
    if ((last?.phase === 'manual') !== (model.phase === 'manual')) {
      this.press = undefined;
      this.interactive = false;
    }
    this.model = model;
    this.page = page;
    this.bounds = bounds;
    this.view ??= this.create();
    this.view.setBounds(bounds);
    this.paint();
    return this.view;
  }

  private paint() {
    const model = this.model;
    const bounds = this.bounds;
    const view = this.view;
    if (!this.ready || !model || !view || !bounds) return;
    const manual = model.phase === 'manual';
    const compact = !!model.progress || bounds.width < (model.locale === 'zh' ? 272 : 306);
    const t = (key: string) => translate(model.locale, key);
    const label = t(
      manual
        ? compact
          ? 'Manual control'
          : 'You control this tab'
        : model.phase === 'recheck'
          ? compact
            ? 'Awaiting read'
            : 'Waiting for a fresh page read'
          : model.checking
            ? compact
              ? 'Checking'
              : 'Checking the page'
            : compact
              ? 'Agent active'
              : 'Agent is using this tab'
    );
    const button = t(manual ? 'Return to AI' : 'Take over');
    const classes = [
      model.dark ? 'dark' : '',
      manual ? 'manual' : '',
      model.phase === 'running' ? 'busy' : '',
    ].join(' ');
    const data = JSON.stringify([
      label,
      button,
      bounds.width < 247 ? '' : model.progress,
      classes,
      t('Drag to move'),
    ]);
    if (this.paintKey === data) return;
    this.paintKey = data;
    void view.webContents
      .executeJavaScript(
        `(()=>{const [label,action,count,classes,hint]=${data};document.body.className=classes;document.querySelector('main').title=hint;document.getElementById('label').textContent=label;document.getElementById('count').textContent=count;document.querySelector('button').textContent=action})()`
      )
      .then(() => {
        if (this.view !== view || this.paintKey !== data || !this.model) return;
        this.interactive = true;
        view.setVisible(true);
      })
      .catch(() => {
        if (this.view === view) this.dispose();
      });
  }

  private activate() {
    const m = this.model;
    if (m && this.interactive)
      this.toggle({
        tabId: m.tabId,
        conversationId: m.conversationId,
        manual: m.phase === 'manual',
      });
  }

  private mouse({ type, button, x, y }: MouseInputEvent) {
    const bounds = this.bounds;
    const model = this.model;
    const page = this.page;
    if (!this.interactive || !bounds || !model || !page) return;
    const hit =
      x >= bounds.width - chrome - buttonWidth && x < bounds.width - chrome && y >= 13 && y < 43;
    if (type === 'mouseDown') {
      this.press = button === 'left' ? { button: hit, start: { x, y } } : undefined;
    } else if (type === 'mouseMove' && this.press && !this.press.button) {
      const next = controlBounds(page, model.locale, {
        x: bounds.x + x - this.press.start.x,
        y: bounds.y + y - this.press.start.y,
      });
      if (!next) return;
      this.offset = { x: next.x - page.x, y: next.y - page.y };
      this.bounds = next;
      this.view?.setBounds(next);
    } else if (type === 'mouseUp') {
      const activate = this.press?.button && hit && button === 'left';
      const dragged = this.press && !this.press.button;
      this.press = undefined;
      if (activate) this.activate();
      if (dragged) this.returnFocus?.(model.tabId);
    }
  }

  hide() {
    this.model = undefined;
    this.interactive = false;
    this.press = undefined;
    this.paintKey = '';
    this.view?.setVisible(false);
  }

  dispose() {
    this.hide();
    const view = this.view;
    this.view = undefined;
    this.ready = false;
    if (view && !view.webContents.isDestroyed()) view.webContents.close();
  }
}
