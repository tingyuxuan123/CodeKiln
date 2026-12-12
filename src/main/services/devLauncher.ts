/** electron-vite dev 由 Vite 进程直接 spawn Electron，没有可监听 disconnect 的 IPC 管道。 */
export function watchDevLauncher(
  app: {
    isPackaged: boolean;
    once(event: 'before-quit', listener: () => void): void;
    quit(): void;
  },
  host: {
    env: NodeJS.ProcessEnv;
    ppid: number;
    kill(pid: number, signal: 0): void;
  } = process
): void {
  if (
    app.isPackaged ||
    host.env.NODE_ENV_ELECTRON_VITE !== 'development' ||
    !host.env.ELECTRON_RENDERER_URL
  )
    return;

  const launcher = host.ppid;
  const timer = setInterval(() => {
    // POSIX 会重新挂到 init 或 subreaper；Windows 的 ppid 可能仍是已经退出的父进程。
    if (launcher > 1 && host.ppid === launcher) {
      try {
        host.kill(launcher, 0); // 只检查进程是否存在，不发送终止信号。
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return;
      }
    }
    clearInterval(timer);
    app.quit();
  }, 1000);
  timer.unref();
  // 用户退出或 Ctrl+C 已经触发退出时，不要重入 will-quit，绕过原生资源清理。
  app.once('before-quit', () => clearInterval(timer));
}
