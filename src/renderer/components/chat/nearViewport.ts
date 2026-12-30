// 一个 IO 也能感知祖先滚动容器的裁剪。出队前离开视口则等待下次相交。
let observer: IntersectionObserver | undefined;
const waiting = new Map<Element, () => void>();
const ready = new Set<Element>();
let frame: number | undefined;

function scheduleFrame() {
  if (frame === undefined && ready.size) frame = requestAnimationFrame(flush);
}

function flush() {
  frame = undefined;
  let budget = 2;
  for (const node of ready) {
    ready.delete(node);
    const run = waiting.get(node);
    if (!run) continue;
    waiting.delete(node);
    observer?.unobserve(node);
    run();
    if (--budget === 0) break;
  }
  scheduleFrame();
}

export function scheduleVisible(node: Element, run: () => void) {
  if (typeof requestAnimationFrame === 'undefined') {
    run();
    return () => {};
  }
  waiting.set(node, run);
  if (typeof IntersectionObserver === 'undefined') {
    ready.add(node);
    scheduleFrame();
  } else {
    observer ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && waiting.has(entry.target)) ready.add(entry.target);
          else ready.delete(entry.target);
        }
        scheduleFrame();
      },
      { rootMargin: '200px' }
    );
    observer.observe(node);
  }
  return () => {
    if (waiting.get(node) !== run) return;
    waiting.delete(node);
    ready.delete(node);
    observer?.unobserve(node);
    if (!ready.size && frame !== undefined) {
      cancelAnimationFrame(frame);
      frame = undefined;
    }
  };
}
