// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimelineItem } from '@/stores/sessions/timeline';
import { ChatSessionContext } from './chatHost';
import { TimelineRow } from './TimelineRow';

const settingsState = vi.hoisted(() => ({
  expandLiveReasoning: false,
  autoCollapseTurns: false,
}));

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, string | number>) =>
      params ? key.replace(/\{\{(\w+)\}\}/g, (_, token) => String(params[token] ?? '')) : key,
    locale: 'en',
  }),
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (state: typeof settingsState) => unknown) => select(settingsState),
}));
vi.mock('@/stores/sessions', () => ({ useSessionsStore: () => null }));
vi.mock('@/lib/sidePanelDock', () => ({
  addSidePanelChanges: vi.fn(),
  addSidePanelSubagent: vi.fn(),
  openSidePanelFile: vi.fn(),
  openSidePanelSwarm: vi.fn(),
}));
vi.mock('./Markdown', () => ({
  Markdown: ({ text }: { text: string }) => <div data-mock-markdown="">{text}</div>,
}));
vi.mock('./EditDiff', () => ({ EditDiff: () => null }));
vi.mock('./ReadFileView', () => ({ ReadFileView: () => null }));

function userItem(text: string): TimelineItem {
  return {
    kind: 'user',
    key: '1',
    text,
    images: [],
  };
}

describe('TimelineRow Swarm delivery rendering', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    vi.unstubAllGlobals();
  });

  const role = '<role>\nRead the project instructions.\n</role>\n\n';
  const post =
    '<board_post seq="1" from="@coordinator" intent="question">\nAudit routes.\n</board_post>';

  it.each([post, '<user_message>\nAudit routes.\n</user_message>'])(
    '首轮工蜂角色前缀与投递卡片同时保留：%s',
    async (body) => {
      const root = createRoot(container);
      try {
        await act(async () => root.render(<TimelineRow item={userItem(role + body)} />));
        expect(
          container.querySelector('[data-swarm-delivery="worker-delivery"]')?.textContent
        ).toContain('Audit routes.');
        expect(
          container.querySelector('[data-enso="message-user"]')?.classList.contains('items-start')
        ).toBe(true);
        expect(container.querySelector('[data-user-meta], [data-user-bubble]')).toBeNull();
        expect(container.textContent).not.toContain('<board_post');
        expect(container.textContent).not.toContain('<user_message>');
        await act(async () =>
          container.querySelector<HTMLButtonElement>('[data-role-directive] button')?.click()
        );
        expect(container.textContent).toContain('Read the project instructions.');
      } finally {
        await act(async () => root.unmount());
      }
    }
  );

  it('带角色前缀的混合正文、主代理消息和非蜂群合成通知不误归入投递', async () => {
    const root = createRoot(container);
    const render = (text: string) =>
      act(async () => root.render(<TimelineRow item={userItem(text)} />));
    try {
      await render(`${role}${post}\nOther instructions.`);
      expect(container.querySelector('[data-user-bubble]')?.textContent).toContain(
        'Other instructions.'
      );
      expect(container.querySelector('[data-swarm-delivery]')).toBeNull();
      await render(`${role}<message-from-main-agent>\n${post}\n</message-from-main-agent>`);
      expect(container.textContent).toContain('From main agent');
      expect(container.querySelector('[data-mock-markdown]')?.textContent).toContain(post);
      expect(container.querySelector('[data-swarm-delivery]')).toBeNull();
      await render('<coworker-hired>\nJoined team\n</coworker-hired>');
      expect(container.textContent).toContain('Joined team');
      expect(container.textContent).not.toContain('<coworker-hired>');
      await render(`${role}<coworker-hired>\nJoined team\n</coworker-hired>`);
      expect(container.textContent).toContain('Joined team');
      expect(container.querySelector('[data-role-directive]')).not.toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('replaces raw coordinator Swarm XML inside <agent-notification> with a compact SwarmDeliveryRow without UserMeta gap', async () => {
    const raw = [
      '<agent-notification>',
      '<swarm_roster phase="running" spent="$0.00">',
      '- @bee (general): working; $0.00',
      '- @docs (readonly): idle; $0.00',
      '</swarm_roster>',
      '<swarm_plan>',
      'Goal: local test',
      '- #1 [in_progress] Report ready (@bee)',
      '</swarm_plan>',
      '',
      '<board_post seq="3" from="@docs" intent="reply">',
      'fake-ok',
      '</board_post>',
      '</agent-notification>',
    ].join('\n');

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ChatSessionContext.Provider value="conv-1">
          <TimelineRow item={userItem(raw)} />
        </ChatSessionContext.Provider>
      );
    });

    expect(container.querySelector('[data-swarm-delivery="coordinator-wake"]')).not.toBeNull();
    expect(container.querySelector('[data-user-meta]')).toBeNull();
    expect(container.textContent).toContain('@docs');
    expect(container.textContent).toContain('fake-ok');
    expect(container.textContent).not.toContain('<swarm_roster');
    expect(container.textContent).not.toContain('<swarm_plan');
    expect(container.textContent).not.toContain('<board_post');

    await act(async () => root.unmount());
  });

  it('renders worker child session <board_post> without raw tags or user bubble', async () => {
    const raw = [
      '<board_post seq="1" from="@coordinator" intent="question">',
      'Audit all auth routes.',
      '</board_post>',
    ].join('\n');

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ChatSessionContext.Provider value="conv-1::cw-swarm-1">
          <TimelineRow item={userItem(raw)} />
        </ChatSessionContext.Provider>
      );
    });

    expect(container.querySelector('[data-swarm-delivery="worker-delivery"]')).not.toBeNull();
    expect(container.querySelector('[data-user-bubble]')).toBeNull();
    expect(container.textContent).toContain('Audit all auth routes.');
    expect(container.textContent).not.toContain('<board_post');

    await act(async () => root.unmount());
  });
});
