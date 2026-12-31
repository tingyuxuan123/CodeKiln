import { useSettingsStore } from '@/stores/settings';
import { GALLERY_VIEW_ID } from '../vetta/src/tab-ids';
import { updateDesignUi, useDesignRegistry } from './registry';

let galleryVisit = 0;

/** A late root lookup must not open an editor after leaving and re-entering the gallery. */
export function currentGalleryVisit(): number | null {
  return useDesignRegistry.getState().ui.workspaceView === GALLERY_VIEW_ID ? galleryVisit : null;
}

export function isDesignGalleryAvailable({ designEnabled }: { designEnabled: boolean }): boolean {
  return designEnabled;
}

/** The registry is the only workspace route source; this state is never persisted. */
export function openDesignGallery(): void {
  if (
    !isDesignGalleryAvailable({
      designEnabled: useSettingsStore.getState().designEnabled,
    })
  )
    return;
  updateDesignUi('workspaceView', GALLERY_VIEW_ID);
}

export function closeDesignGallery(): void {
  if (useDesignRegistry.getState().ui.workspaceView === GALLERY_VIEW_ID) {
    galleryVisit++;
    updateDesignUi('workspaceView', null);
  }
}

/** Same-id row clicks are navigation too, unlike the row's pin/archive/edit controls. */
export function isDesignSessionSelection(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const row = target.closest('[data-slot="conversation-row"]');
  return !!row && !target.closest('button, a, input, textarea, select, [contenteditable="true"]');
}
