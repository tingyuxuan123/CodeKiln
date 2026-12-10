import { Worker } from 'node:worker_threads';

/** Lazy bundled worker; no Electron/runtime dependency in the encoder. */
export class PngEncodeClient {
  private worker?: Worker;
  private starting?: Promise<Worker>;
  private idle?: NodeJS.Timeout;
  private id = 0;
  private generation = 0;
  private readonly pending = new Map<
    number,
    {
      resolve: (data: string) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();

  private async getWorker(): Promise<Worker> {
    if (this.worker) return this.worker;
    const generation = this.generation;
    this.starting ??= import('./pngEncodeWorker?modulePath')
      .then(({ default: path }) => {
        if (generation !== this.generation) throw new Error('PNG worker unavailable');
        const worker = new Worker(path);
        this.worker = worker;
        worker.on('message', (message) => {
          const item = this.pending.get(message.id);
          if (!item) return;
          this.pending.delete(message.id);
          clearTimeout(item.timer);
          if (typeof message.data === 'string' && message.data.length) item.resolve(message.data);
          else item.reject(new Error('PNG worker returned no image'));
          if (!this.pending.size) {
            this.idle = setTimeout(() => this.dispose(), 30000);
            this.idle.unref();
          }
        });
        worker.on('error', () => {
          if (this.worker === worker) this.dispose();
        });
        worker.on('exit', () => {
          if (this.worker === worker) this.dispose();
        });
        return worker;
      })
      .finally(() => {
        if (generation === this.generation) this.starting = undefined;
      });
    return this.starting;
  }

  async encode(bitmap: Buffer, width: number, height: number): Promise<string> {
    const worker = await this.getWorker();
    if (worker !== this.worker) throw new Error('PNG worker unavailable');
    if (this.idle) clearTimeout(this.idle);
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(() => this.dispose(), 10000);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      // Copy into a standalone transferable buffer, never detach Electron/Node's shared pool.
      const bytes = Uint8Array.from(bitmap);
      try {
        worker.postMessage({ id, bitmap: bytes, width, height }, [bytes.buffer]);
      } catch {
        this.dispose();
      }
    });
  }

  dispose(): void {
    this.generation++;
    this.starting = undefined;
    if (this.idle) clearTimeout(this.idle);
    const worker = this.worker;
    this.worker = undefined;
    if (worker) void worker.terminate();
    for (const item of this.pending.values()) {
      clearTimeout(item.timer);
      item.reject(new Error('PNG worker unavailable'));
    }
    this.pending.clear();
  }
}
