import { expect, it } from 'vitest';
import { renderWorker } from './renderWorker';

it('settles pending requests as plain text on failures and retries with a fresh worker', async () => {
  let attempt = 0;
  const instances: FakeWorker[] = [];
  class FakeWorker {
    onerror?: () => void;
    onmessage?: (event: { data: { id: number; result: string } }) => void;
    postMessage({ id }: { id: number }) {
      if (attempt === 3) this.onmessage?.({ data: { id, result: 'recovered' } });
    }
    terminate() {}
  }
  const render = renderWorker<string, string>(() => {
    if (++attempt === 1) throw new Error('Worker unavailable');
    const worker = new FakeWorker();
    instances.push(worker);
    return worker as unknown as Worker;
  });
  expect(await render('first')).toBeNull();
  const waiting = Promise.all([render('second'), render('third')]);
  instances[0].onerror?.();
  expect(await waiting).toEqual([null, null]);
  expect(await render('fourth')).toBe('recovered');
});
