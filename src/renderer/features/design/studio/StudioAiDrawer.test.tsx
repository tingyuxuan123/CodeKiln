import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { composerDrafts, createComposerDrafts } from '@/components/chat/composerDraft';
import { DesignWorkbench } from './DesignWorkbench';
import { StudioAiDrawer } from './StudioAiDrawer';

vi.mock('@/components/app/TitleBar', () => ({ TitleBar: () => null }));
vi.mock('../mounts/CanvasMount', () => ({ useCanvasContribution: () => null }));

vi.mock('@/stores/settings', () => {
  const state = {
    language: 'zh',
    keybindings: { 'send-message': 'enter' },
    providers: [],
    virtualModels: [],
    favoriteModels: [],
    compactReadOnlyTools: false,
    autoCollapseTurns: false,
    collapseCompletedActivity: false,
  };
  return {
    useSettingsStore: Object.assign((select: (s: typeof state) => unknown) => select(state), {
      getState: () => state,
      subscribe: () => () => {},
    }),
  };
});

let host: HTMLDivElement;
let root: Root;
const props = {
  chat: null,
  streaming: false,
  drafts: createComposerDrafts(),
  onConfigure: vi.fn(),
  onClose: vi.fn(),
  onOpenConversation: vi.fn(),
  onSend: vi.fn(async () => true),
  sending: false,
};
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', { providers: { onOauthLoginEvent: vi.fn() } });
  vi.clearAllMocks();
  props.drafts = createComposerDrafts();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  composerDrafts.delete('a');
  vi.unstubAllGlobals();
});
function editor() {
  const node = host.querySelector<HTMLElement>('[data-enso=composer] [contenteditable]');
  if (!node) throw Error('Expected the shared chat editor');
  return node;
}
function typeDraft(text: string) {
  act(() => {
    const node = editor();
    node.textContent = text;
    node.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
}
function press(input: HTMLElement, options: KeyboardEventInit = {}) {
  input.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options })
  );
}
const selection = {
  document: 'Workshop.vetd',
  frameId: 'home',
  frameTitle: '首页',
  layerName: '提交按钮',
  targets: ['1.3.2:abcd1234'],
};
const project = {
  sessionId: 'a',
  projectId: 'p',
  onChangeSession: vi.fn(),
  onStop: vi.fn(),
  chat: {
    title: '第一稿',
    needsAttention: false,
    messages: [],
    sessions: [
      { id: 'a', title: '第一稿' },
      { id: 'b', title: '第二稿' },
    ],
  },
};

it('only project windows can switch via the studio menu or explicitly start a blank conversation', async () => {
  await act(() => root.render(<StudioAiDrawer {...props} {...project} />));
  expect(host.querySelector('select')).toBeNull();
  act(() => host.querySelector<HTMLButtonElement>('[aria-haspopup=listbox]')!.click());
  const other = Array.from(document.querySelectorAll<HTMLElement>('[role=option]')).find((option) =>
    option.textContent?.includes('第二稿')
  )!;
  act(() => other.click());
  expect(project.onChangeSession).toHaveBeenLastCalledWith('b');
  act(() => host.querySelector<HTMLButtonElement>('[data-studio-new-chat]')!.click());
  expect(project.onChangeSession).toHaveBeenLastCalledWith();
  await act(() => root.render(<StudioAiDrawer {...props} {...project} projectId={undefined} />));
  expect(host.querySelector('[aria-haspopup=listbox],[data-studio-new-chat]')).toBeNull();
});

it('ignoring a chip during initial binding survives hydration, but never leaks across subsequent chat switches', async () => {
  await act(() => root.render(<StudioAiDrawer {...props} selection={selection} />));
  act(() => host.querySelector<HTMLButtonElement>('[data-studio-ignore-selection]')!.click());
  await act(() => root.render(<StudioAiDrawer {...props} {...project} selection={selection} />));
  expect(host.querySelector('[data-studio-selection]')).toBeNull();
  await act(() =>
    root.render(<StudioAiDrawer {...props} {...project} sessionId="b" selection={selection} />)
  );
  expect(host.querySelector('[data-studio-selection]')).not.toBeNull();
});

it('does not carry a dismissed selection to the namesake document in designs/', async () => {
  await act(() =>
    root.render(<StudioAiDrawer {...props} selection={{ ...selection, location: 'root' }} />)
  );
  act(() => host.querySelector<HTMLButtonElement>('[data-studio-ignore-selection]')!.click());
  await act(() =>
    root.render(<StudioAiDrawer {...props} selection={{ ...selection, location: 'designs' }} />)
  );
  expect(host.querySelector('[data-studio-selection]')).not.toBeNull();
});

