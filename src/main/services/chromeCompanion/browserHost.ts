import {
  BROWSER_ACTION_BUDGET_MS,
  type BrowserAction,
  parseBrowserActions,
} from '@shared/browser/actions';
import { pageCheckedScript, pageScrollIntoViewScript } from '@shared/browser/interactionScripts';
import {
  pageHighlightScript,
  pageScrollScript,
  pageSelectOptionScript,
} from '@shared/browser/pageScripts';
import { PAGE_ACTION_SETTLE_SCRIPT } from '@shared/browser/readingScripts';
import { assertAllowedUrl } from '@shared/browser/urlPolicy';
import {
  type CompanionBrowserMethod,
  type CompanionTabSummary,
  parseCompanionTabSummary,
} from '@shared/chromeCompanion/protocol';
import type { BrowserOp } from '@shared/types/agent';
import { BrowserInput } from './browserHostInput';
import { BrowserPage, BrowserTabState } from './browserHostPage';
import { BrowserRequest, isRecord } from './browserHostRequest';

export interface CompanionBrowserTransport {
  isConnected(): boolean;
  tabs(): CompanionTabSummary[];
  callBrowser(
    method: CompanionBrowserMethod,
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<unknown>;
}

export interface CompanionBrowserActivity {
  sessionId: string;
  active: boolean;
  label?: string;
  tabId?: number;
  url?: string;
  title?: string;
}

const UNSUPPORTED_OPS = new Set<BrowserOp>(['downloads', 'history', 'device', 'lock', 'cdp']);
const MAX_CACHED_TABS = 16;
type Params = Record<string, unknown>;

function parseTabId(raw: unknown): number {
  const id = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : raw;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0)
    throw new Error('Invalid Chrome tabId');
  return id;
}

function parseTab(raw: unknown): CompanionTabSummary {
  const tab = parseCompanionTabSummary(raw);
  if (!tab || !Number.isSafeInteger(tab.tabId)) throw new Error('Invalid Chrome tab summary');
  return tab;
}

function describeOpLabel(op: BrowserOp): string {
  switch (op) {
    case 'navigate':
      return '正在打开页面…';
    case 'snapshot':
    case 'read_text':
    case 'read_elements':
      return '正在阅读页面…';
    case 'click':
    case 'click_xy':
    case 'act':
      return '正在操作页面…';
    case 'type':
    case 'fill':
      return '正在输入内容…';
    case 'screenshot':
      return '正在截取页面…';
    case 'scroll':
    case 'scroll_into_view':
      return '正在滚动页面…';
    case 'wait':
      return '正在等待页面更新…';
    default:
      return '浏览器正在工作…';
  }
}

/** Chrome-only browser host. Never fall through to the workbench browser or to raw model CDP. */
export class ChromeCompanionBrowserHost {
  private readonly states = new Map<number, BrowserTabState>();
  // A removed binding is different from a new session: never redirect it to an unrelated active tab.
  private readonly current = new Map<string, number | null>();
  private readonly listedIds = new Map<string, number[]>();
  private readonly overlays = new Map<number, string>();
  private readonly active = new Set<BrowserRequest>();

  constructor(
    private readonly transport: CompanionBrowserTransport,
    private readonly options: {
      onActivity?: (activity: CompanionBrowserActivity) => void;
      assistantName?: () => string;
    } = {}
  ) {}

  setSessionTab(sessionId: string, tabId: number): void {
    const id = parseTabId(tabId);
    for (const request of this.active) {
      if (request.sessionId === sessionId && request.tabId !== id)
        request.abort('Chrome session target changed');
    }
    this.current.set(sessionId, id);
  }

  syncTabs(tabs: CompanionTabSummary[]): void {
    const available = new Map(tabs.map((tab) => [tab.tabId, tab]));
    for (const [id, state] of this.states) {
      const tab = available.get(id);
      if (tab) state.sync(tab);
      else this.states.delete(id);
    }
    for (const [session, id] of this.current)
      if (id !== null && !available.has(id)) this.current.set(session, null);
    for (const id of this.overlays.keys()) if (!available.has(id)) this.overlays.delete(id);
    for (const request of this.active) {
      if (request.tabId !== undefined && !available.has(request.tabId))
        request.abort('Chrome tab left the companion group');
    }
  }

