import { BROWSER_ACTION_MAX_STEPS } from './actions';

export interface BrowserActInterruption {
  kind: 'browser_act_interrupted';
  completed: number;
  /** Null when stopped between steps, including before the first or after the last. */
  step: { ordinal: number; delivery: 'not-dispatched' | 'possibly-dispatched' } | null;
  error: string;
  tabId?: string;
  observation?: string;
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export function parseBrowserActInterruption(
  value: unknown,
  total = BROWSER_ACTION_MAX_STEPS
): BrowserActInterruption | undefined {
  if (!record(value) || value.kind !== 'browser_act_interrupted') return undefined;
  const { completed, step, error, tabId, observation } = value;
  if (
    typeof completed !== 'number' ||
    !Number.isSafeInteger(completed) ||
    completed < 0 ||
    completed > total ||
    typeof error !== 'string' ||
    !error.trim() ||
    (tabId !== undefined && typeof tabId !== 'string') ||
    (observation !== undefined && typeof observation !== 'string')
  )
    return undefined;

  let interruptedStep: BrowserActInterruption['step'] = null;
  if (step !== null) {
    if (!record(step) || completed === total || step.ordinal !== completed + 1) return undefined;
    const { delivery } = step;
    if (delivery !== 'not-dispatched' && delivery !== 'possibly-dispatched') return undefined;
    interruptedStep = { ordinal: completed + 1, delivery };
  }
  return {
    kind: 'browser_act_interrupted',
    completed,
    step: interruptedStep,
    error,
    ...(tabId !== undefined ? { tabId } : {}),
    ...(observation !== undefined ? { observation } : {}),
  };
}
