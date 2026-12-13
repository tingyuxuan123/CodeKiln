import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CoworkerTabs } from './CoworkerTabs';

const mock = vi.hoisted(() => ({
  state: { conversations: {} as Record<string, unknown>, selectTab: vi.fn() },
  settings: { agentTypes: [], disabledBuiltinAgentTypes: [], designEnabled: true },
}));
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (selector: (s: object) => unknown) => selector(mock.settings),
}));
vi.mock('@/stores/sessions', () => ({
  useSessionsStore: Object.assign((selector: (s: object) => unknown) => selector(mock.state), {
    getState: () => mock.state,
  }),
}));
vi.mock('@/components/ui/context-menu', () => ({
  ContextMenu: ({ children }: { children: React.ReactNode }) => children,
  ContextMenuTrigger: ({ render }: { render: React.ReactNode }) => render,
  ContextMenuPopup: () => null,
  ContextMenuItem: () => null,
}));
vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
  TooltipTrigger: ({ render }: { render: React.ReactNode }) => render,
  TooltipPopup: () => null,
}));
vi.mock('@/components/ui/menu', () => ({
  Menu: ({ children }: { children: React.ReactNode }) => children,
  MenuTrigger: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) =>
    createElement('button', { ...props, type: 'button' }, children),
  MenuPopup: ({ children }: { children: React.ReactNode }) => <div role="menu">{children}</div>,
  MenuItem: ({ children, onClick, disabled }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" role="menuitem" onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
}));
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children, open }: { children: React.ReactNode; open: boolean }) =>
    open ? children : null,
  DialogContent: ({ children }: { children: React.ReactNode }) => children,
  DialogDescription: () => null,
  DialogFooter: () => null,
  DialogHeader: () => null,
  DialogPanel: ({ children }: { children: React.ReactNode }) => children,
  DialogTitle: () => null,
}));
vi.mock('@/components/ui/select', () => ({
  Select: ({ children }: { children: React.ReactNode }) => children,
  SelectPopup: ({ children }: { children: React.ReactNode }) => children,
  SelectItem: ({ value }: { value: string }) => createElement('span', { 'data-agent-type': value }),
  SelectTrigger: () => null,
  SelectValue: () => null,
}));

beforeEach(() => {
  mock.state.conversations = {
    parent: { id: 'parent', title: 'Main', started: true, coworkerIds: ['task', 'coworker'] },
    task: { id: 'task', parentId: 'parent', title: 'One-off test', child: { mode: 'task' } },
    coworker: {
      id: 'coworker',
      parentId: 'parent',
      title: 'Persistent test',
      child: {
        mode: 'coworker',
        parentId: 'parent',
        agentInstanceId: 'agent',
        agentInstanceName: 'Persistent test',
        dispatchOrigin: 'manual',
      },
    },
  };
});

