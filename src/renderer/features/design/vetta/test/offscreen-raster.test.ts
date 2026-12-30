import { expect, it } from "vitest";
import { captureFrameOffscreen, framePrepareScript, isOffscreenServerUnavailable } from "../src/canvas/offscreen-raster";

it("uses the non-interactive engine route and requests PNG at the requested resolution", async () => {
	await captureFrameOffscreen(
		{ port: 5173, frameId: "home", width: 390, height: 844, quality: 1, format: "png", pixelRatio: 2 },
		{
			capture: async (options) => {
				expect(new URL(options.url).searchParams.get("vetd-offscreen")).toBe("1");
				expect(options).toMatchObject({ format: "png", pixelRatio: 2, width: 390, height: 844 });
				expect(options.settleMs).toBeLessThan(300);
				return { dataUrl: "data:image/png;base64,AA==", scaleFactor: 2 };
			},
			loadImage: async () => { throw new Error("a standard frame should not be decoded or re-encoded"); },
		},
	);
});

it("invalidates the previous paint marker before requesting a reused frame", () => {
	const script = framePrepareScript('detail"quoted');
	expect(script.indexOf("window.__vetdPainted = null")).toBeLessThan(script.indexOf("window.postMessage"));
	expect(script).toContain('var ID = "detail\\\"quoted"');
});

it("recognizes localhost preview server connection failures", () => {
	expect(
		isOffscreenServerUnavailable(
			new Error("Error invoking remote method 'vetta:plugins:offscreen-capture': ERR_CONNECTION_REFUSED (-102)"),
		),
	).toBe(true);
	expect(isOffscreenServerUnavailable(new Error("connect ECONNREFUSED 127.0.0.1:53114"))).toBe(true);
	expect(isOffscreenServerUnavailable(new Error("capture timed out"))).toBe(false);
});

it("整份换稿只重载对应引擎，复用离屏槽位并保留画布状态，释放后清理版本", async () => {
	const { offscreenEngineUrl, reloadOffscreenDocument, releaseOffscreenRasterSession, setOffscreenStorageSeed } =
		await import("../src/canvas/offscreen-raster");
	const port = 5137;
	setOffscreenStorageSeed(port, { theme: "dark" });
	const first = offscreenEngineUrl(port);
	const other = offscreenEngineUrl(port + 1);
	reloadOffscreenDocument(port);
	const refreshed = offscreenEngineUrl(port);
	expect(refreshed).not.toBe(first);
	expect(offscreenEngineUrl(port)).toBe(refreshed);
	expect(new URL(refreshed).origin).toBe(new URL(first).origin);
	for (const [key, value] of new URL(first).searchParams) {
		expect(new URL(refreshed).searchParams.get(key)).toBe(value);
	}
	reloadOffscreenDocument(port);
	expect(offscreenEngineUrl(port)).not.toBe(refreshed);
	expect(offscreenEngineUrl(port + 1)).toBe(other);
	releaseOffscreenRasterSession(port);
	expect(offscreenEngineUrl(port)).toBe(first);
});
