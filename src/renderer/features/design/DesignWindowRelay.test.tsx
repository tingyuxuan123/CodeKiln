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
  configure: vi.fn(),
  controls: vi.fn(() => ({ providerId: 'current', model: 'resolved' })),
  abort: vi.fn(async () => {}),
  push: vi.fn(async (_: DesignWindowState) => ({ ok: true })),
  respond: vi.fn(async () => ({ ok: true })),
}));
vi.mock('./host/studio-host', () => ({ projectWindowSession: relay.project }));
vi.mock('./host/main-host', () => ({
  deliverDesignPrompt: relay.deliver,
  prepareDesignChatChange: relay.configure,
  designChatControls: relay.controls,
  watchDesignChatModels: (refresh: () => void) => {
    refreshModels = refresh;
    return () => {};
  },
}));
vi.mock('@/stores/sessions', () => ({
  get useSessionsStore() {
    return store;
  },
}));
const store = createStore<{
  conversations: Record<string, unknown>;
  acquireObservation: typeof relay.observe;
  abort: typeof relay.abort;
}>(() => ({
  conversations: {},
  acquireObservation: relay.observe,
  abort: relay.abort,
}));
let root: Root;
let refreshModels: () => void;
let request: (input: DesignWindowPromptRequest) => void;
let draftChange: (ids: string[], active?: string[]) => void;
const initial = {
  id: 'A',
  projectId: 'p',
  started: true,
  runStartedAt: 123,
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
      draftSessions: async () => [],
      onDraftsChanged: (fn: typeof draftChange) => {
        draftChange = fn;
        return () => {};
      },
      onChanged: () => () => {},
      pushState: relay.push,
      onPromptRequest: (fn: typeof request) => {
        request = fn;
        return () => {};
      },
      respondPrompt: relay.respond,
    },
  });
  store.setState({
    conversations: { A: initial, B: { ...initial, id: 'B', projectId: 'q', title: 'private' } },
  });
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
  expect(relay.push.mock.calls[0][0].chat?.messages).toEqual([
    { role: 'user', text: '你好', key: '0:0' },
  ]);
  expect(relay.push.mock.calls[0][0].chat).toMatchObject({
    providerId: 'current',
    model: 'resolved',
  });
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

it('flushes model changes immediately and refreshes after credential hydration without requiring a token', async () => {
  relay.push.mockClear();
  relay.controls.mockReturnValueOnce({ providerId: 'oauth', model: 'authenticated' });
  await act(() => refreshModels());
  expect(relay.push.mock.calls[0][0].chat).toMatchObject({
    providerId: 'oauth',
    model: 'authenticated',
  });
  relay.controls.mockReturnValueOnce({ providerId: 'provider', model: 'chosen' });
  await act(() =>
    store.setState({
      conversations: { A: { ...initial, lastProviderId: 'provider', lastModelId: 'chosen' } },
    })
  );
  expect(relay.push.mock.calls.at(-1)?.[0].chat).toMatchObject({
    providerId: 'provider',
    model: 'chosen',
  });
});

