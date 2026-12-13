import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { expect, it, vi } from 'vitest';
import { CLEAR_POINTER, GUARD_WHEEL, pointerCueScript, RELEASE_WHEEL } from './pointerCue';

it('blocks native wheel defaults until the user takes over, independently of pointer cleanup', () => {
  const events = new EventTarget();
  const context = {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  };
  const scroll = () => events.dispatchEvent(new Event('wheel', { cancelable: true }));
  expect(scroll()).toBe(true);
  runInNewContext(GUARD_WHEEL, context);
  runInNewContext(GUARD_WHEEL, context);
  runInNewContext(CLEAR_POINTER, context);
  expect(scroll()).toBe(false);
  runInNewContext(RELEASE_WHEEL, context);
  expect(scroll()).toBe(true);
});

it('holds a noninteractive labelled pointer across long pauses, updates its location, and clears on release', () => {
  vi.useFakeTimers();
  const { document, window } = parseHTML('<html><body></body></html>');
  const context = {
    document,
    innerWidth: 800,
    innerHeight: 500,
    matchMedia: () => ({ matches: true }),
    setTimeout,
    clearTimeout,
    getComputedStyle: () => ({ transform: 'none' }),
    __kilnPointer: undefined as { tip: HTMLElement; host: HTMLElement } | undefined,
  };
  const create = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation((name) =>
    Object.assign(create(name), { getAnimations: () => [], animate: vi.fn() })
  );
  try {
    runInNewContext(pointerCueScript(138, 70, 'click'), context);
    const layer = window.document.documentElement.lastElementChild as HTMLElement;
    expect(layer.style.pointerEvents).toMatch(/^none/);
    vi.advanceTimersByTime(45_000);
    expect(layer.isConnected).toBe(true);
    expect(context.__kilnPointer?.tip.textContent).toContain('Agent');
    runInNewContext(pointerCueScript(10, 50, 'fill'), context);
    expect(context.__kilnPointer?.host).toBe(layer);
    expect(context.__kilnPointer?.tip.style.transform).toContain('49px');
    runInNewContext(CLEAR_POINTER, context);
    expect(layer.isConnected).toBe(false);
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
