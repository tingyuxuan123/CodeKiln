import type { PluginContext } from "@vetta-org/plugin-sdk";
import { mapPool } from "../shared/map-pool";
import { DESIGN_RESOURCES_DIR, type DesignResource, type DesignSystem } from "./types";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---(?:\n|$)/;
const SURFACE_TOKEN_RE = /--color-(?:surface|background|bg|canvas)\s*:\s*([^;]+);/i;
const MAX_BLURB_LEN = 160;

export interface LocalDesignEntry {
	system: DesignSystem;
	/** One tile per slug, but never discard a different project's copy. */
	variants?: Map<string, LocalDesignEntry>;
	/** Marks fields explicitly declared in local DESIGN.md frontmatter vs inferred fallbacks. */
	explicit: {
		category: boolean;
		vibe: boolean;
		blurb: boolean;
		license: boolean;
	};
}

export interface LocalPackInput {
	id: string;
	projectPath?: string;
	designMdRaw: string;
	themeCss: string;
	demoHtml?: string | null;
}

export function projectKey(path: string): string {
	return path.replaceAll("\\", "/").replace(/\/+$/, "");
}

function stripQuotes(value: string): string {
	const trimmed = value.trim();
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"')) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'"))
	) {
		return trimmed.slice(1, -1).trim();
	}
	return trimmed;
}

function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
	const normalized = raw.replace(/\r\n/g, "\n");
	const match = FRONTMATTER_RE.exec(normalized);
	if (!match) return { meta: {}, body: normalized.trim() };

	const meta: Record<string, string> = {};
	for (const line of match[1].split("\n")) {
		const colon = line.indexOf(":");
		if (colon <= 0) continue;
		const key = line.slice(0, colon).trim().toLowerCase();
		const value = stripQuotes(line.slice(colon + 1));
		if (key && value) meta[key] = value;
	}
	const body = normalized.slice(match[0].length).replace(/^\n+/, "").trim();
	return { meta, body };
}

function humanizeSlug(slug: string): string {
	return slug
		.split("-")
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");
}

function extractHeadingName(markdown: string): string | null {
	for (const line of markdown.split("\n")) {
		const match = /^#\s+(.+)$/.exec(line.trim());
		if (match) return match[1].trim();
	}
	return null;
}

function extractFirstParagraph(markdown: string): string | null {
	const lines: string[] = [];
	let inFence = false;
	for (const rawLine of markdown.split("\n")) {
		const line = rawLine.trim();
		if (line.startsWith("```")) {
			inFence = !inFence;
			continue;
		}
		if (inFence) continue;
		if (!line) {
			if (lines.length > 0) break;
			continue;
		}
		if (line.startsWith("#") || line.startsWith(">") || line.startsWith("-") || line.startsWith("*")) {
			if (lines.length > 0) break;
			continue;
		}
		lines.push(line);
	}
	if (lines.length === 0) return null;
	const text = lines.join(" ").replace(/\s+/g, " ").trim();
	return text.length > MAX_BLURB_LEN ? `${text.slice(0, MAX_BLURB_LEN - 1)}…` : text;
}

function parseRgbColor(value: string): [number, number, number] | null {
	const trimmed = value.trim();
	const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
	if (hex) {
		const raw = hex[1];
		if (raw.length === 3) {
			return [
				Number.parseInt(raw[0] + raw[0], 16),
				Number.parseInt(raw[1] + raw[1], 16),
				Number.parseInt(raw[2] + raw[2], 16),
			];
		}
		return [
			Number.parseInt(raw.slice(0, 2), 16),
			Number.parseInt(raw.slice(2, 4), 16),
			Number.parseInt(raw.slice(4, 6), 16),
		];
	}
	const rgb = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/i.exec(trimmed);
	if (rgb) {
		return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
	}
	return null;
}

function inferVibe(themeCss: string): "light" | "dark" {
	const match = SURFACE_TOKEN_RE.exec(themeCss);
	const rgb = match ? parseRgbColor(match[1]) : null;
	if (!rgb) return "light";
	const luminance = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
	return luminance < 0.45 ? "dark" : "light";
}

function safeHttpUrl(value: string | undefined): string | undefined {
	if (!value) return undefined;
	try {
		const url = new URL(value);
		return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
	} catch {
		return undefined;
	}
}

