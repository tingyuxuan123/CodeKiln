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
  expect(api.prompt.mock.calls).toEqual([[{ connect: true }], [{ text: 'one' }]]);
  expect(api.showChat).toHaveBeenCalledOnce();
  await connection.send('two');
  expect(api.prompt).toHaveBeenLastCalledWith({ text: 'two' });
  expect(attach).toHaveBeenCalledOnce();
});

it('explicit AI launch reserves a new chat while a draft never sends a user turn', async () => {
  const { api, connection } = setup();
  await connection.ensure(true);
  expect(api.prompt.mock.calls).toEqual([[{ connect: true, newChat: true }]]);
  await connection.send('brief');
  expect(api.prompt.mock.calls).toEqual([[{ connect: true, newChat: true }], [{ text: 'brief' }]]);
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
    [{ text: 'retry' }],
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
