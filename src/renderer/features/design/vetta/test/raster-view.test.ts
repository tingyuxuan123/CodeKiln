/**
 * 落定后的视口与「这一帧画什么」的挑选：改尺寸期间旧画面垫底、块是否在视口里。
 */
import { describe, expect, it } from "vitest";
import type { FrameRaster, RasterLayer } from "../src/canvas/raster/types";
import { createRasterView, selectTiles, tileInView } from "../src/canvas/raster/view";
import { createRasterStore } from "../src/canvas/raster/store";
import { MemoryPersistence } from "./raster-fakes";

function layer(ratio: number, url: string | null, height = 200): RasterLayer {
	return {
		ratio,
		grid: [{ x: 0, y: 0, width: 100, height }],
		tiles: [url === null ? null : { generation: 0, bytes: 1, url }],
	};
}

describe("createRasterView", () => {
	it("tells subscribers only when the settled viewport really changes", () => {
		const store = createRasterStore({ dpr: 2, persistence: new MemoryPersistence() });
		const view = createRasterView(store, 2);
		let told = 0;
		const off = view.subscribeSettled(() => {
			told += 1;
		});
		const viewport = { x: 0, y: 0, width: 100, height: 100 };
		view.setSettled({ zoom: 1, viewport });
		// 平移的每一帧都写进来：数值一样就不通知，FrameView 不重渲染。
		view.setSettled({ zoom: 1, viewport: { ...viewport } });
		expect(told).toBe(1);
		view.setSettled({ zoom: 2, viewport });
		expect(told).toBe(2);
		off();
		view.setSettled({ zoom: 3, viewport });
		expect(told).toBe(2);
		expect(view.settled()?.zoom).toBe(3);
	});
});

describe("tileInView", () => {
	it("counts a tile touching the viewport even by its edge, but not one past it", () => {
		const view = { zoom: 1, viewport: { x: 100, y: 100, width: 100, height: 100 } };
		expect(tileInView(view, { x: 0, y: 0 }, { x: 0, y: 0, width: 200, height: 200 })).toBe(true);
		expect(tileInView(view, { x: 0, y: 0 }, { x: 0, y: 0, width: 100, height: 100 })).toBe(false);
		expect(tileInView(view, { x: 100, y: 100 }, { x: 0, y: 0, width: 10, height: 10 })).toBe(true);
	});
});

describe("selectTiles", () => {
	it("keeps the picture from before a height change under the new size's tiles", () => {
		const previous = [layer(0.125, "blob:thumb-old"), layer(0.5, "blob:half-old"), layer(1, "blob:base-old")];
		const raster: FrameRaster = {
			width: 100,
			height: 300,
			generation: 1,
			// 新尺寸的基础层还没截到：只能先摆旧尺寸的画面。
			layers: [layer(0.125, null, 300), layer(0.5, null, 300), layer(1, null, 300)],
			covered: false,
			previous: { width: 100, height: 200, layers: previous },
		};
		const selection = selectTiles(raster, { zoom: 1, viewport: { x: 0, y: 0, width: 100, height: 300 } }, { x: 0, y: 0 }, 1);
		expect(selection.under?.ratio).toBe(1);
		expect(selection.underIsPrevious).toBe(true);
		// 旧画面自己是完整的，不靠缩略层垫底；新尺寸的缩略层还没截到。
		expect(selection.backdrop).toBeNull();
	});
});
