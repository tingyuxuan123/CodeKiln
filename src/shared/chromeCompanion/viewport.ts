/** Bounded CSS dimensions, not the backing bitmap size. */
export function parseCompanionViewport(value: unknown) {
  if (!value || typeof value !== 'object' || !('width' in value) || !('height' in value))
    return null;
  const { width, height } = value;
  const dimension = (n: unknown): n is number =>
    typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 99_999;
  return dimension(width) && dimension(height) ? { width, height } : null;
}
