import type { DesignWindowInfo, DesignWindowPromptInput } from '@shared/types/design';
import { expect, it, vi } from 'vitest';
import { createWindowConnection } from './window-connection';

function setup() {
  const api = {
    info: vi.fn(
      async (): Promise<DesignWindowInfo> => ({
        ok: true,
        projectId: 'p',
        sessionId: 's',
        streaming: false,
      })
    ),
    prompt: vi.fn(async (_input: DesignWindowPromptInput) => ({ status: 'sent' as const })),
    showChat: vi.fn(async () => ({ ok: true as const })),
  };
  const attach = vi.fn(async (_info: DesignWindowInfo) => {});
  return { api, attach, connection: createWindowConnection(api, attach) };
}

it('registers the owning canvas before the first sends, without creating or sending twice', async () => {
  const { api, attach, connection } = setup();
  const ready = Promise.withResolvers<void>();
  attach.mockReturnValue(ready.promise);
  const send = connection.send('one');
  const reveal = connection.showChat();
  await vi.waitFor(() => expect(attach).toHaveBeenCalledOnce());
  expect(api.prompt.mock.calls).toEqual([[{ connect: true }]]);
  expect(api.showChat).not.toHaveBeenCalled();
  ready.resolve();
  await Promise.all([send, reveal]);
  expect(api.prompt.mock.calls).toEqual([
    [{ connect: true }],
    [{ text: 'one', expectedSessionId: 's' }],
  ]);
  expect(api.showChat).toHaveBeenCalledOnce();
  await connection.send('two');
  expect(api.prompt).toHaveBeenLastCalledWith({ text: 'two', expectedSessionId: 's' });
  expect(attach).toHaveBeenCalledOnce();
});

it('pins image-only submissions and changes to the runtime owner, without passing editor-local ids', async () => {
  const { api, connection } = setup();
  const change = { kind: 'reasoning', enabled: true } as const;
  await connection.configure(change);
  expect(api.prompt.mock.calls).toEqual([
    [{ connect: true }],
    [{ configure: change, expectedSessionId: 's' }],
  ]);
  const image = { data: 'iVBORw0KGgo=', mimeType: 'image/png' };
  await connection.send('', false, [{ ...image, id: 'not on wire' }]);
  expect(api.prompt).toHaveBeenLastCalledWith({
    text: '',
    expectedSessionId: 's',
    images: [image],
  });
  const wait = Promise.withResolvers<{ status: 'sent' }>();
  api.prompt.mockReturnValueOnce(wait.promise);
  const task = connection.configure({ kind: 'thinking', level: 'high' });
  await expect(connection.change('b')).rejects.toThrow();
  await expect(connection.send('late')).rejects.toThrow();
  wait.resolve({ status: 'sent' });
  await task;
});

it('only transmits a draft-presence flag when switching away with unsent text, never the draft itself', async () => {
  const { api, connection } = setup();
  await connection.attach(await api.info());
  api.info.mockResolvedValueOnce({ ok: true, projectId: 'p', sessionId: 'b', streaming: false });
  await connection.change('b', true);
  expect(api.prompt).toHaveBeenCalledExactlyOnceWith({
    connect: true,
    selectSessionId: 'b',
    expectedSessionId: 's',
    keepDraft: true,
  });
  api.info.mockResolvedValueOnce({ ok: true, projectId: 'p', sessionId: 'c', streaming: false });
  await connection.change(undefined, true);
  expect(api.prompt).toHaveBeenLastCalledWith({
    connect: true,
    newChat: true,
    expectedSessionId: 'b',
    keepDraft: true,
  });
});

it('explicit AI launch reserves a new chat while a draft never sends a user turn', async () => {
  const { api, connection } = setup();
  await connection.ensure(true);
  expect(api.prompt.mock.calls).toEqual([[{ connect: true, newChat: true }]]);
  await connection.send('brief');
  expect(api.prompt.mock.calls).toEqual([
    [{ connect: true, newChat: true }],
    [{ text: 'brief', expectedSessionId: 's' }],
  ]);
});

