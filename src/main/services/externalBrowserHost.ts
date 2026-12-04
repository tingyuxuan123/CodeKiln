import { randomBytes } from 'node:crypto';
import { findActionTarget, parseBrowserActions } from '@shared/browser/actions';
import type { ExternalBridgeHello } from '@shared/browser/externalBridge';
import { assertExternalBrowserOp } from '@shared/browser/externalBridge';
import {
  pageCheckedScript,
  pageScrollIntoViewScript,
  pageWaitScript,
  parseBrowserKey,
  parseBrowserWait,
} from '@shared/browser/interactionScripts';
import {
  PAGE_SNAPSHOT_SCRIPT,
  pageBoundingBoxScript,
  pageClickScript,
  pageClickXyScript,
  pageDragPointsScript,
  pageHighlightScript,
  pagePressKeyScript,
  pageScrollScript,
  pageSelectOptionScript,
  pageTypeScript,
} from '@shared/browser/pageScripts';
import {
  type PageReadSnapshot,
  parsePageReadSnapshot,
  parseReadRequest,
  readPageSlice,
} from '@shared/browser/reading';
import { pageReadScript } from '@shared/browser/readingScripts';
import {
  type BrowserSnapshot,
  isKnownRef,
  parseSnapshotEntries,
  renderSnapshot,
  type SnapshotEntry,
} from '@shared/browser/snapshot';
import { assertAllowedUrl } from '@shared/browser/urlPolicy';

/**
 * 用户自己浏览器里的后端：页面活在用户的 Chrome 里，Main 通过扩展的
 * `cdp` 方法驱动它。
 *
 * 与内置后端的关键差别是「执行器」：内置走 `webContents.executeJavaScript`，
 * 这里走 `Runtime.evaluate`。页面脚本、ref 代际、读取快照切片全部复用
 * `@shared/browser`，所以两个后端的语义与 ref 规则一致。
 *
 * 不实现的东西一律报错，绝不静默降级 —— 否则模型会以为操作发生在用户的
 * 浏览器里，而实际落在了别处。
 */

/** Main 侧传给本后端的唯一出口。未连接时 send 必须抛错。 */
export interface ExternalBridgeTransport {
  send(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  hello(): ExternalBridgeHello | null;
}

export interface ExternalTabDescription {
  tabId: number;
  windowId: number;
  title: string;
  url: string;
  active: boolean;
  loading: boolean;
}

interface TabState {
  description: ExternalTabDescription;
  snapshotScope: string;
  snapshotSeq: number;
  generation: number;
  lastSnapshot?: BrowserSnapshot;
  actionEntries?: SnapshotEntry[];
  readSnapshot?: PageReadSnapshot;
  readKey?: string;
}

const MAX_TABS = 500;
const MAX_SNAPSHOT_TEXT = 500_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** 扩展自报的 tab 形状要逐字段校验：它来自浏览器进程，不是 Main 的记忆。 */
function parseTabDescription(raw: unknown): ExternalTabDescription | null {
  if (!isRecord(raw)) return null;
  const { tabId, windowId } = raw;
  if (typeof tabId !== 'number' || !Number.isInteger(tabId) || tabId < 0) return null;
  if (typeof windowId !== 'number' || !Number.isInteger(windowId)) return null;
  return {
    tabId,
    windowId,
    title: typeof raw.title === 'string' ? raw.title.slice(0, 4096) : '',
    url: typeof raw.url === 'string' ? raw.url.slice(0, 8192) : '',
    active: raw.active === true,
    loading: raw.loading === true,
  };
}

function describeException(raw: Record<string, unknown>): string {
  const exception = isRecord(raw.exception) ? raw.exception : undefined;
  const description =
    exception && typeof exception.description === 'string' ? exception.description : '';
  if (description) return description.split('\n')[0]?.slice(0, 500) || 'Page script failed';
  const text = typeof raw.text === 'string' ? raw.text : '';
  return text.slice(0, 500) || 'Page script failed';
}

export class ExternalBrowserHost {
  private readonly sessions = new Map<string, number | null>();
  private readonly tabs = new Map<number, TabState>();
  private connection = new AbortController();
  private connectionScope = randomBytes(8).toString('hex');