it('attaches only the displayed selection, ignores once for this selection, renews on change and exposes a turn-scoped stop', async () => {
  await act(() => root.render(<StudioAiDrawer {...props} {...project} selection={selection} />));
  expect(host.querySelector('[data-studio-selection]')?.textContent).toContain('首页 · 提交按钮');
  typeDraft('  调整字号  ');
  await act(async () => press(editor()));
  expect(props.onSend).toHaveBeenLastCalledWith('调整字号', selection, []);
  expect(editor().textContent).toBe('');
  typeDraft('调整字号');
  act(() => host.querySelector<HTMLButtonElement>('[data-studio-ignore-selection]')!.click());
  expect(host.querySelector('[data-studio-selection]')).toBeNull();
  await act(async () => press(editor()));
  expect(props.onSend).toHaveBeenLastCalledWith('调整字号', undefined, []);
  await act(() =>
    root.render(
      <StudioAiDrawer
        {...props}
        {...project}
        selection={{ ...selection, layerName: '标题', targets: ['1.3:abc'] }}
        streaming
        chat={{ ...project.chat, runStartedAt: 123 }}
      />
    )
  );
  expect(host.querySelector('[data-studio-selection]')?.textContent).toContain('标题');
  expect(host.querySelector<HTMLButtonElement>('[data-studio-new-chat]')?.disabled).toBe(true);
  act(() => host.querySelector<HTMLButtonElement>('[data-composer-action-button=stop]')!.click());
  expect(project.onStop).toHaveBeenCalledExactlyOnceWith(123);
  expect(props.onSend).toHaveBeenCalledTimes(2);
});
it('unbound first send respects IME, Shift+Enter and pending input, rejected delivery keeps the draft', async () => {
  props.onSend.mockResolvedValueOnce(false);
  await act(() => root.render(<StudioAiDrawer {...props} />));
  typeDraft('调整字号');
  const input = editor();
  act(() => {
    press(input, { isComposing: true });
    press(input, { shiftKey: true });
  });
  expect(props.onSend).not.toHaveBeenCalled();
  await act(async () => {
    press(input);
    press(input);
  });
  expect(props.onSend).toHaveBeenCalledExactlyOnceWith('调整字号', undefined, []);
  await act(() => root.render(<StudioAiDrawer {...props} sending error="offline" />));
  expect(host.querySelector('[role=alert]')?.textContent).toContain('offline');
  expect(input.textContent).toBe('调整字号');
  act(() => press(input));
  expect(props.onSend).toHaveBeenCalledOnce();
  act(() => host.querySelector<HTMLButtonElement>('[data-studio-open-conversation]')!.click());
  expect(props.onOpenConversation).toHaveBeenCalledOnce();
});
it('uses the shared chat timeline, collapses long file lists and renders rich replies without enabling HTML or local actions', async () => {
  const long = Array.from(
    { length: 30 },
    (_, i) => `/project/designs/Example.vetd/frames/board-${i}.tsx`
  ).join('\n');
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.parentElement?.hasAttribute('data-user-query') ? 600 : 0;
  });
  await act(() =>
    root.render(
      <StudioAiDrawer
        {...props}
        chat={{
          title: '移动布局',
          model: 'model-alpha',
          needsAttention: true,
          messages: [
            { role: 'user', text: long },
            { role: 'tool', text: 'vetd_create' },
            {
              role: 'assistant',
              text: '## 结果\n\n- **调整字号**\n- 完成\n\n<img src="hidden" />',
            },
          ],
        }}
      />
    )
  );
  expect(host.textContent).toContain('移动布局');
  expect(host.textContent).toContain('model-alpha');
  const thread = host.querySelector('[data-enso=timeline]')!;
  expect(thread.querySelector('[data-user-query-clamped]')?.textContent).toContain('board-29.tsx');
  const expand = thread.querySelector<HTMLButtonElement>(
    '[data-user-bubble] button[aria-expanded=false]'
  )!;
  act(() => expand.click());
  expect(thread.querySelector('[data-user-query-clamped]')).toBeNull();
  expect(thread.querySelector('[data-reply-header]')).toBeTruthy();
  expect(thread.querySelector('[data-reply-body] h2')?.textContent).toBe('结果');
  expect(thread.querySelector('li strong')?.textContent).toBe('调整字号');
  expect(thread.querySelector('[data-reply-actions] button')).toBeTruthy();
  expect(thread.querySelector('[data-user-meta] button')).toBeTruthy();
  expect(thread.querySelector('[data-step-icon]')).toBeTruthy();
  expect(thread.textContent).toContain('vetd_create');
  expect(thread.querySelector('[data-reply-avatar]')).toBeTruthy();
  expect(thread.querySelector('[data-reply-body] img, img[src=hidden]')).toBeNull();
  expect(host.querySelector('[data-model-picker=trigger]')).toBeTruthy();
  expect(host.querySelector('textarea')).toBeNull();
  act(() => host.querySelector<HTMLButtonElement>('[data-studio-attention]')!.click());
  expect(props.onOpenConversation).toHaveBeenCalledOnce();
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="收起设计对话"]')!.click());
  expect(props.onClose).toHaveBeenCalledOnce();
});

