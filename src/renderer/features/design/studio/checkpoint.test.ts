import { expect, it, vi } from 'vitest';
import { studioCheckpoints } from './checkpoint';

it('coalesces manual edits, flushes before exit and never commits a history preview or AI turn', async () => {
  vi.useFakeTimers();
  try {
    let busy = false;
    const save = vi.fn(async () => {});
    const queue = studioCheckpoints(() => !busy, save);
    queue.touch();
    queue.touch();
    await vi.advanceTimersByTimeAsync(2700);
    expect(save).toHaveBeenCalledTimes(1);
    queue.touch();
    busy = true;
    await queue.flush();
    expect(save).toHaveBeenCalledTimes(1);
    busy = false;
    queue.touch();
    await queue.flush();
    await vi.advanceTimersByTimeAsync(3000);
    expect(save).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
