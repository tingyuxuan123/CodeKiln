/**
 * 画布的 bridge 回调随状态换引用（frameIds 随视口裁剪重排 → refreshAll → storageChanged）。
 * 以前每换一次就 stop/start 一轮：stop 清掉所有 frame 的 iframe 登记，而 FrameView 的
 * 注册 effect 不会因此重跑。于是元素选中的消息认不出来源（选不中元素），截图报
 * `frame not mounted`。回调换引用只能换回调，登记与挂起的截图都得留着。
 */
import { afterEach, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { BridgeHub, type BridgeHubEvents } from "../src/canvas/bridge-client";
import { useBridgeEvents } from "../src/canvas/use-bridge-events";
import { type NavBridge, useNavBridge } from "../src/interaction/nav-bridge";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function events(overrides: Partial<BridgeHubEvents> = {}): BridgeHubEvents {
	const noop = () => {};
	return {
		onSelected: noop,
		onExitInspect: noop,
		onHmrUpdated: noop,
		onRendered: noop,
		onFrameError: noop,
		onFrameContextMenu: noop,
		onFrameWheel: noop,
		onFrameSpace: noop,
		onStorage: noop,
		...overrides,
	};
}

function Harness({ bridge, handlers }: { bridge: BridgeHub; handlers: BridgeHubEvents }) {
	useBridgeEvents(bridge, handlers);
	return null;
}

const ORIGIN = "http://127.0.0.1:5179";
function fromFrame(iframe: HTMLIFrameElement, data: Record<string, unknown>, origin = ORIGIN): void {
	window.dispatchEvent(new MessageEvent("message", { data: { vetd: true, ...data }, source: iframe.contentWindow, origin }));
}

function fakeFrame(): HTMLIFrameElement {
	const iframe = document.createElement("iframe");
	iframe.src = `${ORIGIN}/home`;
	Object.defineProperty(iframe, 'contentWindow', { value: { postMessage: vi.fn() } });
	return iframe;
}

afterEach(() => {
	document.body.innerHTML = "";
	vi.useRealTimers();
});

it("先请求读取再冷挂画框，等到同一画框 ready + rendered 才发测量", async () => {
	vi.useFakeTimers();
	const bridge = new BridgeHub(), iframe = fakeFrame();
	const post = vi.spyOn(iframe.contentWindow!, "postMessage");
	bridge.start(events());
	try {
		const pending = bridge.readElementLayers("home");
		bridge.register("home", null);
		await vi.advanceTimersByTimeAsync(50);
		bridge.register("home", iframe);
		fromFrame(iframe, { type: "ready", frameId: "home" });
		fromFrame(iframe, { type: "rendered", frameId: "other" });
		await vi.advanceTimersByTimeAsync(50);
		expect(post).not.toHaveBeenCalled();
		fromFrame(iframe, { type: "rendered", frameId: "home" });
		await vi.advanceTimersByTimeAsync(1);
		expect(post).toHaveBeenCalledExactlyOnceWith({ vetd: true, type: "measure-layers", frameId: "home", requestId: expect.any(String) }, ORIGIN);
		const { requestId } = post.mock.calls[0][0] as { requestId: string };
		fromFrame(iframe, { type: "layers-measured", frameId: "home", requestId, payload: [] });
		await expect(pending).resolves.toEqual([]);
		const missing = bridge.readElementLayers("missing");
		await vi.advanceTimersByTimeAsync(8_001);
		await expect(missing).resolves.toBeNull();
	} finally { bridge.stop(); }
});

it("冷挂、重载和重新挂载补发编辑状态，退出和停止后不再启用", () => {
	const bridge = new BridgeHub(), first = fakeFrame(), next = fakeFrame();
	const enabled = { type: "layer-edit-active", frameId: "home", active: true, vetd: true };
	const post = vi.spyOn(next.contentWindow!, "postMessage");
	bridge.start(events());
	try {
		expect(bridge.setLayerEditActive).toBeTypeOf("function");
		bridge.setLayerEditActive("home", true);
		bridge.register("home", first);
		fromFrame(first, { type: "ready", frameId: "other" });
		expect(first.contentWindow!.postMessage).not.toHaveBeenCalled();
		for (let i = 1; i <= 2; i++) {
			fromFrame(first, { type: "ready", frameId: "home" });
			expect(first.contentWindow!.postMessage).toHaveBeenNthCalledWith(i, enabled, ORIGIN);
		}
		bridge.register("home", null);
		bridge.register("home", next);
		fromFrame(next, { type: "ready", frameId: "home" });
		expect(post).toHaveBeenCalledExactlyOnceWith(enabled, ORIGIN);
		bridge.setLayerEditActive("home", false);
		expect(post).toHaveBeenLastCalledWith({ ...enabled, active: false }, ORIGIN);
		post.mockClear();
		fromFrame(next, { type: "ready", frameId: "home" });
		expect(post).not.toHaveBeenCalled();
		bridge.setLayerEditActive("home", true);
		bridge.stop();
		expect(post).toHaveBeenLastCalledWith({ ...enabled, active: false }, ORIGIN);
		post.mockClear();
		bridge.start(events());
		bridge.register("home", next);
		fromFrame(next, { type: "ready", frameId: "home" });
		expect(post).not.toHaveBeenCalled();
	} finally { bridge.stop(); }
});

it("尺寸通知只送达已注册且正在编辑的同源同窗画框，不冒充 HMR 或重新绘制", () => {
	const bridge = new BridgeHub(), frame = fakeFrame(), other = fakeFrame();
	const resized = vi.fn(), onHmrUpdated = vi.fn(), onRendered = vi.fn();
	const notice = { type: "layers-resized", frameId: "home" };
	bridge.start(events({ onHmrUpdated, onRendered }));
	try {
		bridge.register("home", frame);
		bridge.register("other", other);
		const stop = bridge.onLayerResize("home", resized);
		fromFrame(frame, { type: "ready", frameId: "home" });
		fromFrame(frame, { type: "rendered", frameId: "home" });
		onRendered.mockClear();
		fromFrame(frame, notice);
		bridge.setLayerEditActive("home", true);
		fromFrame(other, notice);
		fromFrame(frame, notice, "https://different.invalid");
		fromFrame(frame, { type: "layers-resized" });
		fromFrame(frame, { ...notice, frameId: "other" });
		expect(resized).not.toHaveBeenCalled();
		fromFrame(frame, notice);
		expect(resized).toHaveBeenCalledOnce();
		bridge.setLayerEditActive("home", false);
		fromFrame(frame, notice);
		bridge.setLayerEditActive("home", true);
		stop();
		fromFrame(frame, notice);
		expect(resized).toHaveBeenCalledOnce();
		expect(onHmrUpdated).not.toHaveBeenCalled();
		expect(onRendered).not.toHaveBeenCalled();
	} finally { bridge.stop(); }
});

it("命中栈只收同源同窗口同画框的匹配请求；空栈、非法数据和重载可区分", async () => {
	vi.useFakeTimers();
	const bridge = new BridgeHub(), iframe = fakeFrame(), other = fakeFrame();
	const post = vi.spyOn(iframe.contentWindow!, "postMessage");
	bridge.start(events());
	bridge.register("home", iframe);
	bridge.register("other", other);
	fromFrame(iframe, { type: "ready" });
	fromFrame(iframe, { type: "rendered" });
	const request = async () => {
		post.mockClear();
		const pending = bridge.hitElementLayers("home", 15.25, 30);
		await vi.advanceTimersByTimeAsync(1);
		expect(post).toHaveBeenCalledExactlyOnceWith({ vetd: true, type: "hit-layers", frameId: "home", x: 15.25, y: 30, requestId: expect.any(String) }, ORIGIN);
		const { requestId } = post.mock.calls[0][0] as { requestId: string };
		return { pending, reply: { type: "layers-hit", frameId: "home", requestId, payload: [] } };
	};
	try {
		expect(bridge.hitElementLayers).toBeTypeOf("function");
		await expect(bridge.hitElementLayers("home", Infinity, 1)).resolves.toBeNull();
		expect(post).not.toHaveBeenCalled();
		const first = await request();
		fromFrame(other, first.reply);
		fromFrame(iframe, first.reply, "https://example.org");
		fromFrame(iframe, { ...first.reply, frameId: "other" });
		fromFrame(iframe, { ...first.reply, frameId: undefined });
		fromFrame(iframe, { ...first.reply, type: "layers-measured" });
		const payload = ["2:abcdef12", "1.2:01234567"];
		fromFrame(iframe, { ...first.reply, payload });
		await expect(first.pending).resolves.toEqual(payload);
		const empty = await request();
		fromFrame(iframe, empty.reply);
		await expect(empty.pending).resolves.toEqual([]);
		const invalid = await request();
		fromFrame(iframe, { ...invalid.reply, payload: ["body"] });
		await expect(invalid.pending).resolves.toBeNull();
		const stale = await request();
		fromFrame(iframe, { type: "ready" });
		fromFrame(iframe, stale.reply);
		await expect(stale.pending).resolves.toBeNull();
	} finally { bridge.stop(); }
});

it("waits for rendered content, not just the bridge's ready message, before resolving note anchors", async () => {
	const bridge = new BridgeHub();
	const iframe = fakeFrame();
	bridge.start(events());
	bridge.register("home", iframe);
	fromFrame(iframe, { type: "ready" });
	const post = vi.spyOn(iframe.contentWindow!, "postMessage");
	try {
		const pending = bridge.resolveElement("home", { domPath: "main h1" });
		await Promise.resolve();
		expect(post).not.toHaveBeenCalled();
		fromFrame(iframe, { type: "rendered" }, "http://127.0.0.1:5180");
		await Promise.resolve();
		expect(post).not.toHaveBeenCalled();
		fromFrame(iframe, { type: "rendered" });
		await vi.waitFor(() => expect(post).toHaveBeenCalled());
		const message = post.mock.calls.at(-1)![0] as { requestId: string; type: string };
		expect(message.type).toBe("resolve-element");
		const payload = { tag: "h1", text: "Home", source: "frames/index.tsx:3" };
		fromFrame(iframe, { type: "element-resolved", requestId: message.requestId, payload });
		await expect(pending).resolves.toEqual(payload);
	} finally { bridge.stop(); }
});

it("does not reuse a previous document's rendered signal and bounds waits for an unrendered frame", async () => {
	vi.useFakeTimers();
	const bridge = new BridgeHub();
	const first = fakeFrame();
	const second = fakeFrame();
	bridge.start(events());
	bridge.register("home", first);
	fromFrame(first, { type: "ready" });
	fromFrame(first, { type: "rendered" });
	bridge.register("home", null);
	bridge.register("home", second);
	fromFrame(second, { type: "ready" });
	const post = vi.spyOn(second.contentWindow!, "postMessage");
	try {
		const pending = bridge.resolveElement("home", { x: 60, y: 100 });
		await Promise.resolve();
		expect(post).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(8_001);
		await expect(pending).resolves.toBeNull();
		expect(post).not.toHaveBeenCalled();
	} finally { bridge.stop(); }
});

it("only accepts measured layers from the requested document and drops replies after a reload", async () => {
	const bridge = new BridgeHub();
	const iframe = fakeFrame(), other = fakeFrame();
	bridge.start(events());
	bridge.register("home", iframe);
	bridge.register("other", other);
	const post = vi.spyOn(iframe.contentWindow!, "postMessage");
	const payload = [{ key: "1.2:01234567", kind: "text", name: "Title", style: { left: 3, top: 4, width: 11, height: 20 } }];
	const request = async () => {
		post.mockClear();
		const pending = bridge.readElementLayers("home");
		await vi.waitFor(() => expect(post).toHaveBeenCalled());
		const message = post.mock.calls.at(-1)![0] as { requestId: string; type: string };
		expect(message.type).toBe("measure-layers");
		return { pending, reply: { type: "layers-measured", requestId: message.requestId, payload } };
	};
	try {
		fromFrame(iframe, { type: "ready" });
		fromFrame(iframe, { type: "rendered" });
		const first = await request();
		fromFrame(other, { ...first.reply, payload: [] });
		fromFrame(iframe, { ...first.reply, payload: [] }, "https://example.org");
		fromFrame(iframe, first.reply);
		await expect(first.pending).resolves.toEqual(payload);
		const second = await request();
		fromFrame(iframe, { ...second.reply, payload: [{ ...payload[0], key: "body" }] });
		await expect(second.pending).resolves.toBeNull();
		const third = await request();
		fromFrame(iframe, { type: "ready" });
		fromFrame(iframe, third.reply);
		await expect(third.pending).resolves.toBeNull();
	} finally { bridge.stop(); }
});

it("keeps frame registrations and in-flight captures when the callbacks change", async () => {
	const bridge = new BridgeHub();
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const first = vi.fn();
	act(() => root.render(<Harness bridge={bridge} handlers={events({ onSelected: first })} />));

	const iframe = fakeFrame();
 // The fake frame is intentionally detached: happy-dom does not load iframe pages.
	bridge.register("home", iframe);
	fromFrame(iframe, { type: "ready", frameId: "home" });
 // happy-dom 21 dispatches postMessage differently. Observe the outbound payload
 // synchronously rather than relying on iframe task scheduling.
 const post = vi.spyOn(iframe.contentWindow!, 'postMessage');
 const pending = bridge.capture("home", { timeoutMs: 5_000 });
 await Promise.resolve();
 const requestId = (post.mock.calls.at(-1)?.[0] as { requestId: string }).requestId;

	// 画布状态一变，回调换了一份新引用。
	const second = vi.fn();
	act(() => root.render(<Harness bridge={bridge} handlers={events({ onSelected: second })} />));

	fromFrame(iframe, { type: "selected", payload: null });
	expect(first).not.toHaveBeenCalled();
	expect(second).toHaveBeenCalledWith("home", null);

	fromFrame(iframe, { type: "captured", requestId, dataUrl: "data:image/png;base64,AA==" });
	await expect(pending).resolves.toBe("data:image/png;base64,AA==");

	act(() => root.unmount());
	// 卸载才真正停：之后的消息不再派发。
	fromFrame(iframe, { type: "selected", payload: null });
	expect(second).toHaveBeenCalledTimes(1);
});

it("requires the registered WindowProxy and origin for all canvas events, and posts to that origin only", () => {
	const bridge = new BridgeHub();
	const onSelected = vi.fn(), onHmrUpdated = vi.fn(), onFrameSpace = vi.fn();
	const iframe = fakeFrame();
	bridge.start(events({ onSelected, onHmrUpdated, onFrameSpace }));
	bridge.register("home", iframe);
	try {
		fromFrame(iframe, { type: "selected" }, "https://evil.example");
		fromFrame(iframe, { type: "selected" }, "http://127.0.0.1:5180");
		fromFrame(iframe, { type: "selected", vetd: false });
		fromFrame(fakeFrame(), { type: "hmr-updated" });
		fromFrame(fakeFrame(), { type: "space", down: true });
		expect(onSelected).not.toHaveBeenCalled();
		expect(onHmrUpdated).not.toHaveBeenCalled();
		expect(onFrameSpace).not.toHaveBeenCalled();
		fromFrame(iframe, { type: "selected" });
		expect(onSelected).toHaveBeenCalledWith("home", null);
		bridge.setRadius("home", 16);
		expect(iframe.contentWindow!.postMessage).toHaveBeenCalledWith({ vetd: true, type: "frame-radius", radius: 16 }, ORIGIN);
	} finally { bridge.stop(); }
});

it("requires matching source and loopback origin in interaction mode", () => {
	const iframe = fakeFrame();
	const iframeRef = { current: iframe };
	let nav: NavBridge | undefined;
	function NavHarness() { nav = useNavBridge(iframeRef); return null; }
	const host = document.createElement("div");
	const root = createRoot(host);
	try {
		act(() => root.render(<NavHarness />));
		act(() => {
			fromFrame(iframe, { type: "navigated", path: "/spoof" }, "http://127.0.0.1:5180");
			fromFrame(fakeFrame(), { type: "navigated", path: "/wrong-source" });
			fromFrame(iframe, { type: "navigated", path: "/wrong-tag", vetd: false });
		});
		expect(nav?.nav).toBeNull();
		act(() => fromFrame(iframe, { type: "navigated", path: "/home" }));
		expect(nav?.nav?.path).toBe("/home");
		nav?.navigateTo("/login");
		expect(iframe.contentWindow!.postMessage).toHaveBeenCalledWith({ vetd: true, type: "navigate", to: "/login" }, ORIGIN);
	} finally { act(() => root.unmount()); }
});
