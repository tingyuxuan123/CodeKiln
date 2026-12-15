import { composite, parseColor, type Rgba, resolveColor } from '@shared/contrast';
import type { PluginThemeSnapshot } from '@/plugins/themeBridge';

// Mermaid 的 base 主题需要具体色值；插件还可提供 oklch / color-mix 等浏览器颜色。
function browserColor(value?: string): Rgba | null {
  if (!value || typeof OffscreenCanvas === 'undefined' || !CSS.supports('color', value))
    return null;
  const context = new OffscreenCanvas(1, 1).getContext('2d');
  if (!context) return null;
  context.fillStyle = value;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b, alpha] = context.getImageData(0, 0, 1, 1).data;
  return { r, g, b, a: alpha / 255 };
}

function hex({ r, g, b }: Rgba): string {
  return `#${[r, g, b].map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;
}

/** 半透明描边在原始面板色上合成；离开应用后的 SVG/PNG 不依赖 CSS 变量或壁纸。 */
export function mermaidThemeVariables({ theme, variables }: PluginThemeSnapshot) {
  const darkMode = theme === 'dark';
  const read = (key: string) => resolveColor(key, variables) ?? browserColor(variables[key]);
  const base = parseColor(darkMode ? '#1b1b1d' : '#ffffff')!;
  const panel = composite(read('--panel') ?? read('--background') ?? base, base);
  const background = hex(panel);
  const color = (key: string, fallback: string) => {
    const value = read(key);
    return value ? hex(composite(value, panel)) : fallback;
  };
  const text = color('--foreground', darkMode ? '#e6e6e7' : '#1f1f1f');
  const line = color('--muted-foreground', text);
  const muted = color('--muted', background);
  const border = color('--border', line);
  const brand = color('--brand', line);
  return {
    darkMode,
    background,
    primaryColor: muted,
    primaryTextColor: text,
    primaryBorderColor: border,
    secondaryColor: background,
    secondaryTextColor: text,
    secondaryBorderColor: brand,
    tertiaryColor: background,
    tertiaryTextColor: text,
    tertiaryBorderColor: border,
    textColor: text,
    lineColor: line,
    nodeTextColor: text,
    edgeLabelBackground: background,
    clusterBkg: background,
    clusterBorder: border,
    actorLineColor: line,
    signalColor: line,
    signalTextColor: text,
    noteBkgColor: muted,
    noteBorderColor: brand,
    noteTextColor: text,
  };
}