/** Parse a local `design-resources/<id>/` bundle into a `DesignSystem`. */
export function parseLocalDesignSystem(input: LocalPackInput): LocalDesignEntry | null {
	if (!SLUG_RE.test(input.id)) return null;
	if (!input.designMdRaw.trim() || !input.themeCss.includes("@theme")) return null;

	const { meta, body } = parseFrontmatter(input.designMdRaw);
	const designMd = body || input.designMdRaw.trim();
	const name = meta.name || extractHeadingName(designMd) || humanizeSlug(input.id);

	const explicitVibe = meta.vibe === "light" || meta.vibe === "dark" ? meta.vibe : null;
	const vibe = explicitVibe ?? inferVibe(input.themeCss);
	const explicitCategory = Boolean(meta.category);
	const category = meta.category || "local";
	const explicitBlurb = Boolean(meta.blurb);
	const blurb = meta.blurb || extractFirstParagraph(designMd) || `${name} local style pack`;

	const taglineEn = meta["tagline-en"] || meta.tagline;
	const taglineZh = meta["tagline-zh"];
	const tagline = taglineEn || taglineZh
		? { en: taglineEn || blurb, zh: taglineZh || taglineEn || blurb }
		: undefined;

	const resources: DesignResource[] = [
		{ path: "DESIGN.md", role: "spec", encoding: "text", content: designMd, bytes: designMd.length },
		{ path: "theme.css", role: "theme", encoding: "text", content: input.themeCss, bytes: input.themeCss.length },
	];
	if (input.demoHtml && input.demoHtml.trim()) {
		resources.push({
			path: "demo.html",
			role: "demo",
			encoding: "text",
			content: input.demoHtml,
			bytes: input.demoHtml.length,
		});
	}

	const source = safeHttpUrl(meta.source);
	const system: DesignSystem = {
		id: input.id,
		local: { projectPath: input.projectPath, designMdRaw: input.designMdRaw },
		name,
		category,
		vibe,
		blurb,
		resources,
		themeCss: input.themeCss,
		designMd,
		...(tagline ? { tagline } : {}),
		...(source ? { source } : {}),
		...(meta.author ? { author: meta.author } : {}),
		...(meta.version ? { version: meta.version } : {}),
		...(meta.license ? { license: meta.license } : {}),
	};

	return {
		system,
		explicit: {
			category: explicitCategory,
			vibe: explicitVibe !== null,
			blurb: explicitBlurb,
			license: Boolean(meta.license),
		},
	};
}

/** Merge local packs ahead of remote systems, letting local files win by `id`. */
export function mergeDesignSystems(
	localEntries: readonly LocalDesignEntry[],
	remoteSystems: readonly DesignSystem[],
	projectPath?: string,
): DesignSystem[] {
	const preferred = projectPath ? projectKey(projectPath) : undefined;
	const remoteById = new Map(remoteSystems.map((system) => [system.id, system]));
	const seen = new Set<string>();
	const merged: DesignSystem[] = [];

	for (const entry of localEntries) {
		const { system: local, explicit } = preferred === undefined ? entry : entry.variants?.get(preferred) ?? entry;
		if (seen.has(local.id)) continue;
		seen.add(local.id);
		const remote = remoteById.get(local.id);
		if (!remote) {
			merged.push(local);
			continue;
		}
		merged.push({
			...local,
			category: explicit.category ? local.category : remote.category,
			vibe: explicit.vibe ? local.vibe : remote.vibe,
			blurb: explicit.blurb ? local.blurb : remote.blurb || local.blurb,
			tagline: local.tagline ?? remote.tagline,
			source: local.source ?? remote.source,
			author: local.author ?? remote.author,
			version: local.version ?? remote.version,
			license: explicit.license ? local.license : (remote.license ?? local.license),
		});
	}

	for (const remote of remoteSystems) {
		if (!seen.has(remote.id)) merged.push(remote);
	}
	return merged;
}

async function readOptionalText(ctx: PluginContext, path: string): Promise<string | null> {
	try {
		const file = await ctx.fs.readFile(path);
		return file.encoding === "utf8" && typeof file.content === "string" ? file.content : null;
	} catch {
		return null;
	}
}

async function projectPacks(ctx: PluginContext, projectPath: string) {
	const root = `${projectKey(projectPath)}/${DESIGN_RESOURCES_DIR}`;
	try {
		const entries = await ctx.fs.readDir(root);
		// PS 移交目录也含 DESIGN.md / theme.css，但它是项目原稿，不是可复用风格包。
		return entries.filter((item) => item.isDirectory && item.name !== "ps-handoff" && SLUG_RE.test(item.name))
			.map(({ name }) => ({ projectPath, id: name, dir: `${root}/${name}` }));
	} catch {
		return [];
	}
}

/** Scan `design-resources/<slug>/` across active registered local projects. */
export async function loadLocalDesignSystems(ctx: PluginContext): Promise<LocalDesignEntry[]> {
	const listProjects = ctx.official?.projects?.list;
	if (!listProjects || typeof ctx.fs?.readDir !== "function" || typeof ctx.fs?.readFile !== "function") {
		return [];
	}

	let projects: Array<{ path: string }>;
	try {
		const snapshot = await listProjects();
		projects = snapshot.projects;
	} catch {
		return [];
	}

	// Bound all projects together: four packs × three reads, not twelve per project.
	const dirs = await mapPool(projects, 4, (project) => projectPacks(ctx, project.path));
	const packs = await mapPool(dirs.flat(), 4, async ({ id, dir, projectPath }) => {
		const [designMdRaw, themeCss, demoHtml] = await Promise.all([
			readOptionalText(ctx, `${dir}/DESIGN.md`),
			readOptionalText(ctx, `${dir}/theme.css`),
			readOptionalText(ctx, `${dir}/demo.html`),
		]);
		return designMdRaw && themeCss ? parseLocalDesignSystem({ id, projectPath, designMdRaw, themeCss, demoHtml }) : null;
	});
	const unique = new Map<string, LocalDesignEntry>();
	for (const entry of packs) {
		if (!entry) continue;
		const first = unique.get(entry.system.id);
		if (!first) unique.set(entry.system.id, entry);
		else if (entry.system.local?.projectPath) {
			first.variants ??= new Map();
			first.variants.set(projectKey(entry.system.local.projectPath), entry);
		}
	}
	return [...unique.values()].sort((a, b) => a.system.id.localeCompare(b.system.id));
}
