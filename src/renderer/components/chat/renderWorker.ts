export type RenderRequest<T> = { id: number; input: T };

// 每种工作共用一个惰性 Worker。构造、加载、消息失败都释放等待者，下一次可重试。
export function renderWorker<Input, Result>(create: () => Worker) {
  let worker: Worker | undefined;
  let version = 0;
  const pending = new Map<number, (result: Result | null) => void>();
  function start() {
    const instance = create();
    instance.onmessage = ({ data }: MessageEvent<{ id: number; result: Result | null }>) => {
      pending.get(data.id)?.(data.result);
    };
    const fail = () => {
      if (worker !== instance) return;
      worker = undefined;
      instance.terminate();
      for (const finish of pending.values()) finish(null);
    };
    instance.onerror = fail;
    instance.onmessageerror = fail;
    return instance;
  }
  return (input: Input, signal?: AbortSignal) =>
    new Promise<Result | null>((resolve) => {
      const id = ++version;
      function finish(result: Result | null) {
        signal?.removeEventListener('abort', abort);
        pending.delete(id);
        resolve(result);
      }
      function abort() {
        finish(null);
      }
      if (signal?.aborted) return abort();
      try {
        worker ??= start();
        pending.set(id, finish);
        signal?.addEventListener('abort', abort, { once: true });
        worker.postMessage({ id, input });
      } catch {
        abort();
      }
    });
}
