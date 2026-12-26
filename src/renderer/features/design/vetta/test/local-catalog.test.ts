import type { PluginContext } from "@vetta-org/plugin-sdk";
import { describe, expect, it } from "vitest";
import {
	loadLocalDesignSystems,
	mergeDesignSystems,
	parseLocalDesignSystem,
} from "../src/design-systems/local-catalog";
import type { DesignSystem } from "../src/design-systems/types";

const LIGHT_THEME = `@theme {
	--color-primary: #1f1f1f;
	--color-primary-foreground: #ffffff;
	--color-surface: #ffffff;
	--color-surface-foreground: #1f1f1f;
	--color-muted: #5c5c5c;
	--color-accent: #f2581b;
	--color-danger: #ac3b2d;
}`;

const DARK_THEME = `@theme {
	--color-primary: #f3f1ea;
	--color-primary-foreground: #07080a;
	--color-surface: #0b1030;
	--color-surface-foreground: #f3f1ea;
	--color-muted: #9aa5d4;
	--color-accent: #2f45f0;
	--color-danger: #e2343f;
}`;

describe("parseLocalDesignSystem", () => {
	it("解析 frontmatter 并剥离正文前缀，非 HTTP source 不暴露给 openExternal", () => {
		const rawSpec = [
			"---",
			"system: codekiln",
			"name: CodeKiln",
			"category: dev",
			"vibe: light",
			"tagline-en: Quiet coding workbench",
			"tagline-zh: 静谧桌面编码工作台",
			"source: EnsoCode local repo",
			"license: MIT",
			"---",
			"",
			"# CodeKiln",
			"",
			"A crisp, quiet desktop AI coding workbench.",
		].join("\n");

		const parsed = parseLocalDesignSystem({
			id: "codekiln",
			designMdRaw: rawSpec,
			themeCss: LIGHT_THEME,
			demoHtml: "<!doctype html><html><body>Demo</body></html>",
		});

		expect(parsed).not.toBeNull();
		expect(parsed?.system.id).toBe("codekiln");
		expect(parsed?.system.name).toBe("CodeKiln");
		expect(parsed?.system.category).toBe("dev");
		expect(parsed?.system.vibe).toBe("light");
		expect(parsed?.system.tagline).toEqual({
			en: "Quiet coding workbench",
			zh: "静谧桌面编码工作台",
		});
		expect(parsed?.system.blurb).toBe("A crisp, quiet desktop AI coding workbench.");
		expect(parsed?.system.source).toBeUndefined();
		expect(parsed?.system.designMd.startsWith("---")).toBe(false);
		expect(parsed?.system.designMd).toContain("# CodeKiln");
		expect(parsed?.system.resources.map((r) => [r.path, r.role])).toEqual([
			["DESIGN.md", "spec"],
			["theme.css", "theme"],
			["demo.html", "demo"],
		]);
		expect(parsed?.explicit.category).toBe(true);
		expect(parsed?.explicit.vibe).toBe(true);
	});

	it("保留合法的 https source 并从 theme.css 推断暗色 vibe", () => {
		const rawSpec = [
			"---",
			"system: brick-stage",
			"name: Brick Stage",
			"source: https://github.com/VoltAgent/awesome-design-md",
			"license: MIT",
			"---",
			"",
			"# Brick Stage",
			"",
			"A side-scroller paused on its title card.",
		].join("\n");

		const parsed = parseLocalDesignSystem({
			id: "brick-stage",
			designMdRaw: rawSpec,
			themeCss: DARK_THEME,
		});

		expect(parsed?.system.vibe).toBe("dark");
		expect(parsed?.system.source).toBe("https://github.com/VoltAgent/awesome-design-md");
		expect(parsed?.system.category).toBe("local");
		expect(parsed?.explicit.category).toBe(false);
		expect(parsed?.explicit.vibe).toBe(false);
	});

	it("非法 slug、缺 DESIGN.md 或 theme.css 不含 @theme 时返回 null", () => {
		expect(
			parseLocalDesignSystem({ id: "../evil", designMdRaw: "# X", themeCss: LIGHT_THEME }),
		).toBeNull();
		expect(
			parseLocalDesignSystem({ id: "valid-id", designMdRaw: "   ", themeCss: LIGHT_THEME }),
		).toBeNull();
		expect(
			parseLocalDesignSystem({ id: "valid-id", designMdRaw: "# X", themeCss: ":root { color: red; }" }),
		).toBeNull();
	});
});

