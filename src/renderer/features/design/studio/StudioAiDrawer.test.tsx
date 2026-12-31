import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StudioAiDrawer } from './StudioAiDrawer';

let host: HTMLDivElement;
let root: Root;
const props = {
  chat: null,
  streaming: false,
  draft: '  调整字号  ',
  onDraftChange: vi.fn(),
  onClose: vi.fn(),
  onOpenConversation: vi.fn(),
  onSend: vi.fn(async () => {}),
  sending: false,
};
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
function press(input: HTMLTextAreaElement, options: KeyboardEventInit = {}) {
  input.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options })
  );
}
it('unbound first send respects IME, Shift+Enter and pending input, failed sends keep the controlled draft', async () => {
  props.onSend.mockRejectedValueOnce(new Error('offline'));
  await act(() => root.render(<StudioAiDrawer {...props} />));
  const input = host.querySelector('textarea')!;
  expect(input.value).toBe(props.draft);
  act(() => {
    press(input, { isComposing: true });
    press(input, { shiftKey: true });
  });
  expect(props.onSend).not.toHaveBeenCalled();
  await act(async () => {
    press(input);
    press(input);
  });
  expect(props.onSend).toHaveBeenCalledExactlyOnceWith('调整字号');
  expect(props.onDraftChange).not.toHaveBeenCalled();
  await act(() => root.render(<StudioAiDrawer {...props} sending error="offline" />));
  expect(host.querySelector('[role=alert]')?.textContent).toContain('offline');
  expect(input.value).toBe(props.draft);
  act(() => press(input));
  expect(props.onSend).toHaveBeenCalledOnce();
  act(() => host.querySelector<HTMLButtonElement>('[data-studio-open-conversation]')!.click());
  expect(props.onOpenConversation).toHaveBeenCalledOnce();
});
it('renders the projected thread as inert text, exposes the model and hands attention off to the full conversation', async () => {
  await act(() =>
    root.render(
      <StudioAiDrawer
        {...props}
        chat={{
          title: '移动布局',
          model: 'model-alpha',
          needsAttention: true,
          messages: [
            { role: 'user', text: '调整字号' },
            { role: 'tool', text: 'vetd_create' },
            { role: 'assistant', text: '<img src="hidden" />' },
          ],
        }}
        streaming
      />
    )
  );
  expect(host.textContent).toContain('移动布局');
  expect(host.textContent).toContain('model-alpha');
  const thread = host.querySelector('[role=log]')!;
  expect(thread.textContent).toContain('调整字号');
  expect(thread.textContent).toContain('vetd_create');
  expect(thread.textContent).toContain('<img');
  expect(host.querySelector('img')).toBeNull();
  act(() => host.querySelector<HTMLButtonElement>('[data-studio-attention]')!.click());
  expect(props.onOpenConversation).toHaveBeenCalledOnce();
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="收起设计对话"]')!.click());
  expect(props.onClose).toHaveBeenCalledOnce();
});