describe('协作者标签操作语义', () => {
  it('旧系统助手页签展示新品牌，不改持久化实例名', () => {
    mock.state.conversations.coworker = {
      id: 'coworker',
      parentId: 'parent',
      title: 'Enso · a1',
      child: { mode: 'coworker', agentTypeKey: 'agent:enso', agentInstanceName: 'Enso · a1' },
    };
    const html = renderToStaticMarkup(
      createElement(CoworkerTabs, { parentId: 'parent', displayedId: 'parent' })
    );
    expect(html).toContain('CodeKiln · a1');
    expect(html).not.toContain('Enso · a1');
    expect(mock.state.conversations.coworker).toHaveProperty(
      'child.agentInstanceName',
      'Enso · a1'
    );
  });
  it('用户主动改过的系统助手页签标题不随品牌覆盖', () => {
    mock.state.conversations.coworker = {
      id: 'coworker',
      parentId: 'parent',
      title: 'Enso migration notes',
      child: { mode: 'coworker', agentTypeKey: 'agent:enso', agentInstanceName: 'Enso · a1' },
    };
    const html = renderToStaticMarkup(
      createElement(CoworkerTabs, { parentId: 'parent', displayedId: 'parent' })
    );
    expect(html).toContain('Enso migration notes');
  });
  it.each([true, false])('雇佣类型按设计开关过滤：%s', async (designEnabled) => {
    const dom = parseHTML('<html><body><div id="root"></div></body></html>');
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = dom.document.getElementById('root') as unknown as HTMLElement;
    const root = createRoot(container);
    mock.settings.designEnabled = designEnabled;
    try {
      await act(async () =>
        root.render(createElement(CoworkerTabs, { parentId: 'parent', displayedId: 'parent' }))
      );
      await act(async () =>
        [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
          .find((item) => item.textContent === 'Add collaborator')!
          .click()
      );
      expect(container.querySelector('[data-agent-type="worker"]')).not.toBeNull();
      expect(Boolean(container.querySelector('[data-agent-type="designer"]'))).toBe(designEnabled);
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });
  it('缺少身份的任务不出现，协作者关闭是关闭视图而非解雇，雇佣只在菜单里', () => {
    const html = renderToStaticMarkup(
      createElement(CoworkerTabs, { parentId: 'parent', displayedId: 'parent' })
    );
    expect(html).not.toContain('One-off test');
    expect(html).toContain('Persistent test');
    expect(html).toContain('aria-label="Close conversation view"');
    expect(html).not.toContain('title="Dismiss coworker"');
    expect(html).toContain('aria-label="Collaborator actions"');
    expect(html).not.toContain('title="Add collaborator"');
    expect(html).toContain('aria-label="Subagents"');
    expect(html).toContain('Add collaborator');
  });

  it('隐藏协作者后仍有可发现的恢复入口', () => {
    mock.state.conversations.parent = {
      ...(mock.state.conversations.parent as object),
      hiddenCoworkerIds: ['coworker'],
    };
    const html = renderToStaticMarkup(
      createElement(CoworkerTabs, { parentId: 'parent', displayedId: 'parent' })
    );
    const { document } = parseHTML(html);
    expect(document.querySelector('[role="tablist"]')?.textContent).not.toContain(
      'Persistent test'
    );
    expect(document.querySelector('[role="menu"]')?.textContent).toContain('Persistent test');
  });

  it('只收纳普通维护工作和旧任务，保留近期结果、异常与正在查看的任务', () => {
    for (const [id, status, createdAt, type] of [
      ['older', 'succeeded', 1, 'builtin:worker'],
      ['recent', 'succeeded', 2, 'builtin:worker'],
      ['last', 'succeeded', 3, 'builtin:worker'],
      ['maintenance', 'running', 4, 'llmdoc:reflector'],
      ['alert', 'failed', 5, 'llmdoc:recorder'],
      ['archived', 'succeeded', 6, 'llmdoc:recorder'],
    ] as const) {
      mock.state.conversations[id] = {
        id,
        parentId: 'parent',
        createdAt,
        status: status === 'running' ? status : 'idle',
        ended: status !== 'running',
        lastSubagentRun: { status },
        child: {
          mode: 'task',
          parentId: 'parent',
          agentInstanceId: id,
          agentInstanceName: id,
          dispatchOrigin: 'agent-tool',
          agentTypeKey: type,
        },
      };
    }
    const { document } = parseHTML(
      renderToStaticMarkup(
        <CoworkerTabs parentId="parent" displayedId="parent" onObserve={vi.fn()} />
      )
    );
    const labels = [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent);
    expect(labels).toEqual(['Main', 'Persistent test', 'recent', 'last', 'alert']);
    expect(document.querySelector('[data-tone="failed"]')).not.toBeNull();
    expect(document.querySelector('[data-tone="completed"]')).not.toBeNull();
    expect(
      document.querySelector('[aria-label="Subagents"] + [role="menu"]')?.textContent
    ).toContain('maintenance');
    const selected = parseHTML(
      renderToStaticMarkup(
        <CoworkerTabs parentId="parent" displayedId="older" onObserve={vi.fn()} />
      )
    );
    expect(selected.document.querySelector('[aria-selected="true"]')?.textContent).toBe('older');
  });

  it('手动关闭的协作者需要授权时不抢回标签，但在目录按钮上提示', () => {
    mock.state.conversations.parent = {
      ...(mock.state.conversations.parent as object),
      hiddenCoworkerIds: ['coworker'],
    };
    mock.state.conversations.coworker = {
      ...(mock.state.conversations.coworker as object),
      pendingCapabilityAsks: [{ requestId: 'a' }],
    };
    const { document } = parseHTML(
      renderToStaticMarkup(<CoworkerTabs parentId="parent" displayedId="parent" />)
    );
    expect(document.querySelector('[role="tablist"]')?.textContent).toBe('Main');
    expect(
      document.querySelector('[aria-label="Subagents"] [data-tone="attention"]')
    ).not.toBeNull();
    expect(document.querySelector('[role="menu"]')?.textContent).toContain('Pending approval');
  });

  it('一次性任务只观察，不切到可发送会话，关闭后仍能从菜单找回', async () => {
    mock.state.conversations.task = {
      id: 'task',
      parentId: 'parent',
      status: 'running',
      child: {
        mode: 'task',
        parentId: 'parent',
        agentInstanceId: 'a1',
        agentInstanceName: '检查协议-deadbeef',
        dispatchOrigin: 'agent-tool',
      },
    };
    mock.state.selectTab.mockClear();
    const dom = parseHTML('<html><body><div id="root"></div></body></html>');
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = dom.document.getElementById('root') as unknown as HTMLElement;
    const root = createRoot(container);
    const onObserve = vi.fn();
    const findTask = (role: string) =>
      [...container.querySelectorAll<HTMLButtonElement>(`[role="${role}"]`)].find((node) =>
        node.textContent?.includes('检查协议')
      );
    try {
      await act(async () =>
        root.render(<CoworkerTabs parentId="parent" displayedId="parent" onObserve={onObserve} />)
      );
      expect(findTask('tab')?.textContent).toBe('检查协议');
      expect(findTask('tab')?.getAttribute('aria-selected')).toBe('false');
      expect(onObserve).not.toHaveBeenCalled();
      await act(async () => findTask('tab')!.click());
      expect(onObserve).toHaveBeenCalledWith('task');
      expect(mock.state.selectTab).not.toHaveBeenCalledWith('parent', 'task');
      await act(async () =>
        container.querySelector<HTMLButtonElement>('[data-coworker-close="task"]')!.click()
      );
      expect(findTask('tab')).toBeUndefined();
      await act(async () => findTask('menuitem')!.click());
      expect(findTask('tab')).toBeDefined();
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});

describe('会话页签条', () => {
  const render = (displayedId: string) =>
    parseHTML(
      renderToStaticMarkup(createElement(CoworkerTabs, { parentId: 'parent', displayedId }))
    ).document;
  const tabs = (displayedId: string) => [
    ...render(displayedId).querySelectorAll<HTMLElement>('[role="tab"]'),
  ];

  it('页签条是 tablist，选中态由 aria-selected 表达而不是只有样式', () => {
    const document = render('parent');
    expect(document.querySelector('[role="tablist"]')).not.toBeNull();
    expect(tabs('parent').map((tab) => tab.getAttribute('aria-selected'))).toEqual([
      'true',
      'false',
    ]);
  });

  it('选中协作者页签后选中态跟着切换', () => {
    expect(tabs('coworker').map((tab) => tab.getAttribute('aria-selected'))).toEqual([
      'false',
      'true',
    ]);
  });

  it('主会话页签显示真实会话标题，不再写死占位名', () => {
    const [parent] = tabs('parent');
    expect(parent.textContent).toBe('Main');
  });

  it('窗口拖动只命中页签和右侧按钮之间的留白', () => {
    const document = parseHTML(
      renderToStaticMarkup(
        <CoworkerTabs
          parentId="parent"
          displayedId="parent"
          windowDragRegion
          trailing={<button type="button" data-test-header-action />}
        />
      )
    ).document;
    const header = document.querySelector('[data-slot="conversation-tabs"]')!;
    const scroller = header.querySelector('[data-slot="conversation-tab-scroller"]');
    const action = header.querySelector('[data-test-header-action]');
    const dragRegion = header.querySelector('.drag-region');
    expect(dragRegion?.getAttribute('aria-hidden')).toBe('true');
    expect(scroller?.nextElementSibling?.getAttribute('aria-label')).toBe('Subagents');
    expect(header.querySelector('button[aria-label="Subagents"] ~ .drag-region')).toBe(dragRegion);
    expect(dragRegion?.nextElementSibling).toBe(action);
    for (const button of header.querySelectorAll('button')) {
      expect(button.closest('.drag-region')).toBeNull();
    }
  });

  it('有独立标题栏时不在会话页签条添加窗口拖动区', () => {
    expect(render('parent').querySelector('.drag-region')).toBeNull();
  });

  it('协作者页签为悬停操作预留右缘槽位，操作不会压住标题', () => {
    const document = render('parent');
    const lane = document.querySelector('[data-slot="tab-action-lane"]');
    const actions = document.querySelector('[data-slot="tab-actions"]');
    expect(lane).not.toBeNull();
    // 槽位默认放状态点，悬停时由操作组接管
    expect(lane?.children).toHaveLength(1);
    // 操作组与状态点共用同一槽位；槽位宽度固定，悬停只换内容
    expect(lane?.className).toContain('w-[calc(35rem/14)]');
    expect(actions).not.toBeNull();
    expect(lane?.closest('[role="tab"]')).not.toBeNull();
  });

  it('选中页签是浅色胶囊，未选中页签只在悬停出淡底', () => {
    const [parent, coworker] = tabs('parent');
    // 中性 secondary 底：cloud-light 下 muted 与 background 几乎同色，胶囊会看不见。
    expect(parent.className).toContain('bg-secondary');
    expect(parent.className).toContain('rounded-[calc(6rem/14)]');
    expect(coworker.className).not.toContain('bg-secondary ');
    expect(coworker.className).toContain('hover:bg-secondary/50');
  });
});
