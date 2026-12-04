import { describe, expect, it, vi } from 'vitest';
import { createSlipwingWorkflow, type WorkflowEngineOptions } from './slipwingWorkflow';

function fixture(mode: 'background' | 'record' = 'background', allowFinal = false) {
  const release = vi.fn(async () => {});
  const write = vi.fn(async () => true);
  let engineOptions: WorkflowEngineOptions | undefined;
  const createDesktop = vi.fn((options: WorkflowEngineOptions) => {
    engineOptions = options;
    return {
      release,
      desktop: {
        fill: (...args: unknown[]) =>
          options.step('desktop.fill', args[1], async () => {
            options.note('value changed');
            options.warn('verify this write');
            return write();
          }),
        click: async () => write(),
      },
    };
  });
  const workflow = createSlipwingWorkflow(
    {
      createDesktop,
      createPicture: vi.fn(),
      finalWord: (name) => name === 'Send',
      words: ['Send'],
      dir: 'owned-scenes',
    },
    { mode, allowFinal, call: vi.fn() }
  );
  return { workflow, write, release, options: () => engineOptions };
}
describe('官方桌面引擎桥接', () => {
  it('续写约束随原生type投递，不能只在异步回读之前检查', async () => {
    const sent: unknown[] = [];
    let value = '';
    let first = true;
    const workflow = createSlipwingWorkflow(
      {
        createDesktop: (o) => ({
          release: async () => {},
          desktop: {
            value: async () => value,
            type: async (_w, _t, text) => {
              await o.call(['snapshot', '--window-id', 'w-1']);
              const result = await o.call(['--headed', 'type', '@s1:e1', '--stdin'], {
                input: String(text),
              });
              value = String(text);
              return result;
            },
          },
        }),
        createPicture: vi.fn(),
        finalWord: () => undefined,
        words: [],
        dir: 'owned',
      },
      {
        mode: 'record',
        allowFinal: false,
        waitForInput: async () => {},
        typingResumeSafe: async () => true,
        call: async (args, options) => {
          if (args[0] === 'snapshot')
            return {
              snapshot_id: 's1',
              window: { id: 'w-1' },
              tree: { ref_id: '@s1:e1', name: 'Draft' },
            };
          sent.push(options?.resumeTyping);
          if (first) {
            first = false;
            value = 'wat';
            throw Object.assign(new Error('pause'), {
              code: 'INPUT_PAUSED',
              disposition: { delivery: 'delivered_unverified', retry: 'unsafe' },
            });
          }
          return true;
        },
      }
    );
    await workflow.invoke('type', ['w-1', 'Draft', 'watch-A', { at: 'end' }]);
    expect(sent).toEqual([undefined, true]);
  });
  it.each(['partial', 'complete', 'user-edit', 'escape', 'erased', 'keyboard'])(
    '物理活动暂停键入后独立回读再续写：%s',
    async (kind) => {
      let value = 'base:';
      const sent: string[] = [];
      const waitForInput = vi.fn(async () => {
        if (kind === 'user-edit') value += 'USER';
        if (kind === 'erased') value = 'base:';
        if (kind === 'escape') throw new Error('Escape cancelled');
      });
      const workflow = createSlipwingWorkflow(
        {
          createDesktop: () => ({
            release: async () => {},
            desktop: {
              value: async () => value,
              type: async (_window, _field, text) => {
                sent.push(String(text));
                if (sent.length === 1) {
                  value += kind === 'complete' ? String(text) : String(text).slice(0, 3);
                  throw Object.assign(new Error('paused'), {
                    code: 'INPUT_PAUSED',
                    disposition: { delivery: 'delivered_unverified', retry: 'unsafe' },
                  });
                }
                value += String(text);
                return true;
              },
            },
          }),
          createPicture: vi.fn(),
          finalWord: () => undefined,
          words: [],
          dir: 'owned',
        },
        {
          mode: 'record',
          allowFinal: false,
          call: vi.fn(),
          waitForInput,
          typingResumeSafe: async () => kind !== 'keyboard',
        }
      );
      const run = workflow.invoke('type', ['w-1', 'Draft', 'watch-A', { at: 'end' }]);
      if (['user-edit', 'escape', 'erased', 'keyboard'].includes(kind)) {
        await expect(run).rejects.toThrow(kind === 'escape' ? /Escape/ : /changed|uncertain/i);
        expect(sent).toEqual(['watch-A']);
        if (kind === 'user-edit') expect(value).toBe('base:watUSER');
      } else {
        await expect(run).resolves.toMatchObject({
          value: true,
          warnings: [expect.stringMatching(/paus/i)],
        });
        expect(value).toBe('base:watch-A');
        expect(sent).toEqual(kind === 'partial' ? ['watch-A', 'ch-A'] : ['watch-A']);
      }
    }
  );
  it.each(['partial', 'foreign', 'picture'])(
    '在投递前检查真实命中目标，拦截 %s 绕过',
    async (kind) => {
      const call = vi.fn(async (args: string[]) =>
        args[0] === 'snapshot'
          ? {
              snapshot_id: 's1',
              window: { id: 'w-1' },
              tree: { children: [{ ref_id: '@s1:e1', name: 'Send' }] },
            }
          : args[0] === 'ocr'
            ? { matches: [{ text: 'Send', bounds: { x: 0, y: 0, width: 100, height: 100 } }] }
            : {}
      );
      const workflow = createSlipwingWorkflow(
        {
          createDesktop: (o) => ({
            release: async () => {},
            desktop: {
              click: async () => {
                if (kind === 'picture') {
                  await o.call(['ocr', '--image', 'owned.png']);
                  return o.call(['mouse-click', '--post', '--frame', 'owned.png', '--xy', '20,20']);
                }
                await o.call(['snapshot', '--window-id', 'w-1']);
                return o.call(['click', kind === 'foreign' ? '@sforeign:e1' : '@s1:e1']);
              },
            },
          }),
          createPicture: vi.fn(),
          finalWord: (name) => name === 'Send',
          words: ['Send'],
          dir: 'owned-scenes',
        },
        { mode: 'background', allowFinal: false, call }
      );
      await expect(workflow.invoke('click', ['w-1', 'Sen'])).rejects.toThrow(
        kind === 'foreign' ? /ref.*window|window.*ref/i : /FINAL_NOT_ALLOWED/
      );
      expect(
        call.mock.calls.some(([args]) => args[0] === 'click' || args[0] === 'mouse-click')
      ).toBe(false);
    }
  );
  it('运行官方helper并保留步骤、警告和作用域收尾', async () => {
    const f = fixture();
    await expect(f.workflow.invoke('fill', ['w-1', 'Draft', '文字'])).resolves.toMatchObject({
      value: true,
      steps: [expect.stringContaining('value changed')],
      warnings: ['verify this write'],
    });
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(f.release).toHaveBeenCalledTimes(1);
  });
  it('发送动作在调用官方引擎前就拒绝，不能借sequence穿透', async () => {
    const f = fixture();
    await expect(f.workflow.invoke('click', ['w-1', 'Send'])).rejects.toThrow(/FINAL_NOT_ALLOWED/);
    await expect(f.workflow.invoke('sequence', ['w-1', [{ click: 'Send' }]])).rejects.toThrow(
      /FINAL_NOT_ALLOWED/
    );
    expect(f.write).not.toHaveBeenCalled();
  });
  it('record选择真人节奏但不启用随机错字，后台不授予真实输入', async () => {
    const f = fixture('record');
    await f.workflow.invoke('fill', ['w-1', 'Draft', '文字']);
    expect(f.options()?.pace()).toBe('natural');
    expect(f.options()?.typos()).toBe(false);
    expect(f.options()?.inputAllowed()).toBe(true);
    const background = fixture();
    await background.workflow.invoke('fill', ['w-1', 'Draft', '文字']);
    expect(background.options()?.inputAllowed()).toBe(false);
  });
});
