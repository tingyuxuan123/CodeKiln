// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindWindowActivity, getWindowActivity, subscribeWindowActivity } from './windowActivity';

describe('主窗口的焦点和可见性', () => {
  let notify: (state: 'focused' | 'blurred' | 'hidden') => void;
  const stop = vi.fn();
  let unbind: () => void;

  beforeEach(() => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    vi.stubGlobal('electronAPI', {
      window: {
        onActivityChange: (fn: typeof notify) => {
          notify = fn;
          return stop;
        },
      },
    });
    unbind = bindWindowActivity();
  });
  afterEach(() => {
    unbind();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('同窗内置网页取得焦点时工作台仍保持前台，真正离开和返回只各通知一次', () => {
    expect(notify).toBeTypeOf('function');
    notify('focused');
    const states: string[] = [];
    const off = subscribeWindowActivity(() => states.push(getWindowActivity()));
    try {
      vi.mocked(document.hasFocus).mockReturnValue(false);
      window.dispatchEvent(new Event('blur'));
      expect(document.documentElement.dataset.windowActivity).toBe('focused');
      expect(states).toEqual([]);
      notify('blurred');
      notify('blurred');
      notify('focused');
      expect(states).toEqual(['blurred', 'focused']);
    } finally {
      off();
    }
  });

  it('最小化或文档被隐藏时都停用动效，恢复使用最新宿主状态', () => {
    expect(notify).toBeTypeOf('function');
    notify('hidden');
    expect(getWindowActivity()).toBe('hidden');
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    visibility.mockReturnValue('hidden');
    notify('focused');
    expect(getWindowActivity()).toBe('hidden');
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(getWindowActivity()).toBe('focused');
  });
});
