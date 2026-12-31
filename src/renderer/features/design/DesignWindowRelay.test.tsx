import type { DesignWindowPromptRequest, DesignWindowState } from '@shared/types/design';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createStore } from 'zustand';
import { DesignWindowRelay } from './DesignWindowRelay';
import { useDesignWindows } from './host/design-windows';

const relay = vi.hoisted(() => ({
  observe: vi.fn((_id: string, _options: { root: true }) => vi.fn()),
  project: vi.fn(),
  deliver: vi.fn(),
  push: vi.fn(async (_: DesignWindowState) => ({ ok: true })),
  respond: vi.fn(async () => ({ ok: true })),
}));
vi.mock('./host/studio-host', () => ({ projectWindowSession: relay.project }));
vi.mock('./host/main-host', () => ({ deliverDesignPrompt: relay.deliver }));
vi.mock('@/stores/sessions', () => ({
  get useSessionsStore() {
    return store;
  },
}));
const store = createStore<{
  conversations: Record<string, unknown>;
  acquireObservation: typeof relay.observe;
}>(() => ({
  conversations: {},
  acquireObservation: relay.observe,
}));
let root: Root;
let request: (input: DesignWindowPromptRequest) => void;
const initial = {
  title: 'A',
  status: 'running',
  messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }],
};
function update(text: string, status = 'running') {
  store.setState({
    conversations: {
      A: {
        ...initial,
        status,
        messages: [...initial.messages, { role: 'assistant', content: [{ type: 'text', text }] }],
      },
    },
  });
}
beforeEach(async () => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', {
    designWindow: {
      list: async () => ['A'],
      onChanged: () => () => {},
      pushState: relay.push,
      onPromptRequest: (fn: typeof request) => {
        request = fn;
        return () => {};
      },
      respondPrompt: relay.respond,
    },
  });
  store.setState({ conversations: { A: initial, B: { ...initial, title: 'private' } } });
  useDesignWindows.setState({ sessions: [] });
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<DesignWindowRelay />));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('pushes only bound chats, coalesces streaming deltas, deduplicates projections and flushes the final message', async () => {
  expect(relay.push.mock.calls.map(([s]) => s.sessionId)).toEqual(['A']);
  expect(relay.push.mock.calls[0][0].chat?.messages).toEqual([{ role: 'user', text: '你好' }]);
  relay.push.mockClear();
  for (let i = 0; i < 90; i++) update(`token ${i}`);
  expect(relay.push).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(250);
  expect(relay.push).toHaveBeenCalledOnce();
  expect(relay.push.mock.calls[0][0].chat?.messages.at(-1)?.text).toBe('token 89');
  update('token 89');
  await vi.advanceTimersByTimeAsync(300);
  expect(relay.push).toHaveBeenCalledOnce();
  update('almost');
  update('finished', 'idle');
  expect(relay.push.mock.calls.at(-1)?.[0]).toMatchObject({
    streaming: false,
    chat: { messages: [{ text: '你好' }, { text: 'finished' }] },
  });
  await vi.advanceTimersByTimeAsync(300);
  expect(relay.push).toHaveBeenCalledTimes(2);
});

it('observes only newly bound roots, retaining other leases through window-list changes until close or unmount', async () => {
  expect(relay.observe).toHaveBeenCalledExactlyOnceWith('A', { root: true });
  const releaseA = relay.observe.mock.results[0].value;
  update('hello');
  await act(() => useDesignWindows.setState({ sessions: ['A', 'B'] }));
  const releaseB = relay.observe.mock.results[1].value;
  await act(() => useDesignWindows.setState({ sessions: ['B', 'A'] }));
  expect(relay.observe.mock.calls).toEqual([
    ['A', { root: true }],
    ['B', { root: true }],
  ]);
  expect(releaseA).not.toHaveBeenCalled();
  expect(releaseB).not.toHaveBeenCalled();
  await act(() => useDesignWindows.setState({ sessions: ['B'] }));
  expect(releaseA).toHaveBeenCalledOnce();
  expect(releaseB).not.toHaveBeenCalled();
  await act(() => root.render(null));
  expect(releaseA).toHaveBeenCalledOnce();
  expect(releaseB).toHaveBeenCalledOnce();
});

it('preserves immediate tool activity, and drops queued transcript updates once the window closes', async () => {
  relay.push.mockClear();
  update('writing…');
  const messages = [
    ...initial.messages,
    {
      role: 'assistant',
      content: [
        {
          type: 'toolCall',
          id: 'edit-1',
          name: 'edit',
          arguments: { path: 'demo.tsx', raw: 'private' },
        },
      ],
    },
  ];
  store.setState({ conversations: { A: { ...initial, messages } } });
  expect(relay.push.mock.calls[0][0].events[0]).toMatchObject({
    type: 'tool-call-args',
    toolName: 'edit',
    args: { path: 'demo.tsx' },
  });
  store.setState({
    conversations: {
      A: {
        ...initial,
        messages: [...messages, { role: 'toolResult', toolCallId: 'edit-1', content: [] }],
      },
    },
  });
  expect(relay.push.mock.calls[1][0].events[0]).toMatchObject({
    type: 'tool-call-end',
    toolName: 'edit',
  });
  await act(() => useDesignWindows.setState({ sessions: [] }));
  await vi.advanceTimersByTimeAsync(300);
  expect(relay.push).toHaveBeenCalledTimes(2);
});

it('connect acknowledges binding without sending an empty message; ordinary prompts still send', async () => {
  const input = {
    requestId: 'first',
    sessionId: null,
    projectId: 'p',
    text: '',
    skipIfStreaming: true,
  };
  const deferred = Promise.withResolvers<string>();
  relay.project.mockReturnValueOnce(deferred.promise);
  request({ ...input, connect: true });
  expect(relay.respond).not.toHaveBeenCalled();
  await act(async () => deferred.resolve('A'));
  expect(relay.respond).toHaveBeenCalledWith({ requestId: 'first', status: 'sent' });
  expect(relay.deliver).not.toHaveBeenCalled();
  relay.project.mockResolvedValueOnce('A');
  relay.deliver.mockResolvedValueOnce({ status: 'queued' });
  await act(async () =>
    request({ ...input, requestId: 'second', text: 'edit', skipIfStreaming: false })
  );
  expect(relay.deliver).toHaveBeenCalledExactlyOnceWith('A', 'edit', false);
  expect(relay.respond).toHaveBeenLastCalledWith({ requestId: 'second', status: 'queued' });
});
