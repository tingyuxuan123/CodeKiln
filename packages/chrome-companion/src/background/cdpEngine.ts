import type { CompanionBrowserMethod } from '@shared/chromeCompanion/protocol';
import { type CdpCommand, isCoordinate, isRecord, parseCdpCommand } from './cdpEnginePolicy';
import { type ManagedTabGroup, requireWebUrl, waitForTabComplete } from './tabGroup';

const OVERLAY_STATE = 'codekiln_overlay_state';
const ESCAPE = 'codekiln_overlay_escape';

function requireTabId(params: Record<string, unknown>): number {
  const value = params.tabId;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  throw new Error('tabId is required');
}

export interface OverlayUpdateOptions {
  active: boolean;
  assistantName?: string;
  avatarEmoji?: string;
  label?: string;
  pointer?: { x: number; y: number; kind: 'move' | 'click' | 'fill' | 'drag' } | null;
}

function readPointer(raw: unknown): OverlayUpdateOptions['pointer'] {
  if (raw === null) return null;
  if (!isRecord(raw)) return;
  const { x, y, kind } = raw;
  if (
    isCoordinate(x) &&
    isCoordinate(y) &&
    (kind === 'move' || kind === 'click' || kind === 'fill' || kind === 'drag')
  )
    return { x, y, kind };
}

interface TrackedTab {
  id: number;
  controller: AbortController;
  tail: Promise<void>;
  attached: boolean;
  attaching?: Promise<void>;
  injecting?: Promise<unknown[]>;
  releasing?: Promise<void>;
  overlay?: OverlayUpdateOptions;
  capturePaused?: boolean;
  pointer?: { x: number; y: number; emittedAt: number };
  previewAt: number;
}

interface Lease {
  tab: TrackedTab;
  signal: AbortSignal;
}

/** MV3 workers have no DOM canvas. Never fall back to broadcasting a full screenshot. */
async function thumbnail(base64: string): Promise<string> {
  const decoded = atob(base64);
  const bytes = new Uint8Array(decoded.length);
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
  const image = await createImageBitmap(new Blob([bytes]));
  try {
    const scale = Math.min(1, 480 / image.width, 300 / image.height);
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No preview canvas');
    context.drawImage(image, 0, 0, width, height);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.65 });
    const data = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (const byte of data) binary += String.fromCharCode(byte);
    return `data:image/jpeg;base64,${btoa(binary)}`;
  } finally {
    image.close();
  }
}

/** One revocable turn. Each tab serializes CDP, captures and overlay changes, not other tabs. */
export class ChromeCdpEngine {
  private turn?: AbortController;
  private readonly tabs = new Map<number, TrackedTab>();
  private readonly releasing = new Map<number, Promise<void>>();
  private previewSequence = 0;