describe("mergeDesignSystems", () => {
	it("本地包排在前面，同 id 时本地覆盖内容并继承远端未声明的元信息", () => {
		const local = parseLocalDesignSystem({
			id: "brick-stage",
			designMdRaw: "# Brick Stage\n\nLocal custom spec.",
			themeCss: DARK_THEME,
			demoHtml: "<h1>Local Demo</h1>",
		})!;
		const remote: DesignSystem[] = [
			{
				id: "brick-stage",
				name: "Brick Stage",
				category: "retro",
				vibe: "dark",
				blurb: "Remote blurb",
				tagline: { en: "Remote tagline", zh: "远端标语" },
				resources: [
					{ path: "DESIGN.md", role: "spec", encoding: "text", content: "# Remote", bytes: 8 },
					{ path: "theme.css", role: "theme", encoding: "text", content: LIGHT_THEME, bytes: 20 },
				],
				themeCss: LIGHT_THEME,
				designMd: "# Remote",
				author: "Vetta",
			},
			{
				id: "linear",
				name: "Linear",
				category: "dev",
				vibe: "dark",
				blurb: "Remote linear",
				resources: [],
				themeCss: DARK_THEME,
				designMd: "# Linear",
			},
		];

		const merged = mergeDesignSystems([local], remote);
		expect(merged.map((item) => item.id)).toEqual(["brick-stage", "linear"]);
		expect(merged[0].designMd).toContain("Local custom spec.");
		expect(merged[0].resources.some((r) => r.path === "demo.html")).toBe(true);
		expect(merged[0].category).toBe("retro");
		expect(merged[0].tagline).toEqual({ en: "Remote tagline", zh: "远端标语" });
		expect(merged[0].author).toBe("Vetta");
	});
});

describe("loadLocalDesignSystems", () => {
	it("限制跨项目和包内文件的并发读取，不因限流漏掉风格", async () => {
		let active = 0, peak = 0;
		const ctx = {
			official: { projects: { list: async () => ({ projects: [{ path: "/a" }, { path: "/b" }] }) } },
			fs: {
				readDir: async (root: string) => Array.from({ length: 15 }, (_, i) => ({ name: `${root[1]}-${i}`, isDirectory: true })),
				readFile: async (path: string) => {
					peak = Math.max(++active, peak);
					await Promise.resolve();
					active--;
					return { content: path.endsWith("theme.css") ? LIGHT_THEME : "# Spec", encoding: "utf8" };
				},
			},
		} as unknown as PluginContext;
		expect(await loadLocalDesignSystems(ctx)).toHaveLength(30);
		expect(peak).toBeLessThanOrEqual(12);
	});

	it("扫描已登记项目的 design-resources 目录，跳过坏包与无目录项目并去重", async () => {
		const files: Record<string, string> = {
			"/repo-a/design-resources/ps-handoff/DESIGN.md": "# PS original",
			"/repo-a/design-resources/ps-handoff/theme.css": LIGHT_THEME,
			"/repo-a/design-resources/codekiln/DESIGN.md": "---\nsystem: codekiln\nname: CodeKiln\ncategory: dev\nvibe: light\n---\n\n# CodeKiln\n\nWorkbench.",
			"/repo-a/design-resources/codekiln/theme.css": LIGHT_THEME,
			"/repo-a/design-resources/codekiln/demo.html": "<h1>CodeKiln</h1>",
			"/repo-a/design-resources/codekiln/INDEX.md": "# index should be ignored",
			"/repo-a/design-resources/broken/DESIGN.md": "# Broken",
			"/repo-b/design-resources/codekiln/DESIGN.md": "# Duplicate should not shadow first",
			"/repo-b/design-resources/codekiln/theme.css": DARK_THEME,
			"/repo-b/design-resources/brick-stage/DESIGN.md": "# Brick Stage\n\nPixel platformer.",
			"/repo-b/design-resources/brick-stage/theme.css": DARK_THEME,
		};
		const dirs: Record<string, Array<{ name: string; isDirectory: boolean }>> = {
			"/repo-a/design-resources": [
				{ name: "ps-handoff", isDirectory: true },
				{ name: "codekiln", isDirectory: true },
				{ name: "broken", isDirectory: true },
				{ name: "README.md", isDirectory: false },
			],
			"/repo-b/design-resources": [
				{ name: "brick-stage", isDirectory: true },
				{ name: "codekiln", isDirectory: true },
			],
		};

		const ctx = {
			official: {
				projects: {
					list: async () => ({
						workspacePath: "/repo-a",
						projects: [
							{ name: "Repo A", path: "/repo-a" },
							{ name: "Repo B", path: "/repo-b" },
							{ name: "Repo C", path: "/repo-c" },
						],
						archivedProjects: [],
					}),
				},
			},
			fs: {
				readDir: async (path: string) => {
					const entries = dirs[path];
					if (!entries) throw new Error(`ENOENT: ${path}`);
					return entries.map((e) => ({ ...e, path: `${path}/${e.name}`, isFile: !e.isDirectory }));
				},
				readFile: async (path: string) => {
					const content = files[path];
					if (content === undefined) throw new Error(`ENOENT: ${path}`);
					return { content, encoding: "utf8" as const };
				},
			},
		} as unknown as PluginContext;

		const loaded = await loadLocalDesignSystems(ctx);
		expect(loaded.map((entry) => entry.system.id)).toEqual(["brick-stage", "codekiln"]);
		expect(loaded.find((e) => e.system.id === "codekiln")?.system.vibe).toBe("light");
		expect(loaded.find((e) => e.system.id === "codekiln")?.system.resources.map((r) => r.path)).toEqual([
			"DESIGN.md",
			"theme.css",
			"demo.html",
		]);
	});

	it("缺少 official.projects 或 fs 时安全返回空数组", async () => {
		const loaded = await loadLocalDesignSystems({} as PluginContext);
		expect(loaded).toEqual([]);
	});
});
