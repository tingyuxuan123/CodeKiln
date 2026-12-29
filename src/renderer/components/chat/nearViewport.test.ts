// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { scheduleVisible } from './nearViewport';

it('shares one observer, dispatches at most two per frame and drops hidden or removed work', () => {
  let observe!: (entries: { target: Element; isIntersecting: boolean }[]) => void;
  let observers = 0;
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn));
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: typeof observe) {
        observe = callback;
        observers++;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  const nodes = Array.from({ length: 100 }, () => document.createElement('div'));
  const calls: number[] = [];
  const cancel = nodes.map((node, i) => scheduleVisible(node, () => calls.push(i)));
  try {
    expect(observers).toBe(1);
    expect(frames).toHaveLength(0);
    const show = (target: Element) => ({ target, isIntersecting: true });
    observe([show(nodes[99]), ...nodes.slice(1, 99).map(show)]);
    observe([{ target: nodes[2], isIntersecting: false }]);
    cancel[1]();
    frames.shift()?.(0);
    expect(calls).toEqual([99, 3]);
    while (frames.length) {
      const before = calls.length;
      frames.shift()?.(0);
      expect(calls.length - before).toBeLessThanOrEqual(2);
    }
    expect(calls).toHaveLength(97);
    observe([show(nodes[2])]);
    frames.shift()?.(0);
    expect(calls.at(-1)).toBe(2);
  } finally {
    for (const remove of cancel) remove();
    vi.unstubAllGlobals();
  }
});
