import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { VetdFrameEntry } from "../vetd/manifest-types";
import { refreshCover } from "./cover-compose";
import { getFrameError, onFrameErrors } from "./design-runtime";
import {
	captureTileOffscreen,
	isOffscreenServerUnavailable,
	OFFSCREEN_RASTER_SLOTS,
	offscreenRasterSupported,
	onVerificationPreview,
	releaseOffscreenRasterSession,
	reloadOffscreenDocument,
} from "./offscreen-raster";
import { deleteTiles, loadTiles, pruneRasters, readTileBlobs, saveFrameIndex } from "./raster-cache";
import { createIngest, decodeDataUrl } from "./raster/ingest";
import { type CaptureScheduler, createCaptureScheduler } from "./raster/scheduler";
import { createRasterStore, type RasterStore } from "./raster/store";
import { BASE_RATIO, type FrameRaster } from "./raster/types";
import { createRasterView, type RasterView, type SettledView } from "./raster/view";
import type { Viewport } from "./use-viewport";

const RASTER_JPEG_QUALITY = 0.9;
const FALLBACK_IFRAMES = 2;
const COVER_DEBOUNCE_MS = 1_500;
const EMPTY_IDS: ReadonlySet<string> = new Set();
function scopedStamps(stamps: ReadonlyMap<string, string>, scope: string | null): ReadonlyMap<string, string> {
	return scope === null ? stamps : new Map([...stamps].map(([id, stamp]) => [id, `${stamp}:preview:${scope}`]));
}
const persistence = {
	load: loadTiles,
	saveIndex: saveFrameIndex,
	deleteTiles,
	prune: pruneRasters,
	readBlobs: readTileBlobs,
};

interface FrameRasterOptions {
	cacheKey: string;
	activeFrameId: string | null;
	interacting: boolean;
	suspended?: boolean;
	offscreen: { port: number; onUnavailable?(error: unknown): void };
}

export interface FrameRasterState {
	rasters: RasterView | null;
	/** Temporary live leases only, not the selected frame or raster fallbacks. */
	forced: ReadonlySet<string>;
	isMounted(frameId: string): boolean;
	isLive(frameId: string): boolean;
	/** 透明而非 display:none：保持 iframe 里已经起手的滚轮事件转发。 */
	isParked(frameId: string): boolean;
	invalidate(frameId: string): void;
	runLive<T>(frameId: string, run: () => Promise<T>): Promise<T>;
	withCaptureLock<T>(run: () => Promise<T>): Promise<T>;
	refreshAll(): void;
	reloadAll(reason?: "sync"): void;
	storageChanged(sourceFrameId: string): void;
	reloadNonceOf(frameId: string): number;
	syncFrames(frames: readonly VetdFrameEntry[], provisional?: ReadonlySet<string>): void;
	setViewport(viewport: Viewport, size: { width: number; height: number }, interacting: boolean): void;
	setStamps(stamps: ReadonlyMap<string, string>): void;
	versionOf(frameId: string): string | null;
	cachedHeightOf(frameId: string): number | null;
	freshCachedHeight(frame: VetdFrameEntry): number | null;
	subscribeCoverage(listener: () => void): () => void;
	cachedImage(frameId: string): Promise<Blob | null>;
}

interface RasterSystem {
	viewKey: string;
	opened: boolean;
	store: RasterStore;
	scheduler: CaptureScheduler;
	view: RasterView & { setSettled(view: SettledView): void };
}

/** 无 rAF 的后台窗口也不能永远攥住备注/截图串行锁。 */
function nextPaint(): Promise<void> {
	return new Promise((resolve) => {
		let inner = 0;
		const outer = requestAnimationFrame(() => {
			inner = requestAnimationFrame(() => {
				clearTimeout(timer);
				resolve();
			});
		});
		const timer = setTimeout(() => {
			cancelAnimationFrame(outer);
			cancelAnimationFrame(inner);
			resolve();
		}, 1_000);
	});
}

function attachFrames(system: RasterSystem, frames: readonly VetdFrameEntry[], provisional: ReadonlySet<string>): void {
	system.scheduler.setFrames(frames);
	const sizes = frames.map(({ id, width, height }) => ({ id, width, height, provisional: provisional.has(id) }));
	if (system.opened) {
		system.store.syncFrames(sizes);
		system.scheduler.poke();
	} else {
		system.opened = true;
		void system.store.open(system.viewKey, sizes).then(() => system.scheduler.poke());
	}
}

