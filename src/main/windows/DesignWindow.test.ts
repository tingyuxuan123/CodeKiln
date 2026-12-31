import { expect, it, vi } from 'vitest';
import {
  bindDesignProjectSession,
  closeAllDesignWindows,
  designWindowFor,
  designWindowOpenedRoot,
  designWindowProject,
  designWindowSession,
  designWindowSessions,
  openDesignProjectWindow,
  openDesignWindow,
  takeDesignWindowLaunch,
} from './DesignWindow';

const make = vi.hoisted(() => vi.fn());
vi.mock('./createAppWindow', () => ({ createAppWindow: make }));

it('keeps a single project window separate from session IDs, with atomic binding and cleanup', () => {
  let next = 0;
  make.mockImplementation(() => {
    let closed = () => {};
    return {
      webContents: { id: ++next, isDestroyed: () => false, on: vi.fn(), send: vi.fn() },
      isDestroyed: () => false,
      isMinimized: () => false,
      focus: vi.fn(),
      show: vi.fn(),
      getPosition: () => [0, 0],
      setPosition: vi.fn(),
      on: (_event: string, fn: () => void) => {
        closed = fn;
      },
      close: () => closed(),
    };
  });
  const doc = { kind: 'document', folder: 'designs', name: 'home.vetd' } as const;
  const project = openDesignProjectWindow('p', doc);
  expect(takeDesignWindowLaunch(999)).toBeNull();
  expect(takeDesignWindowLaunch(1)).toEqual(doc);
  expect(takeDesignWindowLaunch(1)).toBeNull();
  const other = { ...doc, folder: 'root' } as const;
  expect(openDesignProjectWindow('p', other)).toBe(project);
  expect(project.webContents.send).toHaveBeenCalledWith('design-window:launch');
  expect(takeDesignWindowLaunch(1)).toEqual(other);
  expect(project.focus).toHaveBeenCalledOnce();
  expect(designWindowSessions()).toEqual([]);
  expect(designWindowSession(1)).toBeNull();
  expect(designWindowProject(1)).toBe('p');
  const session = openDesignWindow('p', '/workspace');
  expect(designWindowOpenedRoot(session.webContents.id)).toBe('/workspace');
  expect(() => openDesignWindow('p', '/worktree')).toThrow();
  expect(designWindowOpenedRoot(session.webContents.id)).toBe('/workspace');
  expect(session).not.toBe(project);
  expect(bindDesignProjectSession(1, 'p')).toBe(false);
  expect(bindDesignProjectSession(1, 's')).toBe(true);
  expect(bindDesignProjectSession(1, 'other')).toBe(false);
  expect(designWindowSession(1)).toBe('s');
  expect(designWindowFor('s')).toBe(project);
  expect(openDesignWindow('s', '/workspace')).toBe(project);
  expect(openDesignProjectWindow('p', doc)).toBe(project);
  expect(takeDesignWindowLaunch(1)).toEqual(doc);
  const prompt = { kind: 'prompt', text: 'new design' } as const;
  const ai = openDesignProjectWindow('p2', prompt);
  expect(takeDesignWindowLaunch(1)).toBeNull();
  expect(takeDesignWindowLaunch(ai.webContents.id)).toEqual(prompt);
  expect(takeDesignWindowLaunch(ai.webContents.id)).toBeNull();
  expect(openDesignProjectWindow('p2', doc)).toBe(ai);
  expect(openDesignProjectWindow('p2', other)).toBe(ai);
  expect(takeDesignWindowLaunch(ai.webContents.id)).toEqual(other);
  expect(takeDesignWindowLaunch(ai.webContents.id)).toBeNull();
  closeAllDesignWindows();
  expect(designWindowProject(1)).toBeNull();
  expect(designWindowSessions()).toEqual([]);
});
