export const COMPUTER_MODES = ['background', 'watch', 'record', 'direct'] as const;
export type ComputerMode = (typeof COMPUTER_MODES)[number];

export const DESKTOP_WORKFLOW_METHODS = [
  'read',
  'apps',
  'launch',
  'focused',
  'selection',
  'click',
  'fill',
  'select',
  'check',
  'uncheck',
  'drop',
  'type',
  'value',
  'has',
  'waitFor',
  'waitText',
  'waitIdle',
  'scroll',
  'sequence',
] as const;
export type DesktopWorkflowMethod = (typeof DESKTOP_WORKFLOW_METHODS)[number];
export interface DesktopWorkflowRequest {
  method: DesktopWorkflowMethod;
  args: unknown[];
}
export interface DesktopWorkflowResult {
  value?: unknown;
  steps: string[];
  warnings: string[];
}

export function isDesktopWorkflowRead(method: DesktopWorkflowMethod): boolean {
  return [
    'read',
    'apps',
    'focused',
    'selection',
    'value',
    'has',
    'waitFor',
    'waitText',
    'waitIdle',
  ].includes(method);
}

const str = (value: unknown, max = 4096): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && !value.includes('\0');
const obj = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, min: number, max: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
const text = (value: unknown) =>
  typeof value === 'string' && value.length <= 128 * 1024 && !value.includes('\0');
// Upstream refs do not carry the guest's authorized-window binding. Use names here,
// or the separately observed CodeKiln eN handles through win.ref().
const control = (value: unknown) => str(value) && !/^@\w+:e\d+$/u.test(value);
function options(value: unknown): boolean {
  if (value === undefined) return true;
  if (!obj(value)) return false;
  return Object.entries(value).every(([key, v]) => {
    if (['all', 'picture', 'refs', 'multiline'].includes(key)) return typeof v === 'boolean';
    if (key === 'over') return control(v);
    if (['near', 'role'].includes(key)) return str(v);
    if (key === 'nth') return integer(v, 1, 1000);
    if (key === 'timeout') return integer(v, 0, 120_000);
    if (key === 'quiet') return integer(v, 0, 10_000);
    if (key === 'at') return v === 'start' || v === 'end';
    if (key === 'final') return v === false || str(v, 200);
    return false;
  });
}
const point = (v: unknown) =>
  obj(v) &&
  Object.keys(v).every((k) => k === 'x' || k === 'y') &&
  typeof v.x === 'number' &&
  Number.isFinite(v.x) &&
  v.x >= 0 &&
  v.x <= 32768 &&
  typeof v.y === 'number' &&
  Number.isFinite(v.y) &&
  v.y >= 0 &&
  v.y <= 32768;

export function normalizeDesktopWorkflow(
  method: unknown,
  args: unknown
): DesktopWorkflowRequest | null {
  if (
    typeof method !== 'string' ||
    !DESKTOP_WORKFLOW_METHODS.includes(method as DesktopWorkflowMethod) ||
    !Array.isArray(args)
  )
    return null;
  try {
    if (JSON.stringify(args).length > 192 * 1024) return null;
  } catch {
    return null;
  }
  const name = method as DesktopWorkflowMethod;
  const [window, target, value, more] = args;
  let valid = false;
  if (name === 'apps') valid = args.length <= 1 && (window === undefined || str(window, 512));
  else if (!str(window, 512)) return null;
  else if (name === 'launch') valid = args.length === 1 && !/^\s*-|[:\\/\r\n]/u.test(window);
  else if (name === 'focused') valid = args.length === 1;
  else if (name === 'read' || name === 'waitIdle') valid = args.length <= 2 && options(target);
  else if (name === 'selection')
    valid = args.length <= 3 && (target === undefined || control(target)) && options(value);
  else if (['fill', 'select', 'type'].includes(name))
    valid =
      args.length >= 3 &&
      args.length <= 4 &&
      (control(target) || (name === 'fill' && point(target))) &&
      text(value) &&
      options(more);
  else if (name === 'drop') {
    const files = Array.isArray(target) ? target : [target];
    valid =
      args.length >= 3 &&
      args.length <= 4 &&
      files.length > 0 &&
      files.length <= 100 &&
      files.every((f) => str(f) && /^[a-z]:[\\/]/iu.test(f) && !f.split(/[\\/]/u).includes('..')) &&
      (control(value) || point(value)) &&
      options(more);
  } else if (name === 'scroll')
    valid =
      args.length <= 3 &&
      (target === undefined || (integer(target, -15, 15) && target !== 0)) &&
      options(value);
  else if (name === 'sequence')
    valid =
      args.length === 2 &&
      Array.isArray(target) &&
      target.length > 0 &&
      target.length <= 100 &&
      target.every((entry) => {
        if (!obj(entry) || Object.keys(entry).length !== 1) return false;
        if (Object.hasOwn(entry, 'click')) return control(entry.click);
        if (Object.hasOwn(entry, 'press')) return str(entry.press, 120);
        return (
          Array.isArray(entry.type) &&
          entry.type.length === 2 &&
          control(entry.type[0]) &&
          text(entry.type[1])
        );
      });
  else if (name === 'waitText')
    valid =
      args.length >= 2 &&
      args.length <= 4 &&
      str(target) &&
      (value === undefined || integer(value, 0, 120_000) || options(value)) &&
      options(more);
  else valid = args.length >= 2 && args.length <= 3 && control(target) && options(value);
  return valid ? { method: name, args } : null;
}
