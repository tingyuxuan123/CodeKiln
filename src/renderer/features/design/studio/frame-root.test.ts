import { formatFills, parseFills } from '@design-engine/src/layer-style';
import { describe, expect, it } from 'vitest';
import { patchJsxElement } from '../vetta/src/vetd/jsx-element-patch';
import { frameRoot } from './frame-root';

describe('frame inspector', () => {
  it('edits only a static, intrinsic root and preserves nested code and non-conflicting classes', () => {
    const source = `export default () => <main className="flex flex-col gap-4 md:gap-6 bg-surface"><div style={{ color: 'red' }}>Hi</div></main>`;
    const root = frameRoot('a', source);
    expect(root?.layer.style).toMatchObject({ display: 'flex', flexDirection: 'column' });
    const after = root?.apply({ gap: 20, background: 'var(--color-sand)' });
    expect(after).toContain('md:gap-6');
    expect(after).not.toContain('gap-4');
    expect(after).toContain("<div style={{ color: 'red' }}>Hi</div>");
    expect(after).toContain('var(--color-sand)');
    expect(root?.apply({ background: 'url(x)' })).toBeNull();
    expect(root?.apply({ position: 'absolute' })).toBeNull();
    expect(root?.apply({ overflow: 'hidden' })).toContain('overflow: "hidden"');
    expect(root?.apply({ overflow: 'scroll' })).toBeNull();
  });
  it('does not manufacture a root anchor for a component, spread, conditional or template', () => {
    for (const jsx of [
      '<Shared/>',
      '<div {...props}/>',
      'ok ? <div/> : <div/>',
      '<div>{rows.map(i=><span>{i}</span>)}</div>',
    ]) {
      expect(frameRoot('a', `export default () => ${jsx}`)).toBeNull();
    }
  });

  it('round-trips only the app-generated root paint fragments, including hidden layers', () => {
    const gradient = 'linear-gradient(90deg,#abc,#123),var(--color-sand)';
    const fills = parseFills(gradient)!;
    fills[0].hidden = true;
    for (const first of [
      '',
      'background: "#abc", backgroundImage: "none"',
      'backgroundColor: "#abc", backgroundImage: "none"',
    ]) {
      let source = `export default ()=> <main style={{${first}}}><div>child</div></main>`;
      for (const background of [gradient, formatFills(fills), '#ccc', gradient, 'none']) {
        const next = frameRoot('a', source)?.apply({ background });
        expect(next).toContain('<div>child</div>');
        source = next!;
        expect(frameRoot('a', source)?.layer.style.background).toBe(background);
      }
    }
    const source =
      'export default ()=> <main><div style={{backgroundColor: "#abc", backgroundImage: "none"}}/></main>';
    const item = {
      name: '',
      kind: 'shape' as const,
      style: {},
      key: '1:00000000',
      source: `frames/a.tsx:1:${source.indexOf('<div')}`,
      tag: 'div',
      instances: 1,
    };
    expect(patchJsxElement(source, 'a', item, { style: { background: gradient } })).toBeNull();
    expect(
      patchJsxElement(source, 'a', item, { style: { background: gradient } }, 'frame-paint')
    ).toBeNull();
    for (const css of [
      'backgroundImage:"url(x)"',
      'backgroundColor: "#abc", /* keep */ backgroundImage: "none"',
      'background: "#fff",backgroundColor: "#abc", backgroundImage: "none"',
    ]) {
      const mixed = `export default ()=> <main style={{${css}}}/>`;
      expect(frameRoot('a', mixed)?.apply({ background: gradient })).toBeNull();
    }
  });
});