it('only applies a prepared model change after final owner validation; forwards inline image-only prompts separately', async () => {
  const base = { sessionId: 'A', projectId: 'p', text: '', skipIfStreaming: false };
  const configure = { kind: 'model' as const, providerId: 'pid', modelId: 'model' };
  const apply = vi.fn();
  relay.project.mockResolvedValueOnce('A');
  relay.configure.mockResolvedValue(apply);
  await act(async () => request({ ...base, requestId: 'config', configure }));
  expect(relay.configure).toHaveBeenCalledWith('A', configure);
  expect(apply).toHaveBeenCalledOnce();
  expect(relay.deliver).not.toHaveBeenCalled();
  expect(relay.respond).toHaveBeenCalledWith({ requestId: 'config', status: 'sent' });
  relay.project.mockRejectedValueOnce(new Error('owner changed'));
  await act(async () => request({ ...base, requestId: 'stale', configure }));
  expect(apply).toHaveBeenCalledOnce();
  expect(relay.respond).toHaveBeenCalledWith(
    expect.objectContaining({ requestId: 'stale', status: 'failed' })
  );
  relay.project.mockResolvedValueOnce('A');
  relay.deliver.mockResolvedValueOnce({ status: 'sent' });
  const images = [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }];
  await act(async () => request({ ...base, requestId: 'image', images }));
  expect(relay.deliver).toHaveBeenCalledExactlyOnceWith('A', '', false, images, 'caller');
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

it('retains hidden unsent roots separately from the active relay until restored, discarded or closed, without leaking across windows', async () => {
  const releaseActiveA = relay.observe.mock.results[0].value;
  await act(() => {
    draftChange(['A']);
    useDesignWindows.setState({ sessions: ['B'] });
  });
  expect(releaseActiveA).toHaveBeenCalledOnce();
  expect(relay.observe.mock.calls.filter(([id]) => id === 'A')).toHaveLength(2);
  const keepA = relay.observe.mock.results[1].value;
  expect(keepA).not.toHaveBeenCalled();
  relay.push.mockClear();
  update('unsent root remains hidden');
  await vi.advanceTimersByTimeAsync(250);
  expect(relay.push.mock.calls.some(([event]) => event.sessionId === 'A')).toBe(false);
  await act(() => draftChange(['A', 'C']));
  const keepC = relay.observe.mock.results.at(-1)!.value;
  await act(() => {
    draftChange(['C'], ['A']);
    useDesignWindows.setState({ sessions: ['A'] });
  });
  expect(keepA).toHaveBeenCalledOnce();
  expect(keepA.mock.invocationCallOrder[0]).toBeGreaterThan(
    relay.observe.mock.invocationCallOrder.at(-1)!
  );
  expect(keepC).not.toHaveBeenCalled();
  await act(() => draftChange([]));
  expect(keepC).toHaveBeenCalledOnce();
  await act(() => draftChange(['B']));
  const keepB = relay.observe.mock.results.at(-1)!.value;
  await act(() => root.render(null));
  expect(keepB).toHaveBeenCalledOnce();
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
    request({ ...input, sessionId: 'A', requestId: 'second', text: 'edit', skipIfStreaming: false })
  );
  expect(relay.deliver).toHaveBeenCalledExactlyOnceWith('A', 'edit', false, undefined, 'caller');
  expect(relay.respond).toHaveBeenLastCalledWith({ requestId: 'second', status: 'queued' });
});

it('a stop only reaches the verified live run, never a successor or foreground session', async () => {
  const action = {
    stop: true as const,
    requestId: 'stop',
    sessionId: 'A',
    projectId: 'p',
    runStartedAt: 123,
    text: '',
    skipIfStreaming: false,
  };
  relay.project.mockResolvedValue('A');
  await act(async () => request(action));
  expect(relay.abort).toHaveBeenCalledExactlyOnceWith('A');
  expect(relay.respond).toHaveBeenLastCalledWith({ requestId: 'stop', status: 'sent' });
  await act(async () => request({ ...action, requestId: 'stale', runStartedAt: 122 }));
  expect(relay.respond).toHaveBeenLastCalledWith(
    expect.objectContaining({ requestId: 'stale', status: 'failed' })
  );
  expect(relay.abort).toHaveBeenCalledOnce();
  expect(relay.deliver).not.toHaveBeenCalled();
});

it('projects other eligible idle roots, updates titles without owner activity, never leaks other projects, worktrees or busy chats', async () => {
  const add = (title: string) =>
    store.setState({
      conversations: {
        A: initial,
        B: { id: 'B', projectId: 'q', title: 'foreign' },
        C: { id: 'C', projectId: 'p', title },
        D: { id: 'D', projectId: 'p', title: 'nested', worktree: { path: 'private' } },
        E: { ...initial, id: 'E', title: 'busy' },
        F: { id: 'F', projectId: 'p', title: 'child', parentId: 'A' },
      },
    });
  add('next');
  await vi.advanceTimersByTimeAsync(250);
  expect(relay.push.mock.calls.at(-1)?.[0].chat).toMatchObject({
    runStartedAt: 123,
    sessions: [
      { id: 'A', title: 'A' },
      { id: 'C', title: 'next' },
    ],
  });
  add('renamed');
  await vi.advanceTimersByTimeAsync(250);
  expect(relay.push.mock.calls.at(-1)?.[0].chat?.sessions).toEqual([
    { id: 'A', title: 'A' },
    { id: 'C', title: 'renamed' },
  ]);
});
