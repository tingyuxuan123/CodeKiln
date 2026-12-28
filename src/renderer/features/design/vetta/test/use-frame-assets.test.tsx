import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { __ActivityTabContext } from "../sdk/activity-tab";
import { useFrameAssets } from "../src/canvas/use-frame-assets";
import { DesignSession } from "../src/vetd/design-session";

vi.mock("@vetta-org/plugin-sdk", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../src/plugin-context", () => ({
	getPluginCtx: () => ({ conversation: { sendPrompt }, i18n: { locale: "zh" } }),
	notify: vi.fn(),
}));
vi.mock("../src/canvas/design-runtime", () => ({ getCanvasController: () => ({ session: mounted }) }));

const owner = { kind: "session", sessionId: "canvas-session" };
const local = { canSendPrompt: false, canImportAsset: true };
const both = { canSendPrompt: true, canImportAsset: true };
const png = () => new File([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0)], "file.jpg");
const fs = vi.fn(async ({ op }: { op: string }) => op === "stat" ? { ok: true, stat: null } : { ok: true });
const resolveRoot = vi.fn(async () => ({ ok: true, root: { ref: owner, path: "/w" } }));
const sendPrompt = vi.fn(async () => ({ status: "sent" }));
let root: Root;
let session: DesignSession;
let mounted: DesignSession | null;
let actions: ReturnType<typeof useFrameAssets>;

function Harness({ options, cwd }: { options: typeof local; cwd: string | null }) {
	actions = useFrameAssets(session, cwd, options);
	return <input ref={actions.fileInput} type="file" />;
}

function render(options = local, sessionId = owner.sessionId, cwd: string | null = "/w") {
	act(() => root.render(
		<__ActivityTabContext.Provider value={{ sessionId, cwd, active: true }}>
			<Harness options={options} cwd={cwd} />
		</__ActivityTabContext.Provider>,
	));
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	vi.stubGlobal("electronAPI", { design: { fs, resolveRoot } });
	root = createRoot(document.createElement("div"));
	session = new DesignSession({} as never, "/w/demo.vetd");
	const meta = { title: "Home", width: 320, height: 600 };
	session.manifest.frames.push({ id: "home", file: "frames/home.tsx", x: 0, y: 0, ...meta, meta });
	mounted = session;
});

afterEach(() => {
	act(() => root.unmount());
	vi.unstubAllGlobals();
});

async function upload(file = png()) {
	let path: string | null = null;
	await act(async () => { path = await actions.importLayerImage("home", file, () => true); });
	return path;
}

it("聊天不可用时，设计会话仍可独立导入图片；补素材和聊天选图均封锁", async () => {
	render();
	expect(actions.disabled).toBe(true);
	expect(actions.canImportAsset).toBe(true);
	const click = vi.spyOn(actions.fileInput.current!, "click");
	act(() => {
		actions.fill("home");
		actions.pickFile("home");
	});
	expect(click).not.toHaveBeenCalled();
	const asset = await upload();
	expect(asset).toMatch(/^assets\/image-[0-9a-f]{64}\.png$/);
	expect(fs).toHaveBeenCalledWith(expect.objectContaining({
		op: "writeFile", root: owner, rel: `demo.vetd/${asset}`, createOnly: true, encoding: "base64",
	}));
	expect(sendPrompt).not.toHaveBeenCalled();
});

it("导入中聊天开始流式输出不打断本地写入；本钩子执行任务时不可重入", async () => {
	render(both);
	const read = Promise.withResolvers<ArrayBuffer>();
	const file = png();
	vi.spyOn(file, "arrayBuffer").mockReturnValueOnce(read.promise);
	let pending!: Promise<string | null>;
	act(() => { pending = actions.importLayerImage("home", file, () => true); });
	const whilePending = actions;
	const repeated = await upload();
	render(local);
	await act(async () => {
		read.resolve(await png().arrayBuffer());
		await expect(pending).resolves.toMatch(/\.png$/);
	});
	expect(whilePending.canImportAsset).toBe(false);
	expect(whilePending.disabled).toBe(true);
	expect(repeated).toBeNull();
	expect(actions.canImportAsset).toBe(true);
	expect(actions.disabled).toBe(true);
	expect(sendPrompt).not.toHaveBeenCalled();
});

it("聊天选择器在会话忙碌后失效，恢复后可显式向绑定会话发送", async () => {
	render(both);
	actions.pickFile("home");
	render(local);
	render(both);
	await act(async () => { actions.useFile(png()); });
	expect(fs).not.toHaveBeenCalled();
	expect(sendPrompt).not.toHaveBeenCalled();
	await act(async () => { actions.fill("home"); });
	expect(sendPrompt).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
		sessionId: owner.sessionId, cwd: "/w", skipIfStreaming: true,
	});
});

it("无设计 owner、缺少 cwd 或只读时不启动文件读取", async () => {
	const file = png();
	const read = vi.spyOn(file, "arrayBuffer");
	for (const [id, cwd, canImportAsset] of [["", "/w", true], [owner.sessionId, null, true], [owner.sessionId, "/w", false]] as const) {
		render({ ...local, canImportAsset }, id, cwd);
		expect(actions.canImportAsset).toBe(false);
		expect(await upload(file)).toBeNull();
	}
	expect(read).not.toHaveBeenCalled();
});

it.each(["session", "cwd", "suspended", "controller", "frame", "valid"])("读图时 %s 变化，禁止写入", async (change) => {
	render();
	let valid = true;
	const read = Promise.withResolvers<ArrayBuffer>();
	const file = png();
	vi.spyOn(file, "arrayBuffer").mockReturnValueOnce(read.promise);
	let pending!: Promise<string | null>;
	act(() => { pending = actions.importLayerImage("home", file, () => valid); });
	if (change === "session") render(local, "other");
	if (change === "cwd") render(local, owner.sessionId, "/other");
	if (change === "suspended") render({ ...local, canImportAsset: false });
	if (change === "controller") mounted = null;
	if (change === "frame") session.manifest.frames = [];
	if (change === "valid") valid = false;
	await act(async () => {
		read.resolve(await png().arrayBuffer());
		expect(await pending).toBeNull();
	});
	expect(fs).not.toHaveBeenCalled();
});

it("本地路径仍要求真实图片魔数、10 MiB 上限和 Main 的权威会话根", async () => {
	render();
	await act(async () => {
		const invalid = new File(["not an image"], "image.png", { type: "image/png" });
		await expect(actions.importLayerImage("home", invalid, () => true)).rejects.toThrow();
		const big = png();
		vi.spyOn(big, "size", "get").mockReturnValue(10 * 1024 * 1024 + 1);
		const read = vi.spyOn(big, "arrayBuffer");
		await expect(actions.importLayerImage("home", big, () => true)).rejects.toThrow();
		expect(read).not.toHaveBeenCalled();
	});
	resolveRoot.mockResolvedValueOnce({ ok: true, root: { ref: owner, path: "/moved" } });
	expect(await upload()).toBeNull();
	expect(fs).not.toHaveBeenCalled();
});