  invalidateTab(tabId?: number): void {
    for (const request of this.active) {
      if (tabId === undefined || request.tabId === undefined || request.tabId === tabId)
        request.abort('Chrome tab control revoked');
    }
    if (tabId === undefined) this.states.clear();
    else this.states.delete(tabId);
  }

  async finishTurn(sessionId: string): Promise<void> {
    for (const request of this.active)
      if (request.sessionId === sessionId) request.abort('Chrome turn ended');
    this.options.onActivity?.({ sessionId, active: false });
    const pending: Promise<unknown>[] = [];
    for (const [tabId, owner] of this.overlays) {
      if (owner !== sessionId) continue;
      this.overlays.delete(tabId);
      if (this.transport.isConnected()) {
        pending.push(
          this.transport
            .callBrowser('overlay.update', {
              tabId,
              active: false,
              assistantName: this.options.assistantName?.() ?? '小满',
            })
            .catch(() => {})
        );
      }
    }
    await Promise.all(pending);
  }

  clearSession(sessionId: string): void {
    void this.finishTurn(sessionId);
    this.current.delete(sessionId);
    this.listedIds.delete(sessionId);
    for (const [id, state] of this.states)
      if (state.sessionId === sessionId) this.states.delete(id);
  }

  async invoke(
    sessionId: string,
    op: BrowserOp,
    rawParams: unknown,
    options?: { signal?: AbortSignal; guard?: () => void }
  ): Promise<unknown> {
    if (UNSUPPORTED_OPS.has(op)) throw new Error(`Chrome 伴生模式不支持 browser_${op}。`);
    if (!isRecord(rawParams)) throw new Error('Invalid Chrome browser parameters');
    // Validate the entire batch before the first side effect, then keep one progress record
    // even for failures before the first step or after the last observation.
    const steps = op === 'act' ? parseBrowserActions(rawParams) : undefined;
    const request = new BrowserRequest(
      sessionId,
      this.transport,
      options,
      steps ? Date.now() + BROWSER_ACTION_BUDGET_MS : undefined
    );
    const timer = steps
      ? setTimeout(
          () => request.abort('browser_act time budget exceeded'),
          BROWSER_ACTION_BUDGET_MS
        )
      : undefined;
    this.active.add(request);
    try {
      request.guard();
      return await this.execute(request, op, rawParams, steps);
    } catch (error) {
      if (steps) return request.interruption(error);
      throw error;
    } finally {
      clearTimeout(timer);
      this.active.delete(request);
    }
  }

  private async list(request: BrowserRequest): Promise<CompanionTabSummary[]> {
    const result = await request.call('tabs.list', {});
    if (!isRecord(result) || !Array.isArray(result.tabs))
      throw new Error('Invalid Chrome tab list');
    // Never filter bad entries: doing so would shift the index of a close/select request.
    const tabs = result.tabs.map(parseTab);
    if (new Set(tabs.map((t) => t.tabId)).size !== tabs.length)
      throw new Error('Duplicate Chrome tabId');
    this.syncTabs(tabs);
    return tabs;
  }

  private resolve(
    tabs: CompanionTabSummary[],
    sessionId: string,
    params: Params,
    select = false
  ): CompanionTabSummary | undefined {
    if (params.index !== undefined) {
      const { index } = params;
      if (
        params.tabId !== undefined ||
        typeof index !== 'number' ||
        !Number.isSafeInteger(index) ||
        !tabs[index]
      )
        throw new Error('Invalid Chrome tab index');
      const listed = this.listedIds.get(sessionId);
      if (listed && listed[index] !== tabs[index].tabId)
        throw new Error('Stale Chrome tab index; list tabs again or use a tabId');
      return tabs[index];
    }
    if (select && params.tabId === undefined)
      throw new Error('Select a Chrome tab by tabId or index');
    const id = params.tabId === undefined ? this.current.get(sessionId) : parseTabId(params.tabId);
    if (id !== undefined) {
      const target = tabs.find((tab) => tab.tabId === id);
      if (!target)
        throw new Error(
          'Requested tab is not in the companion tab group. Select another tab explicitly.'
        );
      return target;
    }
    if (tabs.length <= 1) return tabs[0];
    const active = tabs.filter((tab) => tab.active);
    if (active.length !== 1) throw new Error('Select a Chrome tab explicitly');
    return active[0];
  }

