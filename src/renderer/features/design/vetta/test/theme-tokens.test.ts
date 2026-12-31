import { expect, it } from 'vitest';
import { addThemeToken, deleteThemeToken, readThemeTokens, renameThemeToken, replaceThemeToken } from '../src/vetd/theme-tokens';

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

it('adds declarations to a valid theme and edits just the original declaration, preserving BOM, CRLF and comments', () => {
  const initial = '\uFEFF@theme inline {\r\n  --color-one:  #111; /* keep */\r\n  --font-body: "Inter"\r\n}\r\n';
  const added = addThemeToken(initial, '--color-two', '#abc')!;
  expect(added).toBe(initial.replace('--font-body: "Inter"', '--font-body: "Inter";\r\n  --color-two: #abc;'));
  expect(renameThemeToken(added,'--color-two','--color-three')).toBe(added.replace('--color-two','--color-three'));
  expect(deleteThemeToken(added,'--color-one')).toBe(added.replace('--color-one:  #111;', ''));
  expect(readThemeTokens(addThemeToken('', '--color-name', '#abc')!).colors).toEqual([{name:'--color-name',value:'#abc'}]);
  expect(readThemeTokens(addThemeToken('@theme {}', '--color-new', '#abc')!).colors).toHaveLength(1);
  expect(deleteThemeToken('@theme { --color-test: #abc }','--color-test')).toBe('@theme {  }');
});

it.each(['\n','\r\n'])('deleting a standalone variable removes only its line and restores the original stylesheet (%j)',eol=>{
  const initial=['@theme {','  --color-sand: #fffaf1;', '}', ''].join(eol);
  const named=renameThemeToken(addThemeToken(initial,'--color-accent-1','#808080')!,'--color-accent-1','--color-studio-qa')!;
  expect(deleteThemeToken(named,'--color-studio-qa')).toBe(initial);
});

it('blocks injection, invalid or reserved destination names, ambiguous declarations and malformed themes', () => {
  for (const name of ['--color-primary','--color-background','--color-bad','--color-', '--color-1','--color-x;}', '--font-title', '--color-中文']) {
    expect(addThemeToken(css,name,'#fff')).toBeNull();
    expect(renameThemeToken(css,'--color-last',name)).toBeNull();
  }
  for (const bad of ['url(x)','var(--color-primary)','#fff;@import url(x)','not-a-color']) expect(addThemeToken(css,'--color-safe',bad)).toBeNull();
  for (const broken of [css + '@theme { --color-primary: #123; }', css + '@theme {']) {
    expect(deleteThemeToken(broken,'--color-primary')).toBeNull();
    expect(renameThemeToken(broken,'--color-primary','--color-new')).toBeNull();
  }
  expect(addThemeToken('@theme {', '--color-safe', '#123')).toBeNull();
  expect(deleteThemeToken(css,'--color-background')).toBeNull();
});
