import type { CompanionTabSummary } from '@shared/chromeCompanion/protocol';
import { isAdoptableTabUrl } from './state';

const GROUP_STORAGE_KEY = 'companionManagedGroupId';

function validGroupId(id: unknown): id is number {
  return typeof id === 'number' && Number.isSafeInteger(id) && id >= 0;
}

function isInitialBlank(tab: chrome.tabs.Tab): boolean {
  return (
    tab.openerTabId === undefined &&
    (tab.url || tab.pendingUrl) === 'about:blank' &&
    (!tab.pendingUrl || tab.pendingUrl === 'about:blank')
  );
}

export function requireWebUrl(url: unknown): string {
  if (typeof url !== 'string' || !isAdoptableTabUrl(url)) throw new Error('仅允许 HTTP(S) 网页。');
  return new URL(url).href;
}

function allowed(tab: chrome.tabs.Tab, allowBlank = false): boolean {
  if (allowBlank && isInitialBlank(tab)) return true;
  if (tab.pendingUrl && !isAdoptableTabUrl(tab.pendingUrl)) return false;
  if (allowBlank && tab.url === 'about:blank' && tab.openerTabId === undefined) return true;
  return isAdoptableTabUrl(tab.url);
}

function toSummary(tab: chrome.tabs.Tab): CompanionTabSummary | null {
  if (typeof tab.id !== 'number') return null;
  return {
    tabId: tab.id,
    windowId: tab.windowId,
    title: tab.title ?? '',
    url: isInitialBlank(tab) ? 'about:blank' : (tab.url ?? ''),
    active: tab.active === true,
    loading: tab.status === 'loading',
    ...(tab.favIconUrl ? { favIconUrl: tab.favIconUrl } : {}),
  };
}

/**
 * 专属标签页组边界管理器：
 * 类似 Muse from Meta 的蓝色分组，只允许 Agent 读取和操作组内标签页；
 * 组内新开标签自动收编，用户把标签拖出分组即视为立即交出控制权。
 */
export class ManagedTabGroup {
  private groupId: number | null = null;
  private restoringId?: number;
  private groupTitle = '小满';
  // Concurrent new tabs must not each create their own group.
  private grouping = Promise.resolve();

  async restore(title: string): Promise<void> {
    this.groupTitle = title;
    this.groupId = null;
    try {
      const stored = await chrome.storage.session.get(GROUP_STORAGE_KEY);
      const savedId = stored[GROUP_STORAGE_KEY];
      if (!validGroupId(savedId)) return;
      this.restoringId = savedId;
      const group = await chrome.tabGroups.get(savedId);
      if (group.id === savedId && this.restoringId === savedId && this.groupId === null)
        this.groupId = savedId;
    } catch {
      // A matching title is not authorization. Only a verified session ID can restore a group.
    } finally {
      this.restoringId = undefined;
    }
  }

  currentGroupId(): number | null {
    return this.groupId;
  }

  async setTitle(title: string): Promise<void> {
    this.groupTitle = title;
    if (this.groupId === null) return;
    await chrome.tabGroups.update(this.groupId, { title, color: 'blue' }).catch(() => {});
  }

  async listTabs(): Promise<CompanionTabSummary[]> {
    const groupId = this.groupId;
    if (groupId === null) return [];
    const tabs = await chrome.tabs.query({ groupId }).catch(() => []);
    if (groupId !== this.groupId) return [];
    return tabs
      .filter((t) => t.groupId === groupId && allowed(t, true))
      .map(toSummary)
      .filter((t): t is CompanionTabSummary => t !== null);
  }

  async isManagedTab(tabId: number): Promise<boolean> {
    try {
      await this.assertManagedTab(tabId);
      return true;
    } catch {
      return false;
    }
  }

  async assertManagedTab(tabId: number, allowBlank = true): Promise<chrome.tabs.Tab> {
    const groupId = this.groupId;
    if (groupId === null || !Number.isSafeInteger(tabId) || tabId < 0) {
      throw new Error('专属标签页组尚未建立，无法访问非授权标签页。');
    }
    const tab = await chrome.tabs.get(tabId);
    if (
      tab.id !== tabId ||
      groupId !== this.groupId ||
      tab.groupId !== groupId ||
      !allowed(tab, allowBlank)
    ) {
      throw new Error(`标签页 ${tabId} 不在「${this.groupTitle}」专属分组中，已拒绝访问。`);
    }
    return tab;
  }

