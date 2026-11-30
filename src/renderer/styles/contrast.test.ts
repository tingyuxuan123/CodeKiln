import { readFileSync } from 'node:fs';
import { type ContrastPair, contrastIssues, formatIssue } from '@shared/contrast';
import { KNOWN_TOKEN_PAIR_DEVIATIONS, TOKEN_PAIRS } from '@shared/contrastPairs';
import postcss, { type Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

/**
 * 样式层对比度门禁：把每套主题作用域解析成一张 token 表，逐 pair 断言 WCAG 阈值。
 * 这是 P0-1 的一半——另一半是 `scripts/lint/color-literals.mjs` 的字面量扫描。
 *
 * 新增一套浅色方案或改一个语义色，这里会自动跟着校验，不必再手写一份令牌断言。
 */

const STYLE_DIR = new URL('./', import.meta.url);
const FILES = ['globals.css', 'shared.css', 'kettuLight.css', 'mintLight.css', 'cloudLight.css'];

/** 每个选择器直接声明的 token（不下钻嵌套规则，作用域内的后代规则不算主题定义）。 */
function tokenDeclarations(): Map<string, Record<string, string>> {
  const bySelector = new Map<string, Record<string, string>>();
  for (const file of FILES) {
    const root = postcss.parse(readFileSync(new URL(file, STYLE_DIR), 'utf8'));
    root.walkRules((rule: Rule) => {
      const selector = rule.selector.trim();
      for (const node of rule.nodes ?? []) {
        if (node.type !== 'decl' || !node.prop.startsWith('--')) continue;
        const tokens = bySelector.get(selector) ?? {};
        tokens[node.prop] = node.value;
        bySelector.set(selector, tokens);
      }
    });
  }
  return bySelector;
}

interface Scope {
  name: string;
  tokens: Record<string, string>;
  /** 这套作用域自己改了哪些 token；只校验与它们相关的 pair。 */
  overrides: ReadonlySet<string>;
}

function themeScopes(): Scope[] {
  const bySelector = tokenDeclarations();
  const merged = (...selectors: string[]): Record<string, string> =>
    Object.assign({}, ...selectors.map((selector) => bySelector.get(selector) ?? {}));

  // 浅色与深色的底座：globals.css 与 shared.css 各声明一半令牌。
  const lightBase = merged(':root');
  const darkBase = merged(':root', '.dark');
  const scopes: Scope[] = [
    { name: '默认浅色', tokens: lightBase, overrides: new Set(Object.keys(lightBase)) },
    { name: '默认深色', tokens: darkBase, overrides: new Set(Object.keys(darkBase)) },
  ];

  for (const selector of bySelector.keys()) {
    const palette = /^html\[data-light-palette='(.+)'\]$/.exec(selector)?.[1];
    if (palette) {
      scopes.push({
        name: `浅色方案 ${palette}`,
        tokens: merged(':root', selector),
        overrides: new Set(Object.keys(bySelector.get(selector) ?? {})),
      });
      continue;
    }
    const lightAccent = /^html:not\(\.dark\)\[data-accent='(.+)'\]$/.exec(selector)?.[1];
    if (lightAccent) {
      scopes.push({
        name: `浅色强调色 ${lightAccent}`,
        tokens: merged(':root', selector),
        overrides: new Set(Object.keys(bySelector.get(selector) ?? {})),
      });
      continue;
    }
    const darkAccent = /^html\.dark\[data-accent='(.+)'\]$/.exec(selector)?.[1];
    if (darkAccent) {
      scopes.push({
        name: `深色强调色 ${darkAccent}`,
        tokens: merged(':root', '.dark', selector),
        overrides: new Set(Object.keys(bySelector.get(selector) ?? {})),
      });
    }
  }
  return scopes;
}

const scopes = themeScopes();

/** 只保留与这套作用域改动的 token 相关的 pair，避免同一处偏差在每个强调色下重复报。 */
function pairsFor(scope: Scope): readonly ContrastPair[] {
  if (scope.name.startsWith('默认')) return TOKEN_PAIRS;
  return TOKEN_PAIRS.filter((pair) => scope.overrides.has(pair.fg) || scope.overrides.has(pair.bg));
}

describe('样式层对比度门禁', () => {
  it('每套主题作用域都能被解析出 token 表', () => {
    expect(scopes.length).toBeGreaterThanOrEqual(2);
    for (const scope of scopes) {
      expect(Object.keys(scope.tokens).length).toBeGreaterThan(10);
    }
  });

  it('pair 表里的每个 token 都真实存在于默认浅色与默认深色', () => {
    const light = scopes.find((scope) => scope.name === '默认浅色')!.tokens;
    const dark = scopes.find((scope) => scope.name === '默认深色')!.tokens;
    const referenced = new Set(TOKEN_PAIRS.flatMap((pair) => [pair.fg, pair.bg]));
    const absent = [...referenced].filter((token) => !(token in light) && !(token in dark));
    expect(absent).toEqual([]);
  });

  it('所有主题作用域满足 WCAG 阈值（已知偏差单独登记）', () => {
    const failures: string[] = [];
    const unexpected: string[] = [];
    const accepted = new Map(
      KNOWN_TOKEN_PAIR_DEVIATIONS.map((entry) => [`${entry.fg}|${entry.bg}`, entry])
    );
    const seen = new Set<string>();
    for (const scope of scopes) {
      const report = contrastIssues(scope.tokens, pairsFor(scope));
      for (const issue of report.issues) {
        const key = `${issue.fg}|${issue.bg}`;
        const entry = accepted.get(key);
        if (entry && issue.ratio >= entry.floor) {
          seen.add(key);
          continue;
        }
        unexpected.push(`${scope.name} · ${formatIssue(issue)}`);
      }
      for (const entry of report.unresolved) {
        failures.push(`${scope.name} · ${entry.token} 求不出颜色值: ${entry.value}`);
      }
    }
    // 记录过的偏差若已经修好，必须删掉登记行，避免豁免长期潜伏。
    const stale = [...accepted.keys()].filter((key) => !seen.has(key));
    expect({ unexpected, stale, failures }).toEqual({ unexpected: [], stale: [], failures: [] });
  });
});
