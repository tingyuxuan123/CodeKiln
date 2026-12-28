// 独立预览引擎和宿主写回共用此白名单，不委托浏览器解释任意 CSS。
export type Fill =
	| { kind: "solid"; color: string }
	| { kind: "linear" | "radial"; angle: number; stops: { color: string; position: number }[] };
export type LayerShadow = { inset: boolean; x: number; y: number; blur: number; spread: number; color: string };

const LIMIT = 100_000;
const MAX_LAYERS = 8;
const MAX_STOPS = 32;
const MAX_CSS = 32768;

export type LayerTransform = { angle: number; flipX: boolean; flipY: boolean };
export const blendModes = ["normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn", "hard-light", "soft-light", "difference", "exclusion", "hue", "saturation", "color", "luminosity"] as const;

/** Unique order and single spaces only: rotate → scaleX → scaleY. No CSS expression parser. */
export function parseTransform(css: string): LayerTransform | null {
	if (css === "none") return { angle: 0, flipX: false, flipY: false };
	if (typeof css !== "string" || !css || css.length > 96 || css.trim() !== css) return null;
	const tokens = css.split(" ");
	let angle = 0;
	const rotation = /^rotate\((-?(?:\d+|\d*\.\d+))deg\)$/.exec(tokens[0]);
	if (rotation) {
		angle = Number(rotation[1]);
		if (Math.abs(angle) > LIMIT) return null;
		tokens.shift();
	}
	const flipX = tokens[0] === "scaleX(-1)";
	if (flipX) tokens.shift();
	const flipY = tokens[0] === "scaleY(-1)";
	if (flipY) tokens.shift();
	return tokens.length ? null : { angle, flipX, flipY };
}

export function formatTransform({ angle, flipX, flipY }: LayerTransform): string {
	if (!Number.isFinite(angle) || Math.abs(angle) > LIMIT) return "";
	const degrees = Number(angle.toFixed(6));
	return [degrees && `rotate(${degrees}deg)`, flipX && "scaleX(-1)", flipY && "scaleY(-1)"].filter(Boolean).join(" ") || "none";
}

export function blurRadius(css: string): number | null {
	if (css === "none") return 0;
	if (typeof css !== "string" || css.length > 40 || css.trim() !== css) return null;
	const blur = /^blur\((\d+|\d*\.\d+)px\)$/.exec(css);
	return blur && Number(blur[1]) <= 256 ? Number(blur[1]) : null;
}

function scalar(token: string, unit = ""): number {
	if (!token.endsWith(unit)) return NaN;
	const raw = token.slice(0, token.length - unit.length);
	if (raw.length > 32 || !/^-?(?:\d+|\d*\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) return NaN;
	const value = Number(raw);
	return Math.abs(value) <= LIMIT ? value : NaN;
}

function color(value: string): boolean {
	if (typeof value !== "string" || value.length > 128) return false;
	if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)) return true;
	const match = /^(rgba?)\(([^()]*)\)$/i.exec(value);
	if (!match) return false;
	const parts = match[2].split(",").map((part) => part.trim());
	if (parts.length !== (match[1].length === 4 ? 4 : 3)) return false;
	return parts.every((part, i) =>
		i === 3 ? scalar(part) >= 0 && Number(part) <= 1 : /^\d{1,3}$/.test(part) && Number(part) <= 255,
	);
}

// 只在当前层分隔，保留渐变和 rgba(...) 内的逗号、空格。拒绝空项和过深嵌套。
function parts(css: string, max: number, spaces = false): string[] | null {
	const result: string[] = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i <= css.length; i++) {
		if (css[i] === "(") depth++;
		if (css[i] === ")") depth--;
		if (depth < 0 || depth > 2) return null;
		const separator = spaces ? /\s/.test(css[i]) : css[i] === ",";
		if (i < css.length && (depth || !separator)) continue;
		const item = css.slice(start, i);
		if (item.trim()) result.push(item);
		else if (!spaces) return null;
		if (result.length > max) return null;
		start = i + 1;
	}
	return depth ? null : result;
}

