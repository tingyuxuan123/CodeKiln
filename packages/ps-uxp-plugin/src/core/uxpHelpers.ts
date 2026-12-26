/**
 * Pure runtime helpers for Adobe Photoshop UXP host quirks:
 * - UXP API v2 `Document.closeWithoutSaving()` returns `void` synchronously (calling `.catch()` throws TypeError).
 * - UXP `executeAsModal` / native host rejections can be plain strings or cross-realm objects where `instanceof Error` is false.
 * - `batchPlay` may resolve with `[{ _obj: 'error', message }]` instead of rejecting.
 */
export function formatErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'string') {
    const trimmed = error.trim();
    return trimmed || fallback;
  }
  if (error instanceof Error) {
    const trimmed = error.message.trim();
    return trimmed || fallback;
  }
  if (typeof error === 'object' && error !== null) {
    const rec = error as Record<string, unknown>;
    if (typeof rec.message === 'string' && rec.message.trim()) return rec.message.trim();
    if (typeof rec.error === 'string' && rec.error.trim()) return rec.error.trim();
  }
  return fallback;
}

export async function safeCloseWithoutSaving(
  doc: { closeWithoutSaving?: () => unknown } | null | undefined
): Promise<void> {
  if (!doc || typeof doc.closeWithoutSaving !== 'function') return;
  try {
    await Promise.resolve(doc.closeWithoutSaving());
  } catch {
    // Ignore close failures on already-closed temporary documents
  }
}

export function extractBatchPlayError(
  results: readonly Record<string, unknown>[] | null | undefined
): string | null {
  if (!Array.isArray(results)) return null;
  for (const item of results) {
    if (!item || typeof item !== 'object') continue;
    if (item._obj === 'error') {
      return typeof item.message === 'string' && item.message.trim()
        ? item.message.trim()
        : 'Photoshop batchPlay error';
    }
    if (typeof item.message === 'string' && item.message.trim()) {
      return item.message.trim();
    }
  }
  return null;
}
