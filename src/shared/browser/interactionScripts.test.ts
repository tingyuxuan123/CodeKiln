import { parseHTML } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';
import { pagePrepareInputScript } from './interactionScripts';

function runPrepare(
  html: string,
  ref: string,
  editable: boolean,
  setup?: (el: any) => void
): unknown {
  const { document, window } = parseHTML(`<html><body>${html}</body></html>`);
  const target = document.querySelector(`[data-enso-ref="${ref}"]`) as any;
  if (target) {
    target.scrollIntoView = () => {};
    target.focus = () => {};
    target.getBoundingClientRect = () => ({ x: 10, y: 20, width: 100, height: 30 });
    setup?.(target);
  }
  (document as any).elementFromPoint = () => target;
  Object.defineProperty(document, 'defaultView', { value: window, configurable: true });
  return new Function('document', 'window', `return ${pagePrepareInputScript(ref, editable)}`)(
    document,
    window
  );
}

describe('pagePrepareInputScript', () => {
  it('selects non-empty text input in-page and reports selected=true so host can replace directly', () => {
    const select = vi.fn();
    const res = runPrepare('<input data-enso-ref="e1" value="old text">', 'e1', true, (el) => {
      el.select = () => {
        select();
        el.selectionStart = 0;
        el.selectionEnd = el.value.length;
      };
    });
    expect(select).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ x: 60, y: 35, value: 'old text', selected: true });
  });

  it('reports empty value without calling select so host can skip Meta+A and Backspace', () => {
    const select = vi.fn();
    const res = runPrepare('<input data-enso-ref="e1" value="">', 'e1', true, (el) => {
      el.select = select;
    });
    expect(select).not.toHaveBeenCalled();
    expect(res).toMatchObject({ value: '', selected: false });
  });

  it('reports selected=false when input type does not expose full selection range (e.g. number or password)', () => {
    const resNumber = runPrepare(
      '<input type="number" data-enso-ref="e1" value="42">',
      'e1',
      true,
      (el) => {
        el.select = () => {};
        Object.defineProperty(el, 'selectionStart', { get: () => null });
        Object.defineProperty(el, 'selectionEnd', { get: () => null });
      }
    );
    expect(resNumber).toMatchObject({ selected: false });

    const resPassword = runPrepare(
      '<input type="password" data-enso-ref="e1" value="secret">',
      'e1',
      true,
      (el) => {
        el.select = () => {
          el.selectionStart = 0;
          el.selectionEnd = el.value.length;
        };
      }
    );
    expect(resPassword).toMatchObject({ value: undefined, selected: false });
  });
});