  constructor(private readonly transport: () => ExternalBridgeTransport | null) {}

  /** 断开时把本后端的会话绑定与 tab 记忆一起丢掉：重连后是新的一代。 */
  reset(): void {
    this.connection.abort(new Error('Your browser disconnected from CodeKiln'));
    this.connection = new AbortController();
    this.connectionScope = randomBytes(8).toString('hex');
    this.sessions.clear();
    this.tabs.clear();
  }

  closeSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  isConnected(): boolean {
    return this.transport() !== null;
  }

  /** 工具返回里带这串，模型和 UI 都要能看出操作落在哪个浏览器。 */
  target(): { target: 'external'; browser: string | null; engine: string | null } {
    const hello = this.transport()?.hello() ?? null;
    return {
      target: 'external',
      browser: hello?.browser || null,
      engine: hello?.engine || null,
    };
  }

  async invoke(
    sessionId: string,
    op: string,
    params: unknown,
    options?: { signal?: AbortSignal }
  ): Promise<unknown> {
    assertExternalBrowserOp(op);
    const signal = options?.signal
      ? AbortSignal.any([this.connection.signal, options.signal])
      : this.connection.signal;
    signal.throwIfAborted();
    if (op === 'tabs') return this.handleTabs(sessionId, params, signal);
    if (op === 'act') return this.act(sessionId, params, signal);
    const tab = await this.resolveTab(sessionId, params, signal);
    return this.runOperation(sessionId, tab, op, params, signal);
  }

  // --- The connection and the tabs it shares.

  private require(): ExternalBridgeTransport {
    const transport = this.transport();
    if (!transport) throw new Error('No browser is connected to CodeKiln.');
    return transport;
  }

