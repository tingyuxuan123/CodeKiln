import { expect, it } from 'vitest';
import { validElementRule } from '@design-engine/src/element-styles';
import { validStyle, parseFills, parseShadows, formatFills, formatShadows } from '@design-engine/src/layer-style';

it('允许单级主题色与字面回退，拒绝间接引用、外链和拼接', () => {
  for (const key of ['color', 'background', 'borderRadius']) {
    for (const v of ['var(--color-brand)', 'var(--color-link-2, #abc)', 'var(--color-ink, rgba(1,2,3,.5))']) expect(validStyle(key, v), key + v).toBe(true);
    for (const v of ['var(--other)', 'var(--color-1)', 'var(--color-A)', 'var(--color-x, var(--color-y))', 'var(--color-x, url(x))', 'var(--color-x);opacity:0', 'calc(var(--color-x))']) expect(validStyle(key, v), key + v).toBe(false);
  }
  expect(validStyle('borderLeft', '2px solid var(--color-link)')).toBe(true);
  expect(validStyle('background', 'linear-gradient(var(--color-link, rgb(1,2,3)),#eee)')).toBe(true);
});

it('图片位置只允许两轴，滤镜有界、不可重复、不能带其他函数', () => {
  for (const [field, ok, bad] of [
    ['objectPosition', ['50% 50%', '-14px 30.5%', '4px 7px'], ['top', '1px', '1% 2% 3%', '50 50', '12em 0', 'calc(0px) 0px', '100001px 0px']],
    ['filter', ['none', 'blur(4px) brightness(100%) contrast(200%) saturate(100%) grayscale(90%) hue-rotate(-180deg)', 'brightness(1.5) contrast(.5)'], ['brightness(-1)', 'contrast(9999%)', 'brightness(1) brightness(1)', 'blur(257px)', 'grayscale(101%)', 'saturate(4000%)', 'hue-rotate(999deg)', 'drop-shadow(1px 1px #abc)', 'blur(4px) url(x)', 'hue-rotate(45deg);color:red']],
  ] as const) {
    for (const value of ok) {
      expect(validStyle(field,value)).toBe(true);
      expect(validElementRule({ key:'1:11223344',style:{ [field]: value }})).toBe(true);
    }
    for (const value of bad) expect(validStyle(field,value)).toBe(false);
  }
  expect(validStyle('backdropFilter', 'brightness(100%)')).toBe(false);
});

it('隐藏和重新打开单个填充/阴影保留原值、顺序和重复层，拒绝伪造元数据', () => {
  const fills = parseFills('linear-gradient(90deg,#111,#222),#abc')!;
  fills[1].hidden = true;
  const hidden = formatFills(fills);
  expect(hidden).not.toBe('linear-gradient(90deg,#111,#222),#abc');
  expect(parseFills(hidden)).toEqual(fills);
  const shadows = parseShadows('0 1px 4px #fff,0 1px 4px #fff')!;
  shadows[0].hidden = true;
  expect(parseShadows(formatShadows(shadows))).toEqual(shadows);
  const all = parseFills('#abc')!;
  all[0].hidden = true;
  expect(parseFills(formatFills(all))).toEqual(all);
  expect(parseFills(hidden.replace('#abc','url(x)'))).toBeNull();
});
