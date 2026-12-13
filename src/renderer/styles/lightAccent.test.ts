import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

function declarations(file: string, selector: string): Record<string, string> {
  const result: Record<string, string> = {};
  postcss
    .parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
    .walkRules(selector, (rule) => {
      rule.walkDecls((decl) => {
        result[decl.prop] = decl.value;
      });
    });
  return result;
}

describe('light palette accent overrides', () => {
  it.each([
    ['fox', '#f2581b'],
    ['ocean', 'rgb(28 109 216)'],
    ['indigo', 'rgb(78 88 214)'],
    ['violet', 'rgb(140 68 184)'],
    ['rose', 'rgb(196 48 96)'],
    ['teal', 'rgb(22 126 102)'],
    ['amber', 'rgb(176 90 16)'],
    ['graphite', 'rgb(56 62 72)'],
  ])('%s explicitly outranks a light-palette default without affecting dark', (accent, color) => {
    expect(
      declarations('./shared.css', `html:not(.dark)[data-accent='${accent}']`)['--brand']
    ).toBe(color);
  });

  it('Kiln persistent selection and focus use the chosen accent', () => {
    const file = './kilnLight.css';
    const scope = "html[data-builtin-theme='kiln-light']";
    expect(declarations('./globals.css', ':root')['--ring']).toBe('var(--brand)');
    expect(
      declarations(file, `${scope} [data-slot='conversation-row'][data-active='true']`)[
        'background-color'
      ]
    ).toBe('var(--selection)');
    const card = declarations(
      file,
      `${scope} [data-slot='settings-window'] button[aria-pressed='true'].border-2`
    );
    expect(card['border-color']).toBe('var(--selection-border)');
    expect(card['background-color']).toBe('var(--selection)');
    expect(card.color).toBe('var(--selection-foreground)');
  });
});
