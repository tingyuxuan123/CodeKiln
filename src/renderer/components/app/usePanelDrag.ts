import { useCallback, useRef, useState } from 'react';

export type PanelDrag = 'resize' | 'snap';

/** delta 统一以加宽为正。只有跨过收展阈值的那一步做动画，继续调宽时立刻跟手。 */
export function usePanelDrag() {
  const [motion, setMotion] = useState<PanelDrag>();
  const belowMin = useRef<number | null>(null);
  const onResizingChange = useCallback((active: boolean) => {
    belowMin.current = null;
    setMotion(active ? 'resize' : undefined);
  }, []);
  const move = useCallback((visible: number, min: number, delta: number, open: boolean) => {
    // 锁宽期间仍记住指针对应的原始宽度，不能从夹过的 min 开始累加回拉距离。
    const raw = (belowMin.current ?? visible) + delta;
    belowMin.current = raw < min ? raw : null;
    const toggle = open ? raw < min / 2 : raw >= min;
    const applied = Math.max(min, raw) - visible;
    if (toggle) setMotion('snap');
    else if (applied !== 0) setMotion('resize');
    return { delta: applied, toggle };
  }, []);
  return { motion, onResizingChange, move };
}