  private join(
    tabId: number,
    check: () => Promise<chrome.tabs.Tab>,
    signal?: AbortSignal
  ): Promise<chrome.tabs.Tab> {
    const operation = this.grouping.then(async () => {
      signal?.throwIfAborted();
      const target = this.groupId;
      const tab = await check();
      signal?.throwIfAborted();
      if (target !== this.groupId || tab.id !== tabId) throw new Error('标签页组已变化。');
      if (tab.groupId === target) return tab;
      if (tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE)
        throw new Error('标签页已加入其他分组。');
      const id = await chrome.tabs.group({
        ...(target !== null ? { groupId: target } : {}),
        tabIds: [tabId],
      });
      signal?.throwIfAborted();
      if (!validGroupId(id) || this.groupId !== target || (target !== null && target !== id))
        throw new Error('标签页组已变化。');
      this.groupId = id;
      if (target === null) {
        await this.persistGroupId(id);
        signal?.throwIfAborted();
        await this.assertManagedTab(tabId);
        signal?.throwIfAborted();
        await chrome.tabGroups
          .update(id, { title: this.groupTitle, color: 'blue', collapsed: false })
          .catch(() => {});
        signal?.throwIfAborted();
      }
      return this.assertManagedTab(tabId);
    });
    this.grouping = operation.then(
      () => {},
      () => {}
    );
    return operation;
  }

  /**
   * 把用户当前页面提供给 Agent 使用，但绝不挪动、改动或切走用户原标签页：
   * - 已在专属分组内：直接复用该组内标签页；
   * - 不在专属分组内但组内已有同 URL 标签页：复用该组内标签页；
   * - 其余情况（无论原页未分组还是在用户其他分组）：在后台新建标签页加入专属分组并打开相同 URL，
   *   用户当前正在看的标签页保持 active 和原有分组、位置、URL 不变。
   */
  async shareCurrentTab(
    expectedTabId?: number,
    signal?: AbortSignal
  ): Promise<CompanionTabSummary | null> {
    signal?.throwIfAborted();
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    signal?.throwIfAborted();
    if (
      !active ||
      typeof active.id !== 'number' ||
      (expectedTabId !== undefined && active.id !== expectedTabId) ||
      !allowed(active)
    )
      return null;
    const targetUrl = requireWebUrl(active.url);
    if (this.groupId !== null && active.groupId === this.groupId) {
      const managed = await this.assertManagedTab(active.id, false);
      signal?.throwIfAborted();
      return toSummary(managed);
    }
    return this.openOrReuseGroupUrl(targetUrl, signal);
  }

  /**
   * 共享输入框挂载卡片上指定的页面：
   * - 该 tabId 本身已在专属分组内：直接复用该标签页（不要求它是当前活动页）；
   * - 否则只凭挂载时的 URL 在专属分组后台新建副本，完全不访问、不改动原 tabId（原页关掉也不影响）；
   * - 组内已有相同 URL 时优先复用，避免重复堆叠。
   */
  async shareContextTab(
    tabId: number,
    url: string,
    signal?: AbortSignal
  ): Promise<CompanionTabSummary | null> {
    signal?.throwIfAborted();
    const targetUrl = requireWebUrl(url);
    if (!Number.isSafeInteger(tabId) || tabId < 0) throw new Error('Invalid tabId');
    if (this.groupId !== null) {
      try {
        const managed = await this.assertManagedTab(tabId, false);
        signal?.throwIfAborted();
        return toSummary(managed);
      } catch {
        signal?.throwIfAborted();
        // 非组内标签页：绝不触碰，改走下方组内 URL 复用或后台新建副本。
      }
    }
    return this.openOrReuseGroupUrl(targetUrl, signal);
  }