it('does not send or reveal when binding failed or the owner disappeared; a manual retry can connect', async () => {
  const { api, connection } = setup();
  api.info.mockResolvedValueOnce({ ok: true, sessionId: null, projectId: 'p', streaming: false });
  await expect(connection.send('late')).rejects.toThrow();
  expect(api.prompt.mock.calls).toEqual([[{ connect: true }]]);
  await connection.send('retry');
  expect(api.prompt.mock.calls).toEqual([
    [{ connect: true }],
    [{ connect: true }],
    [{ text: 'retry', expectedSessionId: 's' }],
  ]);
});

it('already bound Code windows never request a second binding', async () => {
  const { api, connection } = setup();
  await connection.attach({ ok: true, sessionId: 's', streaming: true });
  await connection.send('hello');
  expect(api.prompt.mock.calls).toEqual([[{ text: 'hello' }]]);
  await expect(
    connection.attach({ ok: true, sessionId: 'other', streaming: true })
  ).rejects.toThrow();
});

it('a transient registration failure retries only that committed owner; never starts a second chat', async () => {
  const { api, attach, connection } = setup();
  attach.mockRejectedValueOnce(new Error('registration unavailable'));
  await expect(connection.send('first')).rejects.toThrow();
  expect(api.prompt).toHaveBeenCalledExactlyOnceWith({ connect: true });
  await connection.send('second');
  expect(api.prompt.mock.calls).toEqual([
    [{ connect: true }],
    [{ text: 'second', expectedSessionId: 's' }],
  ]);
  expect(attach).toHaveBeenCalledTimes(2);
});

it('rejects simultaneous sends while re-registering a new owner, pins future prompts and stops to that owner', async () => {
  const { api, attach, connection } = setup();
  await connection.attach(await api.info());
  const ready = Promise.withResolvers<void>();
  attach.mockReturnValueOnce(ready.promise);
  api.info.mockResolvedValueOnce({ ok: true, sessionId: 'b', projectId: 'p', streaming: false });
  const task = connection.change('b');
  await vi.waitFor(() => expect(attach).toHaveBeenCalledTimes(2));
  expect(api.prompt).toHaveBeenCalledExactlyOnceWith({
    connect: true,
    selectSessionId: 'b',
    expectedSessionId: 's',
  });
  await expect(connection.send('late')).rejects.toThrow();
  await expect(connection.change()).rejects.toThrow();
  await expect(connection.stop(42)).rejects.toThrow();
  ready.resolve();
  await task;
  await connection.send('current');
  expect(api.prompt).toHaveBeenLastCalledWith({ text: 'current', expectedSessionId: 'b' });
  await connection.stop(42);
  expect(api.prompt).toHaveBeenLastCalledWith({
    stop: true,
    expectedSessionId: 'b',
    runStartedAt: 42,
  });
  api.info.mockResolvedValueOnce({
    ok: true,
    sessionId: 'fresh',
    projectId: 'p',
    streaming: false,
  });
  await connection.change();
  expect(api.prompt).toHaveBeenLastCalledWith({
    connect: true,
    newChat: true,
    expectedSessionId: 'b',
  });
});

it('fails closed for a stale handshake; never silently reuses the old owner or registers the wrong project', async () => {
  const { api, attach, connection } = setup();
  await connection.attach(await api.info());
  api.info.mockResolvedValue({ ok: true, sessionId: 'b', projectId: 'q', streaming: false });
  await expect(connection.change('b')).rejects.toThrow();
  await expect(connection.send('unknown owner')).rejects.toThrow();
  expect(attach).toHaveBeenCalledOnce();
  expect(api.prompt).toHaveBeenCalledOnce();
});

it('Code pop-outs do not rebind and an in-flight send prevents a project switch', async () => {
  const { api, connection } = setup();
  await connection.attach({ ok: true, sessionId: 'code', streaming: false });
  await expect(connection.change('b')).rejects.toThrow();
  expect(api.prompt).not.toHaveBeenCalled();
  const project = setup();
  await project.connection.attach(await project.api.info());
  const waiting = Promise.withResolvers<{ status: 'sent' }>();
  project.api.prompt.mockReturnValueOnce(waiting.promise);
  const task = project.connection.send('current');
  await expect(project.connection.change('b')).rejects.toThrow();
  waiting.resolve({ status: 'sent' });
  await task;
});
