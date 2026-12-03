import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getMainWindow: vi.fn(),
  focusMainWindow: vi.fn(),
  showMessageBox: vi.fn(async () => ({ response: 0, checkboxChecked: false })),
}));
vi.mock('electron', () => ({
  app: { getLocale: () => 'en' },
  dialog: { showMessageBox: mocks.showMessageBox },
}));
vi.mock('../appMenu', () => ({ APP_DISPLAY_NAME: 'CodeKiln' }));
vi.mock('../../windows/MainWindow', () => ({
  getMainWindow: mocks.getMainWindow,
  focusMainWindow: mocks.focusMainWindow,
}));

import { promptComputerAppAccess } from './appApprovalPrompt';

const target = { bundleId: 'test.editor', name: 'Editor', path: '/Applications/Editor.app' };

describe('computer app authorization prompt', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(['missing', 'minimized', 'background'] as const)(
    '不为首次应用授权唤起 %s 的 CodeKiln',
    async (state) => {
      mocks.getMainWindow.mockReturnValue(
        state === 'missing'
          ? null
          : {
              isDestroyed: () => false,
              isVisible: () => true,
              isMinimized: () => state === 'minimized',
              isFocused: () => false,
            }
      );
      await expect(promptComputerAppAccess(target, new AbortController().signal)).resolves.toBe(
        'deferred'
      );
      expect(mocks.focusMainWindow).not.toHaveBeenCalled();
      expect(mocks.showMessageBox).not.toHaveBeenCalled();
    }
  );

  it('只在用户已经打开着 CodeKiln 时附着原来的授权对话框', async () => {
    const window = {
      isDestroyed: () => false,
      isVisible: () => true,
      isMinimized: () => false,
      isFocused: () => true,
    };
    mocks.getMainWindow.mockReturnValue(window);
    await expect(promptComputerAppAccess(target, new AbortController().signal)).resolves.toBe(
      'once'
    );
    expect(mocks.showMessageBox).toHaveBeenCalledWith(
      window,
      expect.objectContaining({ defaultId: 1 })
    );
  });
});
