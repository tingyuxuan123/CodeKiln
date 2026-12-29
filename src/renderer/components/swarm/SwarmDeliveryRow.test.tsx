// @vitest-environment happy-dom
import {
  DEFAULT_SWARM_LIMITS,
  EMPTY_SWARM_STATE,
  type ParsedSwarmDelivery,
  parseCoordinatorSwarmDelivery,
  projectSwarmView,
  spawnWorkers,
  swarmId,
} from '@shared/swarm';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSwarmStore } from '@/stores/swarm';
import { SwarmDeliveryRow } from './SwarmDeliveryRow';

const mocks = vi.hoisted(() => ({
  openSidePanelSwarm: vi.fn(),
  addSidePanelSubagent: vi.fn(),
}));

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, string | number>) =>
      params ? key.replace(/\{\{(\w+)\}\}/g, (_, token) => String(params[token] ?? '')) : key,
    locale: 'en',
  }),
}));

vi.mock('@/lib/sidePanelDock', () => ({
  openSidePanelSwarm: mocks.openSidePanelSwarm,
  addSidePanelSubagent: mocks.addSidePanelSubagent,
}));

vi.mock('@/components/chat/Markdown', () => ({
  Markdown: ({ text }: { text: string }) => <div data-mock-markdown="">{text}</div>,
}));