  private claim(request: BrowserRequest, tab: CompanionTabSummary): BrowserPage {
    request.guard();
    const { tabId } = tab;
    if ([...this.active].some((r) => r !== request && r.tabId === tabId))
      throw new Error('Chrome tab is already in use');
    request.tabId = tabId;
    this.current.set(request.sessionId, tabId);
    let state = this.states.get(tabId);
    if (!state || state.sessionId !== request.sessionId)
      state = new BrowserTabState(request.sessionId, tab);
    this.states.delete(tabId);
    this.states.set(tabId, state);
    if (this.states.size > MAX_CACHED_TABS) {
      const oldest = this.states.keys().next().value;
      if (oldest !== undefined) this.states.delete(oldest);
    }
    return new BrowserPage(request, state);
  }

  private async execute(
    request: BrowserRequest,
    op: BrowserOp,
    params: Params,
    steps?: BrowserAction[]
  ): Promise<unknown> {
    const { sessionId } = request;
    const action = op === 'tabs' ? (params.action ?? 'list') : op === 'close' ? 'close' : undefined;
    if (
      op === 'tabs' &&
      (typeof action !== 'string' || !['list', 'select', 'new', 'close'].includes(action))
    )
      throw new Error('Invalid Chrome tab action');
    if (params.index !== undefined && action !== 'select' && action !== 'close')
      throw new Error('Unexpected Chrome tab index');
    const url =
      op === 'navigate'
        ? assertAllowedUrl(typeof params.url === 'string' ? params.url : '').toString()
        : undefined;
    const opening = action === 'new' || (url !== undefined && params.newTab === true);
    if (opening && params.tabId !== undefined)
      throw new Error('Cannot open and target a Chrome tab simultaneously');
    const tabs = opening ? [] : await this.list(request);
    request.guard();
    if (action === 'list') {
      // browser_tabs accepts indices 0–99. Never apply an older list's index to a replacement.
      this.listedIds.set(
        sessionId,
        tabs.slice(0, 100).map((t) => t.tabId)
      );
      const current = this.current.get(sessionId);
      const id = current === undefined ? tabs.find((t) => t.active)?.tabId : current;
      return {
        activeTabId: id == null ? null : String(id),
        tabs: tabs.map(({ tabId, title, url, active, loading }, index) => ({
          index,
          tabId: String(tabId),
          title,
          url,
          active,
          loading,
        })),
      };
    }
    let tab = opening ? undefined : this.resolve(tabs, sessionId, params, action === 'select');
    if (action === 'close') {
      if (!tab) throw new Error('No Chrome tab to close');
      const { tabId } = tab;
      await request.call('tabs.close', { tabId }, true);
      this.invalidateTab(tabId);
      this.overlays.delete(tabId);
      for (const [owner, id] of this.current) if (id === tabId) this.current.set(owner, null);
      return { closed: op === 'close' ? true : String(tabId) };
    }
    const created = !tab;
    if (!tab) {
      if (!opening && !url)
        throw new Error('专属标签页组里还没有页面，请先调用 browser_navigate。');
      tab = parseTab(
        await request.call('tabs.open', { ...(url ? { url } : {}), active: true }, true)
      );
    }
    const { tabId } = tab;
    const page = this.claim(request, tab);
    if (action === 'new')
      return { opened: String(tabId), tabId: String(tabId), title: tab.title, url: tab.url };
    if (action === 'select') {
      await request.call('tabs.focus', { tabId }, true);
      if (!/^https?:/i.test(tab.url))
        return { tabId: String(tabId), title: tab.title, url: tab.url };
      return page.snapshot();
    }
    if (url && !created) await this.navigate(page, url);
    const assistantName = this.options.assistantName?.() ?? '小满';
    const input = new BrowserInput(page, assistantName);
    const show = async (label: string) => {
      request.guard();
      this.options.onActivity?.({
        sessionId,
        active: true,
        label,
        tabId,
        url: page.state.url,
        title: tab.title,
      });
      await request.overlay({ assistantName, label });
    };
    this.overlays.set(tabId, sessionId);
    await show(describeOpLabel(op));
    try {
      return await this.perform(page, input, op, params, steps);
    } finally {
      if (!request.signal.aborted && this.overlays.get(tabId) === sessionId)
        await show('工作中...');
    }
  }

