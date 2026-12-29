// @vitest-environment happy-dom
import type { GitFile, GitStatusResult } from '@shared/types/git';
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitChangesView } from './GitChangesView';

const h = vi.hoisted(() => ({
  pin: vi.fn(),
  status: vi.fn(),
  pull: vi.fn(),
  fetch: vi.fn(),
  action: vi.fn(),
  commit: vi.fn(),
  commitAndPush: vi.fn(),
  generateCommitMessage: vi.fn(),
  fileDiff: vi.fn(),
  discard: vi.fn(),
  branches: vi.fn(),
  directSwitch: vi.fn(),
  switchWorkspaceBranch: vi.fn(),
  refreshWorktreeStatuses: vi.fn(),
}));

vi.mock('@/lib/sidePanelDock', () => ({ pinSidePanelDock: h.pin }));
vi.mock('@/i18n', () => ({
  useI18n: () => ({
    locale: 'en',
    t: (key: string, params?: Record<string, string | number>) =>
      key.replace(/\{\{(\w+)\}\}/g, (match, key) => String(params?.[key] ?? match)),
  }),
}));
vi.mock('@/stores/sessions', () => {
  const state = {
    conversations: { c: { id: 'c', projectId: 'p' } },
    switchWorkspaceBranch: h.switchWorkspaceBranch,
    refreshWorktreeStatuses: h.refreshWorktreeStatuses,
  };
  return {
    useSessionsStore: Object.assign((select: (s: typeof state) => unknown) => select(state), {
      getState: () => state,
    }),
  };
});
vi.mock('./GitDiffPreview', () => ({ GitDiffPreview: () => null }));
vi.mock('./GitHistoryView', () => ({ GitHistoryView: () => null }));

const head = 'a'.repeat(40);
const worktreeChanges = [
  { path: 'alpha.ts', status: 'modified', lineCounts: { added: 2, deleted: 1 } },
  { path: 'beta.ts', status: 'added', lineCounts: { added: 4, deleted: 0 } },
  { path: 'gamma.ts', status: 'deleted', lineCounts: { added: 0, deleted: 3 } },
  { path: 'notes.txt', status: 'untracked', lineCounts: { added: 5, deleted: 0 } },
] satisfies GitFile[];
const status = {
  ok: true,
  branch: 'main',
  head,
  headMessage: 'previous message\n\nBody',
  upstream: null,
  ahead: 0,
  behind: 0,
  staged: [],
  unstaged: [],
  worktreeChanges,
  worktrees: [],
} satisfies GitStatusResult;

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.resetAllMocks();
  h.status.mockResolvedValue({ ...status, branches: ['main', 'next'] });
  h.commit.mockResolvedValue({ ok: true });
  h.fetch.mockResolvedValue({ ok: true });
  h.pull.mockResolvedValue({ ok: true });
  h.action.mockResolvedValue({ ok: true });
  h.commitAndPush.mockResolvedValue({ ok: true });
  h.generateCommitMessage.mockResolvedValue({ ok: true, message: 'Keep navigation stable' });
  h.fileDiff.mockResolvedValue({ ok: true, path: 'alpha.ts', oldText: '', newText: '' });
  h.discard.mockResolvedValue({ ok: true });
  h.refreshWorktreeStatuses.mockResolvedValue(undefined);
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      git: {
        status: h.status,
        pull: h.pull,
        fetch: h.fetch,
        action: h.action,
        commit: h.commit,
        commitAndPush: h.commitAndPush,
        generateCommitMessage: h.generateCommitMessage,
        fileDiff: h.fileDiff,
        discard: h.discard,
      },
      worktree: { branches: h.branches, switchBranch: h.directSwitch },
    },
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Reflect.deleteProperty(window, 'electronAPI');
});

