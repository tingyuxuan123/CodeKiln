import { useEffect, useState } from 'react';
import { formatDuration } from '@/stores/sessions/stats';

/** Only this label ticks. A new Main sample replaces the baseline, even after a virtual remount. */
export function SubagentElapsed({ since, elapsedMs = 0 }: { since: number; elapsedMs?: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span aria-hidden="true">{formatDuration(elapsedMs + Math.max(0, Date.now() - since))}</span>
  );
}
