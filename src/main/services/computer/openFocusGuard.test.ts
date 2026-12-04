import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runFileOpenWithFocus } from './openFocusGuard';

describe('macOS 文档打开的焦点保护', () => {
  const options = { budgetMs: 500, idleWaitMs: 80, minIdleMs: 100, pollMs: 20 };

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function fixture() {
    const state = { front: 11 as number | undefined, inputAt: -1000, canRestore: true };
    const instances = new Map([
      [11, 'original'],
      [22, 'receiver'],
      [33, 'unrelated'],
    ]);
    const deps = {
      frontProcess: () => {
        const pid = state.front;
        const instance = pid === undefined ? undefined : instances.get(pid);
        return pid === undefined || !instance ? undefined : { pid, instance };
      },
      processInstance: (pid: number) => instances.get(pid),
      isReceiver: (pid: number): boolean => pid === 22,
      setFront: vi.fn((pid: number) => {
        if (!state.canRestore) return false;
        state.front = pid;
        return true;
      }),
      hidIdleSeconds: () => (performance.now() - state.inputAt) / 1000,
    };
    const controller = new AbortController();
    const actions = {
      recheck: vi.fn(async () => {}),
      dispatch: vi.fn(async (_signal: AbortSignal) => {}),
      signal: controller.signal,
    };
    return { state, instances, deps, actions, controller };
  }

  it('open 已返回后目标才抢前台，归还并读回原进程，不重发打开', async () => {
    const f = fixture();
    const pending = runFileOpenWithFocus(f.deps, f.actions, options);
    await vi.advanceTimersByTimeAsync(200);
    expect(f.actions.dispatch).toHaveBeenCalledTimes(1);
    f.state.front = 22;
    await vi.advanceTimersByTimeAsync(20);
    expect(f.state.front).toBe(11);
    await vi.advanceTimersByTimeAsync(300);
    await expect(pending).resolves.toEqual({ status: 'submitted', focus: 'restored' });
    expect(f.deps.setFront).toHaveBeenCalledExactlyOnceWith(11, 'original');
    expect(f.actions.dispatch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([22, 33])('用户切到进程 %s 后，不再把焦点抢回', async (pid) => {
    const f = fixture();
    const pending = runFileOpenWithFocus(f.deps, f.actions, options);
    await vi.advanceTimersByTimeAsync(200);
    f.state.inputAt = performance.now();
    f.state.front = pid;
    await vi.advanceTimersByTimeAsync(320);
    await expect(pending).resolves.toMatchObject({ focus: 'yielded' });
    expect(f.state.front).toBe(pid);
    expect(f.deps.setFront).not.toHaveBeenCalled();
  });

  it('无关应用抢到前台时，不把它当作打开文档的副作用', async () => {
    const f = fixture();
    const pending = runFileOpenWithFocus(f.deps, f.actions, options);
    await vi.advanceTimersByTimeAsync(200);
    f.state.front = 33;
    await vi.advanceTimersByTimeAsync(60);
    f.state.front = 22;
    await vi.advanceTimersByTimeAsync(260);
    await expect(pending).resolves.toMatchObject({ focus: 'yielded' });
    expect(f.deps.setFront).not.toHaveBeenCalled();
  });

  it('选定的前台快照已失效，不把重用原 PID 的实例当作恢复目标', async () => {
    const f = fixture();
    const front = f.deps.frontProcess;
    f.deps.frontProcess = () => {
      const observed = front();
      if (observed?.pid === 11) f.instances.set(11, 'replacement');
      return observed?.pid === 11 ? { ...observed, instance: 'original' } : observed;
    };
    await expect(runFileOpenWithFocus(f.deps, f.actions, options)).rejects.toThrow(/foreground/i);
    expect(f.actions.dispatch).not.toHaveBeenCalled();
  });

  it('识别接收应用时 PID 被复用，不根据旧的匹配结果抢回焦点', async () => {
    const f = fixture();
    f.deps.isReceiver = (pid) => {
      if (pid !== 22) return false;
      f.instances.set(22, 'now a different process');
      return true;
    };
    const pending = runFileOpenWithFocus(f.deps, f.actions, options);
    await vi.advanceTimersByTimeAsync(200);
    f.state.front = 22;
    await vi.advanceTimersByTimeAsync(320);
    await expect(pending).resolves.toMatchObject({ status: 'submitted', focus: 'unconfirmed' });
    expect(f.deps.setFront).not.toHaveBeenCalled();
  });

  it.each(['process changed', 'restore rejected', 'restore unobserved', 'steals again'])(
    '%s 时不宣称焦点恢复，也不来回争抢',
    async (failure) => {
      const f = fixture();
      const pending = runFileOpenWithFocus(f.deps, f.actions, options);
      await vi.advanceTimersByTimeAsync(200);
      if (failure === 'process changed') f.instances.set(11, 'same pid but replaced');
      if (failure === 'restore rejected') f.state.canRestore = false;
      if (failure === 'restore unobserved') f.deps.setFront.mockImplementation(() => true);
      f.state.front = 22;
      await vi.advanceTimersByTimeAsync(60);
      if (failure === 'steals again') f.state.front = 22;
      await vi.advanceTimersByTimeAsync(260);
      await expect(pending).resolves.toMatchObject({ status: 'submitted', focus: 'unconfirmed' });
      expect(f.deps.setFront).toHaveBeenCalledTimes(failure === 'process changed' ? 0 : 1);
    }
  );

  it('持续输入超过有限等待，只拒绝本次打开而不投递', async () => {
    const f = fixture();
    f.deps.hidIdleSeconds = () => 0.01;
    const rejected = expect(runFileOpenWithFocus(f.deps, f.actions, options)).rejects.toThrow(
      /user.*active|user.*input/i
    );
    await vi.advanceTimersByTimeAsync(100);
    await rejected;
    expect(f.actions.dispatch).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('无法确认原前台进程，不投递不可纠偏的打开请求', async () => {
    const f = fixture();
    f.state.front = undefined;
    await expect(runFileOpenWithFocus(f.deps, f.actions, options)).rejects.toThrow(/foreground/i);
    expect(f.actions.dispatch).not.toHaveBeenCalled();
  });

  it('投递到期未回执只报告未知，清掉观察并中止子进程等待', async () => {
    const f = fixture();
    f.actions.dispatch.mockImplementation(() => new Promise(() => {}));
    const pending = runFileOpenWithFocus(f.deps, f.actions, options);
    await vi.advanceTimersByTimeAsync(520);
    await expect(pending).resolves.toEqual({ status: 'unknown', focus: 'unchanged' });
    expect(f.actions.dispatch.mock.calls[0][0].aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('取消后不再纠偏，也不等待迟到的打开结果', async () => {
    const f = fixture();
    f.actions.dispatch.mockImplementation(() => new Promise(() => {}));
    const pending = runFileOpenWithFocus(f.deps, f.actions, options);
    const rejected = expect(pending).rejects.toThrow(/abort/i);
    await vi.advanceTimersByTimeAsync(100);
    f.controller.abort();
    f.state.front = 22;
    await vi.advanceTimersByTimeAsync(500);
    await rejected;
    expect(f.deps.setFront).not.toHaveBeenCalled();
    expect(f.actions.dispatch.mock.calls[0][0].aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
