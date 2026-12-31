/** Collapse a burst of manual edits into a version. A running AI turn owns its own checkpoint. */
export function studioCheckpoints(canSave: () => boolean, save: () => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = Promise.resolve();
  let writes = 0;
  const flush = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
      if (canSave()) {
        writes++;
        pending = pending
          .then(async () => {
            if (canSave()) await save();
          })
          .catch((error) => console.warn('[design] manual checkpoint failed', error))
          .finally(() => {
            writes--;
          });
      }
    }
    return pending;
  };
  return {
    get pending() {
      return timer !== undefined || writes > 0;
    },
    flush,
    touch() {
      clearTimeout(timer);
      timer = setTimeout(() => void flush(), 2200);
    },
  };
}
