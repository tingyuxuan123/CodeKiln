import { formatAxTree } from '@shared/computer/axTree';
import { describe, expect, it, vi } from 'vitest';
import { SlipwingDesktopBackend, type SlipwingDriver } from './slipwingDesktop';
import { SlipwingInputSession } from './slipwingInput';

const target = 'w-8373';
const windowInfo = {
  id: target,
  app_name: 'Fixture Editor',
  title: 'Typing target',
  pid: 123,
  process_instance: 'fixture-generation',
  bounds: { x: 100, y: 150, width: 600, height: 400 },
  is_focused: false,
  visible: true,
};

function fixture(minimized = false) {
  const events: string[] = [];
  const driver = {
    execute: vi.fn<SlipwingDriver['execute']>(async (args) => {
      if (args[0] === 'list-windows') return [{ ...windowInfo, minimized }];
      if (args[0] === 'snapshot') {
        return {
          snapshot_id: 'sfabc123',
          tree: { role: 'window', children: [{ role: 'textfield', name: 'Draft', ref_id: 'e2' }] },
        };
      }
      if (args[0] === 'get') return { value: args.at(-1) === 'title' ? 'Draft' : null };
      if (args[0] === 'set-value') return { disposition: { delivery: 'delivered_verified' } };
      return { disposition: { delivery: 'delivered_unverified' } };
    }),
    showBehind: vi.fn(async () => {
      events.push('restore');
      minimized = false;
      return { state: 'restored', foreground_kept: true };
    }),
    minimizeBehind: vi.fn(async () => {
      events.push('minimize');
      minimized = true;
      return { windows: [{ hwnd: '8373', state: 'minimized' }], foreground_kept: true };
    }),
    withFrame: vi.fn(),
    resize: vi.fn(),
  } satisfies SlipwingDriver;
  const backend = new SlipwingDesktopBackend(() => driver);
  return { backend, driver, events };
}

