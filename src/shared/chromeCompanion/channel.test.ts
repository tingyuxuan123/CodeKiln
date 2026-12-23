import { expect, it } from 'vitest';
import * as protocol from './protocol';

it('binds protected frames to both peers, extension origin, protocol and receive order', async () => {
  expect(protocol.CHROME_COMPANION_PROTOCOL).toBe(2);
  const { createChannel, hello, parseHello } = await import('./channel');
  const client = hello(),
    server = hello(),
    token = 'a'.repeat(64),
    origin = `chrome-extension://${'a'.repeat(32)}`;
  expect(parseHello({ ...client, protocol: 1 })).toBeNull();
  const ext = await createChannel('extension', token, origin, client, server);
  const host = await createChannel('host', token, origin, client, server);
  const frame = await ext.seal({ text: 'test input' });
  expect(new TextDecoder().decode(frame)).not.toContain('test input');
  expect(await host.open(frame)).toEqual({ text: 'test input' });
  await expect(host.open(frame)).rejects.toThrow();
  await expect(ext.open(frame)).rejects.toThrow();
  for (const other of [
    await createChannel('host', token, origin, client, hello()),
    await createChannel('host', token, origin.replace(/a+$/, 'b'.repeat(32)), client, server),
  ])
    await expect(other.open(frame)).rejects.toThrow();
});
