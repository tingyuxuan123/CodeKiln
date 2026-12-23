import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ManagedTabGroup } from './tabGroup';

const managed: chrome.tabs.Tab = {
  id: 4,
  groupId: 9,
  windowId: 3,
  url: 'https://a.test/',
  active: true,
  status: 'complete',
};
const candidate = { ...managed, id: 7, groupId: -1 };
const child = { ...candidate, openerTabId: 4 };
const storageKey = 'companionManagedGroupId';

describe('ManagedTabGroup 专属分组和 URL 边界', () => {
  let group: ManagedTabGroup;
  let tabs: chrome.tabs.Tab[];
  let nextCreatedId = 99;
  beforeEach(() => {
    group = new ManagedTabGroup();
    tabs = [{ ...managed }, { ...candidate }];
    nextCreatedId = 99;
    const get = (id: number) => {
      const tab = tabs.find((t) => t.id === id);
      if (!tab) throw new Error('missing tab');
      return tab;
    };
    vi.stubGlobal('chrome', {
      storage: {
        session: {
          get: vi.fn(async () => ({ [storageKey]: 9 })),
          set: vi.fn(async () => {}),
          remove: vi.fn(async () => {}),
        },
      },
      tabGroups: {
        TAB_GROUP_ID_NONE: -1,
        query: vi.fn(async () => [{ id: 8, title: '小满' }]),
        get: vi.fn(async (id: number) => ({ id, windowId: 3 })),
        update: vi.fn(async () => ({})),
      },
      tabs: {
        query: vi.fn(async ({ active, groupId }: { active?: boolean; groupId?: number }) =>
          active ? [{ ...tabs[1] }] : tabs.filter((t) => t.groupId === groupId)
        ),
        group: vi.fn(async ({ tabIds, groupId = 11 }: { tabIds: number[]; groupId?: number }) => {
          for (const id of tabIds) get(id).groupId = groupId;
          return groupId;
        }),
        create: vi.fn(async ({ url }) => {
          const tab = { ...candidate, id: nextCreatedId++, url };
          tabs.push(tab);
          return tab;
        }),
        get: vi.fn(async (id: number) => ({ ...get(id) })),
        update: vi.fn(async (id: number, patch) => Object.assign(get(id), patch)),
        onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
        onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([undefined, -1, 1.5, '9'])('不凭同名组恢复权限，拒绝无效 session ID %s', async (id) => {
    vi.mocked(chrome.storage.session.get).mockResolvedValueOnce({ [storageKey]: id });
    await group.restore('小满');
    expect(group.currentGroupId()).toBeNull();
    expect(chrome.tabGroups.query).not.toHaveBeenCalled();
  });

  it('session 组失效时不会换到同名组', async () => {
    vi.mocked(chrome.tabGroups.get).mockRejectedValueOnce(new Error('group closed'));
    await group.restore('小满');
    expect(group.currentGroupId()).toBeNull();
    expect(chrome.tabGroups.query).not.toHaveBeenCalled();
  });

  it('session 恢复期间删除分组，迟到的查询不能恢复权限', async () => {
    vi.mocked(chrome.tabGroups.get).mockImplementationOnce(async (id) => {
      group.handleGroupRemoved(id);
      return { id, windowId: 3, color: 'blue', collapsed: false };
    });
    await group.restore('小满');
    expect(group.currentGroupId()).toBeNull();
  });

  it('创建中仅有 pendingUrl 的安全空白页也可入组，不误放开网页子页', async () => {
    vi.mocked(chrome.tabs.create).mockImplementationOnce(async () => {
      const tab = { ...candidate, id: 99, url: '', pendingUrl: 'about:blank' };
      tabs.push(tab);
      return tab;
    });
    expect((await group.openTab()).url).toBe('about:blank');
    await expect(group.assertManagedTab(99, false)).rejects.toThrow();
  });

  it('创建分组不得把未分组哨兵值当作受管组', async () => {
    vi.mocked(chrome.tabs.group).mockResolvedValueOnce(-1);
    await expect(group.openTab('https://a.test/')).rejects.toThrow();
    expect(group.currentGroupId()).toBeNull();
    expect(chrome.storage.session.set).not.toHaveBeenCalled();
  });

  it('空白页正导航到 HTTP(S) 时不丢失分组身份，但提交前仍不能执行 CDP', async () => {
    await group.restore('小满');
    tabs[0] = { ...managed, url: 'about:blank', pendingUrl: 'https://a.test/' };
    expect(await group.isManagedTab(4)).toBe(true);
    await expect(group.assertManagedTab(4, false)).rejects.toThrow();
    tabs[0].pendingUrl = 'file:///secret';
    expect(await group.isManagedTab(4)).toBe(false);
  });

  it('组内也拒绝非网页、待跳转的受限页及不安全的空白子页', async () => {
    await group.restore('小满');
    tabs.push(
      { ...managed, id: 5, url: 'chrome://settings' },
      { ...managed, id: 6, pendingUrl: 'file:///private' },
      { ...managed, id: 8, openerTabId: 4, url: 'about:blank' }
    );
    expect((await group.listTabs()).map((t) => t.tabId)).toEqual([4]);
    for (const id of [5, 6, 8]) {
      expect(await group.isManagedTab(id)).toBe(false);
      await expect(group.assertManagedTab(id)).rejects.toThrow();
    }
  });

  it.each([
    'file:///private',
    'chrome://settings',
    'about:config',
    'data:text/html,x',
    'https://usr:pass@a.test',
    'javascript:void(0)',
  ])('创建前拒绝危险 URL %s', async (url) => {
    await expect(group.openTab(url)).rejects.toThrow();
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });

  it('初始空白页先加入分组再导航；仅允许普通网页参与调试', async () => {
    await group.restore('小满');
    const blank = await group.openTab();
    expect(blank.url).toBe('about:blank');
    expect(await group.isManagedTab(blank.tabId)).toBe(true);
    await expect(group.assertManagedTab(blank.tabId, false)).rejects.toThrow();
    tabs.pop();
    const page = await group.openTab('https://a.test/');
    expect(page.url).toBe('https://a.test/');
    expect(chrome.tabs.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ url: 'about:blank' })
    );
    expect(chrome.tabs.update).toHaveBeenCalledWith(page.tabId, { url: page.url });
  });

  it('创建空白页时撤销，不再收编或导航', async () => {
    const controller = new AbortController();
    vi.mocked(chrome.tabs.create).mockImplementationOnce(async () => {
      controller.abort();
      return candidate;
    });
    await expect(group.openTab('https://a.test/', true, controller.signal)).rejects.toThrow();
    expect(chrome.tabs.group).not.toHaveBeenCalled();
    expect(chrome.tabs.update).not.toHaveBeenCalled();
  });

  it('当前页不在专属分组时新建组内副本，绝不移动、导航或改动原标签页', async () => {
    tabs[1] = {
      ...candidate,
      id: 7,
      groupId: -1,
      url: 'https://user-page.test/docs?a=1#top',
    };
    const original = { ...tabs[1] };
    await group.restore('小满');

    const shared = await group.shareCurrentTab(7);

    expect(shared).not.toBeNull();
    expect(shared?.tabId).not.toBe(7);
    expect(shared?.url).toBe(original.url);
    expect(group.currentGroupId()).toBe(9);
    expect(shared?.tabId !== undefined && shared.tabId > 0).toBe(true);
    expect(await group.isManagedTab(shared!.tabId)).toBe(true);
    expect(chrome.tabs.group).toHaveBeenCalledWith(
      expect.objectContaining({ groupId: 9, tabIds: [shared!.tabId] })
    );

    const groupedIds = vi.mocked(chrome.tabs.group).mock.calls.flatMap(([arg]) => arg.tabIds);
    expect(groupedIds.length).toBeGreaterThan(0);
    expect(groupedIds).not.toContain(7);
    expect(vi.mocked(chrome.tabs.update).mock.calls.map(([id]) => id)).not.toContain(7);
    expect(tabs.find((t) => t.id === 7)).toEqual(original);
  });

  it('没有专属分组时新建组副本同时建组，原标签分组与位置保持不变', async () => {
    tabs[1] = { ...candidate, id: 7, groupId: -1, url: 'https://fresh.test/start' };
    const original = { ...tabs[1] };

    const shared = await group.shareCurrentTab(7);

    expect(shared).toMatchObject({ url: 'https://fresh.test/start' });
    expect(shared?.tabId).not.toBe(7);
    expect(group.currentGroupId()).toBe(11);
    expect(chrome.tabs.group).toHaveBeenCalledWith(
      expect.objectContaining({ tabIds: [shared!.tabId] })
    );
    expect(tabs.find((t) => t.id === 7)).toEqual(original);
  });

  it('当前页在用户自己的另一个分组里时新建副本入组，不抢占也不报错', async () => {
    await group.restore('小满');
    tabs[1] = {
      ...candidate,
      id: 7,
      groupId: 55,
      url: 'https://in-other-group.test/',
      active: true,
    };
    const original = { ...tabs[1] };

    const shared = await group.shareCurrentTab(7);

    expect(shared).not.toBeNull();
    expect(shared?.tabId).not.toBe(7);
    expect(chrome.tabs.group).toHaveBeenCalledWith(
      expect.objectContaining({ groupId: 9, tabIds: [shared!.tabId] })
    );
    expect(tabs.find((t) => t.id === 7)).toEqual(original);
    expect(tabs.find((t) => t.id === 7)?.groupId).toBe(55);
  });

  it('当前页已经在专属分组时直接复用，不重复新建标签页', async () => {
    await group.restore('小满');
    tabs[0] = { ...managed, id: 4, active: true };
    tabs[1] = { ...candidate, id: 7, active: false };
    vi.mocked(chrome.tabs.query).mockImplementation(
      async (query: { active?: boolean; groupId?: number }) =>
        query.active
          ? tabs.filter((t) => t.active)
          : tabs.filter((t) => t.groupId === query.groupId)
    );

    const shared = await group.shareCurrentTab(4);

    expect(shared?.tabId).toBe(4);
    expect(chrome.tabs.create).not.toHaveBeenCalled();
    expect(chrome.tabs.group).not.toHaveBeenCalled();
    expect(chrome.tabs.update).not.toHaveBeenCalled();
  });

  it('组内已有相同 URL 的副本时直接复用，不在后台重复堆叠新标签页', async () => {
    await group.restore('小满');
    tabs[1] = { ...candidate, id: 7, groupId: -1, url: 'https://a.test/' };
    const original = { ...tabs[1] };

    const shared = await group.shareCurrentTab(7);

    expect(shared?.tabId).toBe(4);
    expect(chrome.tabs.create).not.toHaveBeenCalled();
    expect(chrome.tabs.group).not.toHaveBeenCalled();
    expect(tabs.find((t) => t.id === 7)).toEqual(original);
  });

  it('切页竞态、非网页或带凭据 URL、已撤销信号均不新建也不改动任何标签页', async () => {
    await group.restore('小满');
    expect(await group.shareCurrentTab(8)).toBeNull();

    for (const url of ['chrome://settings', 'file:///private', 'https://u:p@a.test/']) {
      tabs[1] = { ...candidate, id: 7, url };
      expect(await group.shareCurrentTab(7)).toBeNull();
    }
    await expect(group.shareCurrentTab(7, AbortSignal.abort())).rejects.toThrow();

    expect(chrome.tabs.create).not.toHaveBeenCalled();
    expect(chrome.tabs.group).not.toHaveBeenCalled();
    expect(chrome.tabs.update).not.toHaveBeenCalled();
  });

  it('只有活动租约下同窗、HTTP(S)、未分组且仍由受管页打开的子页才能加入', async () => {
    await group.restore('小满');
    const { signal } = new AbortController();
    tabs[1] = { ...child };
    expect(await group.handleCreatedTab(child)).toBe(false);
    expect(await group.handleCreatedTab(child, AbortSignal.abort())).toBe(false);
    for (const patch of [
      { windowId: 55 },
      { groupId: 15 },
      { url: 'chrome://settings' },
      { openerTabId: 8 },
    ]) {
      tabs[1] = { ...child, ...patch };
      expect(await group.handleCreatedTab(child, signal)).toBe(false);
    }
    expect(chrome.tabs.group).not.toHaveBeenCalled();
    tabs[1] = { ...child };
    expect(await group.handleCreatedTab(child, signal)).toBe(true);
    expect(await group.isManagedTab(7)).toBe(true);
  });

  describe('shareContextTab 输入框挂载的指定页面', () => {
    it('指定页不在专属分组时后台新建副本，不读取或改动原标签，即使用户已关掉原标签也能打开', async () => {
      await group.restore('小满');
      tabs[1] = { ...candidate, id: 7, groupId: 33, url: 'https://outside.test/current' };
      const original7 = { ...tabs[1] };

      const shared = await group.shareContextTab(7, 'https://outside.test/chip-target?x=1');

      expect(shared?.tabId).not.toBe(7);
      expect(shared?.url).toBe('https://outside.test/chip-target?x=1');
      expect(chrome.tabs.create).toHaveBeenCalledWith(
        expect.objectContaining({ url: 'about:blank', active: false })
      );
      expect(tabs.find((t) => t.id === 7)).toEqual(original7);
      expect(tabs.find((t) => t.id === 7)?.groupId).toBe(33);

      // 用户挂载后关掉了原标签 555，仍能凭挂载时的 URL 在组内打开
      const afterClose = await group.shareContextTab(555, 'https://closed-source.test/page');
      expect(afterClose?.url).toBe('https://closed-source.test/page');
      expect(afterClose?.tabId).not.toBe(555);
    });

    it('指定 tabId 已在专属分组时直接复用该标签页（即使它不是当前活动页）', async () => {
      await group.restore('小满');
      tabs[0] = { ...managed, id: 4, groupId: 9, url: 'https://grouped.test/a', active: false };

      const shared = await group.shareContextTab(4, 'https://ignored-chip-snapshot.test/old');

      expect(shared?.tabId).toBe(4);
      expect(chrome.tabs.create).not.toHaveBeenCalled();
      expect(chrome.tabs.update).not.toHaveBeenCalled();
    });

    it('组内已有相同目标 URL 时复用；非法 tabId 或受限 URL 直接拒绝且不新建', async () => {
      await group.restore('小满');
      const existingCopy = await group.shareContextTab(777, 'https://dup.test/same');
      const again = await group.shareContextTab(888, 'https://dup.test/same');
      expect(again?.tabId).toBe(existingCopy?.tabId);

      for (const badUrl of ['chrome://settings', 'file:///etc/passwd', 'https://u:p@a.test/']) {
        await expect(group.shareContextTab(777, badUrl)).rejects.toThrow();
      }
      await expect(group.shareContextTab(-1, 'https://dup.test/other')).rejects.toThrow();
    });
  });
});