function readFill(css: string, bottom: boolean): Fill | null {
	if (bottom && color(css)) return { kind: "solid", color: css };
	const match = /^(linear|radial)-gradient\(([\s\S]*)\)$/.exec(css);
	if (!match) return null;
	const linear = match[1] === "linear";
	const items = parts(match[2], MAX_STOPS + 1)?.map((item) => item.trim());
	if (!items) return null;
	// 月维把非底层纯色包成无角度、两端同色的渐变。不能合并重复层。
	if (linear && !bottom && items.length === 2 && items[0] === items[1] && color(items[0])) {
		return { kind: "solid", color: items[0] };
	}
	let angle = linear ? 180 : 0;
	if (linear && items[0].endsWith("deg")) angle = scalar(items.shift()!, "deg");
	if (!linear && items[0] === "circle") items.shift();
	if (!Number.isFinite(angle) || items.length < 2 || items.length > MAX_STOPS) return null;
	const stops: { color: string; position: number }[] = [];
	let last = 0;
	for (const [i, item] of items.entries()) {
		const stop = parts(item, 2, true);
		if (!stop || !color(stop[0])) return null;
		const position = stop[1] ? scalar(stop[1], "%") : i === items.length - 1 ? 100 : 0;
		if (!(position >= 0 && position <= 100)) return null;
		stops.push({ color: stop[0], position });
		if (!stop[1] && i !== items.length - 1) continue;
		// 缺失位置按相邻两个显式色标之间的距离平分。
		for (let j = last + 1; j < i; j++) {
			stops[j].position = stops[last].position + ((position - stops[last].position) * (j - last)) / (i - last);
		}
		last = i;
	}
	return { kind: linear ? "linear" : "radial", angle, stops };
}

function readShadow(css: string): LayerShadow | null {
	const tokens = parts(css, 6, true);
	if (!tokens) return null;
	const inset = tokens[0] === "inset";
	if (inset) tokens.shift();
	const ink = tokens.pop();
	if (!ink || !color(ink) || tokens.length < 2 || tokens.length > 4) return null;
	const sizes = tokens.map((value) => (value === "0" ? 0 : scalar(value, "px")));
	const [x, y, blur = 0, spread = 0] = sizes;
	if (!sizes.every(Number.isFinite) || blur < 0) return null;
	return { inset, x, y, blur, spread, color: ink };
}

// 在解析结果上附加不可枚举的原文。比较规范值而非对象身份，兼容 UI 原地编辑和调序。
const original = Symbol("source");
type Paint = (Fill | LayerShadow) & { [original]?: { raw: string; canonical: string } };
type Printer<T> = (item: T, bottom: boolean) => string;

function parseList<T extends Paint>(
	css: string,
	read: (raw: string, bottom: boolean) => T | null,
	print: Printer<T>,
): T[] | null {
	if (typeof css !== "string" || css.length > MAX_CSS) return null;
	if (css.trim() === "none") return [];
	const list = parts(css, MAX_LAYERS);
	if (!list) return null;
	const result: T[] = [];
	for (const [i, raw] of list.entries()) {
		const bottom = i === list.length - 1;
		const item = read(raw.trim(), bottom);
		if (!item) return null;
		Object.defineProperty(item, original, { value: { raw, canonical: print(item, bottom) } });
		result.push(item);
	}
	return result;
}

function formatList<T extends Paint>(list: T[], print: Printer<T>): string {
	if (list.length > MAX_LAYERS) return "";
	if (!list.length) return "none";
	const items: string[] = [];
	for (const [i, item] of list.entries()) {
		const canonical = print(item, i === list.length - 1);
		if (!canonical) return "";
		const source = item[original];
		items.push(source?.canonical === canonical ? source.raw : canonical);
	}
	const css = items.join(",");
	return css.length <= MAX_CSS ? css : "";
}

