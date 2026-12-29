// @vitest-environment happy-dom
import type { MemberName, SwarmViewSnapshot } from '@shared/swarm';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SwarmSettings } from '@/components/settings/SwarmSettings';
import { useSwarmStore } from '@/stores/swarm';
import { PixelBee } from './PixelBee';
import { SWARM_COORDINATOR_COLOR } from './pixelBeeData';
import { SwarmDecisionBar } from './SwarmDecisionBar';
import { SwarmHiveView } from './SwarmHiveView';
import { SwarmSidePanel } from './SwarmSidePanel';
import { SwarmSummaryCard } from './SwarmSummaryCard';

vi.mock('@/i18n', () => ({
  useI18n: () => ({ t: (k: string) => k, locale: 'en' }),
}));
vi.mock('@/components/chat/Markdown', () => ({ Markdown: () => null }));
vi.mock('@/components/sidepanel/GitDiffPreview', () => ({ GitDiffPreview: () => null }));
vi.mock('@/lib/sidePanelDock', () => ({ addSidePanelSubagent: vi.fn() }));

const settings = vi.hoisted(() => ({
  swarm: {
    roleDefaultModels: { general: 'gone/missing', readonly: 'p/fast', verifier: null },
    roleDefaultThinking: { general: 'off', readonly: 'low' },
  },
  meta: {} as Record<string, unknown>,
  updateSwarmSettings: vi.fn(),
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (s: typeof settings) => unknown) => select(settings),
}));
vi.mock('@/stores/modelMeta', () => ({ useModelMeta: () => settings.meta }));
vi.mock('@/stores/modelDirectory/useProviders', () => {
  const providers = [
    {
      id: 'p',
      name: 'Provider',
      enabled: true,
      models: [
        { id: 'fast', label: 'Fast', thinkingLevels: ['low', 'high'] },
        { id: 'disabled', enabled: false },
      ],
    },
    {
      id: 'oauth',
      name: 'OAuth',
      oauthAccountKey: 'openai-codex',
      enabled: true,
      models: [{ id: 'pending' }],
    },
    {
      id: 'other/family',
      name: 'Ambiguous',
      enabled: true,
      models: [{ id: 'model', reasoning: 'off' }],
    },
    {
      id: 'other',
      name: 'Other',
      enabled: true,
      models: [{ id: 'family/model', thinkingLevels: ['low', 'high'] }],
    },
  ];
  return { useUsableProviders: () => providers };
});

const memberName = (s: string) => s as MemberName;

function makeView(overrides?: Partial<SwarmViewSnapshot>): SwarmViewSnapshot {
  return {
    swarmId: 'swarm-1',
    phase: 'running',
    pauseReason: null,
    paused: false,
    ended: false,
    startedAt: 1_000,
    endedAt: null,
    workspace: 'copy',
    originToolCallId: null,
    goal: 'Refactor authentication pipeline',
    coordinatorState: 'working',
    tasks: [
      { id: 1, title: 'Audit token store', worker: memberName('alice'), status: 'in_progress' },
      { id: 2, title: 'Add refresh tests', worker: memberName('bob'), status: 'done' },
    ],
    workers: [
      {
        id: 'alice',
        name: 'alice',
        kind: 'general',
        agentType: 'worker',
        title: 'Auth refactor',
        brief: 'Audit token store',
        model: null,
        dispatchIndex: 0,
        colorIndex: 0,
        hiveSlot: 0,
        state: { kind: 'working', retry: null },
        retired: false,
        hasSession: true,
        childConversationId: 'conv-1::cw-swarm-1',
        unlandedFiles: 2,
        awaitsLanding: true,
        verified: false,
        verdictOutdated: false,
        sharedPaths: null,
        todo: { done: 1, total: 2 },
        todos: [
          { content: 'Read store', status: 'done' },
          { content: 'Patch flow', status: 'in_progress' },
        ],
        costUsd: 0.02,
      },
      {
        id: 'bob',
        name: 'bob',
        kind: 'verifier',
        agentType: 'reviewer',
        title: 'Verification',
        brief: 'Verify auth',
        model: null,
        dispatchIndex: 1,
        colorIndex: 1,
        hiveSlot: 1,
        state: { kind: 'idle' },
        retired: false,
        hasSession: true,
        childConversationId: 'conv-1::cw-swarm-2',
        unlandedFiles: 0,
        awaitsLanding: false,
        verified: false,
        verdictOutdated: false,
        sharedPaths: null,
        todo: null,
        todos: [],
        costUsd: 0.01,
      },
    ],
    callouts: [{ from: 'alice', to: 'bob', intent: 'question', seq: 1 }],
    landings: [],
    unlandedFileCount: 2,
    unlandedMembers: [],
    totalCostUsd: 0.03,
    mayExcludeExternalCost: false,
    lastPostSeq: 1,
    earlierSwarms: [],
    ...overrides,
  };
}

