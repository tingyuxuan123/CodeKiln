/**
 * 颜色解析与对比度计算：样式门禁（scripts 与测试）和运行时主题校验共用一份实现。
 *
 * 只解析能确定值的写法；`color-mix()`、`oklch()`、`currentcolor` 这类求不出具体通道的
 * 值返回 null，由调用方归入 unresolved，而不是猜一个近似色让门禁自欺。
 */

export interface Rgba {
  /** 0–255 */
  r: number;
  /** 0–255 */
  g: number;
  /** 0–255 */
  b: number;
  /** 0–1 */
  a: number;
}

export type ContrastKind = 'text' | 'ui';

export interface ContrastPair {
  /** 前景 token 名，带 `--`；ThemePalette 场景用字段名。 */
  fg: string;
  bg: string;
  /**
   * 背景是半透明叠层时的底：它实际压在哪块表面上。缺这个声明时半透明背景
   * 归入 unresolved，而不是默认叠到黑色上凭空算出一个漂亮数字。
   */
  base?: string;
  /** WCAG 阈值：正文 4.5，大字与非文本控件 3。 */
  min: number;
  kind: ContrastKind;
  /** 已知例外或豁免理由，写进来是为了不让豁免隐身。 */
  note?: string;
}

export interface ContrastIssue {
  fg: string;
  bg: string;
  /** 缺失 token 时为 0。 */
  ratio: number;
  min: number;
  kind: ContrastKind;
  /** 引用不到 token 时是被缺的那个 token 名。 */
  missing?: string;
  note?: string;
}

export interface UnresolvedColor {
  token: string;
  value: string;
}

export interface ContrastReport {
  issues: ContrastIssue[];
  unresolved: UnresolvedColor[];
}

const HEX = /^#([0-9a-f]{3,8})$/;
const RGB = /^rgba?\(([^)]*)\)$/;
const VAR = /^var\(\s*(--[a-z0-9-]+)\s*(?:,[^)]*)?\)$/;
const TOKEN_REF = /^--[a-z0-9-]+$/;
const MAX_VAR_DEPTH = 8;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** 单个通道值：`128`、`"50%"` 都换算到 0–255。 */
function channel(raw: string): number | null {
  const text = raw.trim();
  if (!text) return null;
  if (text.endsWith('%')) {
    const percent = Number.parseFloat(text.slice(0, -1));
    return Number.isFinite(percent) ? clamp((percent / 100) * 255, 0, 255) : null;
  }
  const value = Number.parseFloat(text);
  return Number.isFinite(value) ? clamp(value, 0, 255) : null;
}

/** alpha 值：`0.5`、`"12%"` 都换算到 0–1。 */
function alpha(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 1;
  const text = raw.trim();
  if (text.endsWith('%')) {
    const percent = Number.parseFloat(text.slice(0, -1));
    return Number.isFinite(percent) ? clamp(percent / 100, 0, 1) : 1;
  }
  const value = Number.parseFloat(text);
  return Number.isFinite(value) ? clamp(value, 0, 1) : 1;
}

function parseHex(body: string): Rgba | null {
  const digits = body.length;
  if (digits !== 3 && digits !== 4 && digits !== 6 && digits !== 8) return null;
  const long = digits === 6 || digits === 8;
  const pair = (index: number): number => {
    if (long) return Number.parseInt(body.slice(index * 2, index * 2 + 2), 16);
    const single = body[index] as string;
    return Number.parseInt(`${single}${single}`, 16);
  };
  const hasAlpha = digits === 4 || digits === 8;
  return {
    r: pair(0),
    g: pair(1),
    b: pair(2),
    a: hasAlpha ? pair(3) / 255 : 1,
  };
}

function parseRgb(body: string): Rgba | null {
  const slash = body.split('/');
  const rgbPart = slash[0];
  let alphaPart = slash[1];
  if (rgbPart === undefined) return null;
  let parts = rgbPart
    .split(',')
    .flatMap((part) => part.trim().split(/\s+/))
    .filter((part) => part !== '');
  // 旧写法 `rgba(0, 0, 0, 0.5)`：alpha 是逗号分隔的第四段。
  if (alphaPart === undefined && body.includes(',') && parts.length === 4) {
    alphaPart = parts[3];
    parts = parts.slice(0, 3);
  }
  if (parts.length !== 3) return null;
  const [r, g, b] = parts.map(channel);
  if (r === null || g === null || b === null) return null;
  return { r, g, b, a: alpha(alphaPart) };
}