describe('SwarmDeliveryRow', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.appendChild(container);
    mocks.openSidePanelSwarm.mockReset();
    mocks.addSidePanelSubagent.mockReset();
  });

  afterEach(() => {
    container.remove();
    useSwarmStore.getState().reset();
    vi.unstubAllGlobals();
  });

  function snapshot(id: string) {
    const result = spawnWorkers(
      EMPTY_SWARM_STATE,
      {
        requestedBy: 'coordinator',
        swarmId: swarmId(id),
        workers: [{ name: 'api', kind: 'readonly', brief: 'Read routes' }],
      },
      { now: 1, limits: DEFAULT_SWARM_LIMITS }
    );
    if (!result.ok) throw new Error(result.error.kind);
    const view = projectSwarmView(result.state, [], { now: 2 })!;
    return {
      ...view,
      workers: [{ ...view.workers[0], hasSession: true, childConversationId: `conv-1::cw-${id}` }],
    };
  }

  const batch = (id?: string) =>
    [
      `<swarm_roster${id ? ` swarmId="${id}"` : ''} phase="running">`,
      '</swarm_roster>',
      '<board_post seq="1" from="@api" intent="reply">',
      `Report ${id ?? 'legacy'}`,
      '</board_post>',
    ].join('\n');

  it.each(['cache', 'history', 'legacy', 'wrong-round', 'failed'])(
    '历史作者只打开原轮次的工蜂，无法定位则打开蜂巢：%s',
    async (mode) => {
      const current = snapshot('B');
      const earlier = snapshot('A');
      useSwarmStore.setState({
        viewByConversation: { 'conv-1': current },
        earlierByConversation:
          mode === 'cache' ? { 'conv-1': { A: { view: earlier, posts: [] } } } : {},
      });
      const readEarlier = vi.fn(async () => {
        if (mode === 'failed') throw new Error('not found');
        return { ok: true, view: mode === 'wrong-round' ? current : earlier, posts: [] };
      });
      vi.stubGlobal('electronAPI', { swarm: { readEarlier } });
      const delivery = parseCoordinatorSwarmDelivery(batch(mode === 'legacy' ? undefined : 'A'))!;
      const root = createRoot(container);
      try {
        await act(async () =>
          root.render(<SwarmDeliveryRow conversationId="conv-1" delivery={delivery} />)
        );
        await act(async () =>
          [...container.querySelectorAll('button')].find((b) => b.textContent === '@api')!.click()
        );
        if (mode === 'cache' || mode === 'history') {
          expect(mocks.addSidePanelSubagent).toHaveBeenCalledExactlyOnceWith({
            parentConversationId: 'conv-1',
            childConversationId: 'conv-1::cw-A',
            title: '@api',
          });
          expect(mocks.openSidePanelSwarm).not.toHaveBeenCalled();
        } else {
          expect(mocks.addSidePanelSubagent).not.toHaveBeenCalled();
          expect(mocks.openSidePanelSwarm).toHaveBeenCalledWith('conv-1');
        }
        if (mode === 'cache' || mode === 'legacy') expect(readEarlier).not.toHaveBeenCalled();
        else expect(readEarlier).toHaveBeenCalledWith('conv-1', 'A');
        expect(useSwarmStore.getState().selectedEarlierIdByConversation['conv-1']).toBeUndefined();
      } finally {
        await act(async () => root.unmount());
      }
    }
  );

  it('混合通知中同名同序号各自打开对应工蜂', async () => {
    useSwarmStore.setState({
      viewByConversation: { 'conv-1': snapshot('B') },
      earlierByConversation: { 'conv-1': { A: { view: snapshot('A'), posts: [] } } },
    });
    const delivery = parseCoordinatorSwarmDelivery(`${batch('A')}\n\n---\n\n${batch('B')}`)!;
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <SwarmDeliveryRow conversationId="conv-1" delivery={delivery} searchQuery="Report" />
        )
      );
      const authors = [...container.querySelectorAll('button')].filter(
        (b) => b.textContent === '@api'
      );
      expect(authors).toHaveLength(2);
      for (const author of authors) await act(async () => author.click());
      expect(
        mocks.addSidePanelSubagent.mock.calls.map(([target]) => target.childConversationId)
      ).toEqual(['conv-1::cw-A', 'conv-1::cw-B']);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('renders coordinator single-post wake collapsed by default without any raw XML, then expands on click', async () => {
    const delivery: ParsedSwarmDelivery = {
      kind: 'coordinator-wake',
      hasRosterOrPlan: true,
      userMessages: [],
      posts: [
        {
          seq: 3,
          from: 'docs',
          intent: 'reply',
          body: 'Detailed documentation audit report\n\nSecond paragraph details.',
          truncatedChars: 4096,
        },
      ],
    };

    const root = createRoot(container);
    await act(async () => {
      root.render(<SwarmDeliveryRow conversationId="conv-1" delivery={delivery} />);
    });

    const row = container.querySelector('[data-swarm-delivery="coordinator-wake"]');
    expect(row).not.toBeNull();
    expect(row!.textContent).toContain('@docs');
    expect(row!.textContent).toContain('Detailed documentation audit report');
    expect(row!.textContent).not.toContain('<swarm_roster');
    expect(row!.textContent).not.toContain('<board_post');
    // Body is collapsed by default
    expect(container.querySelector('[data-mock-markdown]')).toBeNull();

    // Expand body
    const toggleBtn = container.querySelector<HTMLButtonElement>('[data-swarm-delivery-toggle]');
    expect(toggleBtn).not.toBeNull();
    await act(async () => {
      toggleBtn!.click();
    });
    expect(container.querySelector('[data-mock-markdown]')?.textContent).toContain(
      'Second paragraph details.'
    );
    expect(row!.textContent).toContain('4096');

    // Open Hive button routes to openSidePanelSwarm
    const hiveBtn = container.querySelector<HTMLButtonElement>('[data-swarm-delivery-hive]');
    expect(hiveBtn).not.toBeNull();
    await act(async () => {
      hiveBtn!.click();
    });
    expect(mocks.openSidePanelSwarm).toHaveBeenCalledWith('conv-1');

    await act(async () => root.unmount());
  });

  it('summarizes multiple coalesced posts cleanly and auto-expands when searchQuery matches hidden text', async () => {
    const delivery: ParsedSwarmDelivery = {
      kind: 'coordinator-wake',
      hasRosterOrPlan: true,
      userMessages: [],
      posts: [
        { seq: 3, from: 'docs', intent: 'reply', body: 'Docs ready', truncatedChars: null },
        {
          seq: 4,
          from: 'bee',
          intent: 'question',
          body: 'Should we keep legacy-token fallback?',
          truncatedChars: null,
        },
      ],
    };

    const root = createRoot(container);
    await act(async () => {
      root.render(<SwarmDeliveryRow conversationId="conv-1" delivery={delivery} />);
    });
    expect(container.textContent).toContain('2');
    expect(container.textContent).toContain('@docs');
    expect(container.textContent).toContain('@bee');
    expect(container.querySelectorAll('[data-mock-markdown]')).toHaveLength(0);

    // Re-render with matching searchQuery -> auto-expands
    await act(async () => {
      root.render(
        <SwarmDeliveryRow conversationId="conv-1" delivery={delivery} searchQuery="legacy-token" />
      );
    });
    expect(container.querySelectorAll('[data-mock-markdown]')).toHaveLength(2);
    await act(async () => root.unmount());
  });

  it('renders worker child session deliveries expanded with board posts and user messages', async () => {
    const delivery: ParsedSwarmDelivery = {
      kind: 'worker-delivery',
      hasRosterOrPlan: false,
      posts: [
        {
          seq: 1,
          from: 'coordinator',
          intent: 'question',
          body: 'Build the auth middleware.',
          truncatedChars: null,
        },
      ],
      userMessages: ['Please add unit tests too.'],
    };

    const root = createRoot(container);
    await act(async () => {
      root.render(<SwarmDeliveryRow conversationId="conv-1::cw-swarm-1" delivery={delivery} />);
    });
    const row = container.querySelector('[data-swarm-delivery="worker-delivery"]');
    expect(row).not.toBeNull();
    const markdownBlocks = container.querySelectorAll('[data-mock-markdown]');
    expect(markdownBlocks).toHaveLength(2);
    expect(markdownBlocks[0]?.textContent).toBe('Build the auth middleware.');
    expect(markdownBlocks[1]?.textContent).toBe('Please add unit tests too.');
    await act(async () => root.unmount());
  });
});