  constructor(
    private readonly tabGroup: ManagedTabGroup,
    private readonly onTakeover: (tabId: number | undefined, reason: string) => void,
    private readonly getPersona: () => { assistantName: string; avatarEmoji: string } = () => ({
      assistantName: '小满',
      avatarEmoji: '✨',
    }),
    private readonly onPreview?: (tabId: number, dataUrl: string) => void
  ) {
    chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
      if (tabId === undefined) return;
      const tab = this.tabs.get(tabId);
      if (tab?.attached || tab?.attaching) this.lostDebugger(tab, reason);
    });
  }

  setTurnActive(active: boolean): void {
    if (active) this.turn ??= new AbortController();
    else void this.detachAll();
  }

  turnSignal(): AbortSignal | undefined {
    return this.turn?.signal;
  }

  isTurnActive(): boolean {
    return !!this.turn;
  }

  isAttached(tabId: number): boolean {
    return this.tabs.get(tabId)?.attached === true;
  }

  isTracking(tabId: number): boolean {
    return this.tabs.has(tabId);
  }

  private lostDebugger(tab: TrackedTab, reason: string): void {
    if (this.tabs.get(tab.id) !== tab) return;
    tab.attached = false;
    void this.detachAll();
    this.onTakeover(tab.id, reason === 'canceled_by_user' ? 'debugger-detached' : reason);
  }

  private requestSignal(signal?: AbortSignal): AbortSignal {
    if (!this.turn) throw new Error('浏览器控制已停止。');
    signal?.throwIfAborted();
    return signal ? AbortSignal.any([this.turn.signal, signal]) : this.turn.signal;
  }

  private track(id: number): TrackedTab {
    let tab = this.tabs.get(id);
    if (!tab) {
      tab = {
        id,
        controller: new AbortController(),
        attached: false,
        previewAt: 0,
        tail: this.releasing.get(id) ?? Promise.resolve(),
      };
      this.tabs.set(id, tab);
    }
    return tab;
  }

  private enqueue<T>(
    id: number,
    signal: AbortSignal,
    action: (lease: Lease) => Promise<T>
  ): Promise<T> {
    signal.throwIfAborted();
    const tab = this.track(id);
    const lease = { tab, signal: AbortSignal.any([signal, tab.controller.signal]) };
    const pending = tab.tail.then(async () => {
      lease.signal.throwIfAborted();
      if (this.tabs.get(id) !== tab) throw new Error('标签页控制已结束。');
      const result = await action(lease);
      lease.signal.throwIfAborted();
      return result;
    });
    tab.tail = pending.then(
      () => {},
      () => {}
    );
    return pending;
  }

  // Recheck immediately before every privileged effect, including the continuation after tabs.get.
  private async managed<T>(
    lease: Lease,
    effect: (tab: chrome.tabs.Tab) => T,
    allowBlank = false
  ): Promise<T> {
    const { tab, signal } = lease;
    signal.throwIfAborted();
    let current: chrome.tabs.Tab;
    try {
      current = await this.tabGroup.assertManagedTab(tab.id, allowBlank);
    } catch (error) {
      // tabs.get can observe a drag before onUpdated. Do not erase the evidence of a takeover
      // when an already controlled page has left the group; just reject an unknown target.
      if (this.tabs.get(tab.id) === tab) {
        if (tab.attached || tab.overlay) {
          void this.detachAll();
          this.onTakeover(tab.id, 'tab-ungrouped');
        } else {
          void this.detachTab(tab.id);
        }
      }
      throw error;
    }
    signal.throwIfAborted();
    if (this.tabs.get(tab.id) !== tab) throw new Error('标签页控制已结束。');
    return effect(current);
  }

  private async disconnect(tab: TrackedTab): Promise<void> {
    if (!tab.attached) return;
    tab.attached = false;
    await chrome.debugger.detach({ tabId: tab.id }).catch(() => {});
  }

  private async release(tab: TrackedTab): Promise<void> {
    if (tab.releasing) return tab.releasing;
    const hide = tab.overlay
      ? chrome.tabs.sendMessage(tab.id, { type: OVERLAY_STATE, active: false }).catch(() => {})
      : undefined;
    tab.overlay = undefined;
    tab.pointer = undefined;
    tab.releasing = Promise.all([hide, this.disconnect(tab)]).then(() => {});
    await tab.releasing;
    tab.releasing = undefined;
  }

  async detachTab(tabId: number): Promise<void> {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    this.tabs.delete(tabId);
    tab.controller.abort();
    const cleanup = this.release(tab);
    // A late attach must clean itself up before another generation may attach. Do not wait for
    // an arbitrary running CDP command (e.g. a page promise) to revoke control or close the UI.
    const fence = Promise.all([
      this.releasing.get(tabId),
      cleanup,
      tab.attaching?.catch(() => {}),
      tab.injecting?.catch(() => {}),
    ]).then(() => {});
    this.releasing.set(tabId, fence);
    void fence.then(() => {
      if (this.releasing.get(tabId) === fence) this.releasing.delete(tabId);
    });
    await cleanup;
  }

  async detachAll(): Promise<void> {
    const turn = this.turn;
    this.turn = undefined;
    turn?.abort();
    this.previewSequence++;
    await Promise.all([...this.tabs.keys()].map((id) => this.detachTab(id)));
  }

  clearAllOverlays(): Promise<void> {
    return this.detachAll();
  }

  async execute(
    method: CompanionBrowserMethod,
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<unknown> {
    const request = this.requestSignal(signal);
    if (method === 'detach') {
      if (params.tabId === undefined) await this.detachAll();
      else await this.detachTab(requireTabId(params));
      return { ok: true };
    }
    if (method === 'tabs.list') {
      const tabs = await this.tabGroup.listTabs();
      request.throwIfAborted();
      return { tabs };
    }
    if (method === 'tabs.open') {
      if (params.url !== undefined && typeof params.url !== 'string')
        throw new Error('Invalid URL');
      const opened = await this.tabGroup.openTab(
        params.url,
        params.active !== false,
        request,
        (id) => {
          request.throwIfAborted();
          this.track(id);
        }
      );
      request.throwIfAborted();
      return opened;
    }
    const id = requireTabId(params);
    if (method === 'cdp') {
      const command = parseCdpCommand(params);
      const ticket = command.method === 'Page.captureScreenshot' ? ++this.previewSequence : 0;
      return this.enqueue(id, request, (lease) => this.executeCdp(lease, command, ticket));
    }
    return this.enqueue(id, request, async (lease) => {
      switch (method) {
        case 'tabs.focus':
          await this.managed(lease, () => chrome.tabs.update(id, { active: true }), true);
          await this.managed(
            lease,
            (tab) => chrome.windows.update(tab.windowId, { focused: true }),
            true
          );
          return { ok: true, tabId: id };
        case 'tabs.close':
          await this.managed(lease, () => this.release(lease.tab), true);
          await this.managed(
            lease,
            () => {
              // onRemoved for a requested close must not abort the entire turn.
              this.tabs.delete(id);
              return chrome.tabs.remove(id);
            },
            true
          );
          return { ok: true, tabId: id };
        case 'tabs.navigate': {
          const url = requireWebUrl(params.url);
          await this.managed(lease, () => chrome.tabs.update(id, { url }), true);
          await waitForTabComplete(id, 15_000, lease.signal);
          return this.managed(lease, (tab) => {
            void this.previewIfDue(lease.tab, true, lease.signal);
            return {
              tabId: id,
              windowId: tab.windowId,
              title: tab.title ?? '',
              url: tab.url ?? url,
              active: tab.active,
              loading: tab.status === 'loading',
            };
          });
        }
        case 'tabs.goBack':
        case 'tabs.goForward':
        case 'tabs.reload':
          await this.managed(lease, () => {
            if (method === 'tabs.goBack') return chrome.tabs.goBack(id);
            if (method === 'tabs.goForward') return chrome.tabs.goForward(id);
            return chrome.tabs.reload(id);
          });
          await waitForTabComplete(id, method === 'tabs.reload' ? 15_000 : 10_000, lease.signal);
          return this.managed(lease, () => ({ ok: true }));
        case 'tabs.stop':
          await this.ensureAttached(lease);
          await this.sendCdp(lease, 'Page.stopLoading', {});
          return { ok: true };
        case 'overlay.update': {
          // Only a terminal event can dismiss the working indicator during an active turn.
          const persona = this.getPersona();
          await this.show(
            lease,
            params.active === true
              ? {
                  active: true,
                  assistantName:
                    typeof params.assistantName === 'string'
                      ? params.assistantName
                      : persona.assistantName,
                  avatarEmoji:
                    typeof params.avatarEmoji === 'string'
                      ? params.avatarEmoji
                      : persona.avatarEmoji,
                  label: typeof params.label === 'string' ? params.label : '工作中...',
                  pointer: readPointer(params.pointer),
                }
              : this.working()
          );
          return { ok: true };
        }
        default:
          throw new Error('Unsupported browser request');
      }
    });
  }

  private async ensureAttached(lease: Lease): Promise<void> {
    const { tab } = lease;
    if (tab.attached) return;
    await this.managed(lease, () => {
      const attaching = chrome.debugger.attach({ tabId: tab.id }, '1.3').then(async () => {
        // Never claim ownership on "Another debugger is already attached".
        tab.attached = true;
        try {
          await this.managed(lease, () => {});
        } catch (error) {
          await this.disconnect(tab);
          throw error;
        }
      });
      tab.attaching = attaching;
      return attaching.finally(() => {
        tab.attaching = undefined;
      });
    });
  }

  private async sendCdp(
    lease: Lease,
    method: CdpCommand['method'] | 'Page.stopLoading',
    params: Record<string, unknown>
  ): Promise<unknown> {
    const { tab } = lease;
    try {
      const result = await this.managed(lease, () => {
        if (!tab.attached) throw new Error('Debugger is not attached');
        return chrome.debugger.sendCommand({ tabId: tab.id }, method, params);
      });
      return await this.managed(lease, () => result);
    } catch (error) {
      if (error instanceof Error && error.message.includes('Debugger is not attached')) {
        this.lostDebugger(tab, 'debugger-detached');
      }
      // A command may already have taken effect. Never re-attach/replay after a disconnect.
      throw error;
    }
  }

  private async executeCdp(lease: Lease, command: CdpCommand, ticket: number): Promise<unknown> {
    const { tab, signal } = lease;
    const { method, params } = command;
    await this.ensureAttached(lease);
    signal.throwIfAborted();
    if (method === 'Page.captureScreenshot') {
      let shot: unknown;
      tab.capturePaused = true;
      try {
        const ack = await this.message(lease, {
          type: OVERLAY_STATE,
          active: false,
          capture: true,
        });
        if (!isRecord(ack) || ack.ok !== true || ack.hidden !== true)
          throw new Error('未确认隐藏浏览器覆层。');
        shot = await this.sendCdp(lease, method, params);
      } finally {
        if (tab.overlay && !signal.aborted) {
          const restored = await this.message(
            lease,
            { type: OVERLAY_STATE, active: true, capture: true },
            false
          );
          if (isRecord(restored) && restored.ok === true) tab.capturePaused = false;
        }
      }
      signal.throwIfAborted();
      tab.previewAt = Date.now();
      void this.publishPreview(lease, shot, ticket);
      return shot;
    }

    await this.mirror(lease, command);
    const sendingEscape =
      method === 'Input.dispatchKeyEvent' &&
      params.type === 'rawKeyDown' &&
      params.key === 'Escape';
    if (sendingEscape) {
      const ack = await this.message(lease, { type: ESCAPE, armed: true });
      if (!isRecord(ack) || ack.ok !== true) throw new Error('无法确认程序化 Escape。');
    }
    try {
      const result = await this.sendCdp(lease, method, params);
      if (
        method === 'Runtime.evaluate' ||
        method === 'Input.insertText' ||
        (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased')
      ) {
        void this.previewIfDue(tab, false, signal);
      }
      return result;
    } finally {
      if (sendingEscape && !signal.aborted)
        await this.message(lease, { type: ESCAPE, armed: false }, false);
    }
  }

  private async mirror(lease: Lease, { method, params }: CdpCommand): Promise<void> {
    const { tab } = lease;
    const last = tab.pointer;
    const recent = last && Date.now() - last.emittedAt < 400;
    const { x, y } = params;
    if (method === 'Input.dispatchMouseEvent' && isCoordinate(x) && isCoordinate(y)) {
      if (
        params.type === 'mousePressed' &&
        !(recent && Math.abs(last.x - x) < 2 && Math.abs(last.y - y) < 2)
      ) {
        return this.show(lease, { ...this.working('正在点击…'), pointer: { x, y, kind: 'click' } });
      }
      if (!last) tab.pointer = { x, y, emittedAt: 0 };
    } else if (method === 'Input.insertText' && last && !recent) {
      return this.show(lease, {
        ...this.working('正在输入…'),
        pointer: { x: last.x, y: last.y, kind: 'fill' },
      });
    }
    if (!tab.overlay || tab.capturePaused) await this.show(lease, this.working());
  }

  async capturePreviewIfDue(tabId: number, force = false): Promise<void> {
    const tab = this.tabs.get(tabId);
    if (tab && this.turn) await this.previewIfDue(tab, force, this.turn.signal);
  }

  private async previewIfDue(tab: TrackedTab, force: boolean, signal: AbortSignal): Promise<void> {
    if (!this.onPreview || signal.aborted || !tab.attached || this.tabs.get(tab.id) !== tab) return;
    if (!force && Date.now() - tab.previewAt < 1_200) return;
    tab.previewAt = Date.now();
    const ticket = ++this.previewSequence;
    // Background previews never toggle the UI. They share the explicit capture's per-tab queue.
    await this.enqueue(tab.id, signal, async (lease) => {
      if (ticket !== this.previewSequence) return;
      const shot = await this.sendCdp(lease, 'Page.captureScreenshot', {
        format: 'jpeg',
        quality: 42,
      });
      await this.publishPreview(lease, shot, ticket);
    }).catch(() => {});
  }

  private async publishPreview(lease: Lease, shot: unknown, ticket: number): Promise<void> {
    if (
      !this.onPreview ||
      ticket !== this.previewSequence ||
      !isRecord(shot) ||
      typeof shot.data !== 'string'
    )
      return;
    try {
      const dataUrl = await thumbnail(shot.data);
      await this.managed(lease, () => {
        if (ticket === this.previewSequence && lease.tab.attached)
          this.onPreview?.(lease.tab.id, dataUrl);
      });
    } catch {
      // Best effort only: a missing decoder or stale lease must not fail the browser action.
    }
  }

  private working(label = '工作中...'): OverlayUpdateOptions {
    return { ...this.getPersona(), active: true, label };
  }

  async showWorkingOverlay(tabId: number, label = '工作中...'): Promise<void> {
    if (!this.turn) return;
    await this.enqueue(tabId, this.turn.signal, (lease) =>
      this.show(lease, this.working(label))
    ).catch(() => {});
  }

  async restoreOverlayIfActive(tabId: number): Promise<void> {
    if (!this.turn) return;
    await this.enqueue(tabId, this.turn.signal, (lease) =>
      this.show(lease, lease.tab.overlay ?? this.working())
    ).catch(() => {});
  }

  private async show(lease: Lease, options: OverlayUpdateOptions): Promise<void> {
    const { tab } = lease;
    const ready = await this.managed(
      lease,
      (current) => {
        // Activation can precede the first navigation of a managed blank tab. Leave queued
        // management operations intact, but never inject or attach to that initial document.
        if ((current.url || current.pendingUrl) === 'about:blank') return false;
        tab.overlay = options;
        tab.capturePaused = false;
        const pointer = options.pointer;
        if (pointer) tab.pointer = { x: pointer.x, y: pointer.y, emittedAt: Date.now() };
        if (pointer === null) tab.pointer = undefined;
        return true;
      },
      !tab.attached
    );
    if (ready) await this.message(lease, { type: OVERLAY_STATE, ...options });
  }

  private async message(
    lease: Lease,
    payload: Record<string, unknown>,
    inject = true
  ): Promise<unknown> {
    const tabId = lease.tab.id;
    const send = () => this.managed(lease, () => chrome.tabs.sendMessage(tabId, payload));
    try {
      return await send();
    } catch {
      lease.signal.throwIfAborted();
      if (!inject) return;
      try {
        await this.managed(lease, () => {
          const injection = chrome.scripting.executeScript({
            target: { tabId },
            files: ['content/overlay.js'],
          });
          lease.tab.injecting = injection;
          return injection.finally(() => {
            lease.tab.injecting = undefined;
          });
        });
        return await send();
      } catch {
        lease.signal.throwIfAborted();
        // Some web documents disallow injection. Explicit captures still require a real hide ack.
      }
    }
  }
}
