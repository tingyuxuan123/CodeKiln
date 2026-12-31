/**
 * 画布已经开着时的「打开这份设计」请求。
 *
 * 复现的 bug：同一 cwd 里有两份 .vetd，画布开着时 vetd_create / 画廊 / 文件树右键
 * 请求打开第二份，画布仍停在第一份，左上角下拉也只有一份——pending 路径只在画布
 * 挂载时才被取走、设计列表也只在挂载时扫一次，得关掉整个活动面板重开才生效。
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StudioContext } from '../../studio/StudioShell';
import { initialWidths } from '../../studio/layout';
import type {StudioFileActions} from '../../studio/StudioTopBar';

const mocks = vi.hoisted(() => ({
	designs: [] as string[],
	scan: vi.fn(async (): Promise<string[]> => []),
	openFiles:vi.fn(),
	unpack:vi.fn(),
	startDesignServer: vi.fn(),
	waitForEdits: vi.fn(async () => {}),
	saveState:'saved',
	replaceFrames: (_ids: readonly string[]) => {},
	// 必须是稳定引用：t 在开设计那个 effect 的依赖里，每次渲染换新函数会无限重开。
	t: (key: string) => key,
	notesVisibility: { visible: true, show: () => undefined, toggle: () => undefined },
}));

vi.mock("@vetta-org/plugin-sdk", () => ({
	useActivityTab: () => ({ cwd: "C:/project" }),
	useTranslation: () => ({ t: mocks.t }),
}));

vi.mock("../src/engine/engine-manager", () => ({
	startDesignServer: mocks.startDesignServer,
	stopDesignServer: () => Promise.resolve(),
}));

vi.mock("../src/vetd/design-session", () => ({
	DesignSession: class {
		dirPath: string;
		vetdPath: string;
		manifest = { frames: [] as { id: string }[] };
		listeners = new Set<(change: "frames") => void>();
		constructor(_ctx: unknown, path: string) {
			this.dirPath = path;
			this.vetdPath = path;
			mocks.replaceFrames = (ids) => {
				this.manifest = { frames: ids.map((id) => ({ id })) };
				for (const listener of this.listeners) listener("frames");
			};
		}
		on(listener: (change: "frames") => void) {
			this.listeners.add(listener);
			return { dispose: () => { this.listeners.delete(listener); } };
		}
		open(): Promise<void> {
			return Promise.resolve();
		}
		waitForEdits = mocks.waitForEdits;
		get saveState() {return mocks.saveState;}
		dispose(): void {}
	},
}));

vi.mock("../src/notes/notes-store", () => ({
	NotesStore: class {
		load(): Promise<void> {
			return Promise.resolve();
		}
		dispose(): void {}
	},
}));

vi.mock("../src/notes/notes-visibility", () => ({
	useNotesVisibility: () => mocks.notesVisibility,
}));

vi.mock("../src/plugin-context", () => ({
	getPluginCtx: () => ({ fs: {}, ui: { setActivityPanelWidth: vi.fn() },official:{dialog:{openFiles:mocks.openFiles}} }),
	notify: vi.fn(),
}));

vi.mock("../src/vetd/discover", () => ({ findVetdFiles: mocks.scan }));
vi.mock("../src/vetd/scaffold", () => ({ scaffoldDesign: vi.fn() }));
vi.mock("../src/export/export-design", () => ({ exportDesign: vi.fn() }));
vi.mock('../src/export/import-design',()=>({parsePackagedVetd:()=>({}),importPackagedVetd:mocks.unpack}));
vi.mock('../src/canvas/ConfirmDialog',()=>({ConfirmDialog:({onCancel,onConfirm}:{onCancel():void;onConfirm():void})=><div role="dialog"><button onClick={onCancel}>cancel</button><button onClick={onConfirm}>confirm</button></div>}));
vi.mock("../src/canvas/cover-compose", () => ({ refreshCover: () => Promise.resolve() }));
vi.mock("../src/canvas/bridge-client", () => ({ BridgeHub: class {} }));
vi.mock("../src/canvas/DesignCanvas", () => ({
	DesignCanvas: ({ titleSlot, modeToggle,fileActions }: { titleSlot: ReactNode; modeToggle: ReactNode;fileActions?:StudioFileActions }) => (
		<div data-testid="design-canvas">{titleSlot}{modeToggle}{fileActions&&<button data-import="" onClick={fileActions.importFile}/>}</div>
	),
}));
vi.mock("../src/interaction/InteractionView", () => ({
	InteractionView: ({ active }: { active: boolean }) => active ? <div data-testid="interaction-view" /> : null,
}));

import { CanvasTab } from "../src/canvas/CanvasTab";
import { setPendingDesignPath } from "../src/canvas/design-runtime";

const FIRST = "C:/project/first.vetd";
const SECOND = "C:/project/second.vetd";

let root: Root;
let host: HTMLDivElement;

async function flush(): Promise<void> {
	await act(async () => {
		for (let index = 0; index < 12; index += 1) await Promise.resolve();
	});
}

function picker(): HTMLSelectElement {
	const select = host.querySelector("select");
	if (!select) throw new Error("design picker not rendered");
	return select;
}

beforeEach(() => {
	(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
	// Node 26 自带的全局 localStorage 会盖住 happy-dom 的实现，这里给一份内存版。
	const store = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => void store.set(key, value),
		removeItem: (key: string) => void store.delete(key),
		clear: () => store.clear(),
	});
	mocks.designs = [FIRST];
	mocks.saveState='saved';
	mocks.scan.mockImplementation(async () => [...mocks.designs]);
	mocks.startDesignServer.mockReset();
	mocks.startDesignServer.mockImplementation(async (_ctx: unknown, dir: string) => ({
		port: 53114,
		whenExited: new Promise(() => undefined),
		handle: {},
		designDir: dir,
	}));
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
});

afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
	vi.unstubAllGlobals();
});

it('工作台文档切换不用原生选择器，导入需确认执行风险且只写入当前项目',async()=>{
	mocks.openFiles.mockResolvedValue([{name:'two.vetdz',data:''}]);
	mocks.unpack.mockImplementation(async()=>{mocks.designs.push(SECOND);return SECOND;});
	await act(async()=>root.render(<StudioContext.Provider value={{top:null,left:260,right:260,widths:initialWidths,resize:vi.fn()}}><CanvasTab/></StudioContext.Provider>));
	await flush();
	expect(host.querySelector('select')).toBeNull();
	await act(async()=>mocks.replaceFrames(['a']));
	const click=async(s:string)=>act(async()=>host.querySelector<HTMLButtonElement>(s)!.click());
	await click('[aria-label="studio.preview"]');
	expect(host.querySelector('[data-testid=interaction-view]')).not.toBeNull();
	await click('[aria-label="studio.exitPreview"]');
	await click('[data-import]');
	expect(mocks.unpack).not.toHaveBeenCalled();
	await click('[role=dialog] button:first-child');
	expect(mocks.unpack).not.toHaveBeenCalled();
	await click('[data-import]');
	await click('[role=dialog] button:last-child');
	await flush();
	expect(mocks.unpack).toHaveBeenCalledExactlyOnceWith(expect.anything(),expect.anything(),'C:/project/designs','two.vetdz');
	expect(mocks.startDesignServer).toHaveBeenLastCalledWith(expect.anything(),SECOND,expect.anything());
});

it("首扫尚未结束时手动重扫也要消费指定目标，不能只更新列表后画布空白", async () => {
	const initial = Promise.withResolvers<string[]>();
	mocks.scan.mockReturnValueOnce(initial.promise);
	mocks.designs = [FIRST, SECOND];
	setPendingDesignPath(SECOND, 'C:/project');
	await act(async () => root.render(<CanvasTab />));
	const rescan = Array.from(host.querySelectorAll('button')).find(b=>b.textContent==='canvas.empty.rescan');
	await act(async () => rescan!.click());
	await flush();
	expect(mocks.startDesignServer).toHaveBeenCalledWith(expect.anything(),SECOND,expect.anything());
	await act(async () => initial.resolve([FIRST]));
	expect(picker().value).toBe(SECOND);
});

it("冷启动中请求 B 后立刻重扫，最终扫描仍选择 B 而非默认 A", async () => {
	const first = Promise.withResolvers<string[]>();
	const second = Promise.withResolvers<string[]>();
	mocks.scan.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
	mocks.designs = [FIRST, SECOND];
	await act(async () => root.render(<CanvasTab />));
	await act(async () => setPendingDesignPath(SECOND, 'C:/project'));
	const rescan = Array.from(host.querySelectorAll('button')).find(b=>b.textContent==='canvas.empty.rescan');
	await act(async () => rescan!.click());
	await flush();
	await act(async () => { second.resolve([FIRST,SECOND]); first.resolve([FIRST]); });
	expect(picker().value).toBe(SECOND);
	expect(mocks.startDesignServer).toHaveBeenCalledTimes(1);
});

it("冷启动未结束时再点开一份稿件，慢返回的首扫不能覆盖新请求", async () => {
	const initial = Promise.withResolvers<string[]>();
	mocks.scan.mockReturnValueOnce(initial.promise);
	mocks.designs = [FIRST, SECOND];
	await act(async () => root.render(<CanvasTab />));
	await act(async () => setPendingDesignPath(SECOND, 'C:/project'));
	await flush();
	expect(picker().value).toBe(SECOND);
	await act(async () => initial.resolve([FIRST]));
	await flush();
	expect(picker().value).toBe(SECOND);
	expect(mocks.startDesignServer).toHaveBeenCalledTimes(1);
});

it("初次开窗明确请求的设计不存在时不能回退到上次设计", async () => {
	localStorage.setItem('vetta-ui-design:file:C:/project', FIRST);
	setPendingDesignPath(SECOND, 'C:/project');
	await act(async () => root.render(<CanvasTab />));
	await flush();
	expect(mocks.startDesignServer).not.toHaveBeenCalled();
	expect(host.textContent).toContain('gallery.open.failed');
});

it.each([
	["scoped to the canvas cwd (vetd_create / gallery)", "C:/project"],
	["unscoped (file explorer context menu)", undefined],
])("switches an already-open canvas to a newly requested design — %s", async (_label, cwd) => {
	await act(async () => root.render(<CanvasTab />));
	await flush();
	expect(mocks.startDesignServer).toHaveBeenLastCalledWith(expect.anything(), FIRST, expect.any(Function));

	mocks.designs = [FIRST, SECOND];
	await act(async () => setPendingDesignPath(SECOND, cwd));
	await flush();

	expect([...picker().options].map((option) => option.value)).toEqual([FIRST, SECOND]);
	expect(picker().value).toBe(SECOND);
	expect(mocks.startDesignServer).toHaveBeenLastCalledWith(expect.anything(), SECOND, expect.any(Function));
});

it("leaves a request for another project's cwd for that project's canvas", async () => {
	await act(async () => root.render(<CanvasTab />));
	await flush();

	mocks.designs = [FIRST, SECOND];
	await act(async () => setPendingDesignPath("D:/other/x.vetd", "D:/other"));
	await flush();

	expect(picker().value).toBe(FIRST);
	expect(mocks.startDesignServer).toHaveBeenCalledTimes(1);
});

it('磁盘写入失败时保留原稿，待保存恢复再允许切稿',async()=>{
	mocks.designs=[FIRST,SECOND];
	await act(async()=>root.render(<CanvasTab/>));await flush();
	mocks.saveState='failed';
	await act(async()=>setPendingDesignPath(SECOND,'C:/project'));await flush();
	expect(picker().value).toBe(FIRST);
	expect(picker().disabled).toBe(false);
	expect(mocks.startDesignServer).toHaveBeenCalledTimes(1);
	mocks.saveState='saved';
	await act(async()=>setPendingDesignPath(SECOND,'C:/project'));await flush();
	expect(picker().value).toBe(SECOND);
});

it('文件树请求 B 还在扫描时手动选择 C，以 C 为准',async()=>{
	const third='C:/project/third.vetd';
	mocks.designs=[FIRST,SECOND,third];
	await act(async()=>root.render(<CanvasTab/>));await flush();
	const scan=Promise.withResolvers<string[]>();
	mocks.scan.mockReturnValueOnce(scan.promise);
	await act(async()=>setPendingDesignPath(SECOND,'C:/project'));
	await act(async()=>{picker().value=third;picker().dispatchEvent(new Event('change',{bubbles:true}));});await flush();
	expect(picker().value).toBe(third);
	await act(async()=>scan.resolve(mocks.designs));await flush();
	expect(picker().value).toBe(third);
	expect(mocks.startDesignServer.mock.calls.map(([,dir])=>dir)).toEqual([FIRST,third]);
});

it("does not dispose a canvas with outstanding edits when a file-tree request switches designs", async () => {
	const { promise, resolve } = Promise.withResolvers<void>();
	mocks.waitForEdits.mockReturnValueOnce(promise);
	await act(async () => root.render(<CanvasTab />));
	await flush();
	mocks.designs = [FIRST, SECOND];
	await act(async () => setPendingDesignPath(SECOND, "C:/project"));
	await flush();
	expect(picker().value).toBe(FIRST);
	expect(picker().disabled).toBe(true);
	await act(async () => resolve());
	await flush();
	expect(picker().value).toBe(SECOND);
});

it.each(["rescan", "settle"])('discards a pending tool switch when its studio session changes during %s',async(phase)=>{
	await act(async()=>root.render(<CanvasTab/>));
	await flush();
	mocks.designs = [FIRST, SECOND];
	let current = true;
	const edits = Promise.withResolvers<void>();
	if(phase === "settle") mocks.waitForEdits.mockReturnValueOnce(edits.promise);
	await act(async()=>{
		setPendingDesignPath(SECOND, "C:/project", ()=>current);
		if(phase === "rescan") current=false;
	});
	await flush();
	if(phase === "settle") expect(picker().disabled).toBe(true);
	current=false;
	await act(async()=>edits.resolve());
	await flush();
	expect(picker().value).toBe(FIRST);
	expect(mocks.startDesignServer).toHaveBeenCalledTimes(1);
});

it("空画布收到首个画框后能直接进入交互，不用重开画布", async () => {
	await act(async () => root.render(<CanvasTab />));
	await flush();
	const interactionButton = () => [...host.querySelectorAll<HTMLButtonElement>('button[role="radio"]')]
		.find((button) => button.textContent === "interaction.toggle.interaction");
	expect(interactionButton()?.disabled).toBe(true);

	await act(async () => mocks.replaceFrames(["home"]));
	expect(interactionButton()?.disabled).toBe(false);
	await act(async () => interactionButton()?.click());
	expect(host.querySelector('[data-testid="interaction-view"]')).not.toBeNull();
	expect(mocks.startDesignServer).toHaveBeenCalledTimes(1);
});
