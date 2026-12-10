/**
 * 画布位图的一块（captureTileOffscreen）：位图库的 FrameRaster hook 按 tile-grid 算出的
 * 矩形逐块调用它。一次请求就是一个视口、一次截图，不拼接——所以这里断言的全是交给宿主
 * 的那一份参数：会话槽位、确切的倍率、以及把这一块平移进视口的准备脚本。
 */
import type { PluginOffscreenCaptureOptions, PluginOffscreenCaptureResult } from "@vetta-org/plugin-sdk";
import { expect, it } from "vitest";
import { captureTileOffscreen } from "../src/canvas/offscreen-raster";

function recordingHost() {
	const calls: PluginOffscreenCaptureOptions[] = [];
	const capture = async (options: PluginOffscreenCaptureOptions): Promise<PluginOffscreenCaptureResult> => {
		calls.push(options);
		return { dataUrl: "data:image/jpeg;base64,AA==", scaleFactor: 2 };
	};
	return { calls, capture };
}

const frame = { width: 1440, height: 900 };

it("captures one tile of the frame at the exact ratio on the queue's own session", async () => {
	const host = recordingHost();
	const result = await captureTileOffscreen(
		{ port: 5173, frameId: "home", frame, rect: { x: 0, y: 0, width: 1440, height: 900 }, pixelRatio: 2, quality: 0.92, slot: 1 },
		host.capture,
	);

	expect(host.calls).toHaveLength(1);
	expect(host.calls[0]).toMatchObject({
		url: "http://127.0.0.1:5173/?vetd-offscreen=1",
		width: 1440,
		height: 900,
		format: "jpeg",
		quality: 0.92,
		pixelRatio: 2,
		// 位图库要的是确切倍率：旧宿主忽略它、按显示器出图，实际值看 scaleFactor。
		exactPixelRatio: true,
		sessionKey: "design-raster:5173:1",
		settleMs: 50,
	});
	expect(host.calls[0]?.prepareScript).toContain("translate(0px,0px)");
	expect(host.calls[0]?.readyExpression).toContain("__vetdTileAt");
	expect(result.scaleFactor).toBe(2);
});

it("moves each tile into the viewport by translating a root sized to the whole frame", async () => {
	const host = recordingHost();
	const rect = { x: 0, y: 1200, width: 1440, height: 900 };
	await captureTileOffscreen(
		{ port: 5173, frameId: "home", frame: { width: 1440, height: 38_800 }, rect, pixelRatio: 1, quality: 0.92, slot: 0 },
		host.capture,
	);

	const prepare = host.calls[0]?.prepareScript ?? "";
	// 根元素按整个 frame 排版（h-full 才解析得对），再整体平移到这一块。
	expect(prepare).toContain("height:38800px !important");
	expect(prepare).toContain("translate(0px,-1200px) !important");
	expect(prepare).toContain("scrollbar-width:none");
	// 就绪信号是这一块的平移画过一帧，不是滚动位置。
	expect(host.calls[0]?.readyExpression).toContain('"0,1200"');
	expect(host.calls[0]?.readyExpression).not.toContain("__vetdScrollAt");
});

it("rounds the tile to whole pixels and keeps the requested ratio", async () => {
	const host = recordingHost();
	await captureTileOffscreen(
		{ port: 5173, frameId: "home", frame, rect: { x: 0, y: 0, width: 1439.6, height: 899.4 }, pixelRatio: 1.5, quality: 0.92, slot: 2 },
		host.capture,
	);
	expect(host.calls[0]).toMatchObject({ width: 1440, height: 899, pixelRatio: 1.5, exactPixelRatio: true });
});
