import type { PluginCaptureApi } from "@vetta-org/plugin-sdk";
import { startStitch } from "../canvas/delivery-stitch";
import {
	FRAME_READY_EXPRESSION,
	framePrepareScript,
	offscreenEngineUrl,
	SHOWING_FRAME_EXPRESSION,
	withReloadRearm,
} from "../canvas/offscreen-raster";
import { parseScrollProbe, SCROLL_PROBE_SCRIPT, SCROLL_RESET_SCRIPT, scrollPrepareScript, scrollReadyExpression } from "../materials/scroll-probe";
import { planTiles } from "../materials/tile-plan";
import { parseCheckProbe, type CheckViewport, type RequiredElement } from "./model";
import { responsiveProbeScript } from "./probe";

export interface ResponsiveCaptureRequest {
	port: number;
	frameId: string;
	size: CheckViewport;
	/** Fresh document per batch; all sizes within it share the delivery window. */
	runId: string;
}

type Capture = PluginCaptureApi["offscreen"];

function topReady(frameId: string, { width, height }: CheckViewport): string {
	return `(() => {
		const ID = ${JSON.stringify(frameId)};
		if (!(${FRAME_READY_EXPRESSION}) || !(${SHOWING_FRAME_EXPRESSION}) || innerWidth !== ${width} || innerHeight !== ${height}) return false;
		const prepared = window.__vetdPrepareToken;
		if (window.__vetdResponsiveTop === prepared) return true;
		if (window.__vetdResponsivePending !== prepared) {
			window.__vetdResponsivePending = prepared;
			window.scrollTo({ top: 0, left: 0, behavior: "instant" });
			for (const el of document.querySelectorAll("*")) {
				if ((el.scrollTop || el.scrollLeft) && typeof el.scrollTo === "function") el.scrollTo({ top: 0, left: 0, behavior: "instant" });
			}
			requestAnimationFrame(() => requestAnimationFrame(() => { window.__vetdResponsiveTop = prepared; }));
		}
		return false;
	})()`;
}

function options({ port, frameId, size, runId }: ResponsiveCaptureRequest) {
	return {
		url: `${offscreenEngineUrl(port)}&vetdCheck=${encodeURIComponent(runId)}`,
		...size,
		// Do not allocate a fifth capture window. A complete request re-arms its route and scroll state.
		sessionKey: `design-raster:${port}:delivery`,
		format: "jpeg" as const,
		quality: 0.92,
		settleMs: 60,
		timeoutMs: 30_000,
		prepareScript: framePrepareScript(frameId),
		readyExpression: topReady(frameId, size),
	};
}

export async function captureResponsiveViewport(capture: Capture, request: ResponsiveCaptureRequest, required: readonly RequiredElement[]) {
	const { dataUrl, probe } = await capture(withReloadRearm({
		...options(request),
		probeScript: responsiveProbeScript(required),
	}));
	return { dataUrl, probe: parseCheckProbe(probe, request.size, required.length) };
}

/** Full-length view of the primary vertical scroller, stitched without changing CSS viewport height. */
export async function captureResponsivePage(capture: Capture, request: ResponsiveCaptureRequest, signal: AbortSignal): Promise<string> {
	signal.throwIfAborted();
	const base = options(request);
	const head = await capture(withReloadRearm({ ...base, probeScript: SCROLL_PROBE_SCRIPT }));
	signal.throwIfAborted();
	const scroll = parseScrollProbe(head.probe);
	if (!scroll || scroll.viewportWidth !== base.width || scroll.viewportHeight !== base.height) {
		throw new Error("Could not measure page at the requested viewport");
	}
	if (!scroll.hidden) return head.dataUrl;
	// Bound long nested scrollers before allocating the plan or capturing any more tiles.
	if (Math.ceil(scroll.hidden / (scroll.bottom - scroll.top)) >= 24) throw new Error("Full page exceeds the 24-screen capture limit; use the interactive preview");
	const plan = planTiles({ ...scroll, viewportHeight: base.height });
	const stitch = startStitch({ width: base.width, height: plan.height, format: "jpeg", quality: base.quality });
	try {
		for (const [index, tile] of plan.tiles.entries()) {
			signal.throwIfAborted();
			const last = index === plan.tiles.length - 1;
			const shot = index === 0 ? head : await capture(withReloadRearm({
				...base,
				prepareScript: scrollPrepareScript(request.frameId, tile.scrollTop),
				readyExpression: `(() => {
					const ID = ${JSON.stringify(request.frameId)};
					const target = document.querySelector("[data-vetd-scroller]") || document.scrollingElement;
					return ${SHOWING_FRAME_EXPRESSION} && (${scrollReadyExpression(tile.scrollTop)}) && innerWidth === ${base.width} && innerHeight === ${base.height} && Math.abs((target?.scrollTop ?? -100) - ${tile.scrollTop}) <= 1;
				})()`,
				...(last ? { probeScript: SCROLL_RESET_SCRIPT } : {}),
			}));
			signal.throwIfAborted();
			stitch.add({ dataUrl: shot.dataUrl, scaleFactor: shot.scaleFactor, srcTop: tile.srcTop, rows: tile.srcBottom - tile.srcTop, destTop: tile.destTop });
		}
		return (await stitch.finish()).dataUrl;
	} catch (error) {
		stitch.cancel();
		throw error;
	}
}