  private async openOrReuseGroupUrl(
    targetUrl: string,
    signal?: AbortSignal
  ): Promise<CompanionTabSummary> {
    const existing = (await this.listTabs()).find((t) => t.url === targetUrl);
    signal?.throwIfAborted();
    if (existing) {
      const managed = await this.assertManagedTab(existing.tabId, false);
      signal?.throwIfAborted();
      const summary = toSummary(managed);
      if (!summary) throw new Error('标签页已关闭。');
      return summary;
    }
    return this.openTab(targetUrl, false, signal);
  }

  async getCurrentBrowserTab(): Promise<CompanionTabSummary | null> {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    return active ? toSummary(active) : null;
  }

  async openTab(
    url?: string,
    active = true,
    signal?: AbortSignal,
    onGrouped?: (tabId: number) => void
  ): Promise<CompanionTabSummary> {
    const target = url === undefined || url === 'about:blank' ? undefined : requireWebUrl(url);
    signal?.throwIfAborted();
    const created = await chrome.tabs.create({ url: 'about:blank', active });
    signal?.throwIfAborted();
    if (typeof created.id !== 'number') throw new Error('Failed to create Chrome tab');
    const id = created.id;
    await this.join(
      id,
      async () => {
        const tab = await chrome.tabs.get(id);
        if (!isInitialBlank(tab)) throw new Error('新标签页已变化。');
        return tab;
      },
      signal
    );
    signal?.throwIfAborted();
    onGrouped?.(id);
    if (target) {
      const blank = await this.assertManagedTab(id);
      signal?.throwIfAborted();
      if (!isInitialBlank(blank)) throw new Error('新标签页已变化。');
      await chrome.tabs.update(id, { url: target });
      signal?.throwIfAborted();
      await waitForTabComplete(id, 15_000, signal);
    }
    const fresh = await this.assertManagedTab(id, !target);
    signal?.throwIfAborted();
    const summary = toSummary(fresh);
    if (!summary) throw new Error('新标签页已关闭。');
    return summary;
  }

  async handleCreatedTab(tab: chrome.tabs.Tab, signal?: AbortSignal): Promise<boolean> {
    const { id, openerTabId } = tab;
    const groupId = this.groupId;
    if (groupId === null || id === undefined) return false;
    if (tab.groupId === groupId) return this.isManagedTab(id);
    if (
      !signal ||
      signal.aborted ||
      openerTabId === undefined ||
      tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE
    )
      return false;
    try {
      await this.join(
        id,
        async () => {
          const [opener, current] = await Promise.all([
            this.assertManagedTab(openerTabId, false),
            chrome.tabs.get(id),
          ]);
          if (
            this.groupId !== groupId ||
            current.openerTabId !== openerTabId ||
            current.windowId !== opener.windowId ||
            current.windowId !== tab.windowId ||
            !allowed(current)
          )
            throw new Error('未授权的子标签页。');
          return current;
        },
        signal
      );
      return !signal.aborted;
    } catch {
      return false;
    }
  }

  handleGroupRemoved(groupId: number): void {
    if (this.restoringId === groupId) this.restoringId = undefined;
    if (this.groupId === groupId) {
      this.groupId = null;
      void this.persistGroupId(null);
    }
  }

  private async persistGroupId(groupId: number | null): Promise<void> {
    try {
      if (groupId === null) await chrome.storage.session.remove(GROUP_STORAGE_KEY);
      else await chrome.storage.session.set({ [GROUP_STORAGE_KEY]: groupId });
    } catch {
      // Ignore transient storage errors.
    }
  }
}

export function waitForTabComplete(
  tabId: number,
  timeoutMs = 15_000,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      signal?.removeEventListener('abort', done);
      if (signal?.aborted) reject(signal.reason);
      else resolve();
    };
    const onUpdated = (id: number, changeInfo: { status?: string }) => {
      if (id === tabId && changeInfo.status === 'complete') done();
    };
    const onRemoved = (id: number) => {
      if (id === tabId) done();
    };
    const timer = setTimeout(done, timeoutMs);
    signal?.addEventListener('abort', done, { once: true });
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    void chrome.tabs
      .get(tabId)
      .then((tab) => {
        if (tab.status === 'complete') done();
      })
      .catch(done);
  });
}
