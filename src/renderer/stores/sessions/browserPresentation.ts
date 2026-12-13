import { parseBrowserActInterruption } from '@shared/browser/actionReceipt';
import { BROWSER_ACT_WAIT_TEXT_REQUIRED } from '@shared/browser/actions';
import type { BrowserTarget } from '@shared/browser/target';
import { browserTargetOf } from '@shared/browser/targetReceipt';

/** Display-only projection. Labels never authorize actions or rewrite the worker's history. */
export interface BrowserLabel {
  text?: string;
  key?: string;
  target?: string;
}
export interface BrowserStepView {
  ordinal: number;
  label: BrowserLabel;
  scrollKey?: string;
  repeats?: number;
  status: 'completed' | 'running' | 'failed' | 'pending' | 'unknown' | 'not-dispatched';
}
export interface BrowserToolView {
  label: BrowserLabel;
  steps: BrowserStepView[];
  count: number;
  scrollKey?: string;
  repeats?: number;
  /** A target retry is evidence of a later click, not of business success. */
  missedClick?: string;
  sentClick?: string;
  retried?: boolean;
  /** Only a validated receipt can identify an uncertain step or a tab worth revisiting. */
  attention?: 'verify' | 'cancelled' | 'interrupted';
  verifyStep?: number;
  tabId?: string;
  /** 回执里记录的实际执行目标；没有回执就不给，绝不按默认值猜。 */
  target?: BrowserTarget;
  error?: string;
  invalidWaitStep?: number;
  warning?: string;
}
export type BrowserToolState = 'running' | 'reviewing' | 'ok' | 'error';
const manualChange =
  /^(?:User changed the page during browser_act\b|Manual control (?:of this tab|ended)\b)/;
const cancellation =
  /^(?:Browser (?:action|operation) (?:cancelled|aborted)|This operation was aborted)\b/i;

