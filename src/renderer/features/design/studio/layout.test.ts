import { describe, expect, it } from 'vitest';
import {
  canvasRegion,
  initialWidths,
  moveToGroup,
  studioEscape,
  studioShortcut,
  togglePanel,
} from './layout';

describe('studio', () => {
  it('starts with equal rails and permits a 240–340px inspector', () => {
    expect(canvasRegion(1280, initialWidths, false)).toMatchObject({ left: 260, right: 260 });
    expect(canvasRegion(1280, { ...initialWidths, right: 1 }, false).right).toBe(240);
  });
  it('keeps creation and zoom shortcuts independent of the layer editor', () => {
    const key = {
      key: '',
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      isComposing: false,
      repeat: false,
    };
    for (const [letter, command] of Object.entries({
      r: 'rect',
      o: 'ellipse',
      l: 'line',
      t: 'text',
      i: 'icon',
    })) {
      expect(studioShortcut({ ...key, key: letter }, false)).toBe(command);
      expect(studioShortcut({ ...key, key: letter }, true)).toBeNull();
      expect(studioShortcut({ ...key, key: letter, metaKey: true }, false)).toBeNull();
    }
    expect(studioShortcut({ ...key, key: '+', metaKey: true, shiftKey: true }, false)).toBe(
      'zoomIn'
    );
    expect(studioShortcut({ ...key, key: '-', ctrlKey: true }, false)).toBe('zoomOut');
    expect(studioShortcut({ ...key, key: '0', ctrlKey: true }, false)).toBe('actual');
  });
  it('lets narrow windows trade panels without a dead toggle and wide windows float chat on demand', () => {
    const prefs = { left: 240, right: 280, ai: 340, leftOpen: true, rightOpen: true };
    const narrow = togglePanel(680, prefs, 'left');
    expect(canvasRegion(680, narrow, false)).toMatchObject({ left: 240, right: 0 });
    expect(canvasRegion(680, togglePanel(680, narrow, 'right'), false)).toMatchObject({
      left: 0,
      right: 280,
    });
    expect(canvasRegion(1920, prefs, true, 1920, true).docked).toBe(false);
    expect(canvasRegion(1920, prefs, true, 1920, false).docked).toBe(true);
  });
  it('keeps a usable canvas between rails; overlays chat below 1440 and when docking would squash it', () => {
    const prefs = { left: 240, right: 280, ai: 340, leftOpen: true, rightOpen: true };
    expect(canvasRegion(1920, prefs, true)).toMatchObject({
      left: 240,
      right: 280,
      docked: true,
      ai: 340,
    });
    expect(canvasRegion(1280, prefs, true)).toMatchObject({ left: 240, right: 280, docked: false });
    expect(canvasRegion(1440, { ...prefs, left: 420, right: 360, ai: 480 }, true).docked).toBe(
      false
    );
    expect(canvasRegion(680, prefs, false).left).toBe(0);
    expect(canvasRegion(450, prefs, true).right).toBe(0);
    expect(canvasRegion(1920, { ...prefs, left: -1, right: 900, ai: NaN }, true)).toMatchObject({
      left: 180,
      right: 340,
      ai: 340,
    });
  });

  it('moves a frame without duplicating it and honors drop positions', () => {
    const groups = [
      { id: 'a', name: 'A', frameIds: ['x'] },
      { id: 'b', name: 'B', frameIds: ['y', 'z'] },
    ];
    const next = moveToGroup(groups, 'x', 'b', 'z');
    expect(next.map((g) => g.frameIds)).toEqual([[], ['y', 'x', 'z']]);
    expect(moveToGroup(next, 'z', null)[1].frameIds).toEqual(['y', 'x']);
    expect(groups[0].frameIds).toEqual(['x']);
  });

  it('dismisses only the top owner, leaving native input and layer-owned actions alone', () => {
    const state = { popup: true, find: true, editing: false, tool: true, layer: true, frame: true };
    expect(studioEscape(state)).toBe('popup');
    expect(studioEscape({ ...state, popup: false })).toBe('find');
    expect(studioEscape({ ...state, popup: false, find: false })).toBe('tool');
    expect(studioEscape({ ...state, popup: false, find: false, tool: false })).toBe('layer');
    expect(studioEscape({ ...state, popup: false, find: false, editing: true })).toBe('editing');
  });

  it('does not hijack composition, native find, repeat or chat shortcuts', () => {
    const key = {
      key: 'k',
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      isComposing: false,
      repeat: false,
    };
    expect(studioShortcut(key, false)).toBe('ask');
    expect(studioShortcut({ ...key, key: 'f' }, true)).toBeNull();
    expect(studioShortcut({ ...key, isComposing: true }, false)).toBeNull();
    expect(studioShortcut({ ...key, key: 'j', keyCode: 229 }, false)).toBeNull();
    expect(studioShortcut({ ...key, repeat: true }, false)).toBeNull();
    expect(studioShortcut({ ...key, ctrlKey: true, metaKey: false, key: 'j' }, false)).toBe('chat');
  });
});
