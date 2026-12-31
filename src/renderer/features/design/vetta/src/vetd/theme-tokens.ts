import { parse, type Declaration } from 'postcss';
import { validStyle } from './layer-style';

const literal = (value: string) => !value.startsWith('var(') && validStyle('color', value);

// Parse as data only. Do not resolve imports, run plugins, or apply project styles to the host.
function declarations(css: string) {
  const colors = new Map<string, Declaration | null>();
  const fonts = new Set<string>();
  if (css.length > 1024 * 1024) return null;
  try {
    const root = parse(css, { from: undefined });
    for (const rule of root.nodes) {
      if (rule.type !== 'atrule' || rule.name !== 'theme' || !rule.nodes) continue;
      for (const node of rule.nodes) {
        if (node.type !== 'decl') continue;
        const { prop, value } = node;
        if (/^--color-[a-z][a-z0-9-]{0,100}$/.test(prop)) {
          colors.set(prop, colors.has(prop) || !literal(value) || node.important ? null : node);
        } else if (/^--font-[a-z][a-z0-9-]*$/.test(prop) && validStyle('fontFamily', value)) {
          for (const name of value.split(',')) fonts.add(name.trim().replace(/^['"]|['"]$/g, ''));
        }
      }
    }
    return { colors, fonts };
  } catch {
    return null;
  }
}

export function readThemeTokens(css: string) {
  const data = declarations(css);
  return {
    colors: Array.from(data?.colors ?? []).flatMap(([name, node]) => node ? [{ name, value: node.value }] : []),
    fonts: Array.from(data?.fonts ?? []),
  };
}

export function replaceThemeToken(css: string, name: string, value: string): string | null {
  if (!literal(value)) return null;
  const node = declarations(css)?.colors.get(name);
  if (!node?.source?.start || node.raws.between === undefined) return null;
  const offset = node.source.start.offset + node.prop.length + node.raws.between.length + Number(css.startsWith('\uFEFF'));
  if (!css.startsWith(node.value, offset)) return null;
  return css.slice(0, offset) + value + css.slice(offset + node.value.length);
}
