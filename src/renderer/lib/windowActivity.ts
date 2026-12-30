import type { WindowActivity } from '@shared/windowControls';
import { useSyncExternalStore } from 'react';

// 仅桌面主窗口安装监听。其它入口和静态渲染沿用原来的动效策略。
let activity: WindowActivity = 'focused';
const listeners = new Set<() => void>();

export function getWindowActivity(): WindowActivity {
  return activity;
}

export function subscribeWindowActivity(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWindowActivity(): WindowActivity {
  return useSyncExternalStore(subscribeWindowActivity, getWindowActivity, () => 'focused' as const);
}

export function bindWindowActivity() {
  let host: WindowActivity | undefined;
  const sync = () => {
    const next =
      document.visibilityState === 'hidden'
        ? 'hidden'
        : (host ?? (document.hasFocus() ? 'focused' : 'blurred'));
    if (next === activity && document.documentElement.dataset.windowActivity === next) return;
    document.documentElement.dataset.windowActivity = next;
    activity = next;
    for (const listener of listeners) listener();
  };
  const stop = window.electronAPI?.window?.onActivityChange?.((next) => {
    host = next;
    sync();
  });
  sync();
  window.addEventListener('focus', sync);
  window.addEventListener('blur', sync);
  document.addEventListener('visibilitychange', sync);
  return () => {
    stop?.();
    window.removeEventListener('focus', sync);
    window.removeEventListener('blur', sync);
    document.removeEventListener('visibilitychange', sync);
    delete document.documentElement.dataset.windowActivity;
    activity = 'focused';
  };
}
