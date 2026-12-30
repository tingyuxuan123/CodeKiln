import type { RasterStore } from "../src/canvas/raster/store";
import type { FrameRaster } from "../src/canvas/raster/types";
import { createRasterView } from "../src/canvas/raster/view";

export function frameRasterView(url: string, width: number, height: number, generation = 0) {
	const raster: FrameRaster = {
		width, height, generation, covered: true, previous: null,
		layers: [{ ratio: 1, grid: [{ x: 0, y: 0, width, height }], tiles: [{ url, generation, bytes: 1 }] }],
	};
	const store = { snapshot: () => raster, retain: () => () => undefined, subscribe: () => () => undefined } as unknown as RasterStore;
	return createRasterView(store, 1);
}