  private async navigate(page: BrowserPage, url: string): Promise<void> {
    page.state.invalidate();
    const result = await page.request.call(
      'tabs.navigate',
      { tabId: page.request.tabId, url },
      true
    );
    const updated = parseTab(result);
    if (updated.tabId !== page.request.tabId)
      throw new Error('Chrome navigation returned another tab');
    page.state.sync(updated);
  }

  private async navigation(page: BrowserPage, params: Params) {
    const { request, state } = page;
    const tabId = request.tabId;
    switch (params.action) {
      case 'search': {
        const query = typeof params.query === 'string' ? params.query.trim() : '';
        if (!query) throw new Error('query is required');
        await this.navigate(page, `https://www.google.com/search?q=${encodeURIComponent(query)}`);
        break;
      }
      case 'reveal':
        await request.call('tabs.focus', { tabId });
        break;
      case 'stop':
        await request.call('tabs.stop', { tabId });
        break;
      case 'back':
      case 'forward':
      case 'reload': {
        state.invalidate();
        const method =
          params.action === 'back'
            ? 'tabs.goBack'
            : params.action === 'forward'
              ? 'tabs.goForward'
              : 'tabs.reload';
        await request.call(method, { tabId }, true);
        break;
      }
      default:
        throw new Error('Unsupported Chrome navigation action');
    }
    return page.snapshot(true);
  }

