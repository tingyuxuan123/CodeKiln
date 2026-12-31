import type {
	PluginAgentToolHandler,
	PluginAgentToolRegistration,
	PluginContext,
	PluginFsApi,
} from "@vetta-org/plugin-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setStudioCanvasOwner } from "../../host/canvas-target";
import { setPendingDesignPath, takePendingDesignPath } from "../src/canvas/design-runtime";
import { registerDesignTools } from "../src/tools";
import { DESIGN_ONLY_TOOLS } from "../src/vetd/tool-gate";

const SESSION_CWD = "C:/work/design-session";

describe("vetd_create activity-tab target", () => {
	let createHandler: PluginAgentToolHandler<{ name?: string; product?: string }>;
	const setActivityTabVisible = vi.fn();
	const openActivityTab = vi.fn();
	const enableTool = vi.fn();

	beforeEach(() => {
		setPendingDesignPath(null);
		setPendingDesignPath(null, SESSION_CWD);
		setActivityTabVisible.mockReset();
		openActivityTab.mockReset();
		enableTool.mockReset();
		const ctx = {
			agent: {
				registerTool: (registration: PluginAgentToolRegistration) => {
					if (registration.name === "vetd_create") {
						createHandler = registration.handler as PluginAgentToolHandler<{
							name?: string;
							product?: string;
						}>;
					}
					return { dispose: () => {} };
				},
			},
			ui: { setActivityTabVisible, openActivityTab },
			storage: { readFile: async () => null, writeFile: async () => ({ revision: "1", changedPaths: [] }) },
		} as unknown as PluginContext;
		registerDesignTools(ctx);
	});

	it("binds the UI target and enables the design tools for the rest of the current turn", async () => {
		const fs = {
			reserveDesign: async()=>true,
			stat: vi.fn(async () => null),
			createDirectory: vi.fn(async () => {}),
			writeFile: vi.fn(async () => {}),
		} as unknown as PluginFsApi;

		const result = await createHandler({
			host: { fs },
			session: { cwd: SESSION_CWD },
			trigger: { input: { name: "dashboard", product: "desktop", kind: "analytics", brief: "marketing analytics" } },
			actions: { tools: { enable: enableTool } },
		} as never);

		const vetdPath = `${SESSION_CWD}/designs/dashboard.vetd`;
		expect(result).toMatchObject({ ok: true, vetdPath, sourcesDir: vetdPath });
		expect(setActivityTabVisible).toHaveBeenCalledWith("canvas", true, { cwd: SESSION_CWD });
		expect(openActivityTab).toHaveBeenCalledWith("canvas", { width: "max", cwd: SESSION_CWD });
		expect(takePendingDesignPath("C:/work/foreground")).toBeNull();
		expect(takePendingDesignPath(SESSION_CWD)).toBe(vetdPath);
		expect(enableTool.mock.calls.map(([toolName]) => toolName)).toEqual([...DESIGN_ONLY_TOOLS]);
	});

	it("does not publish a stale canvas request when the studio chat switched while scaffolding",async()=>{
		setStudioCanvasOwner({sessionId:"A",cwd:SESSION_CWD});
		try {
			const write = Promise.withResolvers<void>();
			const result = createHandler({
				host: {fs:{stat:async()=>null,reserveDesign:async()=>true,createDirectory:async()=>{},writeFile:()=>write.promise}},
				session: {id:"A",cwd:SESSION_CWD},
				trigger:{input:{name:"late",product:"desktop"}},
				actions:{tools:{enable:enableTool}},
			} as never);
			setStudioCanvasOwner({sessionId:"B",cwd:SESSION_CWD});
			write.resolve();
			await result;
			expect(takePendingDesignPath(SESSION_CWD)).toBeNull();
			expect(openActivityTab).not.toHaveBeenCalled();
		} finally { setStudioCanvasOwner(null); }
	});

	it("keeps the design-only tools gated when creation validation fails", async () => {
		const result = await createHandler({
			host: { fs: {} as PluginFsApi },
			session: { cwd: SESSION_CWD },
			trigger: { input: { name: "dashboard" } },
			actions: { tools: { enable: enableTool } },
		} as never);

		expect(result).toMatchObject({ ok: false });
		expect(enableTool).not.toHaveBeenCalled();
	});
});
