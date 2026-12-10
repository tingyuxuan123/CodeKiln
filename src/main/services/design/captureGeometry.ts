/** A backend's scale: DOM DPR / zoom for CDP, physical width / content width for native. */
export function captureNativeScale(dpr: unknown, zoom: number): number | undefined {
  if (
    typeof dpr !== 'number' ||
    !Number.isFinite(dpr) ||
    dpr <= 0 ||
    !Number.isFinite(zoom) ||
    zoom <= 0
  )
    return undefined;
  const nativeScale = dpr / zoom;
  return Number.isFinite(nativeScale) && nativeScale > 0 ? nativeScale : undefined;
}

/** Keep CSS layout width stable when exact downscaling rounds the native window size. */
export function captureGeometry(
  width: number,
  height: number,
  nativeScale: number,
  pixelRatio?: number,
  exact = false
): { width: number; height: number; zoom: number } {
  const fractional = Math.abs(nativeScale - Math.round(nativeScale)) > 0.01;
  const wanted = pixelRatio === undefined || (exact && fractional) ? 1 : pixelRatio / nativeScale;
  const zoom = Math.max(exact ? 0.25 : 1, Math.min(wanted, 4096 / width, 4096 / height));
  let windowWidth = Math.max(1, Math.round(width * zoom));
  if (exact && windowWidth / width < 0.25) windowWidth++;
  const appliedZoom = exact ? windowWidth / width : zoom;
  return {
    width: windowWidth,
    height: Math.min(4096, Math.max(1, Math.round(height * appliedZoom))),
    zoom: appliedZoom,
  };
}