const SHARP_DISPLAY = 1.05;
const displayScale = (): number => (window.devicePixelRatio >= SHARP_DISPLAY ? 2 : 1);

// covered 包括过期的占位图。选中帧改稿后要等失焦才重截，期间不能让旧图接管实时画面。
function freshRaster(store: RasterStore | undefined, id: string): FrameRaster | null {
	if (!store?.isReady()) return null;
	const raster = store.snapshot(id);
	if (!raster?.covered) return null;
	const base = raster.layers.find((layer) => layer.ratio === BASE_RATIO);
	return base?.tiles.every((tile) => tile?.generation === raster.generation) ? raster : null;
}

/** 每次打开的位图库和后台调度，不把像素、队列或视口位置放进 React state。 */
export function useFrameRasters({ cacheKey, activeFrameId, interacting, suspended, offscreen }: FrameRasterOptions): FrameRasterState {
	const offscreenActive = useMemo(offscreenRasterSupported, []);
	const { port } = offscreen;
	const onUnavailable = useRef(offscreen.onUnavailable);
	onUnavailable.current = offscreen.onUnavailable;
	const active = useRef(activeFrameId);
	active.current = activeFrameId;
	const lastActive = useRef<string | null>(null);
	if (activeFrameId) lastActive.current = activeFrameId;
	const framesRef = useRef<readonly VetdFrameEntry[] | null>(null);
	const provisionalRef = useRef<ReadonlySet<string>>(EMPTY_IDS);
	const stampsRef = useRef<ReadonlyMap<string, string> | null>(null);
	const storageScope = useRef<string | null>(null);
	const demandRef = useRef<{ view: SettledView; moving: boolean } | null>(null);
	const [dpr, setDpr] = useState(displayScale);
	useEffect(() => {
		if (!window.matchMedia) return;
		const changes = window.matchMedia(`(min-resolution: ${SHARP_DISPLAY}dppx)`);
		const update = (): void => setDpr(displayScale());
		changes.addEventListener("change", update);
		return () => changes.removeEventListener("change", update);
	}, []);
	const systemRef = useRef<RasterSystem | null>(null);
	const [system, setSystem] = useState<RasterSystem | null>(null);
	const [failures, setFailures] = useState<ReadonlySet<string>>(EMPTY_IDS);
	const [forced, setForced] = useState<ReadonlySet<string>>(EMPTY_IDS);
	const liveUsersRef = useRef(new Map<string, number>());
	const [reloadNonce, setReloadNonce] = useState(0);
	const [frameReloads, setFrameReloads] = useState<ReadonlyMap<string, number>>(new Map());
	const mountedRef = useRef<ReadonlySet<string>>(EMPTY_IDS);
	const coverCheckRef = useRef<(() => void) | null>(null);
	const captureLock = useRef<Promise<unknown>>(Promise.resolve());
	const withCaptureLock = useCallback(<T,>(run: () => Promise<T>): Promise<T> => {
		const next = captureLock.current.then(run, run);
		captureLock.current = next.catch(() => undefined);
		return next;
	}, []);

	const pushDemand = useCallback((target: RasterSystem | null): void => {
		const demand = demandRef.current;
		if (!target || !demand) return;
		target.scheduler.setDemand({ ...demand.view, interacting: demand.moving, activeFrameId: active.current });
		if (!demand.moving) target.view.setSettled(demand.view);
	}, []);

	useEffect(() => {
		let disposed = false;
		let unavailableReported = false;
		const store = createRasterStore({ dpr, persistence });
		const ingest = createIngest();
		const scheduler = createCaptureScheduler({
			store, ingest, cacheKey, dpr, quality: RASTER_JPEG_QUALITY,
			capturer: {
				slots: offscreenActive ? OFFSCREEN_RASTER_SLOTS : 1,
				capture: (job, slot) => offscreenActive
					? captureTileOffscreen({ port, frameId: job.frameId, frame: job.frame, rect: job.rect,
						pixelRatio: job.ratio, quality: RASTER_JPEG_QUALITY, slot })
					: Promise.reject(new Error("offscreen capture unavailable")),
			},
			isBlocked: (id) => getFrameError(id) !== null,
			onFailure: (id, error, final) => {
				if (disposed) return;
				const unavailable = isOffscreenServerUnavailable(error);
				if (unavailable && !unavailableReported) {
					unavailableReported = true;
					onUnavailable.current?.(error);
				}
				if (!final) return;
				if (!store.hasImage(id)) setFailures((current) => current.has(id) ? current : new Set(current).add(id));
				if (!unavailable) console.warn(`[vetd] 位图化失败: ${id}`, error);
			},
		});
		const target = { viewKey: cacheKey, store, scheduler, opened: false, view: createRasterView(store, dpr) };
		systemRef.current = target;
		setFailures(EMPTY_IDS);
		setSystem(target);
		if (framesRef.current) attachFrames(target, framesRef.current, provisionalRef.current);
		if (stampsRef.current) store.setStamps(scopedStamps(stampsRef.current, storageScope.current));
		pushDemand(target);
		const offErrors = onFrameErrors(() => scheduler.poke());
		const offPreview = onVerificationPreview(port, ({ frameId, width, height }) => {
			const before = store.snapshot(frameId);
			if (!before || before.width !== width || before.height !== height || store.hasImage(frameId)) return;
			return (dataUrl) => {
				// 截图跨越了改稿、改尺寸、换画布或正式块到达，旧图都不能再接管显示。
				if (disposed || store.snapshot(frameId) !== before || getFrameError(frameId)) return;
				scheduler.retryMissing(frameId);
				store.preview(frameId, decodeDataUrl(dataUrl));
			};
		});
		return () => {
			disposed = true;
			systemRef.current = null;
			offPreview();
			offErrors();
			scheduler.dispose();
			ingest.dispose();
			store.dispose();
			if (offscreenActive) releaseOffscreenRasterSession(port);
		};
	}, [cacheKey, offscreenActive, port, dpr, pushDemand]);
	useEffect(() => pushDemand(system), [system, activeFrameId, pushDemand]);

	useEffect(() => {
		if (!system) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let lastKey: string | undefined;
		const refresh = (): void => {
			const frames = framesRef.current;
			if (!frames?.length) return;
			const items = frames.map(({ id, x, y, width, height }) => [id, x, y, width, height, system.store.coverVersionOf(id)]);
			if (!items.some((item) => item[5] !== null)) return;
			const key = JSON.stringify(items);
			if (key === lastKey) return;
			lastKey = key;
			refreshCover(cacheKey, frames);
		};
		const check = (): void => {
			clearTimeout(timer);
			timer = setTimeout(refresh, COVER_DEBOUNCE_MS);
		};
		coverCheckRef.current = check;
		check();
		const off = system.store.subscribeCoverage(check);
		return () => { off(); coverCheckRef.current = null; clearTimeout(timer); };
	}, [system, cacheKey]);

	const invalidate = useCallback((id: string): void => { systemRef.current?.scheduler.invalidate(id); }, []);
	const refreshAll = useCallback((): void => {
		setFailures(EMPTY_IDS);
		systemRef.current?.scheduler.invalidateAll();
	}, []);
	const reloadAll = useCallback((reason?: "sync"): void => {
		if (offscreenActive) {
			if (reason === "sync") reloadOffscreenDocument(port);
			else releaseOffscreenRasterSession(port);
		}
		refreshAll();
		setReloadNonce((value) => value + 1);
	}, [offscreenActive, port, refreshAll]);

	// 失败记录比一次截图活得久。正式图恢复或画框被删后要把有限的兜底名额让给下一帧。
	useEffect(() => {
		if (!system || !failures.size) return;
		const prune = (): void => {
			setFailures((current) => {
				const missing = new Set([...current].filter((id) => system.store.snapshot(id)?.covered === false));
				return missing.size === current.size ? current : missing;
			});
		};
		prune();
		return system.store.subscribeCoverage(prune);
	}, [system, failures]);

	const mounted = useMemo(() => {
		const ids = new Set(forced);
		if (suspended) return ids;
		if (activeFrameId) ids.add(activeFrameId);
		if (lastActive.current) ids.add(lastActive.current);
		let budget = FALLBACK_IFRAMES;
		for (const id of failures) {
			if (budget === 0) break;
			if (ids.has(id)) continue;
			ids.add(id);
			budget--;
		}
		return ids;
	}, [activeFrameId, forced, failures, suspended]);
	mountedRef.current = mounted;
	const subscribeCoverage = useCallback((listener: () => void) => system?.store.subscribeCoverage(listener) ?? (() => undefined), [system]);
	const coverage = useSyncExternalStore(subscribeCoverage, () => JSON.stringify([...mounted].filter((id) => freshRaster(system?.store, id))));
	const { live, parked } = useMemo(() => {
		const fresh = new Set<string>(JSON.parse(coverage));
		const live = new Set<string>();
		const parked = new Set<string>();
		for (const id of mounted) {
			if (forced.has(id) || !fresh.has(id)) live.add(id);
			else if (id === activeFrameId) (interacting ? parked : live).add(id);
		}
		return { live, parked };
	}, [coverage, mounted, activeFrameId, forced, interacting]);
	const liveRef = useRef(live);
	liveRef.current = live;
	const runLive = useCallback(async <T,>(id: string, run: () => Promise<T>): Promise<T> => {
		const wasLive = liveRef.current.has(id);
		const users = liveUsersRef.current;
		users.set(id, (users.get(id) ?? 0) + 1);
		setForced((current) => current.has(id) ? current : new Set(current).add(id));
		try {
			await nextPaint();
			if (!wasLive) await new Promise((resolve) => setTimeout(resolve, 900));
			return await run();
		} finally {
			const remaining = (users.get(id) ?? 1) - 1;
			if (remaining) users.set(id, remaining);
			else {
				users.delete(id);
				setForced((current) => { const next = new Set(current); next.delete(id); return next; });
			}
		}
	}, []);
	const storageChanged = useCallback((id: string): void => {
		// localStorage 跟随当前引擎 origin。写进库的交互状态不能冒充下次开稿时的默认画面。
		if (storageScope.current === null) {
			storageScope.current = crypto.randomUUID();
			if (stampsRef.current) systemRef.current?.store.setStamps(scopedStamps(stampsRef.current, storageScope.current));
		}
		refreshAll();
		const stale = [...mountedRef.current].filter((other) => other !== id && other !== active.current);
		if (!stale.length) return;
		setFrameReloads((current) => {
			const next = new Map(current);
			for (const other of stale) next.set(other, (next.get(other) ?? 0) + 1);
			return next;
		});
	}, [refreshAll]);
	const syncFrames = useCallback((frames: readonly VetdFrameEntry[], provisional = EMPTY_IDS): void => {
		if (framesRef.current === frames && provisionalRef.current === provisional) return;
		framesRef.current = frames;
		provisionalRef.current = provisional;
		const target = systemRef.current;
		if (target) attachFrames(target, frames, provisional);
		coverCheckRef.current?.();
	}, []);
	const setViewport = useCallback((vp: Viewport, size: { width: number; height: number }, moving: boolean): void => {
		if (!size.width || !size.height) return;
		demandRef.current = { moving, view: { zoom: vp.zoom,
			viewport: { x: -vp.x / vp.zoom, y: -vp.y / vp.zoom, width: size.width / vp.zoom, height: size.height / vp.zoom } } };
		pushDemand(systemRef.current);
	}, [pushDemand]);
	const setStamps = useCallback((stamps: ReadonlyMap<string, string>): void => {
		stampsRef.current = stamps;
		systemRef.current?.store.setStamps(scopedStamps(stamps, storageScope.current));
		systemRef.current?.scheduler.poke();
	}, []);

	return {
		rasters: system?.view ?? null,
		forced,
		isMounted: useCallback((id: string) => mounted.has(id), [mounted]),
		isLive: useCallback((id: string) => live.has(id), [live]),
		isParked: useCallback((id: string) => parked.has(id), [parked]),
		invalidate, refreshAll, reloadAll, runLive, withCaptureLock, storageChanged,
		reloadNonceOf: useCallback((id: string) => reloadNonce + (frameReloads.get(id) ?? 0), [reloadNonce, frameReloads]),
		syncFrames, setViewport, setStamps, subscribeCoverage,
		versionOf: useCallback((id: string) => system?.store.isReady() ? system.store.versionOf(id) : null, [system]),
		cachedHeightOf: useCallback((id: string) => system?.store.snapshot(id)?.height ?? null, [system]),
		freshCachedHeight: useCallback((frame: VetdFrameEntry): number | null => {
			const raster = freshRaster(system?.store, frame.id);
			return raster && raster.width === frame.width && raster.height > frame.height ? raster.height : null;
		}, [system]),
		cachedImage: useCallback((id: string) => systemRef.current?.store.bestImage(id) ?? Promise.resolve(null), []),
	};
}
