// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import {
  StudioColorRow,
  StudioNumberPill,
  StudioSection,
  StudioSegmented,
  StudioSelect,
  StudioSwitch,
} from './index';

let dispose: () => void;
afterEach(() => {
  dispose?.();
  vi.unstubAllGlobals();
});
function mount(node: ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  act(() => root.render(node));
  dispose = () => {
    act(() => root.unmount());
    host.remove();
  };
  return host;
}
const get = (selector: string) => document.querySelector<HTMLInputElement>(selector)!;
const key = (el: Element, key: string, opts: KeyboardEventInit = {}) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key, ...opts }));
  });
const type = (el: HTMLInputElement, value: string) =>
  act(() => {
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const options = [
  { value: 'a', label: 'A' },
  { value: 'b', label: 'B', disabled: true },
  { value: 'c', label: 'C', group: 'More' },
];

it('select portals, skips disabled, returns focus on Escape and commits just once on Enter', () => {
  const change = vi.fn();
  const host = mount(<StudioSelect label="Choice" options={options} value="a" onChange={change} />);
  const trigger = get('[aria-label="Choice"]');
  act(() => trigger.click());
  const popup = get('[role="listbox"]');
  expect(popup).toBeTruthy();
  expect(host.contains(popup)).toBe(false);
  expect(popup.querySelector('[aria-selected=true]')?.textContent).toContain('A');
  key(popup, 'ArrowDown');
  key(popup, 'Escape');
  expect(document.activeElement).toBe(trigger);
  expect(change).not.toHaveBeenCalled();
  act(() => trigger.click());
  key(get('[role="listbox"]'), 'ArrowDown');
  key(get('[role="listbox"]'), 'Enter');
  expect(change).toHaveBeenCalledExactlyOnceWith('c');
  expect(get('[role="listbox"]')).toBeNull();
});

it('number pill validates, respects composition and units, previews modifiers, commits once or cancels', () => {
  const change = vi.fn(),
    preview = vi.fn();
  mount(<StudioNumberPill label="X" value={12} min={1} onPreview={preview} onChange={change} />);
  const input = get('input');
  type(input, '-10');
  expect(input.getAttribute('aria-invalid')).toBe('true');
  key(input, 'Enter');
  expect(change).not.toHaveBeenCalled();
  type(input, '+3');
  key(input, 'Enter', { isComposing: true });
  expect(document.activeElement).toBe(input);
  key(input, 'ArrowUp', { shiftKey: true });
  key(input, 'ArrowDown', { altKey: true });
  expect(preview).toHaveBeenLastCalledWith(24.9);
  key(input, 'Enter');
  expect(change).toHaveBeenCalledExactlyOnceWith(24.9);
  type(input, '123');
  key(input, 'Escape');
  expect(change).toHaveBeenCalledOnce();
  expect(preview).toHaveBeenLastCalledWith(null);
  type(input, '15');
  act(() => input.blur());
  expect(change).toHaveBeenLastCalledWith(15);
  type(input, '21');
  dispose();
  expect(preview).toHaveBeenLastCalledWith(null);
});

it('scrub only commits the last valid preview on pointer release', () => {
  const change = vi.fn(),
    preview = vi.fn();
  mount(<StudioNumberPill label="W" value={50} min={1} onPreview={preview} onChange={change} />);
  const drag = (target: EventTarget, event: string, x: number) =>
    act(() => {
      target.dispatchEvent(new PointerEvent(event, { bubbles: true, pointerId: 2, clientX: x }));
    });
  drag(get('[data-layer-scrub]'), 'pointerdown', 100);
  drag(window, 'pointermove', 120);
  drag(window, 'pointermove', 0);
  expect(preview).toHaveBeenLastCalledWith(70);
  expect(change).not.toHaveBeenCalled();
  drag(window, 'pointerup', 0);
  expect(change).toHaveBeenCalledExactlyOnceWith(70);
});

it('a select near the bottom edge flips above the trigger and cancels on an outside press', () => {
  const change = vi.fn();
  mount(<StudioSelect label="Destination" options={options} value="a" onChange={change} />);
  const trigger = get('[aria-label=Destination]');
  trigger.getBoundingClientRect = () => new DOMRect(innerWidth - 30, innerHeight - 38, 26, 28);
  act(() => trigger.click());
  const popup = get('[role=listbox]');
  Object.defineProperties(popup, {
    offsetWidth: { value: 140 },
    offsetHeight: { value: 95 },
    scrollHeight: { value: 95 },
  });
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
  expect(popup.style.top).toBe(`${innerHeight - 137}px`);
  expect(popup.style.left).toBe(`${innerWidth - 148}px`);
  act(() => {
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  });
  expect(popup.isConnected).toBe(false);
  expect(change).not.toHaveBeenCalled();
});

it('color row retains alpha, validates direct HEX entry and rejects variable binding for a theme source', () => {
  const change = vi.fn();
  const host = mount(<StudioColorRow label="Ink" value="#11335580" onChange={change} />);
  expect(host.querySelector('input[type=color]')).toBeNull();
  const input = get('input[aria-label=Ink]');
  type(input, 'var(--color-a)');
  key(input, 'Enter');
  expect(change).not.toHaveBeenCalled();
  type(input, '223344');
  key(input, 'Enter');
  expect(change).toHaveBeenCalledExactlyOnceWith('#22334480');
  act(() => get('button[aria-haspopup=dialog]').click());
  expect(get('[role=dialog]')).toBeTruthy();
});

it('variable chip unlinks to literal fallback and supports independent hidden/remove', () => {
  const change = vi.fn(),
    toggle = vi.fn(),
    remove = vi.fn();
  mount(
    <StudioColorRow
      label="Ink"
      value="var(--color-missing, #345)"
      onChange={change}
      allowVariables
      hidden
      onToggle={toggle}
      onRemove={remove}
    />
  );
  act(() => get('[data-unlink-color]').click());
  expect(change).toHaveBeenCalledExactlyOnceWith('#345');
  act(() => get('[data-toggle-color]').click());
  expect(toggle).toHaveBeenCalledOnce();
  act(() => get('[data-remove-color]').click());
  expect(remove).toHaveBeenCalledOnce();
});

it('section, switch and segments expose labels and selected state without native controls', () => {
  const change = vi.fn(),
    toggle = vi.fn();
  const host = mount(
    <StudioSection title="Layout">
      <StudioSwitch label="Snap" checked onChange={toggle} />
      <StudioSegmented label="Mode" options={options} value="a" onChange={change} />
    </StudioSection>
  );
  expect(host.querySelector('input,select')).toBeNull();
  act(() => get('[role=switch]').click());
  expect(toggle).toHaveBeenCalledExactlyOnceWith(false);
  act(() => get('[aria-label=C]').click());
  expect(change).toHaveBeenCalledExactlyOnceWith('c');
});
