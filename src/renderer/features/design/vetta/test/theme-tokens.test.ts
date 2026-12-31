import { expect, it } from 'vitest';
import { readThemeTokens, replaceThemeToken } from '../src/vetd/theme-tokens';

const css = `/* @theme { --color-fake: #fff; } */\r\n:root { --color-primary: #ddd; }
@theme inline {
  --color-primary:  #123; /* keep */
  --color-muted: oklch(70% .1 240 / 50%);
  --color-background: var(--other);
  --font-heading: "Inter", sans-serif;
  --color-bad: url(https://example.com);
}
@media all { @theme { --color-nested: #111; } }
@theme { --color-last: #111; }`;

it('reads only literal theme colors and safe project families; preserves neighboring bytes', () => {
  expect(readThemeTokens(css)).toEqual({ colors: [
    { name: '--color-primary', value: '#123' },
    { name: '--color-muted', value: 'oklch(70% .1 240 / 50%)' },
    { name: '--color-last', value: '#111' },
  ], fonts: ['Inter', 'sans-serif'] });
  expect(replaceThemeToken(css, '--color-primary', '#abc')).toBe(css.replace('#123', '#abc'));
});

it('rejects ambiguous names, broken source, links and executable CSS fragments', () => {
  for (const bad of ['url(x)', '#fff;}@import "x";', 'var(--color-last)', '#123!important', '']) {
    expect(replaceThemeToken(css, '--color-primary', bad)).toBeNull();
  }
  for (const bad of ['--color-missing', '--font-heading', '--color-nested', '--color-fake', '--color-bad']) {
    expect(replaceThemeToken(css, bad, '#abc')).toBeNull();
  }
  for (const broken of [css + '@theme { --color-primary: #123; }', css + '@theme {']) {
    expect(replaceThemeToken(broken, '--color-primary', '#abc')).toBeNull();
  }
});
