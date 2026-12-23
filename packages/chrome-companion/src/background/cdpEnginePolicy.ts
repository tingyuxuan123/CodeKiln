type Params = Record<string, unknown>;

export const isRecord = (value: unknown): value is Params =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export const isCoordinate = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 10_000_000;

function only(params: Params, ...keys: string[]): boolean {
  return Object.keys(params).every((key) => keys.includes(key));
}

function int(value: unknown, max: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;
}

function validClip(clip: unknown): boolean {
  if (!isRecord(clip) || !only(clip, 'x', 'y', 'width', 'height', 'scale')) return false;
  const { x, y, width, height, scale } = clip;
  return (
    scale === 1 &&
    isCoordinate(x) &&
    isCoordinate(y) &&
    isCoordinate(width) &&
    width > 0 &&
    width <= 16_384 &&
    isCoordinate(height) &&
    height > 0 &&
    height <= 16_384 &&
    width * height <= 32_000_000
  );
}

function validKey(params: Params): boolean {
  const {
    type,
    key,
    code,
    modifiers,
    text,
    unmodifiedText,
    commands,
    windowsVirtualKeyCode,
    nativeVirtualKeyCode,
  } = params;
  if (type === 'char') {
    return (
      only(params, 'type', 'text', 'unmodifiedText') &&
      typeof text === 'string' &&
      text.length === 1 &&
      unmodifiedText === text
    );
  }
  return (
    only(
      params,
      'type',
      'key',
      'code',
      'modifiers',
      'windowsVirtualKeyCode',
      'nativeVirtualKeyCode',
      'commands'
    ) &&
    (type === 'rawKeyDown' || type === 'keyUp') &&
    typeof key === 'string' &&
    key.length > 0 &&
    key.length <= 64 &&
    typeof code === 'string' &&
    code.length > 0 &&
    code.length <= 64 &&
    int(modifiers, 15) &&
    (windowsVirtualKeyCode === undefined || int(windowsVirtualKeyCode, 65_535)) &&
    (nativeVirtualKeyCode === undefined || int(nativeVirtualKeyCode, 65_535)) &&
    (commands === undefined ||
      (type === 'rawKeyDown' &&
        key === 'a' &&
        code === 'KeyA' &&
        (modifiers === 2 || modifiers === 4) &&
        Array.isArray(commands) &&
        commands.length === 1 &&
        commands[0] === 'selectAll'))
  );
}

/** Only the trusted Main browser host emits these shapes. Model-supplied CDP is not a transport API. */
export function parseCdpCommand(raw: Params) {
  const { method, params } = raw;
  if (!isRecord(params) || !only(raw, 'tabId', 'method', 'params'))
    throw new Error('Invalid CDP request');
  switch (method) {
    case 'Page.getLayoutMetrics':
      if (Object.keys(params).length === 0) return { method, params } as const;
      break;
    case 'Runtime.evaluate':
      if (
        only(params, 'expression', 'awaitPromise', 'returnByValue') &&
        typeof params.expression === 'string' &&
        params.expression.length > 0 &&
        params.expression.length <= 1_048_576 &&
        params.awaitPromise === true &&
        params.returnByValue === true
      )
        return { method, params } as const;
      break;
    case 'Input.insertText':
      if (
        only(params, 'text') &&
        typeof params.text === 'string' &&
        params.text.length <= 1_048_576
      )
        return { method, params } as const;
      break;
    case 'Input.dispatchKeyEvent':
      if (validKey(params)) return { method, params } as const;
      break;
    case 'Input.dispatchMouseEvent':
      if (
        only(params, 'type', 'x', 'y', 'button', 'buttons', 'clickCount') &&
        (params.type === 'mousePressed' ||
          params.type === 'mouseReleased' ||
          params.type === 'mouseMoved') &&
        isCoordinate(params.x) &&
        isCoordinate(params.y) &&
        (params.button === undefined || params.button === 'left' || params.button === 'none') &&
        (params.buttons === undefined || int(params.buttons, 1)) &&
        (params.clickCount === undefined || int(params.clickCount, 1))
      )
        return { method, params } as const;
      break;
    case 'Page.captureScreenshot':
      if (
        only(params, 'format', 'quality', 'captureBeyondViewport', 'clip') &&
        (params.format === undefined || params.format === 'jpeg' || params.format === 'png') &&
        (params.quality === undefined || int(params.quality, 100)) &&
        (params.captureBeyondViewport === undefined ||
          typeof params.captureBeyondViewport === 'boolean') &&
        (params.clip === undefined || validClip(params.clip))
      )
        return { method, params } as const;
      break;
  }
  throw new Error('Unsupported CDP method or parameters');
}

export type CdpCommand = ReturnType<typeof parseCdpCommand>;
