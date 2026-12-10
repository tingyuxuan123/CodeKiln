import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ workers: [] as unknown[] }));
vi.mock('./pngEncodeWorker?modulePath', () => ({ default: '/fixture/png.js' }));
vi.mock('node:worker_threads', () => ({
  Worker: class extends EventEmitter {
    postMessage = vi.fn();
    terminate = vi.fn(async () => 0);
    constructor() {
      super();
      mock.workers.push(this);
    }
  },
}));

import type { Worker } from 'node:worker_threads';
import { PngEncodeClient } from './pngEncodeClient';

afterEach(() => {
  mock.workers.length = 0;
  vi.useRealTimers();
});

it('reuses a worker, correlates concurrent replies and preserves the input buffer', async () => {
  const client = new PngEncodeClient();
  try {
    const bitmap = Buffer.from([0, 0, 255, 255]);
    const first = client.encode(bitmap, 1, 1);
    const second = client.encode(bitmap, 1, 1);
    await vi.waitFor(() => expect(mock.workers).toHaveLength(1));
    const worker = mock.workers[0] as Worker;
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledTimes(2));
    worker.emit('message', { id: 2, data: 'second' });
    worker.emit('message', { id: 1, data: 'first' });
    expect(await Promise.all([first, second])).toEqual(['first', 'second']);
    expect([...bitmap]).toEqual([0, 0, 255, 255]);
  } finally {
    client.dispose();
  }
});

it('worker crash rejects pending images and next call spawns a fresh worker', async () => {
  const client = new PngEncodeClient();
  try {
    const first = client.encode(Buffer.alloc(4), 1, 1);
    const failure = expect(first).rejects.toThrow('unavailable');
    await vi.waitFor(() => expect(mock.workers).toHaveLength(1));
    const worker = mock.workers[0] as Worker;
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledOnce());
    worker.emit('error', new Error('crash'));
    await failure;
    const second = client.encode(Buffer.alloc(4), 1, 1);
    await vi.waitFor(() => expect(mock.workers).toHaveLength(2));
    const replacement = mock.workers[1] as Worker;
    await vi.waitFor(() => expect(replacement.postMessage).toHaveBeenCalledOnce());
    replacement.emit('message', { id: 2, data: 'fresh' });
    expect(await second).toBe('fresh');
  } finally {
    client.dispose();
  }
});

it('a hung worker is terminated within a bounded budget', async () => {
  vi.useFakeTimers();
  const client = new PngEncodeClient();
  try {
    const result = client.encode(Buffer.alloc(4), 1, 1);
    const failure = expect(result).rejects.toThrow('unavailable');
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(10000);
    await failure;
    expect((mock.workers[0] as Worker).terminate).toHaveBeenCalledOnce();
  } finally {
    client.dispose();
  }
});

it('dispose during lazy worker startup cannot create a leaked worker', async () => {
  const client = new PngEncodeClient();
  const result = client.encode(Buffer.alloc(4), 1, 1);
  const failure = expect(result).rejects.toThrow('unavailable');
  client.dispose();
  await failure;
  expect(mock.workers).toHaveLength(0);
});
