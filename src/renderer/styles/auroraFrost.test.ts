import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./auroraFrost.css', import.meta.url), 'utf8');
const root = postcss.parse(css);

const darkScope =
  "html[data-builtin-theme='aurora-frost-dark']:not([data-plugin-theme-active='true'])";
const lightScope =
  "html[data-builtin-theme='aurora-frost-light']:not([data-plugin-theme-active='true'])";

function declarations(selector: string): Record<string, string> {
  const result: Record<string, string> = {};
  root.walkRules(selector, (rule) => {
    rule.walkDecls((declaration) => {
      result[declaration.prop] = declaration.value;
    });
  });
  return result;
}

describe('Aurora Frost built-in preset', () => {
  it('defines graphite dark and frosted porcelain light tokens without pinning --brand', () => {
    const darkTokens = declarations(darkScope);
    const lightTokens = declarations(lightScope);

    expect(darkTokens).toMatchObject({
      'color-scheme': 'dark',
      '--shell': '#1a1b21',
      '--background': '#22232a',
      '--card': '#2b2c35',
      '--popover': '#33343e',
      '--foreground': '#ebebef',
      '--muted-foreground': '#adaeba',
      '--aurora-highlight': '#c7bdff',
      '--aurora-glow-left': 'rgb(150 137 255 / 32%)',
      '--aurora-glow-right': 'rgb(255 178 123 / 26%)',
      '--success': '#4de2a8',
      '--destructive': '#ff8f9f',
    });
    expect(lightTokens).toMatchObject({
      'color-scheme': 'light',
      '--shell': '#eef1f8',
      '--background': '#f8f9fd',
      '--card': '#ffffff',
      '--foreground': '#181b2a',
      '--success': '#169c6d',
      '--destructive': '#d94862',
    });

    for (const tokens of [darkTokens, lightTokens]) {
      expect(tokens).not.toHaveProperty('--brand');
      expect(tokens).not.toHaveProperty('--brand-foreground');
    }
  });

  it('scopes every style rule to aurora-frost without active plugin themes and gates --color-nav on wallpaper state', () => {
    root.walkRules((rule) => {
      if (rule.parent?.type === 'atrule' && rule.parent.name === 'keyframes') return;
      const selector = rule.selector.replace(/\s+/g, ' ').trim();
      expect(selector, selector).toContain('aurora-frost');
      expect(selector, selector).toMatch(/:not\(\s*\[data-plugin-theme-active='true'\]\s*\)/);
      if (rule.nodes.some((node) => node.type === 'decl' && node.prop === '--color-nav')) {
        expect(selector).toMatch(/:not\(\s*\.bg-image-enabled\s*\)/);
      }
    });
  });

  it('keeps the extra sidebar stripe and its padding exclusive to light mode', () => {
    const row = "[data-slot='conversation-row'][data-active='true']";
    root.walkRules((rule) => {
      if (!rule.selector.includes(row)) return;
      if (
        rule.selector.includes('::before') ||
        rule.some((node) => node.type === 'decl' && node.prop === 'padding-left')
      ) {
        expect(rule.selector).toContain(lightScope);
      }
    });
    expect(css).toContain(`${row}::before`);
  });

  it('includes aurora glow, composer specular rim, chromatic stop ring, and jewel controls', () => {
    expect(css).toContain("[data-slot='chat-stage']::before");
    expect(css).toContain("[data-slot='chat-stage']::after");
    expect(css).toContain("[data-slot='composer']::before");
    expect(css).toContain("[data-composer-action-button='stop']");
    expect(css).toContain("[data-slot='approval-mode-trigger'][data-approval-mode='full']");
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
  });

  it('旋转停止键外圈的静态渐变，保持图标和点击区域固定', () => {
    const props = new Set<string>();
    root.walkAtRules('keyframes', (rule) => {
      if (rule.params !== 'aurora-frost-ring-spin') return;
      rule.walkDecls((declaration) => {
        props.add(declaration.prop);
      });
    });
    expect(props).toEqual(new Set(['transform']));
    expect(css).toContain("[data-composer-action-button='stop']::before");
  });

  it.each([
    ['focused', 'no-preference', true],
    ['blurred', 'no-preference', false],
    ['hidden', 'no-preference', false],
    ['focused', 'reduce', false],
  ] as const)(
    '运行中极光、输入框高光和停止键遵守窗口状态 %s 和动效偏好 %s',
    async (activity, motion, animate) => {
      const win = new Window({ settings: { device: { prefersReducedMotion: motion } } });
      try {
        const { document } = win;
        Object.assign(document.documentElement.dataset, {
          builtinTheme: 'aurora-frost-dark',
          ensoSession: 'running',
          windowActivity: activity,
        });
        // happy-dom 不支持读取伪元素样式，用同等优先级的子元素交给 CSS 引擎实际层叠。
        const style = document.createElement('style');
        style.textContent = css.replace(/\s+/g, ' ').replaceAll('::before', ' > x-before');
        document.head.appendChild(style);
        document.body.innerHTML = `
        <main data-slot="chat-stage"><x-before></x-before>
          <div data-slot="composer"><x-before></x-before>
            <button data-composer-action-button="stop"><x-before></x-before></button>
          </div>
        </main>`;
        const animations = Array.from(
          document.querySelectorAll('x-before'),
          (el) => win.getComputedStyle(el).getPropertyValue('animation').split(' ')[0]
        );
        expect(animations).toEqual(
          animate
            ? ['aurora-frost-breathe', 'aurora-frost-rim', 'aurora-frost-ring-spin']
            : ['none', 'none', 'none']
        );
      } finally {
        await win.happyDOM.close();
      }
    }
  );
});
