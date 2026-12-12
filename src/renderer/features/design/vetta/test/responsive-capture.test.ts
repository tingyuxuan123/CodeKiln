import type { PluginOffscreenCaptureOptions } from "@vetta-org/plugin-sdk";
import { afterEach, expect, it, vi } from "vitest";
import { captureResponsivePage, captureResponsiveViewport } from "../src/responsive-check/capture";
import { installStitchWorker } from "./stitch-worker-fakes";

const request = { port: 5173, frameId: "home", size: { width: 568, height: 320 }, runId: "batch-1" };
const dataUrl = "data:image/jpeg;base64,YWJj";
afterEach(() => vi.unstubAllGlobals());

it("captures the selected route at the exact CSS size and does not treat a missing or mismatched probe as a pass", async () => {
	const capture = vi.fn(async (_options: PluginOffscreenCaptureOptions) => ({
		dataUrl, scaleFactor: 2,
		probe: { width: 1440, height: 2400, overflow: 0, clippedText: [], blockedControls: [], limited: false, required: [] },
	}));
	const shot = await captureResponsiveViewport(capture, request, []);
	expect(capture).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
		width: 568, height: 320, sessionKey: "design-raster:5173:delivery",
		readyExpression: expect.stringContaining('const ID = "home"'),
	}));
	expect(shot).toEqual({ dataUrl, probe: undefined });
});

it("full-page view scrolls and stitches at the same CSS dimensions instead of growing the viewport", async () => {
	const worker = installStitchWorker();
	const capture = vi.fn(async (_options: PluginOffscreenCaptureOptions) => ({
		dataUrl, scaleFactor: 1,
		probe: { viewportWidth: 568, viewportHeight: 320, kind: "document", hidden: 490, top: 0, bottom: 320 },
	}));
	await captureResponsivePage(capture, request, new AbortController().signal);
	const options = capture.mock.calls.map(([call]) => call);
	expect(options.map(({ width, height }) => [width, height])).toEqual([[568, 320], [568, 320], [568, 320]]);
	expect(options[2]?.prepareScript).toContain("var TOP = 490");
	expect(worker.canvases.at(-1)).toMatchObject({ width: 568, height: 810 });
	expect(worker.live).toBe(0);
});
