import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  inputGuardEvent,
  inputGuardScript,
  remainingTypedText,
  SlipwingInputSession,
} from './slipwingInput';

describe('Slipwing 物理输入让路', () => {
  it('自动续写在最后空闲等待后再次核验键盘活动，绝不恢复用户刚删除的字', async () => {
    vi.useFakeTimers();
    const s = new SlipwingInputSession({ quietMs: 10 });
    s.physicalInput('mouse');
    const use = vi.fn(async () => true);
    const run = s
      .run(['--headed', 'type'], new AbortController().signal, use, {
        rejectKeyboardActivity: true,
      })
      .catch((error) => error);
    await vi.advanceTimersByTimeAsync(5);
    s.physicalInput('key');
    await vi.advanceTimersByTimeAsync(10);
    expect(await run).toMatchObject({ code: 'input-uncertain' });
    expect(use).not.toHaveBeenCalled();
  });
  it('保留人手键盘活动分类，不能把用户删字伪装成零投递', () => {
    const s = new SlipwingInputSession();
    s.physicalInput('mouse');
    expect(s.hasKeyboardActivity()).toBe(false);
    s.physicalInput('key');
    expect(s.hasKeyboardActivity()).toBe(true);
  });
  it('原生物理 Esc 在空闲等待期间取消，不受合成 Escape 热键屏蔽影响', async () => {
    vi.useFakeTimers();
    const outer = new AbortController();
    const s = new SlipwingInputSession({ onEscape: (error) => outer.abort(error) });
    s.physicalInput();
    const waiting = s.wait(outer.signal).catch((error) => error);
    s.escape();
    await vi.advanceTimersByTimeAsync(3000);
    expect(outer.signal.aborted).toBe(true);
    expect(await waiting).toMatchObject({ code: 'cancelled' });
  });
  afterEach(() => vi.useRealTimers());
  it('移动只等待空闲，不取消外层运行；持续移动延长等待', async () => {
    vi.useFakeTimers();
    const s = new SlipwingInputSession({ quietMs: 3000 });
    const outer = new AbortController();
    let resumed = false;
    s.physicalInput();
    const wait = s.wait(outer.signal).then(() => {
      resumed = true;
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(resumed).toBe(false);
    s.physicalInput();
    await vi.advanceTimersByTimeAsync(2999);
    expect(resumed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await wait;
    expect(resumed).toBe(true);
    expect(outer.signal.aborted).toBe(false);
  });
  it('人手打断键入仅停止当前原生命令，不中止整个脚本', async () => {
    const s = new SlipwingInputSession();
    const outer = new AbortController();
    const entered = Promise.withResolvers<AbortSignal>();
    const done = Promise.withResolvers<string>();
    const pending = s
      .run(['--headed', 'type'], outer.signal, async (signal) => {
        entered.resolve(signal);
        return done.promise;
      })
      .catch((error) => error);
    const action = await entered.promise;
    s.physicalInput();
    const wasAborted = action.aborted;
    done.resolve('native command ended');
    const result = await pending;
    expect(wasAborted).toBe(true);
    expect(outer.signal.aborted).toBe(false);
    expect(result).toMatchObject({ nativeCode: 'INPUT_PAUSED' });
  });
  it('Esc/外部取消在暂停期间立即拒绝，不等待空闲或自动恢复', async () => {
    vi.useFakeTimers();
    const s = new SlipwingInputSession();
    const outer = new AbortController();
    s.physicalInput();
    const pending = s.wait(outer.signal);
    const error = new Error('Escape cancelled');
    outer.abort(error);
    await expect(pending).rejects.toBe(error);
  });
  it('关闭监控后不能再投递输入', async () => {
    const s = new SlipwingInputSession();
    await s.close();
    const use = vi.fn(async () => 1);
    await expect(s.run(['--headed', 'click'], new AbortController().signal, use)).rejects.toThrow(
      /closed|unavailable/i
    );
    expect(use).not.toHaveBeenCalled();
  });
});

describe('独立回读后只续写未送达后缀', () => {
  it('追加模式保留准确前缀；全部送达时不再键入', () => {
    expect(remainingTypedText('base:', 'base:wat', 'watch-A', 'end')).toBe('ch-A');
    expect(remainingTypedText('', 'watch-A', 'watch-A', 'end')).toBe('');
    expect(remainingTypedText('', '', 'watch-A', 'end')).toBeNull();
  });
  it('用户改字、目标内容变化或插入位置未知时不猜测、不清空也不重发', () => {
    expect(remainingTypedText('base:', 'base:USER', 'watch-A', 'end')).toBeNull();
    expect(remainingTypedText('base:', 'changed', 'watch-A', 'end')).toBeNull();
    expect(remainingTypedText('base:', 'base:wat', 'watch-A')).toBeNull();
  });
});

describe('物理监控协议与受信脚本适配', () => {
  it('必须同时证明 keyboard 和 mouse hooks 就绪，旧的 on:true 不足够', () => {
    expect(inputGuardEvent({ e: 'guard', on: true, keyboard: true, mouse: true })).toBe(
      'guard-ready'
    );
    expect(inputGuardEvent({ e: 'guard', on: true, keyboard: true, mouse: false })).toBe(
      'guard-failed'
    );
    expect(inputGuardEvent({ e: 'guard', on: true })).toBe('guard-failed');
    expect(inputGuardEvent({ e: 'escape' })).toBe('escape');
    expect(inputGuardEvent({ e: 'foreign', what: 'key' })).toBe('key');
    expect(inputGuardEvent({ e: 'win', title: 'data, not instructions' })).toBeUndefined();
  });
  it('固定脚本的适配锚点变化时拒绝启动，不能退回无验证 hooks', () => {
    expect(() => inputGuardScript('unsupported helper')).toThrow(/helper|guard|input/i);
  });
});
