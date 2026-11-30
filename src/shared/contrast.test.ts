import { describe, expect, it } from 'vitest';
import {
  type ContrastPair,
  composite,
  contrastIssues,
  contrastRatio,
  parseColor,
  relativeLuminance,
  resolveColor,
} from './contrast';

describe('颜色解析', () => {
  it('接受 hex 的三种长度与带 alpha 的八位形式', () => {
    expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor('#141416')).toEqual({ r: 20, g: 20, b: 22, a: 1 });
    const alpha = parseColor('#ffffff80');
    expect(alpha?.r).toBe(255);
    expect(alpha?.a).toBeCloseTo(128 / 255, 5);
  });

  it('接受 rgb 的空格、逗号与斜杠 alpha 写法', () => {
    expect(parseColor('rgb(245 248 250)')).toEqual({ r: 245, g: 248, b: 250, a: 1 });
    expect(parseColor('rgb(245, 248, 250)')).toEqual({ r: 245, g: 248, b: 250, a: 1 });
    const half = parseColor('rgb(255 255 255 / 12%)');
    expect(half?.a).toBeCloseTo(0.12, 5);
    const rgba = parseColor('rgba(0, 0, 0, 0.5)');
    expect(rgba?.a).toBeCloseTo(0.5, 5);
  });

  it('percent 通道按 255 换算', () => {
    const half = parseColor('rgb(50% 100% 0%)');
    expect(half?.r).toBeCloseTo(127.5, 1);
    expect(half?.g).toBe(255);
  });

  it('无法求值的写法返回 null 而不是猜一个颜色', () => {
    expect(parseColor('color-mix(in oklch, var(--brand) 50%, transparent)')).toBeNull();
    expect(parseColor('oklch(0.7 0.1 30)')).toBeNull();
    expect(parseColor('var(--foreground)')).toBeNull();
    expect(parseColor('')).toBeNull();
  });

  it('transparent 解析为 alpha 0', () => {
    expect(parseColor('transparent')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
  });
});

describe('var() 求值', () => {
  const tokens = {
    '--a': 'var(--b)',
    '--b': '#ffffff',
    '--loop': 'var(--loop2)',
    '--loop2': 'var(--loop)',
  };

  it('沿 var 链求值', () => {
    expect(resolveColor('var(--a)', tokens)).toEqual({ r: 255, g: 255, b: 255, a: 1 });
  });

  it('裸 token 名也按 token 解析', () => {
    expect(resolveColor('--b', tokens)).toEqual({ r: 255, g: 255, b: 255, a: 1 });
  });

  it('循环引用返回 null 而不是栈溢出', () => {
    expect(resolveColor('var(--loop)', tokens)).toBeNull();
  });

  it('引用不存在的 token 返回 null', () => {
    expect(resolveColor('var(--missing)', tokens)).toBeNull();
  });
});

describe('对比度计算', () => {
  it('黑白比值是 21，同色比值是 1', () => {
    const white = parseColor('#fff')!;
    const black = parseColor('#000')!;
    expect(contrastRatio(white, black)).toBeCloseTo(21, 5);
    expect(contrastRatio(white, white)).toBeCloseTo(1, 5);
  });

  it('中灰在白底上的比值与 WCAG 参考值一致', () => {
    expect(relativeLuminance(parseColor('#777')!)).toBeCloseTo(0.1845, 4);
    expect(contrastRatio(parseColor('#777')!, parseColor('#fff')!)).toBeCloseTo(4.478, 3);
  });

  it('半透明前景先叠加到背景色上再比较', () => {
    const overlayed = composite(parseColor('rgb(255 255 255 / 50%)')!, parseColor('#000')!);
    expect(overlayed.a).toBeCloseTo(1, 5);
    expect(overlayed.r).toBeCloseTo(127.5, 1);
  });
});

describe('对比度门禁', () => {
  const pairs: ContrastPair[] = [
    { fg: '--text', bg: '--canvas', min: 4.5, kind: 'text' },
    { fg: '--line', bg: '--canvas', min: 3, kind: 'ui' },
  ];

  it('低于阈值的组合被报出来，达到阈值的不报', () => {
    const result = contrastIssues(
      { '--text': '#8a8a8a', '--canvas': '#ffffff', '--line': '#767676' },
      pairs
    );
    expect(result.issues.map((issue) => issue.fg)).toEqual(['--text']);
    expect(result.issues[0]?.ratio).toBeCloseTo(3.45, 1);
    expect(result.issues[0]?.min).toBe(4.5);
  });

  it('求不出值的组合进 unresolved，不混进违规', () => {
    const result = contrastIssues(
      {
        '--text': 'color-mix(in oklch, var(--x) 50%, transparent)',
        '--canvas': '#ffffff',
        '--line': '#767676',
      },
      pairs
    );
    expect(result.issues).toEqual([]);
    expect(result.unresolved.map((entry) => entry.token)).toEqual(['--text']);
  });

  it('token 缺失作为违规报出，避免门禁静默空转', () => {
    const result = contrastIssues({ '--text': '#000000', '--line': '#000000' }, pairs);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.missing).toBe('--canvas');
  });

  it('半透明背景按声明的 base 叠加后再比，而不是叠到黑色上', () => {
    const translucent: ContrastPair[] = [
      { fg: '--ink', bg: '--overlay', base: '--canvas', min: 4.5, kind: 'text' },
    ];
    const colors = { '--ink': '#1f1f1f', '--overlay': 'rgb(0 0 0 / 4%)', '--canvas': '#ffffff' };
    expect(contrastIssues(colors, translucent).issues).toEqual([]);
    // 少了 base 就必须报出来，不能默认去和黑色比。
    const withoutBase = contrastIssues(colors, [
      { fg: '--ink', bg: '--overlay', min: 4.5, kind: 'text' },
    ]);
    expect(withoutBase.issues).toEqual([]);
    expect(withoutBase.unresolved.map((entry) => entry.token)).toEqual(['--overlay']);
  });
});
