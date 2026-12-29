// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { WorktreePicker } from '@/components/chat/WorktreePicker';
import { ChangesView } from './ChangesView';

vi.mock('@/i18n', () => {
  const t = (key: string) => key;
  return { useI18n: () => ({ t }) };
});
vi.mock('./GitChangesView', () => ({
  GitChangesView: (props: Record<string, unknown> & { workspacePicker: ReactNode }) =>
    createElement(
      'div',
      {
        'data-testid': 'git-changes',
        'data-visible': String(props.visible),
        'data-conversation': String(props.conversationId),
        'data-project': String(props.projectId),
        'data-revision': String(props.workspaceRevision),
        'data-edit-key': String(props.editWriteKey),
        'data-disabled': String(props.disabled),
      },
      props.workspacePicker
    ),
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (state: { projects: { id: string; kind: string }[] }) => unknown) =>
    select({ projects: [{ id: 'p', kind: 'local' }] }),
}));
vi.mock('@/stores/sessions', () => {
  const state = {
    conversations: { c: { id: 'c', projectId: 'p', messages: [], workspaceMigrating: false } },
    worktreeStatuses: {},
    workspaceRevisionByConversation: { c: 7 },
  };
  return { useSessionsStore: (select: (s: typeof state) => unknown) => select(state) };
});
vi.mock('@/stores/sessions/timeline', () => ({
  completedEditWriteFingerprint: () => 'fingerprint',
}));
vi.mock('@/stores/sessions/workspaceCwd', () => ({
  sessionWorkspaceCwd: () => '/repo',
}));

describe('ChangesView', () => {
  it('隐藏时 Git 面板及工作区选择器都暂停，显示后立即读分支；普通 composer 默认响应 focus', async () => {
    const branches = vi.fn().mockResolvedValue({ ok: false, code: 'unavailable' });
    vi.stubGlobal('electronAPI', { worktree: { branches } });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.createElement('div');
    const root = createRoot(container);
    const render = (visible: boolean) =>
      act(async () => {
        root.render(<ChangesView conversationId="c" projectId="p" visible={visible} />);
      });
    const focus = () =>
      act(async () => {
        window.dispatchEvent(new Event('focus'));
      });
    try {
      await render(false);
      await focus();
      expect(branches).not.toHaveBeenCalled();
      expect(container.firstElementChild?.querySelector('[data-visible="false"]')).not.toBeNull();
      await render(true);
      expect(branches).toHaveBeenCalledOnce();
      await render(false);
      await focus();
      expect(branches).toHaveBeenCalledOnce();
      await act(async () => root.render(<WorktreePicker conversationId="c" />));
      await focus();
      expect(branches).toHaveBeenCalledTimes(3);
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it('没有会话/Git 模式标签，直接挂载绑定当前会话与项目的 Git 面板', () => {
    const html = renderToStaticMarkup(
      createElement(ChangesView, { conversationId: 'c', projectId: 'p' })
    );
    expect(html).not.toContain('tablist');
    expect(html).not.toContain('Session');
    expect(html).toContain('data-testid="git-changes"');
    expect(html).toContain('data-conversation="c"');
    expect(html).toContain('data-project="p"');
    expect(html).toContain('data-revision="7"');
    expect(html).toContain('data-edit-key="fingerprint"');
    expect(html).toContain('data-disabled="false"');
  });
});
