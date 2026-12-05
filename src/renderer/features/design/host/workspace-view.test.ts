import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useDesignRegistry } from './registry';
import {
  closeDesignGallery,
  isDesignGalleryAvailable,
  isDesignSessionSelection,
  openDesignGallery,
} from './workspace-view';

const availability = vi.hoisted(() => ({
  designEnabled: true,
}));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: { getState: () => availability },
}));

beforeEach(() => {
  Object.assign(availability, { designEnabled: true });
  useDesignRegistry.setState({ ui: {} });
});

describe('design workspace routing', () => {
  it('opens and closes the registered gallery in the registry, preserving unrelated UI', () => {
    useDesignRegistry.setState({ ui: { panelWidth: 'max' } });
    openDesignGallery();
    expect(useDesignRegistry.getState().ui).toEqual({
      workspaceView: 'gallery',
      panelWidth: 'max',
    });
    closeDesignGallery();
    expect(useDesignRegistry.getState().ui).toEqual({ workspaceView: null, panelWidth: 'max' });
  });

  it('only requires design to be enabled to open the gallery', () => {
    expect(isDesignGalleryAvailable({ designEnabled: true })).toBe(true);
    openDesignGallery();
    expect(useDesignRegistry.getState().ui.workspaceView).toBe('gallery');
  });

  it('cannot open when design is disabled', () => {
    availability.designEnabled = false;
    expect(isDesignGalleryAvailable({ designEnabled: false })).toBe(false);
    openDesignGallery();
    expect(useDesignRegistry.getState().ui.workspaceView).not.toBe('gallery');
  });

  it('does not close a different workspace view', () => {
    useDesignRegistry.setState({ ui: { workspaceView: 'other' } });
    closeDesignGallery();
    expect(useDesignRegistry.getState().ui.workspaceView).toBe('other');
  });

  it('clicking the already selected session exits gallery without preventing its selection', () => {
    const sidebar = document.createElement('div');
    sidebar.innerHTML =
      '<div data-slot="conversation-row"><span>Current session</span><button>Pin</button></div>';
    openDesignGallery();
    const selectSession = vi.fn();
    sidebar.addEventListener(
      'click',
      (event) => {
        if (isDesignSessionSelection(event.target)) closeDesignGallery();
      },
      true
    );
    sidebar.firstElementChild?.addEventListener('click', selectSession);
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    sidebar.querySelector('span')?.dispatchEvent(event);
    expect(useDesignRegistry.getState().ui.workspaceView).toBeNull();
    expect(selectSession).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(false);

    openDesignGallery();
    sidebar.querySelector('button')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(useDesignRegistry.getState().ui.workspaceView).toBe('gallery');
    expect(isDesignSessionSelection(sidebar)).toBe(false);
    expect(isDesignSessionSelection(null)).toBe(false);
  });
});