  private async send(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<unknown> {
    signal?.throwIfAborted();
    const result = await this.require().send(method, params, signal);
    signal?.throwIfAborted();
    return result;
  }

  /** 共享给 CodeKiln 的 tab，按浏览器给的顺序。 */
  private async listTabs(signal?: AbortSignal): Promise<ExternalTabDescription[]> {
    const raw = await this.send('tabs.list', {}, signal);
    if (!Array.isArray(raw)) throw new Error('Browser bridge returned an unexpected tab list');
    const tabs: ExternalTabDescription[] = [];
    for (const item of raw.slice(0, MAX_TABS)) {
      const tab = parseTabDescription(item);
      if (tab) tabs.push(tab);
    }
    for (const tab of tabs) {
      const known = this.tabs.get(tab.tabId);
      if (!known) {
        this.tabs.set(tab.tabId, {
          description: tab,
          snapshotScope: `t${tab.tabId}-${this.connectionScope}`,
          snapshotSeq: 0,
          generation: 0,
        });
        continue;
      }
      // 导航换页后旧 ref 必须作废，否则点击会落到新页面的同名节点上。
      if (known.description.url !== tab.url) {
        known.generation += 1;
        this.invalidateRefs(known);
      }
      known.description = tab;
    }
    const shared = new Set(tabs.map((tab) => tab.tabId));
    for (const id of this.tabs.keys()) if (!shared.has(id)) this.tabs.delete(id);
    return tabs;
  }

  private async resolveTab(
    sessionId: string,
    params: unknown,
    signal?: AbortSignal
  ): Promise<TabState> {
    const tabs = await this.listTabs(signal);
    if (tabs.length === 0)
      throw new Error(
        'No tab is shared with CodeKiln. Put a tab in the CodeKiln tab group in your browser first.'
      );
    const requested =
      isRecord(params) && params.tabId !== undefined ? String(params.tabId) : undefined;
    const requestedId = requested && /^\d{1,12}$/.test(requested) ? Number(requested) : undefined;
    if (requested !== undefined && requestedId === undefined)
      throw new Error(`Invalid browser tab id: ${requested}`);
    if (requestedId !== undefined) {
      const tab = tabs.find((item) => item.tabId === requestedId);
      if (!tab) throw new Error(`Browser tab ${requestedId} is not shared with CodeKiln`);
      this.sessions.set(sessionId, requestedId);
      return this.state(requestedId)!;
    }
    const bound = this.sessions.get(sessionId);
    if (bound !== undefined && bound !== null && tabs.some((item) => item.tabId === bound))
      return this.state(bound)!;
    const active = tabs.find((item) => item.active) ?? tabs[0]!;
    this.sessions.set(sessionId, active.tabId);
    return this.state(active.tabId)!;
  }

  private state(tabId: number): TabState | undefined {
    return this.tabs.get(tabId);
  }

  private invalidateRefs(tab: TabState): void {
    tab.lastSnapshot = undefined;
    tab.actionEntries = undefined;
    tab.readSnapshot = undefined;
    tab.readKey = undefined;
  }

  private pageInfo(tab: TabState): { url: string; title: string } {
    return { url: tab.description.url, title: tab.description.title };
  }

  private assertRef(tab: TabState, ref: string): void {
    if (!isKnownRef(tab.lastSnapshot, ref))
      throw new Error(
        `Unknown browser ref ${ref}: call browser_snapshot again before acting on this page.`
      );
  }

  // --- What talks to the page.

  private async cdp(
    tabId: number,
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<unknown> {
    return this.send('cdp', { tabId, method, params }, signal);
  }

  /**
   * 页面脚本的统一执行器。返回值走 returnByValue，页内异常必须以错误上抛：
   * 吞掉它会让模型以为动作成功了。
   */
  private async evaluate(tabId: number, script: string, signal?: AbortSignal): Promise<unknown> {
    const raw = await this.cdp(
      tabId,
      'Runtime.evaluate',
      { expression: script, awaitPromise: true, returnByValue: true },
      signal
    );
    if (!isRecord(raw)) throw new Error('Browser page script returned an unexpected shape');
    if (isRecord(raw.exceptionDetails)) throw new Error(describeException(raw.exceptionDetails));
    if (!isRecord(raw.result)) return undefined;
    return raw.result.value;
  }

  /** 页内脚本用字符串回报结局：只有 'ok' 能当成功。 */
  private expectOk(raw: unknown, what: string): void {
    if (raw === 'ok') return;
    if (raw === 'stale') throw new Error(`${what}: the page changed. Call browser_snapshot again.`);
    if (raw === 'covered') throw new Error(`${what}: another element covers the target.`);
    if (raw === 'not-editable') throw new Error(`${what}: the target is not an editable field.`);
    if (raw === 'not-select') throw new Error(`${what}: the target is not a <select>.`);
    if (raw === 'not-found') throw new Error(`${what}: no option matches.`);
    if (raw === 'miss') throw new Error(`${what}: no element at those coordinates.`);
    throw new Error(`${what}: ${String(raw)}`);
  }

  private async snapshot(tab: TabState, signal?: AbortSignal): Promise<string> {
    const generation = tab.generation;
    const prefix = `${tab.snapshotScope}-${++tab.snapshotSeq}`;
    const script = PAGE_SNAPSHOT_SCRIPT.replace(
      "const ref = 'e' + (++counter);",
      `const ref = 'e' + ${JSON.stringify(prefix)} + '_' + (++counter);`
    );
    const raw = await this.evaluate(tab.description.tabId, script, signal);
    if (tab.generation !== generation)
      throw new Error('Page changed while reading; refresh browser_snapshot.');
    // 条目来自页面进程，逐项校验后才允许变成可点击的 ref。
    const entries = parseSnapshotEntries(raw);
    if (!entries) throw new Error('Page snapshot returned an unexpected shape.');
    this.invalidateRefs(tab);
    tab.actionEntries = entries;
    tab.lastSnapshot = renderSnapshot(this.pageInfo(tab), entries);
    if (tab.lastSnapshot.text.length > MAX_SNAPSHOT_TEXT)
      tab.lastSnapshot.text = tab.lastSnapshot.text.slice(0, MAX_SNAPSHOT_TEXT);
    return tab.lastSnapshot.text;
  }

  // --- The operations.

  private async runOperation(
    sessionId: string,
    tab: TabState,
    op: string,
    params: unknown,
    signal?: AbortSignal
  ): Promise<unknown> {
    const tabId = tab.description.tabId;
    switch (op) {
      case 'snapshot': {
        const text = await this.snapshot(tab, signal);
        return { ...this.pageInfo(tab), tabId: String(tabId), ...this.target(), snapshot: text };
      }
      case 'read_text':
        return this.readPage(tab, params, 'text', signal);
      case 'read_elements':
        return this.readPage(tab, params, 'elements', signal);
      case 'navigate': {
        const url = this.assertNavigable(params);
        signal?.throwIfAborted();
        await this.cdp(tabId, 'Page.navigate', { url }, signal);
        tab.description = { ...tab.description, url };
        tab.generation += 1;
        this.invalidateRefs(tab);
        return { ...this.pageInfo(tab), tabId: String(tabId), ...this.target() };
      }
      case 'navigation':
        return this.navigate(tab, params, signal);
      case 'click': {
        const ref = this.paramRef(params);
        this.assertRef(tab, ref);
        this.expectOk(await this.evaluate(tabId, pageClickScript(ref), signal), 'Click');
        return { clicked: ref, ...this.target() };
      }
      case 'type':
      case 'fill': {
        const ref = this.paramRef(params);
        this.assertRef(tab, ref);
        const text = isRecord(params) && typeof params.text === 'string' ? params.text : '';
        const submit = op === 'type' && isRecord(params) && params.submit === true;
        this.expectOk(
          await this.evaluate(tabId, pageTypeScript(ref, text, submit), signal),
          'Type'
        );
        return { filled: ref, ...this.target() };
      }
      case 'press_key': {
        const key = isRecord(params) && typeof params.key === 'string' ? params.key : '';
        parseBrowserKey(key);
        this.expectOk(await this.evaluate(tabId, pagePressKeyScript(key), signal), 'Press key');
        return { pressed: key, ...this.target() };
      }
      case 'scroll': {
        const ref = isRecord(params) && typeof params.ref === 'string' ? params.ref : undefined;
        if (ref) this.assertRef(tab, ref);
        const direction =
          isRecord(params) && typeof params.direction === 'string' ? params.direction : undefined;
        const amount =
          isRecord(params) && typeof params.amount === 'number' ? params.amount : undefined;
        this.expectOk(
          await this.evaluate(tabId, pageScrollScript({ ref, direction, amount }), signal),
          'Scroll'
        );
        return { scrolled: true, ...this.target() };
      }
      case 'select_option': {
        const ref = this.paramRef(params);
        this.assertRef(tab, ref);
        const values =
          isRecord(params) && Array.isArray(params.values)
            ? params.values
                .filter((value): value is string => typeof value === 'string')
                .slice(0, 64)
            : [];
        if (values.length === 0) throw new Error('values is required');
        this.expectOk(
          await this.evaluate(tabId, pageSelectOptionScript(ref, values), signal),
          'Select option'
        );
        return { selected: ref, values, ...this.target() };
      }
      case 'click_xy': {
        const x = isRecord(params) && typeof params.x === 'number' ? params.x : Number.NaN;
        const y = isRecord(params) && typeof params.y === 'number' ? params.y : Number.NaN;
        if (!Number.isFinite(x) || !Number.isFinite(y))
          throw new Error('x and y must be finite numbers');
        this.expectOk(await this.evaluate(tabId, pageClickXyScript(x, y), signal), 'Click');
        return { clicked: { x, y }, ...this.target() };
      }
      case 'hover': {
        const ref = this.paramRef(params);
        this.assertRef(tab, ref);
        const box = await this.evaluate(tabId, pageBoundingBoxScript(ref), signal);
        if (!isRecord(box)) throw new Error('Hover: the target has no box');
        const x = Number(box.x) + Number(box.width) / 2;
        const y = Number(box.y) + Number(box.height) / 2;
        await this.cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, signal);
        return { hovered: ref, ...this.target() };
      }
      case 'scroll_into_view': {
        const ref = this.paramRef(params);
        this.assertRef(tab, ref);
        this.expectOk(
          await this.evaluate(tabId, pageScrollIntoViewScript(ref), signal),
          'Scroll into view'
        );
        return { scrolledTo: ref, ...this.target() };
      }
      case 'set_checked': {
        const ref = this.paramRef(params);
        this.assertRef(tab, ref);
        if (!isRecord(params) || typeof params.checked !== 'boolean')
          throw new Error('checked must be boolean');
        const current = await this.evaluate(tabId, pageCheckedScript(ref), signal);
        if (current === params.checked) return { checked: params.checked, ...this.target() };
        this.expectOk(await this.evaluate(tabId, pageClickScript(ref), signal), 'Set checked');
        return { checked: params.checked, ...this.target() };
      }
      case 'highlight': {
        const ref = this.paramRef(params);
        this.assertRef(tab, ref);
        this.expectOk(await this.evaluate(tabId, pageHighlightScript(ref), signal), 'Highlight');
        return { highlighted: ref, ...this.target() };
      }
      case 'bounding_box': {
        const ref = this.paramRef(params);
        this.assertRef(tab, ref);
        const box = await this.evaluate(tabId, pageBoundingBoxScript(ref), signal);
        if (!isRecord(box)) throw new Error('The target has no box');
        return {
          ref,
          x: Number(box.x),
          y: Number(box.y),
          width: Number(box.width),
          height: Number(box.height),
          ...this.target(),
        };
      }
      case 'drag': {
        const from = isRecord(params) && isRecord(params.from) ? params.from : null;
        const to = isRecord(params) && isRecord(params.to) ? params.to : null;
        if (!from || !to) throw new Error('from and to are required');
        for (const point of [from, to])
          if (typeof point.ref === 'string') this.assertRef(tab, point.ref);
        this.expectOk(await this.evaluate(tabId, pageDragPointsScript(from, to), signal), 'Drag');
        return { dragged: true, ...this.target() };
      }
      case 'wait': {
        const request = parseBrowserWait(params);
        this.expectOk(await this.evaluate(tabId, pageWaitScript(request), signal), 'Wait');
        return { waited: true, ...this.target() };
      }
      case 'screenshot': {
        const ref = isRecord(params) && typeof params.ref === 'string' ? params.ref : undefined;
        let clip: Record<string, unknown> | undefined;
        if (ref) {
          this.assertRef(tab, ref);
          const box = await this.evaluate(tabId, pageBoundingBoxScript(ref), signal);
          if (!isRecord(box)) throw new Error('The target has no box');
          clip = {
            x: Number(box.x),
            y: Number(box.y),
            width: Number(box.width),
            height: Number(box.height),
            scale: 1,
          };
        }
        const raw = await this.cdp(
          tabId,
          'Page.captureScreenshot',
          clip
            ? { format: 'png', captureBeyondViewport: true, clip }
            : { format: 'png', captureBeyondViewport: true },
          signal
        );
        const data = isRecord(raw) && typeof raw.data === 'string' ? raw.data : '';
        if (!data) throw new Error('Screenshot returned no image');
        return { data, mimeType: 'image/png', ...this.target() };
      }
      case 'close': {
        await this.send('tabs.close', { tabId }, signal);
        this.tabs.delete(tabId);
        this.sessions.delete(sessionId);
        return { closed: String(tabId), ...this.target() };
      }
      default:
        // assertExternalBrowserOp 已经拦过一遍；到这里说明闭集和实现脱节了。
        throw new Error(`Browser op ${op} is not implemented for the external browser`);
    }
  }

  private paramRef(params: unknown): string {
    const ref = isRecord(params) && typeof params.ref === 'string' ? params.ref.trim() : '';
    if (!ref) throw new Error('ref is required: call browser_snapshot first');
    return ref;
  }

  private assertNavigable(params: unknown): string {
    const raw = isRecord(params) && typeof params.url === 'string' ? params.url : '';
    if (!raw.trim()) throw new Error('url is required');
    return assertAllowedUrl(raw).toString();
  }

  private async navigate(tab: TabState, params: unknown, signal?: AbortSignal): Promise<unknown> {
    const action = isRecord(params) && typeof params.action === 'string' ? params.action : '';
    const tabId = tab.description.tabId;
    if (action === 'reload') {
      await this.cdp(tabId, 'Page.reload', {}, signal);
    } else if (action === 'back' || action === 'forward') {
      const raw = await this.cdp(
        tabId,
        'Runtime.evaluate',
        {
          expression: action === 'back' ? 'history.back(), true' : 'history.forward(), true',
          returnByValue: true,
        },
        signal
      );
      if (isRecord(raw) && isRecord(raw.exceptionDetails))
        throw new Error(describeException(raw.exceptionDetails));
    } else {
      throw new Error(
        `navigation ${action || '(empty)'} is not available for the external browser: use browser_navigate instead`
      );
    }
    tab.generation += 1;
    this.invalidateRefs(tab);
    return { action, ...this.pageInfo(tab), ...this.target() };
  }

  private async readPage(
    tab: TabState,
    params: unknown,
    kind: 'text' | 'elements',
    signal?: AbortSignal
  ): Promise<unknown> {
    const request = parseReadRequest(params);
    const key = JSON.stringify({
      scope: request.scope ?? 'viewport',
      ref: request.ref,
      role: request.role,
      text: request.text,
      kind,
    });
    if (request.cursor) {
      if (!tab.readSnapshot || tab.readKey !== key) throw new Error('Stale or invalid read cursor');
    } else {
      if (request.ref) this.assertRef(tab, request.ref);
      const generation = tab.generation;
      const snapshotId = `${tab.snapshotScope}-${++tab.snapshotSeq}`;
      const raw = await this.evaluate(
        tab.description.tabId,
        // pageReadScript 与内置后端用的是同一份，只是执行器不同。
        pageReadScript(request, snapshotId, { collectElements: kind === 'elements' }),
        signal
      );
      if (tab.generation !== generation)
        throw new Error('Page changed while reading; refresh browser_snapshot or browser_read.');
      const snapshot = parsePageReadSnapshot(raw, snapshotId);
      if (kind === 'elements') {
        this.invalidateRefs(tab);
        tab.lastSnapshot = renderSnapshot(this.pageInfo(tab), snapshot.entries);
        tab.actionEntries = [
          ...(snapshot.text
            ? [{ role: 'text', name: snapshot.text.slice(0, 2000), depth: 0 }]
            : []),
          ...snapshot.entries,
        ];
      }
      tab.readSnapshot = snapshot;
      tab.readKey = key;
    }
    if (!tab.readSnapshot) throw new Error('Read snapshot unavailable');
    return {
      ...this.pageInfo(tab),
      tabId: String(tab.description.tabId),
      ...this.target(),
      ...readPageSlice(tab.readSnapshot, request, kind),
    };
  }

  private async handleTabs(
    sessionId: string,
    params: unknown,
    signal?: AbortSignal
  ): Promise<unknown> {
    const action = isRecord(params) && typeof params.action === 'string' ? params.action : 'list';
    if (!['list', 'new', 'select', 'close'].includes(action))
      throw new Error('Invalid tabs action');
    const index = isRecord(params) && typeof params.index === 'number' ? params.index : undefined;
    const list = async () => {
      const tabs = await this.listTabs(signal);
      // active 的含义是「工具接下来会操作哪一个」，所以未绑定时就要按解析规则
      // 落在一个具体 tab 上，否则模型看到的是「一个都不 active」。
      const bound = this.sessions.get(sessionId) ?? null;
      const current =
        bound !== null && tabs.some((tab) => tab.tabId === bound)
          ? bound
          : ((tabs.find((tab) => tab.active) ?? tabs[0])?.tabId ?? null);
      return tabs.map((tab, tabIndex) => ({
        index: tabIndex,
        tabId: String(tab.tabId),
        title: tab.title,
        url: tab.url,
        active: tab.tabId === current,
      }));
    };
    if (action === 'list') return { tabs: await list(), ...this.target() };
    if (action === 'new') {
      const url = isRecord(params) && typeof params.url === 'string' ? params.url : '';
      const raw = await this.send(
        'tabs.create',
        url ? { url: assertAllowedUrl(url).toString() } : {},
        signal
      );
      const created = parseTabDescription(raw);
      if (!created) throw new Error('The browser did not report the tab it opened');
      this.sessions.set(sessionId, created.tabId);
      return { opened: String(created.tabId), tabs: await list(), ...this.target() };
    }
    const tabs = await this.listTabs(signal);
    if (action === 'select') {
      const requested = isRecord(params) ? params.tabId : undefined;
      const wanted =
        requested !== undefined
          ? tabs.find((tab) => String(tab.tabId) === String(requested))
          : index !== undefined
            ? tabs[index]
            : undefined;
      if (!wanted) throw new Error(`No shared browser tab at ${requested ?? `index ${index}`}`);
      await this.send('tabs.activate', { tabId: wanted.tabId }, signal);
      this.sessions.set(sessionId, wanted.tabId);
      return { selected: String(wanted.tabId), tabs: await list(), ...this.target() };
    }
    const target = index !== undefined ? tabs[index] : undefined;
    const closing = target?.tabId ?? this.sessions.get(sessionId) ?? null;
    if (closing === null) throw new Error('No shared browser tab to close');
    await this.send('tabs.close', { tabId: closing }, signal);
    this.sessions.delete(sessionId);
    return { closed: String(closing), tabs: await list(), ...this.target() };
  }

  /**
   * `act` 是一串语义动作。每步重新快照一次再解析 target：单独缓存条目会让
   * 第二步点到上一步已经换掉的节点。
   */
  private async act(sessionId: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    const tab = await this.resolveTab(sessionId, params, signal);
    const steps = parseBrowserActions(params);
    const done: string[] = [];
    for (const step of steps) {
      signal?.throwIfAborted();
      if (step.action === 'navigate') {
        const url = assertAllowedUrl(step.url ?? '').toString();
        await this.cdp(tab.description.tabId, 'Page.navigate', { url }, signal);
        tab.generation += 1;
        this.invalidateRefs(tab);
        done.push(`navigate ${url}`);
        continue;
      }
      if (step.action === 'wait') {
        const request = parseBrowserWait({ text: step.text, timeoutMs: step.timeoutMs });
        this.expectOk(
          await this.evaluate(tab.description.tabId, pageWaitScript(request), signal),
          'Wait'
        );
        done.push(`wait ${step.text}`);
        continue;
      }
      if (step.action === 'press') {
        parseBrowserKey(step.key ?? '');
        this.expectOk(
          await this.evaluate(tab.description.tabId, pagePressKeyScript(step.key ?? ''), signal),
          'Press key'
        );
        done.push(`press ${step.key}`);
        continue;
      }
      if (step.action === 'scroll') {
        this.expectOk(
          await this.evaluate(
            tab.description.tabId,
            pageScrollScript({
              ref: step.ref,
              direction: step.direction,
              amount: step.amount,
            }),
            signal
          ),
          'Scroll'
        );
        done.push('scroll');
        continue;
      }
      // 目标解析要一份新快照：ref 只能用最近一次快照里的。
      await this.snapshot(tab, signal);
      const ref = findActionTarget(tab.actionEntries ?? [], step);
      if (!ref)
        throw new Error(
          `No element matches ${JSON.stringify(step.target ?? step.ref ?? '(nothing)')} in the shared tab`
        );
      const tabId = tab.description.tabId;
      if (step.action === 'click') {
        this.expectOk(await this.evaluate(tabId, pageClickScript(ref), signal), 'Click');
      } else if (step.action === 'hover') {
        const box = await this.evaluate(tabId, pageBoundingBoxScript(ref), signal);
        if (!isRecord(box)) throw new Error('Hover: the target has no box');
        await this.cdp(
          tabId,
          'Input.dispatchMouseEvent',
          {
            type: 'mouseMoved',
            x: Number(box.x) + Number(box.width) / 2,
            y: Number(box.y) + Number(box.height) / 2,
          },
          signal
        );
      } else if (step.action === 'type' || step.action === 'fill') {
        this.expectOk(
          await this.evaluate(
            tabId,
            pageTypeScript(ref, step.text ?? '', step.submit === true),
            signal
          ),
          'Type'
        );
      } else if (step.action === 'select') {
        this.expectOk(
          await this.evaluate(tabId, pageSelectOptionScript(ref, step.values ?? []), signal),
          'Select option'
        );
      } else if (step.action === 'check') {
        const current = await this.evaluate(tabId, pageCheckedScript(ref), signal);
        const wanted = step.checked === true;
        if (current !== wanted)
          this.expectOk(await this.evaluate(tabId, pageClickScript(ref), signal), 'Set checked');
      }
      done.push(`${step.action} ${ref}`);
    }
    return {
      ...this.pageInfo(tab),
      tabId: String(tab.description.tabId),
      ...this.target(),
      steps: done,
    };
  }
}
