/**
 * 新建设计稿的落地方式：只建空项目 + 进新会话页，设计交给 agent。
 *
 * 回归的行为：曾经在这里预铺一份 `.vetd`，用户还没说要画什么，画廊里就先多出一张
 * 空卡片。现在改成把设计 skill 的 badge 预置到输入框，由用户的第一句提示词驱动。
 */
import type { PluginContext } from "@vetta-org/plugin-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDesignProject, createManualDesign } from "../src/gallery/gallery-actions";
import { DESIGN_SKILL_DRAFT, openProjectFromGallery, startDesignProject } from "../src/gallery/open-project";
import { setPluginCtx } from "../src/plugin-context";

const createProject = vi.fn(async (name: string) => ({ path: `/w/${name}` }));
const navigationOpen = vi.fn(async () => ({}));
const writeFile = vi.fn(async () => {});
const mkdir = vi.fn(async () => {});

beforeEach(() => {
	vi.clearAllMocks();
	setPluginCtx({
		fs: { writeFile, createDirectory: mkdir, reserveDesign:async()=>true, stat: vi.fn(async () => null), readDir: vi.fn(async () => []), exists: vi.fn(async () => false) },
		official: {
			projects: { create: createProject },
			navigation: { open: navigationOpen },
		},
	} as unknown as PluginContext);
});

describe("createDesignProject", () => {
	it("手动开稿落盘一个可编辑包和指定首帧，不打开聊天",async()=>{
		const created=await createManualDesign("/w/demo","demo",{id:"mobile",name:"Phone",width:393,height:852});
		expect(created).toEqual({cwd:"/w/demo",vetdPath:"/w/demo/designs/demo.vetd"});
		expect(writeFile).toHaveBeenCalledWith(`${created.vetdPath}/frames/frame-1.tsx`,expect.stringContaining("width: 393, height: 852"));
		expect(navigationOpen).not.toHaveBeenCalled();
	});
	it("只建项目目录，不预铺 .vetd —— 设计结构由用户的提示词决定", async () => {
		await expect(createDesignProject(" My Design ")).resolves.toEqual({ cwd: "/w/My-Design" });
		expect(createProject).toHaveBeenCalledWith("My-Design");
		expect(writeFile).not.toHaveBeenCalled();
		expect(mkdir).not.toHaveBeenCalled();
	});
});

describe("startDesignProject", () => {
	it("打开已有稿件不要求宿主另建会话；AI 新稿只发一次显式需求，不创建重复空白包", async () => {
		const target = { cwd: "/w/demo", vetdPath: "/w/demo/designs/new.vetd" };
		await openProjectFromGallery(target);
		expect(navigationOpen).toHaveBeenCalledExactlyOnceWith({ target: "design-studio", ...target });
		await startDesignProject("/w/app", "  登录页  ");
		expect(navigationOpen).toHaveBeenLastCalledWith({ target: "design-studio", cwd: "/w/app", prompt: "@skill:vetta-ui-design 登录页" });
		expect(writeFile).not.toHaveBeenCalled();
	});
	it("进该项目的新会话页，并把设计 skill 的 badge 预置进输入框", async () => {
		await startDesignProject("/w/my-design");
		expect(navigationOpen).toHaveBeenCalledWith({
			target: "new-session",
			cwd: "/w/my-design",
			draft: DESIGN_SKILL_DRAFT,
		});
	});

	it("badge 用输入框的 skill 软引用文本形态书写，并留出光标位", () => {
		expect(DESIGN_SKILL_DRAFT).toBe("@skill:vetta-ui-design ");
	});
});
