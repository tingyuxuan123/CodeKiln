import { describe, expect, it } from 'vitest';
import { decodeSlipwingReply, runDesktopProcess } from './slipwingProtocol';

describe('Slipwing process protocol', () => {
  it('保留官方引擎需要的原生错误码与明确的未送达收据，不把它们变成可重发猜测', () => {
    expect(() =>
      decodeSlipwingReply(
        JSON.stringify({
          ok: false,
          error: {
            code: 'ACTION_NOT_SUPPORTED',
            message: 'refused',
            disposition: { delivery: 'not_delivered', retry: 'safe' },
          },
        })
      )
    ).toThrow(
      expect.objectContaining({
        nativeCode: 'ACTION_NOT_SUPPORTED',
        disposition: { delivery: 'not_delivered', retry: 'safe' },
      })
    );
  });
  it('extracts only data from a valid native JSON envelope', () => {
    expect(decodeSlipwingReply('{"ok":true,"command":"list-windows","data":[]}')).toEqual([]);
    expect(() => decodeSlipwingReply('{"ok":true}')).toThrow(/invalid.*JSON/i);
    expect(() => decodeSlipwingReply('{"ok":"true","data":[]}')).toThrow(/invalid.*JSON/i);
  });

  it('does not treat a foreground interruption as a successful dispatch', () => {
    expect(() =>
      decodeSlipwingReply(
        JSON.stringify({
          ok: true,
          data: { after_action: { details: { foreground: { outcome: 'taken' } } } },
        })
      )
    ).toThrow(/foreground.*do not repeat/i);
  });

  it('does not rewrite an unconfirmed click as not sent or retryable', () => {
    expect(() =>
      decodeSlipwingReply(
        JSON.stringify({
          ok: false,
          error: { code: 'CLICK_UNCONFIRMED', message: 'Not confirmed' },
        })
      )
    ).toThrow(/may have been delivered.*do not repeat/i);
  });

  it('takes text through stdin unchanged and never invokes a shell', async () => {
    const text = '中文 $HOME & %PATH%\n第二行';
    await expect(
      runDesktopProcess(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], {
        input: text,
        timeoutMs: 5_000,
      })
    ).resolves.toBe(text);
  });

  it('kills an in-flight child on abort and settles after its output closes', async () => {
    const controller = new AbortController();
    const output = Promise.withResolvers<number>();
    const pending = runDesktopProcess(
      process.execPath,
      ['-e', 'console.log(process.pid); setInterval(() => {}, 1000)'],
      {
        signal: controller.signal,
        timeoutMs: 5_000,
        onOutput: (chunk) => output.resolve(Number(chunk.trim())),
      }
    );
    const received = await Promise.race([output.promise, pending.then(() => -1)]);
    const result = expect(pending).rejects.toThrow('test stop');
    controller.abort(new Error('test stop'));
    await result;
    expect(received).toBeGreaterThan(0);
    expect(() => process.kill(received, 0)).toThrow();
  });
});