function render(props: { workspaceRevision?: number; disabled?: boolean; visible?: boolean } = {}) {
  return act(async () => {
    root.render(
      <GitChangesView
        conversationId="c"
        projectId="p"
        unavailable={false}
        visible={props.visible ?? true}
        disabled={props.disabled ?? false}
        editWriteKey=""
        workspaceRevision={props.workspaceRevision ?? 0}
      />
    );
  });
}

async function click(selector: string, scope: ParentNode = container) {
  const control = scope.querySelector<HTMLElement>(selector);
  expect(control, selector).not.toBeNull();
  await act(async () => control?.click());
}

function setText(control: HTMLTextAreaElement | HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), 'value')?.set?.call(
      control,
      value
    );
    control.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function flush() {
  return act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const rowCheckbox = (path: string) =>
  container.querySelector<HTMLInputElement>(`[data-git-file="${path}"] input[type="checkbox"]`)!;
const groupCheckbox = (group: string) =>
  container.querySelector<HTMLInputElement>(`[data-git-group="${group}"] input[type="checkbox"]`)!;
const commitButton = () =>
  container.querySelector<HTMLButtonElement>('button[aria-label="Commit"]')!;

async function confirmAction(label: string) {
  const dialog = document.querySelector('[role="alertdialog"]');
  expect(dialog).not.toBeNull();
  const button = [...dialog!.querySelectorAll('button')].find((item) => item.textContent === label);
  expect(button).toBeDefined();
  await act(async () => button?.click());
}

describe('Git changes panel', () => {
  it('StrictMode 挂载回放只给最终可见的 Changes 发一次立即刷新', async () => {
    await act(async () =>
      root.render(
        <StrictMode>
          <GitChangesView
            conversationId="c"
            projectId="p"
            disabled={false}
            unavailable={false}
            editWriteKey=""
            workspaceRevision={0}
          />
        </StrictMode>
      )
    );
    expect(h.status).toHaveBeenCalledOnce();
    expect(container.textContent).toContain('alpha.ts');
  });

  it('提交草稿和 amend 分别保护所属会话，隐藏不解除，清空或取消后才解除', async () => {
    const release = vi.fn();
    h.pin.mockReturnValue(release);
    await render();
    const message = container.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(h.pin).not.toHaveBeenCalled();
    setText(message, 'not committed');
    expect(h.pin).toHaveBeenCalledExactlyOnceWith('c');
    await render({ visible: false });
    expect(release).not.toHaveBeenCalled();
    await render();
    setText(message, '');
    expect(release).toHaveBeenCalledOnce();
    await click('label input[type="checkbox"]');
    setText(message, 'amended');
    expect(h.pin).toHaveBeenCalledTimes(2);
    await click('label input[type="checkbox"]');
    expect(release).toHaveBeenCalledTimes(2);
  });

  it('隐藏挂载、工作区变化和 Git 事件都不读状态，恢复后立即同步', async () => {
    await render({ visible: false });
    await render({ visible: false, workspaceRevision: 1 });
    await act(async () => {
      window.dispatchEvent(new Event('git:c'));
    });
    expect(h.status).not.toHaveBeenCalled();
    await render({ workspaceRevision: 1 });
    expect(h.status).toHaveBeenCalledOnce();
    expect(container.textContent).toContain('alpha.ts');
  });

  it('隐藏暂停状态和选中文件的轮询与 focus；返回保留预览、立即同步并恢复轮询', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const advance = () =>
      act(async () => {
        window.dispatchEvent(new Event('focus'));
        await vi.advanceTimersByTimeAsync(5000);
      });
    try {
      await render();
      await click('[data-git-file="alpha.ts"] button[aria-pressed]');
      expect(h.fileDiff).toHaveBeenCalledOnce();
      h.status.mockClear();
      h.fileDiff.mockClear();
      await render({ visible: false });
      await advance();
      expect(h.status).not.toHaveBeenCalled();
      expect(h.fileDiff).not.toHaveBeenCalled();
      await render();
      expect(h.status).toHaveBeenCalledOnce();
      expect(h.fileDiff).toHaveBeenCalledOnce();
      expect(h.fileDiff).toHaveBeenCalledWith(expect.objectContaining({ path: 'alpha.ts' }));
      await advance();
      expect(h.status).toHaveBeenCalledTimes(3);
      expect(h.fileDiff).toHaveBeenCalledTimes(3);
    } finally {
      focus.mockRestore();
      vi.useRealTimers();
    }
  });

  it('有本地改动时直接拉取，恢复冲突显示为可关闭提示而不是拉取失败', async () => {
    const warning =
      'Pull finished, but your uncommitted changes could not be restored and remain in the stash.';
    h.status.mockResolvedValue({
      ...status,
      upstream: 'origin/main',
      behind: 1,
      unstaged: worktreeChanges,
    });
    h.pull.mockResolvedValueOnce({ ok: true, warning });
    await render();
    await click('[aria-label="More Git actions"]');
    await flush();
    const pull = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === 'Pull'
    );
    expect(pull).toBeDefined();
    await act(async () => pull?.click());
    expect(h.pull).toHaveBeenCalledWith({ conversationId: 'c', projectId: 'p' });
    expect(h.commit).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toBe(warning);
    await click('button[title="Dismiss"]');
    expect(container.textContent).not.toContain(warning);
  });

  it('keeps index-only differences visible even if the working file equals HEAD', async () => {
    const file = { path: 'cancelled.txt', status: 'modified' };
    h.status.mockResolvedValue({
      ...status,
      worktreeChanges: [],
      staged: [file],
      unstaged: [file],
    });
    await render();
    expect(container.textContent).toContain('cancelled.txt');
    expect(container.textContent).not.toContain('Working tree clean.');
    expect(rowCheckbox(file.path)).toBeNull();
    await click('[data-git-file="cancelled.txt"] button[aria-pressed]');
    expect(h.fileDiff).toHaveBeenCalledWith({
      conversationId: 'c',
      projectId: 'p',
      path: file.path,
      staged: true,
    });
  });
  it('shows the repository and upstream relationship instead of a commit form on a clean tree', async () => {
    h.status.mockResolvedValue({
      ...status,
      repository: 'Kiln',
      upstream: 'origin/main',
      worktreeChanges: [],
    });
    await render();
    expect(container.textContent).toContain('Kiln');
    expect(container.textContent).toContain('No changes to commit');
    expect(container.textContent).toContain('Up to date with upstream');
    expect(container.textContent).toContain('origin/main');
    expect(container.querySelector('textarea')).toBeNull();
    expect(container.querySelector('input[type="search"]')).toBeNull();
  });
  it('把修改上次提交、草稿、提交按钮和更多选项放在同一张卡片内', async () => {
    h.status.mockResolvedValue({
      ...status,
      staged: [worktreeChanges[0]],
      indexSnapshot: 'a'.repeat(64),
    });
    await render();
    const card = container.querySelector<HTMLElement>('[data-git-commit-card]');
    expect(card).not.toBeNull();
    expect(card!.querySelector('label input[type="checkbox"]')).not.toBeNull();
    expect(card!.querySelector('textarea')?.placeholder).toMatch(/⌘↩|Ctrl\+Enter/);
    for (const label of [
      'Commit',
      'Commit and push…',
      'Generate commit message',
      'More commit options',
    ]) {
      expect(card!.querySelector(`button[aria-label="${label}"]`)).not.toBeNull();
    }
    await click('button[aria-label="More commit options"]');
    await flush();
    const menu = document.querySelector('[role="menu"]');
    expect(menu?.textContent).toContain('Commit staged only');
    expect(menu?.textContent).toContain('Amend last commit');
    expect(menu?.textContent).toContain('Undo last commit');
  });

  it('有本地改动且只落后时，分支旁显示拉取数量并直接拉取', async () => {
    h.status.mockResolvedValue({
      ...status,
      upstream: 'origin/main',
      behind: 2,
      unstaged: worktreeChanges,
    });
    await render();
    const sync = 'button[aria-label="Sync"]';
    expect(container.querySelector(sync)?.textContent).toMatch(/↓2\s*Pull/);
    await click(sync);
    expect(h.pull).toHaveBeenCalledWith({ conversationId: 'c', projectId: 'p' });
    expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
    expect(h.action).not.toHaveBeenCalled();
  });

  it('没有改动且只落后时，分支旁仅显示数量，空状态提供直接拉取按钮', async () => {
    h.status.mockResolvedValue({
      ...status,
      upstream: 'origin/main',
      behind: 2,
      worktreeChanges: [],
    });
    await render();
    expect(container.querySelector('button[aria-label="Sync"]')?.textContent).toBe('↓2');
    const empty = container.querySelector('[role="status"]');
    expect(empty?.textContent).toContain('No changes to commit');
    expect(empty?.textContent).toContain('2 commits behind upstream');
    expect(empty?.textContent).toContain('origin/main');
    expect(empty?.querySelector('button')?.textContent).toBe('Pull');
    await click('[role="status"] button');
    expect(h.pull).toHaveBeenCalledWith({ conversationId: 'c', projectId: 'p' });
    expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
  });

  it('分叉时先显示落后再显示领先，同步需要确认上游', async () => {
    h.status.mockResolvedValue({ ...status, upstream: 'origin/main', ahead: 1, behind: 2 });
    await render();
    const sync = 'button[aria-label="Sync"]';
    expect(container.querySelector(sync)?.textContent).toMatch(/↓2\s*↑1\s*Sync/);
    await click(sync);
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('origin/main');
    expect(h.action).not.toHaveBeenCalled();
    await confirmAction('Sync');
    expect(h.action).toHaveBeenCalledWith(
      expect.objectContaining({
        action: { kind: 'sync', upstream: 'origin/main' },
        expected: { head, branch: 'main' },
      })
    );
  });

  it('仅领先时从空状态推送仍需确认', async () => {
    h.status.mockResolvedValue({
      ...status,
      upstream: 'origin/main',
      ahead: 3,
      worktreeChanges: [],
    });
    await render();
    expect(container.querySelector('[role="status"] button')?.textContent).toBe('Push');
    await click('[role="status"] button');
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('origin/main');
    expect(h.action).not.toHaveBeenCalled();
  });

  it('已有提交但没有上游时，空状态提供发布分支入口', async () => {
    h.status.mockResolvedValue({ ...status, worktreeChanges: [] });
    await render();
    expect(container.querySelector('[role="status"] button')?.textContent).toBe('Publish branch');
  });

  it('collapses a group without changing the checked files', async () => {
    await render();
    await click('[data-git-group="changes"] button[aria-expanded]');
    expect(rowCheckbox('alpha.ts')).toBeNull();
    expect(commitButton().textContent).toBe('Commit 3 files');
  });
  it('asks for a restart when the older preload lacks the new actions, but keeps local commit available', async () => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        ...window.electronAPI,
        git: {
          ...window.electronAPI.git,
          generateCommitMessage: undefined,
          commitAndPush: undefined,
        },
      },
    });
    h.status.mockResolvedValue({ ...status, upstream: 'origin/main' });
    await render();
    setText(container.querySelector<HTMLTextAreaElement>('textarea')!, 'local draft');
    expect(container.textContent).toContain('Restart CodeKiln to load the new Git actions.');
    expect(
      container.querySelector<HTMLButtonElement>('[aria-label="Generate commit message"]')?.disabled
    ).toBe(true);
    expect(
      container.querySelector<HTMLButtonElement>('[aria-label="Commit and push…"]')?.disabled
    ).toBe(true);
    expect(commitButton().disabled).toBe(false);
  });

  it.each([
    ['generateCommitMessage', 'generate-commit-message', 'Generate commit message'],
    ['commitAndPush', 'commit-and-push', 'Commit and push…'],
  ] as const)(
    'distinguishes a missing Main handler for %s from a failed request',
    async (method, channel, label) => {
      h.status.mockResolvedValue({ ...status, upstream: 'origin/main' });
      h[method].mockRejectedValueOnce(
        new Error(
          `Error invoking remote method 'git:${channel}': Error: No handler registered for 'git:${channel}'`
        )
      );
      await render();
      const message = container.querySelector<HTMLTextAreaElement>('textarea')!;
      setText(message, 'keep my draft');
      await click(`button[aria-label="${label}"]`);
      if (method === 'commitAndPush') await confirmAction('Commit and push');
      else expect(document.querySelector('[role="alertdialog"]')).toBeNull();
      expect(h[method]).toHaveBeenCalledOnce();
      expect(container.textContent).toContain('Restart CodeKiln to load the new Git actions.');
      expect(
        container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.disabled
      ).toBe(true);
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(message.value).toBe('keep my draft');
      expect(h.commit).not.toHaveBeenCalled();
    }
  );

  it('reports a model failure without disabling generation or asking for an app restart', async () => {
    h.generateCommitMessage.mockResolvedValueOnce({
      ok: false,
      error: 'Could not generate a commit message. Check your model settings and try again.',
    });
    await render();
    await click('button[aria-label="Generate commit message"]');
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('model settings');
    expect(
      container.querySelector<HTMLButtonElement>('[aria-label="Generate commit message"]')?.disabled
    ).toBe(false);
    expect(container.textContent).not.toContain('Restart CodeKiln to load the new Git actions.');
  });

  it('labels a commit with the selected count and only pushes after confirmation with the upstream', async () => {
    h.status.mockResolvedValue({ ...status, upstream: 'origin/main', ahead: 2 });
    await render();
    expect(commitButton().textContent).toBe('Commit 3 files');
    await click('[data-git-file="beta.ts"] input[type="checkbox"]');
    expect(commitButton().textContent).toBe('Commit 2 files');
    setText(container.querySelector<HTMLTextAreaElement>('textarea')!, 'picked and pushed');
    await click('button[aria-label="Commit and push…"]');
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain('origin/main');
    expect(dialog?.textContent).toContain('3 commits');
    expect(h.commitAndPush).not.toHaveBeenCalled();
    await confirmAction('Commit and push');
    expect(h.commitAndPush).toHaveBeenCalledWith({
      conversationId: 'c',
      projectId: 'p',
      message: 'picked and pushed',
      upstream: 'origin/main',
      selection: { head, branch: 'main', paths: ['alpha.ts', 'gamma.ts'] },
    });
    expect(h.commit).not.toHaveBeenCalled();
  });

  it('keeps a local commit when push fails, clears the submitted message and explains what to retry', async () => {
    h.status.mockResolvedValue({ ...status, upstream: 'origin/main' });
    h.commitAndPush.mockResolvedValueOnce({ ok: false, committed: true, error: 'remote rejected' });
    await render();
    const message = container.querySelector<HTMLTextAreaElement>('textarea')!;
    setText(message, 'saved locally');
    await click('button[aria-label="Commit and push…"]');
    await confirmAction('Commit and push');
    expect(message.value).toBe('');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Committed locally');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('remote rejected');
  });

  it('the sparkles request a draft for checked files only, and never commits or pushes', async () => {
    await render();
    await click('[data-git-file="gamma.ts"] input[type="checkbox"]');
    await click('button[aria-label="Generate commit message"]');
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(h.generateCommitMessage).toHaveBeenCalledOnce();
    expect(h.generateCommitMessage).toHaveBeenCalledWith({
      conversationId: 'c',
      projectId: 'p',
      language: 'en',
      selection: { head, branch: 'main', paths: ['alpha.ts', 'beta.ts'] },
    });
    expect(container.querySelector('textarea')?.value).toBe('Keep navigation stable');
    expect(h.commit).not.toHaveBeenCalled();
    expect(h.commitAndPush).not.toHaveBeenCalled();
  });

  it('does not replace typing that occurred while the draft was generated', async () => {
    let finish: (result: { ok: true; message: string }) => void = () => {};
    h.generateCommitMessage.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    await render();
    const message = container.querySelector<HTMLTextAreaElement>('textarea')!;
    await click('button[aria-label="Generate commit message"]');
    expect(h.generateCommitMessage).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    setText(message, 'local typing');
    await act(async () => finish({ ok: true, message: 'old suggestion' }));
    expect(message.value).toBe('local typing');
  });

  it('amend loads the last message, restores the normal draft, and confirms a message-only amend', async () => {
    await render();
    await click('[data-git-group="changes"] input[type="checkbox"]');
    const message = container.querySelector<HTMLTextAreaElement>('textarea')!;
    const amend = 'label input[type="checkbox"]';
    setText(message, 'draft for next commit');
    await click(amend);
    expect(message.value).toBe(status.headMessage);
    await click(amend);
    expect(message.value).toBe('draft for next commit');
    await click(amend);
    setText(message, 'amended message');
    await click('button[aria-label="Amend commit"]');
    expect(h.commit).not.toHaveBeenCalled();
    const confirmation = document.querySelector('[role="alertdialog"]')!;
    expect(confirmation.textContent).not.toContain('staged');
    const confirmButton = Array.from(confirmation.querySelectorAll('button')).find(
      (button) => button.textContent === 'Amend commit'
    );
    expect(confirmButton).toBeDefined();
    await act(async () => confirmButton?.click());
    expect(h.commit).toHaveBeenCalledWith({
      conversationId: 'c',
      projectId: 'p',
      message: 'amended message',
      selection: { head, branch: 'main', paths: [] },
      amend: true,
    });
    expect(message.value).toBe('draft for next commit');
  });

  it('tracked files are checked, untracked files are not, and only checked paths are committed', async () => {
    await render();
    expect(rowCheckbox('alpha.ts').checked).toBe(true);
    expect(rowCheckbox('beta.ts').checked).toBe(true);
    expect(rowCheckbox('gamma.ts').checked).toBe(true);
    expect(rowCheckbox('notes.txt').checked).toBe(false);

    setText(container.querySelector<HTMLTextAreaElement>('textarea')!, 'first pick');
    await act(async () => commitButton().click());
    expect(h.commit).toHaveBeenCalledWith({
      conversationId: 'c',
      projectId: 'p',
      message: 'first pick',
      selection: { head, branch: 'main', paths: ['alpha.ts', 'beta.ts', 'gamma.ts'] },
    });
  });

  it('offers a conflict preview without letting other checked files bypass the commit guard', async () => {
    h.status.mockResolvedValue({
      ...status,
      worktreeChanges: [...worktreeChanges, { path: 'conflict.txt', status: 'conflicted' }],
    });
    await render();
    expect(rowCheckbox('conflict.txt')).toBeNull();
    expect(container.textContent).toContain('Conflicts');
    expect(groupCheckbox('conflicts')).toBeNull();
    setText(container.querySelector<HTMLTextAreaElement>('textarea')!, 'cannot commit');
    expect(commitButton().disabled).toBe(true);
    expect(h.commit).not.toHaveBeenCalled();
  });

  it('group checkbox is tri-state, only touches filtered files, and the commit count includes every checked file', async () => {
    await render();
    expect(groupCheckbox('changes').checked).toBe(true);
    expect(groupCheckbox('changes').indeterminate).toBe(false);
    await click('[data-git-file="alpha.ts"] input[type="checkbox"]');
    expect(groupCheckbox('changes').indeterminate).toBe(true);
    await click('[data-git-group="changes"] input[type="checkbox"]');
    expect(rowCheckbox('alpha.ts').checked).toBe(true);

    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    setText(search, 'beta');
    expect(rowCheckbox('alpha.ts')).toBeNull();
    await click('[data-git-group="changes"] input[type="checkbox"]');
    expect(rowCheckbox('beta.ts').checked).toBe(false);
    expect(container.querySelector('button[aria-label="Commit"]')?.getAttribute('title')).toBe(
      '2 selected files'
    );
    setText(search, '');
    expect(rowCheckbox('alpha.ts').checked).toBe(true);
    expect(rowCheckbox('gamma.ts').checked).toBe(true);
    expect(container.querySelector('button[aria-label="Commit"]')?.getAttribute('title')).toBe(
      '2 selected files'
    );
  });

  it('disables a normal commit without a selection, and amend with an empty selection only changes the message', async () => {
    await render();
    await click('[data-git-group="changes"] input[type="checkbox"]');
    setText(container.querySelector<HTMLTextAreaElement>('textarea')!, 'nothing picked');
    expect(commitButton().disabled).toBe(true);

    await click('label input[type="checkbox"]');
    setText(container.querySelector<HTMLTextAreaElement>('textarea')!, 'message only');
    expect(
      container.querySelector<HTMLButtonElement>('button[aria-label="Amend commit"]')?.disabled
    ).toBe(false);
    await click('button[aria-label="Amend commit"]');
    const confirmation = document.querySelector('[role="alertdialog"]')!;
    expect(confirmation.textContent).not.toContain('staged');
    const confirmButton = Array.from(confirmation.querySelectorAll('button')).find(
      (button) => button.textContent === 'Amend commit'
    );
    await act(async () => confirmButton?.click());
    expect(h.commit).toHaveBeenCalledWith({
      conversationId: 'c',
      projectId: 'p',
      message: 'message only',
      selection: { head, branch: 'main', paths: [] },
      amend: true,
    });
  });

  it('keeps the selection while polling and resets it when the branch or workspace changes', async () => {
    await render();
    await click('[data-git-file="alpha.ts"] input[type="checkbox"]');
    expect(rowCheckbox('alpha.ts').checked).toBe(false);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await flush();
    expect(rowCheckbox('alpha.ts').checked).toBe(false);

    h.status.mockResolvedValue({ ...status, branch: 'next', worktreeChanges });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await flush();
    expect(rowCheckbox('alpha.ts').checked).toBe(true);

    await click('[data-git-file="alpha.ts"] input[type="checkbox"]');
    expect(rowCheckbox('alpha.ts').checked).toBe(false);
    await render({ workspaceRevision: 1 });
    await flush();
    expect(rowCheckbox('alpha.ts').checked).toBe(true);
  });

  it('the file name opens the working-tree diff without changing the checkbox', async () => {
    await render();
    await click('[data-git-file="alpha.ts"] button');
    await flush();
    expect(h.fileDiff).toHaveBeenCalledWith({
      conversationId: 'c',
      projectId: 'p',
      path: 'alpha.ts',
      comparison: 'worktree',
    });
    expect(rowCheckbox('alpha.ts').checked).toBe(true);
    await click('[data-git-file="alpha.ts"] input[type="checkbox"]');
    expect(rowCheckbox('alpha.ts').checked).toBe(false);
  });

  it('closes just the diff and preserves the file list, filter, checkboxes and commit draft', async () => {
    await render();
    const close = 'button[aria-label="Close diff preview"]';
    const file = '[data-git-file="alpha.ts"] button[aria-pressed]';
    const filter = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    const draft = container.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(container.querySelector(close)).toBeNull();
    await click('[data-git-file="alpha.ts"] input[type="checkbox"]');
    setText(filter, 'alpha');
    setText(draft, 'Keep this commit draft');
    await click(file);
    expect(container.querySelector(file)?.getAttribute('aria-pressed')).toBe('true');

    await click(close);
    expect(container.querySelector(close)).toBeNull();
    expect(container.querySelector(file)?.getAttribute('aria-pressed')).toBe('false');
    expect(rowCheckbox('alpha.ts').checked).toBe(false);
    expect(filter.value).toBe('alpha');
    expect(draft.value).toBe('Keep this commit draft');

    await click(file);
    expect(container.querySelector(close)).not.toBeNull();
    expect(h.commit).not.toHaveBeenCalled();
  });

  it('the visible group total follows the file filter; unknown counts are not rendered as zero', async () => {
    h.status.mockResolvedValue({
      ...status,
      branches: [],
      worktreeChanges: [
        { path: 'select.txt', status: 'modified', lineCounts: { added: 3, deleted: 0 } },
        { path: 'different.txt', status: 'deleted', lineCounts: { added: 0, deleted: 11 } },
        { path: 'binary.bin', status: 'modified' },
      ],
    });
    await render();
    expect(h.status).toHaveBeenCalledWith({
      conversationId: 'c',
      projectId: 'p',
      includePanelDetails: true,
    });
    expect(container.textContent).toContain('−11');
    setText(container.querySelector<HTMLInputElement>('input[type="search"]')!, 'select');
    expect(container.textContent).toContain('+3');
    expect(container.textContent).not.toContain('−11');
    expect(container.textContent).not.toContain('different.txt');
  });

  it('branch choices load on open, occupied branches are unavailable and a switch goes through the session action', async () => {
    const snapshot = {
      currentBranch: 'main',
      headCommit: head,
      affectedConversationIds: ['c'],
      branches: [
        { name: 'main', occupied: false },
        { name: 'next', occupied: false },
        { name: 'in-use', occupied: true },
      ],
    };
    h.branches.mockResolvedValue({ ok: true, value: snapshot });
    h.switchWorkspaceBranch.mockResolvedValue({
      ok: true,
      value: { ...snapshot, currentBranch: 'next', worktrees: [], requestId: 'switch' },
    });
    await render();
    expect(h.branches).not.toHaveBeenCalled();
    await click('button[aria-label="Switch branch"]');
    expect(h.branches).toHaveBeenCalledWith('c');
    const options = Array.from(
      document.querySelectorAll<HTMLButtonElement>('button[data-branch-row]')
    );
    expect(options.find((option) => option.textContent?.includes('in-use'))?.disabled).toBe(true);
    const next = options.find((option) => option.textContent === 'next');
    expect(next?.disabled).toBe(false);
    await act(async () => next?.click());
    expect(h.switchWorkspaceBranch).toHaveBeenCalledWith('c', 'next');
    expect(h.directSwitch).not.toHaveBeenCalled();
  });

  it('shows multiple worktrees collapsed by default and toggles without hiding the commit editor', async () => {
    const main = {
      path: '/repo',
      name: 'repo',
      branch: 'main',
      head,
      primary: true,
      current: true,
      missing: false,
      merged: null,
    };
    h.status.mockResolvedValue({ ...status, branches: [], worktrees: [main] });
    await render();
    expect(container.textContent).not.toContain('Git worktrees');
    h.status.mockResolvedValue({
      ...status,
      branches: [],
      worktrees: [
        main,
        {
          ...main,
          path: '/old',
          name: 'old',
          branch: 'old-branch',
          primary: false,
          current: false,
          missing: true,
        },
      ],
    });
    await render({ workspaceRevision: 1 });
    const toggle = container.querySelector('button[aria-label="Git worktrees"]');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(toggle?.textContent).toContain('2');
    expect(container.textContent).not.toContain('Directory no longer exists');
    await click('button[aria-label="Git worktrees"]');
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain('Directory no longer exists');
    await click('button[aria-label="Git worktrees"]');
    expect(container.textContent).not.toContain('Directory no longer exists');
    expect(container.querySelector('textarea')).not.toBeNull();
  });
});