describe('Swarm UI components', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    settings.meta = {};
    settings.swarm.roleDefaultModels.readonly = 'p/fast';
    settings.swarm.roleDefaultThinking.readonly = 'low';
    settings.updateSwarmSettings.mockClear();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    useSwarmStore.getState().reset();
    vi.unstubAllGlobals();
  });

  it('三个角色可分别选型，失效模型仍可切回跟随，禁用模型不可选', async () => {
    const root = createRoot(container);
    try {
      await act(async () => root.render(<SwarmSettings />));
      const triggers = [
        ...container.querySelectorAll<HTMLButtonElement>('[data-slot="select-trigger"]'),
      ];
      expect(triggers).toHaveLength(8);
      expect(triggers[2].textContent).toContain('gone/missing');
      expect(triggers[4].textContent).toContain('Provider / Fast');
      expect(triggers[6].textContent).toContain('Follow coordinator / Auto-select');
      await act(async () => triggers[2].click());
      const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
      expect(options[0]?.textContent).toContain('Follow coordinator / Auto-select');
      expect(options[1]?.textContent).toContain('Provider / Fast');
      expect(options.some((option) => option.textContent?.includes('disabled'))).toBe(false);
      await act(async () => options[0].click());
      expect(settings.updateSwarmSettings).toHaveBeenCalledWith({
        roleDefaultModels: { general: null },
      });
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('角色深度可以单独修改或恢复跟随，模型已知时只提供支持的档位', async () => {
    const root = createRoot(container);
    try {
      await act(async () => root.render(<SwarmSettings />));
      const levels = [
        ...container.querySelectorAll<HTMLButtonElement>('[aria-label$="Thinking level"]'),
      ];
      expect(levels).toHaveLength(3);
      expect(levels[0].textContent).toContain('Off');
      expect(levels[1].textContent).toContain('Low');
      expect(levels[2].textContent).toContain('Follow coordinator');
      await act(async () => levels[1].click());
      const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
      expect(options.map((o) => o.textContent)).toEqual([
        'Follow coordinator',
        'Off',
        'Low',
        'High',
      ]);
      await act(async () => options[3].click());
      expect(settings.updateSwarmSettings).toHaveBeenLastCalledWith({
        roleDefaultThinking: { readonly: 'high' },
      });
      await act(async () => levels[0].click());
      await act(async () => document.querySelector<HTMLElement>('[role="option"]')!.click());
      expect(settings.updateSwarmSettings).toHaveBeenLastCalledWith({
        roleDefaultThinking: { general: null },
      });
    } finally {
      await act(async () => root.unmount());
    }
  });

  it.each([
    ['xhigh', 'Extra', undefined],
    ['max', 'Max', { source: 'unknown', reasoning: false, thinkingLevels: [] }],
  ] as const)(
    'OAuth 能力未就绪时保留 %s 的标签和选中项，已知后才钳位',
    async (value, label, meta) => {
      settings.swarm.roleDefaultModels.readonly = 'oauth/pending';
      settings.swarm.roleDefaultThinking.readonly = value;
      settings.meta = { pending: meta };
      const root = createRoot(container);
      try {
        await act(async () => root.render(<SwarmSettings />));
        const trigger = container.querySelectorAll<HTMLButtonElement>(
          '[aria-label$="Thinking level"]'
        )[1];
        expect(trigger.textContent).toContain(label);
        await act(async () => trigger.click());
        expect(document.querySelector('[role="option"][aria-selected="true"]')?.textContent).toBe(
          label
        );
        expect(settings.updateSwarmSettings).not.toHaveBeenCalled();
        await act(async () => trigger.click());
        settings.meta = {
          pending: { source: 'catalog', reasoning: true, thinkingLevels: ['low', 'high'] },
        };
        await act(async () => root.render(<SwarmSettings />));
        expect(trigger.textContent).toContain('High');
        expect(settings.updateSwarmSettings).toHaveBeenCalledWith({
          roleDefaultThinking: { readonly: 'high' },
        });
      } finally {
        await act(async () => root.unmount());
      }
    }
  );

  it('角色能力按首个斜杠拆分服务商 id，保留模型 id 的内部斜杠', async () => {
    settings.swarm.roleDefaultModels.readonly = 'other/family/model';
    const root = createRoot(container);
    try {
      await act(async () => root.render(<SwarmSettings />));
      const trigger = container.querySelectorAll<HTMLButtonElement>(
        '[aria-label$="Thinking level"]'
      )[1];
      expect(trigger.textContent).toContain('Low');
      expect(settings.updateSwarmSettings).not.toHaveBeenCalled();
      await act(async () => trigger.click());
      expect([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual([
        'Follow coordinator',
        'Off',
        'Low',
        'High',
      ]);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('概览和蜂巢展示实际模型，保留模型内部斜杠；旧记录不猜来源', async () => {
    const base = makeView();
    const view = makeView({
      workers: [
        { ...base.workers[0], model: 'provider/org/model', modelSource: 'role-default' },
        { ...base.workers[1], model: 'old-name' },
      ],
    });
    useSwarmStore.setState({
      viewByConversation: { 'conv-1': view },
      postsByConversation: { 'conv-1': [] },
      loadedConversations: { 'conv-1': true },
    });
    const root = createRoot(container);
    try {
      await act(async () => root.render(<SwarmSidePanel conversationId="conv-1" />));
      const clickMember = (name: string) =>
        act(async () =>
          [...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')]
            .find((item) => item.textContent === name)!
            .click()
        );
      await clickMember('@alice');
      const badge = () => container.querySelector<HTMLElement>('[data-swarm-worker-model]');
      expect(badge()?.textContent).toBe('org/model');
      expect(badge()?.title).toBe('provider/org/model · Role default');
      await clickMember('@bob');
      expect(badge()?.title).toBe('old-name');
      await act(async () =>
        root.render(
          <SwarmHiveView
            view={view}
            posts={[]}
            selectedId="alice"
            onSelectMember={vi.fn()}
            onOpenMember={vi.fn()}
          />
        )
      );
      expect(badge()?.textContent).toBe('org/model');
      expect(badge()?.title).toBe('provider/org/model · Role default');
      await act(async () =>
        root.render(
          <SwarmHiveView
            view={base}
            posts={[]}
            selectedId="alice"
            onSelectMember={vi.fn()}
            onOpenMember={vi.fn()}
          />
        )
      );
      expect(badge()).toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('落盘记录的验证已过期时，即使 verified 为 false 也要显示过期标签', async () => {
    const view = makeView({
      landings: [
        {
          id: 'old-verdict',
          kind: 'landed',
          member: 'alice',
          memberColorIndex: 0,
          at: 2000,
          files: [],
          verified: false,
          verdictOutdated: true,
          status: 'applied',
        },
      ],
    });
    useSwarmStore.setState({
      viewByConversation: { 'conv-1': view },
      postsByConversation: { 'conv-1': [] },
      loadedConversations: { 'conv-1': true },
    });
    const root = createRoot(container);
    try {
      await act(async () => root.render(<SwarmSidePanel conversationId="conv-1" />));
      const tab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((item) =>
        item.textContent?.includes('Landings')
      );
      await act(async () => tab?.click());
      const landing = container.querySelector('[data-swarm-landing="old-verdict"]');
      expect(landing?.textContent).toContain('Verification outdated');
      expect(landing?.textContent).not.toContain('Verified by');
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('renders PixelBee queen and worker sprites and staticIcon mode without badge', async () => {
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <div>
          <PixelBee
            kind="queen"
            color={SWARM_COORDINATOR_COLOR}
            state="working"
            size={36}
            label="Queen"
          />
          <PixelBee kind="worker" color="#EC3B62" state="blocked" staticIcon size={16} />
        </div>
      );
    });
    expect(container.querySelector('.pixel-bee--queen.pixel-bee--working')).not.toBeNull();
    expect(container.querySelector('.pixel-bee--worker.pixel-bee--idle')).not.toBeNull();
    expect(container.querySelector('.pixel-bee__badge--blocked')).toBeNull();
    await act(async () => root.unmount());
  });

  it('renders SwarmSummaryCard with goal, tasks, and opens panel on click', async () => {
    const onOpenPanel = vi.fn();
    const root = createRoot(container);
    await act(async () => {
      root.render(<SwarmSummaryCard view={makeView()} onOpenPanel={onOpenPanel} />);
    });
    expect(container.textContent).toContain('Refactor authentication pipeline');
    expect(container.textContent).toContain('Audit token store');
    expect(container.textContent).toContain('@alice');

    const btn = container.querySelector<HTMLButtonElement>('[data-swarm-summary-card]');
    expect(btn).not.toBeNull();
    await act(async () => {
      btn!.click();
    });
    expect(onOpenPanel).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
  });

  it('renders SwarmHiveView cells and selects then opens worker on second click', async () => {
    const onSelect = vi.fn();
    const onOpen = vi.fn();
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <SwarmHiveView
          view={makeView()}
          posts={[]}
          selectedId={null}
          onSelectMember={onSelect}
          onOpenMember={onOpen}
        />
      );
    });
    const aliceBtn = container.querySelector<HTMLButtonElement>('[data-member="alice"]');
    expect(aliceBtn).not.toBeNull();
    await act(async () => {
      aliceBtn!.click();
    });
    expect(onSelect).toHaveBeenCalledWith('alice');

    await act(async () => {
      root.render(
        <SwarmHiveView
          view={makeView()}
          posts={[]}
          selectedId="alice"
          onSelectMember={onSelect}
          onOpenMember={onOpen}
        />
      );
    });
    const aliceBtnSelected = container.querySelector<HTMLButtonElement>('[data-member="alice"]');
    await act(async () => {
      aliceBtnSelected!.click();
    });
    expect(onOpen).toHaveBeenCalledWith('alice');
    await act(async () => root.unmount());
  });

  it('下排工蜂发言时，消息位于所有蜂格上方，署名与正文里的点名分开', async () => {
    const base = makeView();
    const view = makeView({
      workers: [
        { ...base.workers[0], name: 'hall', hiveSlot: 0 },
        { ...base.workers[1], name: 'verify', hiveSlot: 3 },
      ],
    });
    const post = {
      kind: 'message',
      seq: 2,
      at: 2000,
      from: 'verify',
      to: ['hall'],
      intent: 'inform',
      text: '@hall 完成副本的独立验收\n详细记录',
    } as const;
    const root = createRoot(container);
    const render = (incoming: boolean) =>
      act(async () =>
        root.render(
          <SwarmHiveView
            view={view}
            posts={incoming ? [post] : []}
            selectedId="verify"
            onSelectMember={vi.fn()}
            onOpenMember={vi.fn()}
          />
        )
      );
    try {
      await render(false);
      await render(true);
      const bubble = container.querySelector<HTMLElement>('[role="status"]')!;
      const cells = [...container.querySelectorAll<HTMLElement>('[data-member]')];
      const transform = cells[0].parentElement!.style.transform;
      const scale = transform ? Number(transform.match(/^scale\(([^)]+)\)$/)?.[1]) : 1;
      const firstRow = Math.min(...cells.map((cell) => Number.parseFloat(cell.style.top) * scale));
      expect(Number.parseFloat(bubble.style.top)).toBeLessThan(firstRow);
      expect(bubble.classList.contains('z-10')).toBe(true);
      expect(bubble.textContent).toMatch(/^@verify.*@hall 完成副本的独立验收$/);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('selects coordinator versions by conflict index without sending paths', async () => {
    const end = vi.fn().mockResolvedValue({ ok: true });
    (window as unknown as { electronAPI: unknown }).electronAPI = { swarm: { end } };
    const view = makeView({
      phase: 'ending',
      unlandedMembers: ['alice'],
      workers: [
        {
          ...makeView().workers[0],
          state: { kind: 'idle' },
          wholeFileConflict: { seq: 9, files: ['first.bin', 'second.bin'] },
        },
      ],
    });
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<SwarmDecisionBar conversationId="conv" view={view} onOpenPanel={() => {}} />)
      );
      expect(container.textContent).toContain('second.bin');
      const boxes = container.querySelectorAll<HTMLElement>('[role="checkbox"]');
      await act(async () => boxes[1].click());
      await act(async () =>
        [...container.querySelectorAll('button')].find((b) => b.textContent === 'Land')!.click()
      );
      expect(end).toHaveBeenCalledWith('conv', {
        action: 'resolve-one',
        worker: 'alice',
        choice: 'land',
        keep: { swarmId: 'swarm-1', seq: 9, indices: [1] },
      });
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('renders SwarmDecisionBar for app-restart pause and ending unlanded changes', async () => {
    const resume = vi.fn().mockResolvedValue({ ok: true });
    const end = vi.fn().mockResolvedValue({ ok: true });
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      swarm: { resume, end },
    };

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <SwarmDecisionBar
          conversationId="conv-1"
          view={makeView({ phase: 'paused', paused: true, pauseReason: 'app-restart' })}
          onOpenPanel={() => {}}
        />
      );
    });
    expect(container.querySelector('[data-swarm-decision-bar="restart"]')).not.toBeNull();

    const continueBtn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Continue'
    );
    await act(async () => {
      continueBtn!.click();
    });
    expect(resume).toHaveBeenCalledWith('conv-1', 'continue');

    await act(async () => {
      root.render(
        <SwarmDecisionBar
          conversationId="conv-1"
          view={makeView({
            phase: 'ending',
            unlandedMembers: ['alice'],
          })}
          onOpenPanel={() => {}}
        />
      );
    });
    expect(container.querySelector('[data-swarm-decision-bar="unlanded"]')).not.toBeNull();
    const landAllBtn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Land all'
    );
    await act(async () => {
      landAllBtn!.click();
    });
    expect(end).toHaveBeenCalledWith('conv-1', { action: 'land-all' });
    await act(async () => root.unmount());
  });
});
