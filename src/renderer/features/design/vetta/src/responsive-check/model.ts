export interface CheckViewport { width: number; height: number }

export const CHECK_PRESETS = {
	wide: { width: 1920, height: 1080 },
	laptop: { width: 1366, height: 768 },
	desktop: { width: 1440, height: 900 },
	tablet: { width: 768, height: 1024 },
	phone: { width: 390, height: 844 },
	landscape: { width: 844, height: 390 },
} satisfies Record<string, CheckViewport>;

export const DEFAULT_CHECKS: CheckViewport[] = [CHECK_PRESETS.wide, CHECK_PRESETS.laptop, CHECK_PRESETS.tablet, CHECK_PRESETS.phone];
export const MAX_CHECKS = 8;
export const MAX_REQUIRED = 8;

export interface RequiredElement {
	tag: string;
	domPath: string;
	text: string;
	source: string | null;
}

export type ElementCheck = "visible" | "hittable" | "clipped" | "blocked" | "disabled" | "missing" | "ambiguous";

export interface CheckProbe extends CheckViewport {
	overflow: number;
	clippedText: string[];
	blockedControls: string[];
	required: ElementCheck[];
	limited: boolean;
}

export interface CheckResult {
	dataUrl?: string;
	probe?: CheckProbe;
	error?: string;
	revision: string | null;
	requiredKey: string;
}

export type CheckStatus = "untested" | "passed" | "issues" | "stale" | "failed" | "unverified";

export function checkSizeKey(size: CheckViewport): string {
	return `${size.width}×${size.height}`;
}

function dimension(value: unknown): number | null {
	const number = typeof value === "string" && /^[0-9]{1,4}$/.test(value.trim()) ? Number(value) : value;
	return typeof number === "number" && Number.isInteger(number) && number >= 1 && number <= 4096 ? number : null;
}

export function parseCheckViewport(width: unknown, height: unknown): CheckViewport | null {
	const w = dimension(width);
	const h = dimension(height);
	return w !== null && h !== null ? { width: w, height: h } : null;
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseRequiredElement(value: unknown): RequiredElement | null {
	if (!record(value)) return null;
	const { tag, domPath, text, source } = value;
	if (typeof tag !== "string" || !/^[a-z][a-z0-9-]{0,39}$/.test(tag) ||
		typeof domPath !== "string" || !domPath || domPath.length > 1000 || typeof text !== "string") return null;
	return { tag, domPath, text: text.trim().slice(0, 120), source: typeof source === "string" ? source.slice(0, 250) : null };
}

function elementCheck(value: unknown): value is ElementCheck {
	return value === "visible" || value === "hittable" || value === "clipped" || value === "blocked" ||
		value === "disabled" || value === "missing" || value === "ambiguous";
}

function labels(value: unknown): value is string[] {
	return Array.isArray(value) && value.length <= 8 && value.every((item) => typeof item === "string" && item.length <= 120);
}

/** A screenshot without a valid measurement never becomes a pass. */
export function parseCheckProbe(value: unknown, size: CheckViewport, requiredCount: number): CheckProbe | undefined {
	if (!record(value)) return undefined;
	const { width, height, overflow, clippedText, blockedControls, required, limited } = value;
	if (width !== size.width || height !== size.height || typeof overflow !== "number" || !Number.isFinite(overflow) || overflow < 0 ||
		!labels(clippedText) || !labels(blockedControls) || !Array.isArray(required) || required.length !== requiredCount ||
		!required.every(elementCheck) || typeof limited !== "boolean") return undefined;
	return { ...size, overflow, clippedText, blockedControls, required, limited };
}

export function checkStatus(result: CheckResult | undefined, revision: string | null, requiredKey: string): CheckStatus {
	if (!result) return "untested";
	if (result.error) return "failed";
	if (revision === null || result.revision !== revision || result.requiredKey !== requiredKey) return "stale";
	const { probe } = result;
	if (!probe) return "unverified";
	if (probe.overflow > 1 || probe.clippedText.length > 0 || probe.blockedControls.length > 0 ||
		probe.required.some((state) => state !== "visible" && state !== "hittable")) return "issues";
	return probe.limited ? "unverified" : "passed";
}
