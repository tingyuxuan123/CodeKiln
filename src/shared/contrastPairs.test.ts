import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrastIssues, formatIssue } from './contrast';
import {
  KNOWN_TOKEN_PAIR_DEVIATIONS,
  PALETTE_PAIRS,
  paletteContrastIssues,
  TOKEN_PAIRS,
} from './contrastPairs';
import type { ThemePalette } from './theme/types';

const fixture = (name: string): ThemePalette =>
  JSON.parse(readFileSync(new URL(`../../test/fixtures/${name}`, import.meta.url), 'utf8')).light;

describe('对比度 pair 表', () => {
  it('两张表的阈值只取 WCAG 的两个档位', () => {
    for (const pair of [...TOKEN_PAIRS, ...PALETTE_PAIRS]) {
      expect([3, 4.5]).toContain(pair.min);
      expect(pair.fg).not.toBe(pair.bg);
    }
  });

  it('应用令牌表覆盖到每一类语义色，避免漏项', () => {
    const foregrounds = new Set(TOKEN_PAIRS.map((pair) => pair.fg));
    for (const token of [
      '--foreground',
      '--muted-foreground',
      '--primary-foreground',
      '--destructive-foreground',
      '--success-foreground',
      '--warning-foreground',
      '--info-foreground',
      '--brand-foreground',
    ]) {
      expect(foregrounds).toContain(token);
    }
  });

  it('豁免登记必须带理由与底线，不能是无限豁免', () => {
    for (const entry of KNOWN_TOKEN_PAIR_DEVIATIONS) {
      expect(entry.reason.length).toBeGreaterThan(8);
      expect(entry.floor).toBeGreaterThan(0);
      expect(entry.floor).toBeLessThan(entry.fg.startsWith('--input') ? 3 : 4.5);
    }
  });
});

describe('插件主题调色板校验', () => {
  it('仓库自带的示例主题都通过', () => {
    const report = paletteContrastIssues(fixture('plugin-port/theme.json'));
    expect(report.issues.map(formatIssue)).toEqual([]);
  });

  it('正文与画布糊在一起的调色板被拦下', () => {
    const report = paletteContrastIssues({
      canvas: '#f5f5f5',
      surface: '#ffffff',
      sunken: '#eeeeee',
      border: '#dddddd',
      borderStrong: '#cccccc',
      text: '#e0e0e0',
      textMuted: '#7a7a7a',
      textSubtle: '#9a9a9a',
      accent: '#f0f0f0',
    });
    expect(report.issues.map((issue) => `${issue.fg}/${issue.bg}`)).toEqual([
      'text/canvas',
      'text/surface',
      'text/sunken',
      'textMuted/canvas',
      'textMuted/surface',
      'accent/canvas',
    ]);
  });

  it('同一份 pair 表能跑 CSS 令牌表与调色板两种输入', () => {
    const report = contrastIssues(
      { '--foreground': '#000000', '--background': '#ffffff' },
      TOKEN_PAIRS
    );
    // 只给了两个 token，其余缺失必须报出来，而不是静默通过。
    expect(report.issues.filter((issue) => issue.missing).length).toBeGreaterThan(10);
  });
});