describe('Windows Slipwing DesktopBackend', () => {
  it('前台命令用标记监控，run 收尾释放；不把当前原生命令取消变成整个run取消', async () => {
    const { backend, driver } = fixture();
    const close = vi.fn(async () => {});
    const monitor = new SlipwingInputSession({ close });
    const createInputSession = vi.fn(async () => monitor);
    Object.assign(driver, { createInputSession });
    driver.execute.mockImplementation(async (args) =>
      args[0] === 'list-windows'
        ? [{ ...windowInfo, is_focused: true }]
        : { disposition: { delivery: 'delivered_verified' } }
    );
    const controller = new AbortController();
    const scoped = backend.forRun({ signal: controller.signal, readOnly: false, mode: 'record' });
    await scoped.typeText(target, 'typed-once', { delivery: 'foreground' });
    expect(createInputSession).toHaveBeenCalledTimes(1);
    expect(driver.execute.mock.calls.find(([args]) => args.includes('type'))?.[0]).toContain(
      '--when-idle'
    );
    expect(controller.signal.aborted).toBe(false);
    await scoped.endRun();
    expect(close).toHaveBeenCalledTimes(1);
  });
  it('没有原生物理输入检测时前台输入 fail closed，不回退到注入计时猜测', async () => {
    const { backend, driver } = fixture();
    driver.execute.mockImplementation(async (args) =>
      args[0] === 'list-windows'
        ? [{ ...windowInfo, is_focused: true }]
        : { disposition: { delivery: 'delivered_verified' } }
    );
    const scoped = backend.forRun({
      signal: new AbortController().signal,
      readOnly: false,
      mode: 'record',
    });
    await expect(
      scoped.typeText(target, 'must-not-send', { delivery: 'foreground' })
    ).rejects.toThrow(/input.*monitor|input.*guard/i);
    expect(driver.execute.mock.calls.some(([args]) => args.includes('--headed'))).toBe(false);
  });
  it('未确认的 AX 写入不报告成功，也不自动重发', async () => {
    const { backend, driver } = fixture();
    const field = (await backend.axQuery(target, { title: 'Draft' }))[0];
    // withWindow first checks the owner, then dispatches the write.
    driver.execute.mockReset();
    driver.execute.mockImplementation(async (args) =>
      args[0] === 'list-windows'
        ? [windowInfo]
        : { disposition: { delivery: 'delivered_unverified' } }
    );
    await expect(backend.axSetValue(field.ref, '一次')).rejects.toThrow(/do not repeat/i);
    expect(driver.execute.mock.calls.filter(([args]) => args[0] === 'set-value')).toHaveLength(1);
  });

  it('保留 Slipwing 没有动作 ref 的窗口标题与静态状态文字', async () => {
    const { backend, driver } = fixture();
    driver.execute.mockResolvedValueOnce({
      snapshot_id: 'sreadable',
      tree: {
        role: 'window',
        name: 'Acceptance',
        children: [
          { role: 'statictext', name: 'Accepted test clicks: 1' },
          { role: 'button', name: 'Click', ref_id: 'e1' },
        ],
      },
    });
    const nodes = await backend.axSnapshot(target);
    expect(nodes[0]).toMatchObject({ role: 'AXWindow', title: 'Acceptance' });
    expect(nodes[0].children).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'AXStaticText',
          title: 'Accepted test clicks: 1',
          ref: '',
        }),
        expect.objectContaining({
          role: 'AXButton',
          title: 'Click',
          ref: expect.stringMatching(/^e\d+$/),
        }),
      ])
    );
    expect(formatAxTree(nodes)).toContain('AXStaticText title="Accepted test clicks: 1"');
    expect(formatAxTree(nodes)).not.toContain('[ref=]');
  });
  it('uses the text-only native clipboard commands, with no shell or file arguments', async () => {
    const { backend, driver } = fixture();
    driver.execute.mockResolvedValueOnce({ type: 'text', text: '文本' });
    await expect(backend.clipboardRead()).resolves.toBe('文本');
    await backend.clipboardWrite('中文');
    expect(driver.execute.mock.calls).toEqual([
      [['clipboard-get', '--format', 'text'], expect.any(Object)],
      [['--headed', 'clipboard-set', '--stdin'], expect.objectContaining({ input: '中文' })],
    ]);
  });

  it('uses posted UTF-8 text and never silently uses headed typing', async () => {
    const { backend, driver } = fixture();
    expect(await backend.capabilities()).toMatchObject({
      platform: 'win32',
      backgroundInput: true,
    });
    await expect(backend.typeText(target, '中文')).resolves.toMatchObject({
      note: expect.stringMatching(/verify/i),
    });
    expect(driver.execute).toHaveBeenLastCalledWith(
      ['type', '--window-id', target, '--post', '--stdin'],
      expect.objectContaining({ input: '中文' })
    );
    driver.execute.mockClear();
    await expect(backend.typeText(target, 'one\ntwo')).rejects.toThrow(/line break/i);
    await expect(backend.keyChord(target, ['Enter'])).rejects.toThrow(/background/i);
    expect(driver.execute).not.toHaveBeenCalled();
  });

  it('routes AX writes to the qualified upstream ref and re-minimizes the target', async () => {
    const { backend, driver, events } = fixture(true);
    const field = (await backend.axQuery(target, { title: 'Draft' }))[0];
    expect(field.role).toBe('AXTextField');
    expect(field.ref).toMatch(/^e\d+$/);
    await backend.axSetValue(field.ref, '测试');
    expect(driver.execute.mock.calls).toContainEqual([
      ['set-value', '@sfabc123:e2', '--stdin'],
      expect.objectContaining({ input: '测试' }),
    ]);
    expect(events).toEqual(['restore', 'minimize']);
  });

  it('forwards abort to the active action and re-minimizes even after abort', async () => {
    const { backend, driver, events } = fixture(true);
    const controller = new AbortController();
    const entered = Promise.withResolvers<void>();
    const execute = driver.execute.getMockImplementation();
    driver.execute.mockImplementation((args, options) => {
      if (args[0] !== 'type') return execute!(args, options);
      events.push('type');
      entered.resolve();
      return new Promise((_, reject) => {
        options.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
          once: true,
        });
      });
    });
    const scoped = backend.forRun({ signal: controller.signal, readOnly: false });
    const typing = scoped.typeText(target, 'interrupted');
    const stopped = expect(typing).rejects.toThrow('user cancelled');
    await entered.promise;
    controller.abort(new Error('user cancelled'));
    await stopped;
    expect(events).toEqual(['restore', 'type', 'minimize']);
    await expect(scoped.typeText(target, 'must not start')).rejects.toThrow('user cancelled');
    expect(events).toEqual(['restore', 'type', 'minimize']);
  });

  it('read_only does not restore a minimized window to get pixels', async () => {
    const { backend, driver } = fixture(true);
    const scoped = backend.forRun({ signal: new AbortController().signal, readOnly: true });
    await expect(scoped.capture(target, 1000, 1000)).rejects.toThrow(/read-only/i);
    expect(driver.showBehind).not.toHaveBeenCalled();
  });

  it('waits for an in-flight restore to report ownership, then cleans up without sending input', async () => {
    const { backend, driver, events } = fixture(true);
    const controller = new AbortController();
    const entered = Promise.withResolvers<void>();
    const finishRestore = Promise.withResolvers<void>();
    const show = driver.showBehind.getMockImplementation();
    driver.showBehind.mockImplementationOnce(async () => {
      entered.resolve();
      await finishRestore.promise;
      return show!();
    });
    const scoped = backend.forRun({ signal: controller.signal, readOnly: false });
    const pending = scoped.typeText(target, 'must not be sent');
    const stopped = expect(pending).rejects.toThrow('restore cancelled');
    await entered.promise;
    controller.abort(new Error('restore cancelled'));
    expect(driver.minimizeBehind).not.toHaveBeenCalled();
    finishRestore.resolve();
    await stopped;
    expect(events).toEqual(['restore', 'minimize']);
    expect(driver.execute.mock.calls.map(([args]) => args[0])).not.toContain('type');
  });

  it('keeps coordinate input tied to the observed window and original Slipwing frame', async () => {
    const { backend, driver } = fixture();
    const png = Buffer.alloc(33);
    Buffer.from('89504e470d0a1a0a', 'hex').copy(png);
    png.writeUInt32BE(600, 16);
    png.writeUInt32BE(400, 20);
    const execute = driver.execute.getMockImplementation();
    driver.execute.mockImplementation((args, context) =>
      args[0] === 'screenshot'
        ? Promise.resolve({
            format: 'png',
            width: 600,
            height: 400,
            data: png.toString('base64'),
            scale_factor: 1,
          })
        : execute!(args, context)
    );
    driver.resize.mockReturnValue(png);
    driver.withFrame.mockImplementation(
      async (_png, _token, use: (file: string) => Promise<unknown>) => use('private.png')
    );
    const frame = await backend.capture(target, 300, 200);
    await expect(backend.click(target, 115, 162)).rejects.toThrow(/screenshot/i);
    await expect(
      backend.click(target, 115, 162, { pointerFrame: frame.pointerFrame })
    ).resolves.toMatchObject({ via: 'synthetic' });
    expect(driver.withFrame.mock.calls[0][0]).toEqual(png);
    expect(driver.execute).toHaveBeenLastCalledWith(
      [
        'mouse-click',
        '--frame',
        'private.png',
        '--xy=15,12',
        '--post',
        '--button=left',
        '--count=1',
      ],
      expect.any(Object)
    );
  });
});
