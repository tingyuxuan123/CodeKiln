// @vitest-environment happy-dom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ChangesView } from './ChangesView';

vi.mock('./GitChangesView', () => ({
  GitChangesView: (props: Record<string, unknown>) =>
    createElement('div', {
      'data-testid': 'git-changes',
      'data-conversation': String(props.conversationId),
      'data-project': String(props.projectId),
      'data-revision': String(props.workspaceRevision),
      'data-edit-key': String(props.editWriteKey),
      'data-disabled': String(props.disabled),
    }),
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (state: { projects: { id: string; kind: string }[] }) => unknown) =>
    select({ projects: [{ id: 'p', kind: 'local' }] }),
}));
vi.mock('@/stores/sessions', () => {
  const state = {
    conversations: { c: { messages: [], workspaceMigrating: false } },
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