function printFill(fill: Fill, bottom: boolean): string {
	if (fill.kind === "solid") {
		if (!color(fill.color)) return "";
		return bottom ? fill.color : `linear-gradient(${fill.color},${fill.color})`;
	}
	const { kind, angle, stops } = fill;
	if (!Number.isFinite(angle) || Math.abs(angle) > LIMIT || stops.length < 2 || stops.length > MAX_STOPS) return "";
	if (!stops.every((s) => color(s.color) && Number.isFinite(s.position) && s.position >= 0 && s.position <= 100))
		return "";
	const head = kind === "linear" ? `${angle}deg` : "circle";
	return `${kind}-gradient(${head},${stops.map((s) => `${s.color} ${s.position}%`).join(",")})`;
}

function printShadow(shadow: LayerShadow): string {
	const sizes = [shadow.x, shadow.y, shadow.blur, shadow.spread];
	if (!color(shadow.color) || shadow.blur < 0 || !sizes.every((n) => Number.isFinite(n) && Math.abs(n) <= LIMIT))
		return "";
	return `${shadow.inset ? "inset " : ""}${sizes.join("px ")}px ${shadow.color}`;
}

export const parseFills = (css: string): Fill[] | null => parseList(css, readFill, printFill);
export const parseShadows = (css: string): LayerShadow[] | null => parseList(css, readShadow, printShadow);
export const formatFills = (fills: Fill[]): string => formatList(fills, printFill);
export const formatShadows = (shadows: LayerShadow[]): string => formatList(shadows, printShadow);

/** A missing or explicitly cleared stroke has no editable components. */
export function parseStroke(value: unknown) {
	if (typeof value !== "string" || value.length > 256) return null;
	const line = /^(\d+|\d*\.\d+)px +(solid|dashed|dotted) +(.+)$/.exec(value);
	return line && Number(line[1]) <= LIMIT && color(line[3])
		? { width: Number(line[1]), kind: line[2], color: line[3] } : null;
}

export function validStyle(key: string, value: unknown): boolean {
	if (typeof value === "number" && Math.abs(value) <= LIMIT) {
		switch (key) {
			case "left":
			case "top":
			case "letterSpacing":
				return true;
			case "width":
			case "height":
			case "fontSize":
			case "lineHeight":
				return value > 0;
			case "borderRadius":
				return value >= 0;
			case "opacity":
				return value >= 0 && value <= 1;
			case "fontWeight":
				return value >= 1 && value <= 1000;
		}
	}
	if (typeof value !== "string") return false;
	if (key === "background") return parseFills(value) !== null;
	if (key === "boxShadow") return parseShadows(value) !== null;
	if (value.length > 256) return false;
	switch (key) {
		case "transform": return parseTransform(value) !== null;
		case "filter":
		case "backdropFilter": return blurRadius(value) !== null;
		case "mixBlendMode": return blendModes.some((mode) => mode === value);
		case "overflow": return value === "hidden" || value === "visible";
		case "objectFit": return value === "cover" || value === "contain" || value === "fill";
		case "visibility":
			return value === "hidden" || value === "visible";
		case "boxSizing":
			return value === "border-box";
		case "justifyContent":
			return ["flex-start", "center", "flex-end"].includes(value);
		case "textAlign":
			return ["left", "center", "right", "justify"].includes(value);
		case "fontStyle":
			return value === "normal" || value === "italic";
		case "textTransform":
			return ["none", "uppercase", "lowercase", "capitalize"].includes(value);
		case "textDecoration":
			return ["none", "underline", "line-through"].includes(value);
		case "lineHeight":
			return value === "normal" || scalar(value, "px") > 0;
		case "borderRadius": {
			const corners = value.trim().split(/\s+/);
			return value === "50%" || (corners.length === 4 && corners.every((n) => scalar(n, "px") >= 0));
		}
		case "fontFamily":
			return value.split(",").every((part) => {
				const name = /^(["']?)([\p{L}\p{N} ._-]+)\1$/u.exec(part.trim());
				return Boolean(name?.[2].trim());
			});
		case "color":
			return color(value);
		case "border":
		case "outline":
			return value === "none" || parseStroke(value) !== null;
		default:
			return false;
	}
}