/** 解析一个具体的颜色写法；含 var() / color-mix() / oklch() 等一律返回 null。 */
export function parseColor(input: string): Rgba | null {
  const text = input.trim().toLowerCase();
  if (!text) return null;
  if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const hex = HEX.exec(text);
  if (hex) return parseHex(hex[1] as string);
  const rgb = RGB.exec(text);
  if (rgb) return parseRgb(rgb[1] as string);
  return null;
}

/**
 * 按给定的 token 表求值：接受 `var(--x)`、裸 `--x` 或直接的颜色写法。
 * 循环引用与引用不到都返回 null。
 */
export function resolveColor(
  input: string,
  tokens: Record<string, string>,
  depth = 0
): Rgba | null {
  if (depth > MAX_VAR_DEPTH) return null;
  const text = input.trim();
  const reference = VAR.exec(text)?.[1] ?? (TOKEN_REF.test(text) ? text : undefined);
  if (reference === undefined) return parseColor(text);
  const next = tokens[reference];
  if (next === undefined) return null;
  return resolveColor(next, tokens, depth + 1);
}

/** 前景叠加到背景上（alpha over），返回不透明结果；两者都透明时返回全透明。 */
export function composite(fg: Rgba, bg: Rgba): Rgba {
  const out = fg.a + bg.a * (1 - fg.a);
  if (out <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  const mix = (top: number, bottom: number): number =>
    (top * fg.a + bottom * bg.a * (1 - fg.a)) / out;
  return { r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b), a: out };
}

const linear = (channelValue: number): number => {
  const c = channelValue / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/** WCAG 相对亮度。 */
export function relativeLuminance(color: Rgba): number {
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
}

/** 对比度比值，范围 1–21。半透明前景先叠到背景上再比。 */
export function contrastRatio(fg: Rgba, bg: Rgba): number {
  const top = fg.a < 1 && bg.a === 1 ? composite(fg, bg) : fg;
  const bottom = bg.a === 1 ? bg : composite(bg, { r: 0, g: 0, b: 0, a: 1 });
  const a = relativeLuminance(top);
  const b = relativeLuminance(bottom);
  const [high, low] = a >= b ? [a, b] : [b, a];
  return (high + 0.05) / (low + 0.05);
}

/**
 * 逐 pair 校验一份 token 表。缺 token 每个只报一次（不是每个 pair 一次），
 * 求不出值的进 unresolved。
 */
export function contrastIssues(
  colors: Record<string, string>,
  pairs: readonly ContrastPair[]
): ContrastReport {
  const issues: ContrastIssue[] = [];
  const unresolved: UnresolvedColor[] = [];
  const missing = new Set<string>();
  const badValue = new Set<string>();
  const cache = new Map<string, Rgba | null>();

  const colorOf = (token: string): Rgba | null => {
    const cached = cache.get(token);
    if (cached !== undefined) return cached;
    const value = colors[token];
    const parsed = value === undefined ? null : resolveColor(value, colors);
    cache.set(token, parsed);
    if (parsed === null) {
      if (value === undefined) missing.add(token);
      else if (!badValue.has(token)) {
        badValue.add(token);
        unresolved.push({ token, value });
      }
    }
    return parsed;
  };

  for (const pair of pairs) {
    const fg = colorOf(pair.fg);
    let bg = colorOf(pair.bg);
    if (fg === null || bg === null) continue;
    if (bg.a < 1) {
      const base = pair.base === undefined ? null : colorOf(pair.base);
      if (base === null) {
        if (pair.base === undefined && !badValue.has(pair.bg)) {
          badValue.add(pair.bg);
          unresolved.push({
            token: pair.bg,
            value: `${colors[pair.bg] ?? ''}（半透明背景未声明 base）`,
          });
        }
        continue;
      }
      bg = composite(bg, base);
    }
    const ratio = contrastRatio(fg, bg);
    if (ratio >= pair.min) continue;
    issues.push({
      fg: pair.fg,
      bg: pair.bg,
      ratio,
      min: pair.min,
      kind: pair.kind,
      ...(pair.note ? { note: pair.note } : {}),
    });
  }

  for (const token of missing) {
    const pair = pairs.find((entry) => entry.fg === token || entry.bg === token);
    issues.push({
      fg: pair?.fg ?? token,
      bg: pair?.bg ?? token,
      ratio: 0,
      min: pair?.min ?? 4.5,
      kind: pair?.kind ?? 'text',
      missing: token,
    });
  }

  return { issues, unresolved };
}

/** 便于日志与测试输出：比写成 `3.4461:1` 的三行断言更好读。 */
export function formatIssue(issue: ContrastIssue): string {
  if (issue.missing) return `${issue.fg} / ${issue.bg}: 引用了不存在的 token ${issue.missing}`;
  return `${issue.fg} on ${issue.bg}: ${issue.ratio.toFixed(2)}:1 < ${issue.min}:1`;
}
