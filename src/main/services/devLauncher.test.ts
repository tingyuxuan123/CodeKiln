import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchDevLauncher } from './devLauncher';

function fixture() {
  const app = Object.assign(new EventEmitter(), { isPackaged: false, quit: vi.fn() });
  const host = {
    env: {
      NODE_ENV_ELECTRON_VITE: 'development',
      ELECTRON_RENDERER_URL: 'http://localhost:5174',
    },
    ppid: 1234,
    kill: vi.fn(() => true),
  };
  return { app, host };
}

describe('electron-vite launcher lifetime', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('never watches packaged apps, preview or standalone Electron', () => {
    for (const mode of ['packaged', 'preview', 'standalone']) {
      const { app, host } = fixture();
      if (mode === 'packaged') app.isPackaged = true;
      if (mode === 'preview') host.env.NODE_ENV_ELECTRON_VITE = 'production';
      if (mode === 'standalone') host.env.ELECTRON_RENDERER_URL = '';
      watchDevLauncher(app, host);
      host.ppid = 1;
      vi.advanceTimersByTime(5000);
      expect(app.quit).not.toHaveBeenCalled();
      expect(host.kill).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it('quits once on reparenting, even if the old PID is still valid', () => {
    const { app, host } = fixture();
    watchDevLauncher(app, host);
    vi.advanceTimersByTime(5000);
    expect(app.quit).not.toHaveBeenCalled();
    host.ppid = 5678;
    vi.advanceTimersByTime(5000);
    expect(app.quit).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('also handles a launcher lost during main module loading', () => {
    const { app, host } = fixture();
    host.ppid = 1;
    watchDevLauncher(app, host);
    vi.advanceTimersByTime(1500);
    expect(app.quit).toHaveBeenCalledTimes(1);
    expect(host.kill).not.toHaveBeenCalled();
  });

  it('only probes with signal 0; exits on ESRCH but not EPERM when ppid is stale', () => {
    const { app, host } = fixture();
    let code = 'EPERM';
    host.kill.mockImplementation(() => {
      throw Object.assign(new Error(), { code });
    });
    watchDevLauncher(app, host);
    vi.advanceTimersByTime(2000);
    expect(app.quit).not.toHaveBeenCalled();
    code = 'ESRCH';
    vi.advanceTimersByTime(2000);
    expect(app.quit).toHaveBeenCalledTimes(1);
    expect(host.kill).toHaveBeenCalled();
    for (const args of host.kill.mock.calls) expect(args).toEqual([1234, 0]);
  });

  it('does not re-enter a normal quit while native drains are still pending', () => {
    const { app, host } = fixture();
    watchDevLauncher(app, host);
    app.emit('before-quit');
    host.ppid = 1;
    vi.advanceTimersByTime(5000);
    expect(app.quit).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
