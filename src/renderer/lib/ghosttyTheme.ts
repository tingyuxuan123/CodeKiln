// Ghostty theme utilities - uses pre-generated themes JSON

import terminalThemes from '@/data/terminal-themes.json';

export interface GhosttyTheme {
  name: string;
  palette: string[]; // 16 colors (0-15)
  background: string;
  foreground: string;
  cursorColor: string;
  cursorText: string;
  selectionBackground: string;
  selectionForeground: string;
}

export interface XtermTheme {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  selectionForeground: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}

// Type for the imported themes
const themes = terminalThemes as Record<string, GhosttyTheme>;

// Get all theme names sorted alphabetically
export function getThemeNames(): string[] {
  return Object.keys(themes).sort((a, b) => a.localeCompare(b));
}

// Get a specific theme by name
export function getTheme(name: string): GhosttyTheme | undefined {
  return themes[name];
}

// Convert GhosttyTheme to xterm.js ITheme format
export function ghosttyToXterm(theme: GhosttyTheme): XtermTheme {
  return {
    background: theme.background,
    foreground: theme.foreground,
    cursor: theme.cursorColor,
    cursorAccent: theme.cursorText,
    selectionBackground: theme.selectionBackground,
    selectionForeground: theme.selectionForeground,
    black: theme.palette[0],
    red: theme.palette[1],
    green: theme.palette[2],
    yellow: theme.palette[3],
    blue: theme.palette[4],
    magenta: theme.palette[5],
    cyan: theme.palette[6],
    white: theme.palette[7],
    brightBlack: theme.palette[8],
    brightRed: theme.palette[9],
    brightGreen: theme.palette[10],
    brightYellow: theme.palette[11],
    brightBlue: theme.palette[12],
    brightMagenta: theme.palette[13],
    brightCyan: theme.palette[14],
    brightWhite: theme.palette[15],
  };
}

// Get xterm theme by name
export function getXtermTheme(name: string): XtermTheme | undefined {
  const theme = getTheme(name);
  return theme ? ghosttyToXterm(theme) : undefined;
}

// Default dark theme for fallback
export const defaultDarkTheme: XtermTheme = {
  background: '#1e1e1e',
  foreground: '#d4d4d4',
  cursor: '#d4d4d4',
  cursorAccent: '#1e1e1e',
  selectionBackground: '#264f78',
  selectionForeground: '#ffffff',
  black: '#000000',
  red: '#cd3131',
  green: '#0dbc79',
  yellow: '#e5e510',
  blue: '#2472c8',
  magenta: '#bc3fbc',
  cyan: '#11a8cd',
  white: '#e5e5e5',
  brightBlack: '#666666',
  brightRed: '#f14c4c',
  brightGreen: '#23d18b',
  brightYellow: '#f5f543',
  brightBlue: '#3b8eea',
  brightMagenta: '#d670d6',
  brightCyan: '#29b8db',
  brightWhite: '#ffffff',
};

// Default light theme for fallback
export const defaultLightTheme: XtermTheme = {
  background: '#ffffff',
  foreground: '#333333',
  cursor: '#333333',
  cursorAccent: '#ffffff',
  selectionBackground: '#add6ff',
  selectionForeground: '#000000',
  black: '#000000',
  red: '#cd3131',
  green: '#00bc00',
  yellow: '#949800',
  blue: '#0451a5',
  magenta: '#bc05bc',
  cyan: '#0598bc',
  white: '#555555',
  brightBlack: '#666666',
  brightRed: '#cd3131',
  brightGreen: '#14ce14',
  brightYellow: '#b5ba00',
  brightBlue: '#0451a5',
  brightMagenta: '#bc05bc',
  brightCyan: '#0598bc',
  brightWhite: '#a5a5a5',
};

interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseColorWithAlpha(color: string): RGBA | null {
  const c = color.trim();

  if (c === 'transparent') return null;

  const hex6 = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(c);
  if (hex6) {
    return {
      r: Number.parseInt(hex6[1], 16),
      g: Number.parseInt(hex6[2], 16),
      b: Number.parseInt(hex6[3], 16),
      a: 1,
    };
  }

  const hex3 = /^#?([a-f\d])([a-f\d])([a-f\d])$/i.exec(c);
  if (hex3) {
    return {
      r: Number.parseInt(hex3[1] + hex3[1], 16),
      g: Number.parseInt(hex3[2] + hex3[2], 16),
      b: Number.parseInt(hex3[3] + hex3[3], 16),
      a: 1,
    };
  }

  const hex8 = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(c);
  if (hex8) {
    return {
      r: Number.parseInt(hex8[1], 16),
      g: Number.parseInt(hex8[2], 16),
      b: Number.parseInt(hex8[3], 16),
      a: Number.parseInt(hex8[4], 16) / 255,
    };
  }

  // 同时接受旧式 rgb(a, b, c) 与现代 rgb(a b c) / rgb(a b c / alpha)
  const rgbaMatch =
    /^rgba?\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)/.exec(c);
  if (rgbaMatch) {
    return {
      r: Number.parseInt(rgbaMatch[1], 10),
      g: Number.parseInt(rgbaMatch[2], 10),
      b: Number.parseInt(rgbaMatch[3], 10),
      a: rgbaMatch[4] ? Number.parseFloat(rgbaMatch[4]) : 1,
    };
  }

  return null;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const rgba = parseColorWithAlpha(hex);
  return rgba ? { r: rgba.r, g: rgba.g, b: rgba.b } : null;
}

export function hexToRgba(color: string, opacity: number): string {
  const rgba = parseColorWithAlpha(color);
  if (!rgba) return color;
  const newAlpha = Math.max(0, Math.min(1, opacity / 100));
  const finalAlpha = rgba.a * newAlpha;
  return `rgba(${rgba.r}, ${rgba.g}, ${rgba.b}, ${finalAlpha})`;
}

function getLuminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const [r, g, b] = [rgb.r, rgb.g, rgb.b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 颜色是否落在深色一侧;无法解析时按深色处理(终端默认深底) */
export function isDarkColor(color: string): boolean {
  if (!parseColorWithAlpha(color)) return true;
  return getLuminance(color) < 0.5;
}

/** 颜色字符串能否被 #rgb / #rrggbb(aa) / rgb() / rgba() 解析 */
export function isColorParsable(color: string): boolean {
  return parseColorWithAlpha(color) !== null;
}
