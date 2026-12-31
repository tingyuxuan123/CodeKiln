import { describe, expect, it } from 'vitest';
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
});