/** Translate known host diagnostics without displaying the internal tool instructions. */
export function browserFeedback(view: BrowserToolView): string | undefined {
  if (view.warning) {
    return view.warning.startsWith('Background request still in flight')
      ? 'The page is still updating. Check it before repeating the action.'
      : 'The action was sent. Check the page before trying again.';
  }
  const error = view.error ?? '';
  if (error.startsWith('Manual control of this tab'))
    return 'Browser actions paused for manual control.';
  if (error.startsWith('Manual control ended'))
    return 'Control returned. Check the page before continuing.';
  if (manualChange.test(error)) return 'You changed the page. Browser actions stopped.';
  if (cancellation.test(error))
    return /cancelled/i.test(error) ? 'Browser action cancelled' : 'Browser action aborted';
  if (/time budget exceeded|timed out/i.test(error))
    return 'The browser timed out. Check the page before continuing.';
  if (/Target not found:/.test(error)) return 'The page control could not be found.';
  if (view.attention === 'verify') return 'Check the page before repeating this action.';
  if (/browser_\w+|snapshotId|tabId|\[ref=|^\s*[{[]/.test(error))
    return 'Browser action did not finish.';
  return view.error;
}
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, limit = 160): string | undefined =>
  typeof v === 'string' && v.trim()
    ? v
        .replace(/\p{Cc}/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, limit)
    : undefined;
const outputText = (value: string | null) => (value ?? '').split(/\n<source_reference\b/, 1)[0];
function resultRecord(output: string | null): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(outputText(output));
    return record(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
function address(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'file:'
      ? text(url.pathname.split('/').at(-1))
      : text(`${url.host}${url.pathname === '/' ? '' : url.pathname}`);
  } catch {
    return undefined;
  }
}
function description(args: Record<string, unknown>, values: readonly string[]): string | undefined {
  const label = safeLabel(args.description, values);
  if (!label || /browser_\w+|snapshotId|tabId|\[ref=|^\s*[{[]/.test(label)) return undefined;
  return label;
}
// Check the whole label before truncating it. A later step can mention an earlier input.
function safeLabel(raw: unknown, values: readonly string[]): string | undefined {
  if (typeof raw !== 'string' || values.some((value) => raw.includes(value))) return undefined;
  return text(raw);
}
function typedValues(args: Record<string, unknown>): string[] {
  const rows = [args, ...(Array.isArray(args.steps) ? args.steps.filter(record).slice(0, 10) : [])];
  return rows
    .flatMap((row) => [row.text, row.value, ...(Array.isArray(row.values) ? row.values : [])])
    .filter((value): value is string => typeof value === 'string' && !!value)
    .sort((a, b) => b.length - a.length);
}

// Never infer identity from prose, a transient ref id, or a shortened target.
function controlKey(
  args: Record<string, unknown>,
  refs: ReadonlyMap<string, string>,
  values: readonly string[]
) {
  const raw = args.target ?? (typeof args.ref === 'string' ? refs.get(args.ref) : undefined);
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 160 || !safeLabel(raw, values)) return;
  if (args.role !== undefined && (typeof args.role !== 'string' || !safeLabel(args.role, values)))
    return;
  if (args.nth !== undefined && !Number.isSafeInteger(args.nth)) return;
  return JSON.stringify([raw, args.role, args.nth]);
}

function scrollIdentity(
  args: Record<string, unknown>,
  label: BrowserLabel,
  refs: ReadonlyMap<string, string>,
  values: readonly string[]
) {
  const control = controlKey(args, refs, values);
  if ((args.target || args.ref) && !control) return;
  const direction = args.direction ?? 'down';
  if (direction !== 'down' && direction !== 'up' && direction !== 'left' && direction !== 'right')
    return;
  return JSON.stringify([direction, control, label]);
}
function stepLabel(
  action: string,
  args: Record<string, unknown>,
  refs: ReadonlyMap<string, string>,
  values: readonly string[]
): BrowserLabel {
  const said = description(args, values);
  if (said) return { text: said };
  const target = safeLabel(
    args.target ?? (typeof args.ref === 'string' ? refs.get(args.ref) : undefined),
    values
  );
  const aimed = (key: string, fallback: string): BrowserLabel =>
    target ? { key, target } : { key: fallback };
  switch (action) {
    case 'navigate': {
      const page = safeLabel(address(args.url), values);
      return page ? { key: 'Open {{target}}', target: page } : { key: 'Open page' };
    }
    case 'click':
    case 'click_xy':
      return aimed('Click {{target}}', 'Click page control');
    case 'type':
    case 'fill':
      return aimed('Fill {{target}}', 'Fill a field');
    case 'press':
    case 'press_key': {
      const key = safeLabel(args.key, values);
      return key ? { key: 'Press {{target}}', target: key } : { key: 'Press a key' };
    }
    case 'scroll':
    case 'scroll_into_view':
      return { key: 'Scroll page' };
    case 'select':
    case 'select_option':
      return aimed('Select {{target}}', 'Select an option');
    case 'check':
    case 'set_checked':
      return aimed(
        args.checked === false ? 'Uncheck {{target}}' : 'Check {{target}}',
        'Update selection'
      );
    case 'hover':
      return aimed('Hover over {{target}}', 'Hover over page control');
    case 'wait':
      return { key: 'Wait for page' };
    case 'read':
    case 'snapshot':
      return { key: 'Read page content' };
    case 'screenshot':
      return { key: 'Take screenshot' };
    case 'navigation':
      return {
        key:
          (
            {
              back: 'Go back',
              forward: 'Go forward',
              reload: 'Reload page',
              search: 'Search the web',
              reveal: 'Show browser',
              stop: 'Stop loading',
            } as Record<string, string>
          )[String(args.action)] ?? 'Navigate page',
      };
    case 'tabs':
      return { key: 'Manage browser tabs' };
    case 'device':
      return { key: 'Preview page layout' };
    case 'downloads':
      return { key: 'Manage downloads' };
    case 'history':
      return { key: 'View browsing history' };
    case 'drag':
      return { key: 'Drag page control' };
    case 'lock':
      return { key: 'Keep browser open' };
    case 'target':
      return { key: 'Choose browser' };
    case 'act':
      return { key: 'Operate browser' };
    default:
      return { key: 'Inspect page' };
  }
}

export function browserPresentation(
  name: string,
  raw: unknown,
  output: string | null,
  state: BrowserToolState,
  refs: ReadonlyMap<string, string> = new Map()
): BrowserToolView | undefined {
  if (!name.startsWith('browser_')) return undefined;
  const args = record(raw) ? raw : {};
  const data = resultRecord(output);
  const target = browserTargetOf(data);
  const tabId = target === 'builtin' ? receiptTab(data) : undefined;
  const action = name === 'browser_interact' ? String(args.action) : name.slice('browser_'.length);
  const values = typedValues(args);
  const label = stepLabel(action, args, refs, values);
  const rawSteps =
    name === 'browser_act' && Array.isArray(args.steps)
      ? args.steps.filter(record).slice(0, 10)
      : [];
  const body = outputText(output);
  const error =
    state === 'error'
      ? (text(data.error, 6000) ??
        text(data.message, 6000) ??
        (body.trim().startsWith('{') ? undefined : body.trim().slice(0, 6000)))
      : undefined;
  const invalidWait =
    name === 'browser_act' && error?.endsWith(`: ${BROWSER_ACT_WAIT_TEXT_REQUIRED}`)
      ? /^Invalid browser_act step (\d+):/.exec(error)
      : null;
  const waitIndex = invalidWait ? Number(invalidWait[1]) - 1 : -1;
  const invalidWaitStep = rawSteps[waitIndex]?.action === 'wait' ? waitIndex + 1 : undefined;
  const taggedInterruption = name === 'browser_act' && data.kind === 'browser_act_interrupted';
  const receipt = taggedInterruption
    ? parseBrowserActInterruption(data, rawSteps.length)
    : undefined;
  // Old workers returned either { completed } or a plain-text stop receipt. Never
  // interpret text embedded in the observed page as evidence of a completed step.
  const stopped = /^(?:Error: )?browser_act step (\d+) stopped \((\d+) completed\)/.exec(
    body.trim()
  );
  const legacy = stopped ? Number(stopped[2]) : data.completed;
  const legacyConfirmed =
    !taggedInterruption &&
    typeof legacy === 'number' &&
    Number.isSafeInteger(legacy) &&
    legacy >= 0 &&
    legacy <= rawSteps.length &&
    (!stopped || (Number(stopped[1]) === legacy + 1 && legacy < rawSteps.length));
  const completed = receipt?.completed ?? (legacyConfirmed && !invalidWaitStep ? legacy : 0);
  const busy = state === 'running' || state === 'reviewing';
  // Missing or partial evidence cannot establish that any remaining input was unsent.
  const uncertain =
    rawSteps.length > 0 &&
    !busy &&
    !receipt &&
    !invalidWaitStep &&
    (!legacyConfirmed || (state === 'ok' && completed < rawSteps.length));
  const failedIndex = receipt
    ? (receipt.step?.ordinal ?? 0) - 1
    : state === 'error' && !uncertain && !invalidWaitStep
      ? completed
      : -1;
  const steps = rawSteps.map((step, i): BrowserStepView => {
    const label = stepLabel(String(step.action), step, refs, values);
    return {
      ordinal: i + 1,
      label,
      ...(step.action === 'scroll' ? { scrollKey: scrollIdentity(step, label, refs, values) } : {}),
      status:
        i < completed
          ? 'completed'
          : uncertain
            ? 'unknown'
            : i === failedIndex
              ? receipt?.step?.delivery === 'possibly-dispatched'
                ? 'unknown'
                : receipt
                  ? 'not-dispatched'
                  : 'failed'
              : 'pending',
    };
  });
  const redact = (value: string) =>
    values.reduce((result, secret) => result.split(secret).join('••••'), value);
  const warning = text(data.observationError, 6000) ?? text(data.notice, 6000);
  const verifyStep =
    receipt?.step?.delivery === 'possibly-dispatched' ? receipt.step.ordinal : undefined;
  // Interrupted input is never a confirmed failure (or a safe opportunity to resubmit).
  let attention: BrowserToolView['attention'];
  if (uncertain || verifyStep || (warning && state === 'ok')) attention = 'verify';
  else if (manualChange.test(error ?? '')) attention = 'interrupted';
  else if (cancellation.test(error ?? '')) attention = 'cancelled';
  const lastClick =
    action === 'click' ? args : rawSteps.at(-1)?.action === 'click' ? rawSteps.at(-1) : undefined;
  const clickKey =
    tabId && lastClick && !attention ? controlKey(lastClick, refs, values) : undefined;
  const missedClick =
    state === 'error' &&
    receipt?.step?.delivery === 'not-dispatched' &&
    receipt.step.ordinal === rawSteps.length &&
    receipt.error.startsWith('Target not found: ')
      ? clickKey
      : undefined;
  const sentClick =
    state === 'ok' &&
    !data.error &&
    !data.pendingRequests &&
    (data.actionCompleted === true ||
      typeof data.observation === 'string' ||
      (rawSteps.length > 0 && completed === rawSteps.length))
      ? clickKey
      : undefined;
  const scrollKey =
    state === 'ok' && !attention && tabId
      ? action === 'scroll'
        ? scrollIdentity(args, label, refs, values)
        : steps.length === 1
          ? steps[0].scrollKey
          : undefined
      : undefined;
  const count =
    busy || invalidWaitStep
      ? 0
      : receipt
        ? completed + (verifyStep ? 1 : 0)
        : !rawSteps.length || (uncertain && !legacyConfirmed)
          ? 1
          : completed + (failedIndex >= completed && failedIndex < rawSteps.length ? 1 : 0);
  return {
    label,
    steps,
    count,
    ...(missedClick ? { missedClick } : {}),
    ...(sentClick ? { sentClick } : {}),
    ...(scrollKey ? { scrollKey } : {}),
    ...(attention ? { attention } : {}),
    ...(verifyStep ? { verifyStep } : {}),
    ...(tabId ? { tabId } : {}),
    ...(target ? { target } : {}),
    ...(error ? { error: redact(error) } : {}),
    ...(invalidWaitStep ? { invalidWaitStep } : {}),
    ...(warning ? { warning: redact(warning) } : {}),
  };
}

/** Keep only names of controls actually present in tool observations; never store field values. */
export function recordBrowserRefs(refs: Map<string, string>, output: string | null): void {
  const data = resultRecord(output);
  const add = (ref: unknown, name: unknown) => {
    if (typeof ref !== 'string' || !/^[\w:-]{1,160}$/.test(ref) || !text(name, 200)) return;
    if (refs.size >= 1000) refs.delete(refs.keys().next().value!);
    refs.set(ref, text(name, 200)!);
  };
  if (Array.isArray(data.entries))
    for (const entry of data.entries) if (record(entry)) add(entry.ref, entry.name);
  const source = typeof data.observation === 'string' ? data.observation : outputText(output);
  for (const match of source
    .slice(0, 200000)
    .matchAll(/-\s+\S+\s+"((?:\\.|[^"\\])*)"\s+\[ref=([^\]]+)\]/g)) {
    try {
      add(match[2], JSON.parse(`"${match[1]}"`));
    } catch {
      /* malformed page labels cannot break the timeline */
    }
  }
}

function receiptTab(data: Record<string, unknown>): string | undefined {
  const id = data.tabId ?? data.selected ?? data.opened;
  return typeof id === 'string' && id.length > 0 && id.length <= 512 && !/[\s\p{Cc}]/u.test(id)
    ? id
    : undefined;
}

export function browserResultTab(output: string | null): string | undefined {
  return receiptTab(resultRecord(output));
}
