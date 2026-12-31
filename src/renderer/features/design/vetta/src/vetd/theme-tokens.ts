import { parse, type AtRule, type Declaration } from 'postcss';
import { validStyle } from './layer-style';

const literal = (value: string) => typeof value === 'string' && !value.startsWith('var(') && validStyle('color', value);
const validName = (name: string) => typeof name === 'string' && /^--color-[a-z][a-z0-9-]{0,100}$/.test(name);
export const initialThemeColor = '#808080';

// Parse as data only. Do not resolve imports, run plugins, or apply project styles to the host.
function declarations(css: string) {
  const colors = new Map<string, Declaration | null>();
  let theme: AtRule | undefined;
  const fonts = new Set<string>();
  if (css.length > 1024 * 1024) return null;
  try {
    const root = parse(css, { from: undefined });
    for (const rule of root.nodes) {
      if (rule.type !== 'atrule' || rule.name !== 'theme' || !rule.nodes) continue;
      theme ??= rule;
      for (const node of rule.nodes) {
        if (node.type !== 'decl') continue;
        const { prop, value } = node;
        if (validName(prop)) {
          colors.set(prop, colors.has(prop) || !literal(value.trimEnd()) || node.important ? null : node);
        } else if (/^--font-[a-z][a-z0-9-]*$/.test(prop) && validStyle('fontFamily', value)) {
          for (const name of value.split(',')) fonts.add(name.trim().replace(/^['"]|['"]$/g, ''));
        }
      }
    }
    return { colors, fonts, theme };
  } catch {
    return null;
  }
}

export function readThemeTokens(css: string) {
  const data = declarations(css);
  return {
    colors: Array.from(data?.colors ?? []).flatMap(([name, node]) => node ? [{ name, value: node.value.trimEnd() }] : []),
    fonts: Array.from(data?.fonts ?? []),
  };
}

export function replaceThemeToken(css: string, name: string, value: string): string | null {
  if (!literal(value)) return null;
  const node = declarations(css)?.colors.get(name);
  if (!node?.source?.start || node.raws.between === undefined) return null;
  const offset = node.source.start.offset + node.prop.length + node.raws.between.length + Number(css.startsWith('\uFEFF'));
  if (!css.startsWith(node.value, offset)) return null;
  return css.slice(0, offset) + value + css.slice(offset + node.value.trimEnd().length);
}

// Edit only the declaration span. Serializing the complete stylesheet would also rewrite
// unrelated formatting, and replacing token strings globally can corrupt comments and URLs.
export function renameThemeToken(css: string, name: string, next: string): string | null {
  const data = declarations(css);
  const node = data?.colors.get(name);
  if (!node?.source?.start || !validName(next)) return null;
  if (next === name) return css;
  if (data?.colors.has(next)) return null;
  const start = node.source.start.offset + Number(css.startsWith('\uFEFF'));
  return css.startsWith(name, start) ? css.slice(0, start) + next + css.slice(start + name.length) : null;
}

export function deleteThemeToken(css: string, name: string): string | null {
  const node = declarations(css)?.colors.get(name);
  if (!node?.source?.start || !node.source.end) return null;
  const bom = Number(css.startsWith('\uFEFF'));
  const start = node.source.start.offset + bom;
  if (!css.startsWith(name, start)) return null;
  let end = node.source.end.offset + bom;
  if (css[end - 1] !== ';') end = start + css.slice(start, end).trimEnd().length;
  // Only consume the surrounding whitespace if this declaration owns the entire line.
  const line = css.lastIndexOf('\n', start - 1) + 1;
  const newline = css.indexOf('\n', end);
  if (newline !== -1 && /^[\t ]*$/.test(css.slice(line, start)) && /^[\t ]*\r?$/.test(css.slice(end, newline))) {
    return css.slice(0, line) + css.slice(newline + 1);
  }
  return css.slice(0, start) + css.slice(end);
}

export function addThemeToken(css: string, name: string, value: string): string | null {
  if (!validName(name) || !literal(value)) return null;
  const data = declarations(css);
  if (!data || data.colors.has(name)) return null;
  const eol = css.includes('\r\n') ? '\r\n' : '\n';
  const statement = `${name}: ${value};`;
  const { theme } = data;
  if (!theme) return `${css}${css && !css.endsWith('\n') ? eol : ''}@theme {${eol}  ${statement}${eol}}${eol}`;
  if (!theme.source?.end) return null;
  const close = theme.source.end.offset + Number(css.startsWith('\uFEFF')) - 1;
  if (css[close] !== '}') return null;
  const prefix = css.slice(0, close).trimEnd();
  const tail = css.slice(prefix.length);
  const indent = theme.nodes?.find((n) => n.type === 'decl')?.raws.before?.match(/\n([ \t]*)$/)?.[1] ?? '  ';
  const last = theme.nodes?.findLast((n) => n.type !== 'comment');
  const separator = last?.type === 'decl' && !theme.raws.semicolon ? ';' : '';
  return `${prefix}${separator}${eol}${indent}${statement}${tail.includes('\n') && /^\s*\n/.test(tail) ? '' : eol}${tail}`;
}