it('preserves per-session drafts across drawer closes without touching the main chat composer', async () => {
  composerDrafts.set('a', {
    segments: [{ type: 'text', text: '主窗未发送' }],
    images: [],
    slash: null,
  });
  const show = (sessionId: string) =>
    act(async () => root.render(<StudioAiDrawer {...props} {...project} sessionId={sessionId} />));
  await show('a');
  expect(editor().textContent).toBe('');
  typeDraft('图层 A');
  await show('b');
  expect(editor().textContent).toBe('');
  typeDraft('图层 B');
  await act(async () => root.render(null));
  await show('a');
  expect(editor().textContent).toBe('图层 A');
  await act(async () => press(editor()));
  await show('b');
  expect(editor().textContent).toBe('图层 B');
  expect(composerDrafts.get('a')?.segments).toEqual([{ type: 'text', text: '主窗未发送' }]);
});

it('首次绑定到实际会话时输入框保持原位，拒绝发送不丢字也不重复注入', async () => {
  const consumed = vi.fn();
  await act(() =>
    root.render(
      <StudioAiDrawer
        {...props}
        draftKey="first"
        injectedDraft="打开的提示"
        onDraftConsumed={consumed}
      />
    )
  );
  const node = editor();
  expect(node.textContent).toBe('打开的提示');
  expect(consumed).toHaveBeenCalledOnce();
  typeDraft('继续输入');
  await act(() => root.render(<StudioAiDrawer {...props} {...project} draftKey="first" />));
  expect(editor()).toBe(node);
  expect(editor().textContent).toBe('继续输入');
  props.onSend.mockResolvedValueOnce(false);
  await act(async () => press(editor()));
  expect(editor().textContent).toBe('继续输入');
  await act(async () => press(editor()));
  expect(editor().textContent).toBe('');
});

it.each([true, false])(
  '回执前关闭再打开抽屉，不复活已发内容，也不吞未发草稿（接受：%s）',
  async (accepted) => {
    const pending = Promise.withResolvers<boolean>();
    props.onSend.mockReturnValueOnce(pending.promise);
    const render = (open: boolean, sending: boolean) =>
      act(async () =>
        root.render(
          <DesignWorkbench
            cwd="/test"
            sessionId="a"
            aiOpen={open}
            onToggleAi={vi.fn()}
            sending={sending}
            aiDrawer={<StudioAiDrawer {...props} {...project} sending={sending} />}
          />
        )
      );
    await render(true, false);
    typeDraft('仅发送一次');
    await act(async () => press(editor()));
    await render(false, true);
    expect(host.querySelector('[data-studio-chat]')).toBeNull();
    await render(true, true);
    await act(async () => pending.resolve(accepted));
    await render(true, false);
    expect(editor().textContent).toBe(accepted ? '' : '仅发送一次');
    if (accepted) await act(async () => press(editor()));
    expect(props.onSend).toHaveBeenCalledOnce();
  }
);

it('keeps an image-only draft on a rejected send, restores it after switching, and sends the original bytes once', async () => {
  const image = { data: 'iVBORw0KGgo=', mimeType: 'image/png' };
  const show = (sessionId: string) =>
    act(async () => root.render(<StudioAiDrawer {...props} {...project} sessionId={sessionId} />));
  await show('a');
  expect(host.querySelector('[data-composer-attach]')).toBeTruthy();
  const file = host.querySelector<HTMLInputElement>('[data-slot=composer] input[type=file]')!;
  Object.defineProperty(file, 'files', {
    value: [
      new File([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], 'test.png', { type: 'image/png' }),
    ],
  });
  await act(async () => {
    file.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  });
  expect(host.querySelector('[data-slot=composer] img')).toBeTruthy();
  await show('b');
  expect(host.querySelector('[data-slot=composer] img')).toBeNull();
  await show('a');
  props.onSend.mockResolvedValueOnce(false);
  await act(async () => press(editor()));
  expect(props.onSend).toHaveBeenLastCalledWith('', undefined, [image]);
  expect(host.querySelector('[data-slot=composer] img')).toBeTruthy();
  await act(async () => press(editor()));
  expect(host.querySelector('[data-slot=composer] img')).toBeNull();
});