  private async perform(
    page: BrowserPage,
    input: BrowserInput,
    op: BrowserOp,
    params: Params,
    steps?: BrowserAction[]
  ): Promise<unknown> {
    const { request, state } = page;
    const tabId = String(request.tabId);
    const before = state.entries;
    if (steps) {
      for (const step of steps) {
        request.guard();
        request.step = { ordinal: request.completed + 1, delivery: 'not-dispatched' };
        await this.step(page, input, step);
        request.guard();
        request.completed++;
        request.step = null;
        if (request.completed < steps.length && step.action !== 'wait')
          await request.evaluate(PAGE_ACTION_SETTLE_SCRIPT);
      }
      return { completed: request.completed, total: steps.length, ...(await page.changes(before)) };
    }
    switch (op) {
      case 'snapshot':
      case 'navigate':
        return page.snapshot(op === 'navigate');
      case 'navigation':
        return this.navigation(page, params);
      case 'read_text':
      case 'read_elements':
        return page.read(op === 'read_text' ? 'text' : 'elements', params);
      case 'wait':
        await page.wait(params);
        return { matched: true, ...(await page.snapshot()) };
      case 'screenshot': {
        const options: Params = { format: 'jpeg', quality: 80 };
        if (params.fullPage === true) options.captureBeyondViewport = true;
        if (params.ref !== undefined)
          options.clip = { ...(await input.box(page.ref(params.ref))), scale: 1 };
        else if (params.clip !== undefined) {
          if (!isRecord(params.clip)) throw new Error('Invalid Chrome screenshot clip');
          const { x, y, width, height } = params.clip;
          if (
            ![x, y, width, height].every(
              (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0
            ) ||
            !width ||
            !height
          )
            throw new Error('Invalid Chrome screenshot clip');
          options.clip = { x, y, width, height, scale: 1 };
        }
        const capture = options.clip
          ? 'clip'
          : options.captureBeyondViewport
            ? 'fullPage'
            : 'viewport';
        const viewport = await page.viewport();
        const shot = await request.cdp('Page.captureScreenshot', options);
        if (!isRecord(shot) || typeof shot.data !== 'string' || !shot.data)
          throw new Error('Failed to capture Chrome screenshot');
        if (capture === 'viewport') {
          const current = await page.viewport();
          if (current.width !== viewport.width || current.height !== viewport.height)
            throw new Error('Chrome viewport changed during capture. Take a fresh screenshot.');
        }
        return { tabId, data: shot.data, mimeType: 'image/jpeg', capture, viewport };
      }
      case 'drag':
        await input.drag(params);
        return { tabId, dragged: true };
      case 'bounding_box':
        return { tabId, ...(await input.box(page.ref(params.ref))) };
      case 'highlight':
      case 'scroll_into_view': {
        const ref = page.ref(params.ref);
        await page.run(
          op === 'highlight' ? pageHighlightScript(ref) : pageScrollIntoViewScript(ref),
          ref
        );
        return op === 'highlight' ? { tabId, highlighted: ref } : { tabId, scrolled: ref };
      }
      case 'hover': {
        const ref = page.ref(params.ref);
        await input.click(ref, true);
        return { tabId, hovered: ref };
      }
      case 'click_xy':
        await input.clickXY(params.x, params.y);
        break;
      case 'click':
      case 'fill':
      case 'type':
      case 'press_key':
      case 'scroll':
      case 'set_checked':
      case 'select_option': {
        // Reuse the same typed action validation and execution for standalone operations.
        const { tabId: _tabId, value, ...fields } = params;
        const normalized = {
          click: 'click',
          type: 'type',
          fill: 'fill',
          scroll: 'scroll',
          press_key: 'press',
          set_checked: 'check',
          select_option: 'select',
        }[op];
        if (op === 'fill') fields.text = value ?? fields.text;
        if (op === 'select_option' && fields.values === undefined) fields.values = [value];
        const [step] = parseBrowserActions({ steps: [{ ...fields, action: normalized }] });
        await this.step(page, input, step);
        break;
      }
      default:
        throw new Error(`Unsupported Chrome browser op: ${op}`);
    }
    return page.changes(before);
  }

  private async step(page: BrowserPage, input: BrowserInput, step: BrowserAction): Promise<void> {
    const ref = step.target || step.ref ? await page.target(step) : undefined;
    switch (step.action) {
      case 'click':
      case 'hover':
        return input.click(ref!, step.action === 'hover');
      case 'fill':
      case 'type':
        return input.type(ref!, step.text!, step.submit === true);
      case 'press':
        return input.key(step.key!);
      case 'scroll':
        return page.run(
          pageScrollScript({ ref, direction: step.direction, amount: step.amount }),
          ref
        );
      case 'select': {
        // Select and Event constructors must come from the owning frame, not the top window.
        const script = pageSelectOptionScript(ref!, step.values!);
        return page.run(
          `((HTMLSelectElement, Event) => ${script})(el.ownerDocument.defaultView.HTMLSelectElement,el.ownerDocument.defaultView.Event)`,
          ref
        );
      }
      case 'check': {
        const checked = () => page.bound(ref!, `return ${pageCheckedScript(ref!)};`);
        const current = await checked();
        if (typeof current !== 'boolean') throw new Error('Chrome element is not checkable');
        if (current !== step.checked) {
          await input.click(ref!);
          await page.request.evaluate(PAGE_ACTION_SETTLE_SCRIPT);
          if ((await checked()) !== step.checked)
            throw new Error('Checked state not confirmed after click. Do not retry blindly.');
        }
        return;
      }
      case 'wait':
        return page.wait({ kind: 'text', text: step.text, timeoutMs: step.timeoutMs });
      case 'navigate':
        return this.navigate(page, assertAllowedUrl(step.url!).toString());
    }
  }
}
