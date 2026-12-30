import { validStyle } from "../vetd/layer-style";

/** Four arithmetic operators only. A leading '-' remains an absolute negative coordinate. */
export function fieldNumber(raw: string, base = 0): number {
	if (raw.length > 96) return NaN;
	const input = raw.trim();
	if (!input) return NaN;
	const operand = /\s*(-?(?:\d+\.?\d*|\.\d+))\s*/y;
	const read = () => {
		const value = operand.exec(input);
		return value ? Number(value[1]) : NaN;
	};
	let term = /^[+*/]/.test(input) ? base : read();
	let total = 0;
	while (operand.lastIndex < input.length) {
		const op = input[operand.lastIndex++];
		const value = read();
		if (!Number.isFinite(value)) return NaN;
		if (op === "*") term *= value;
		else if (op === "/") term /= value;
		else if (op === "+" || op === "-") {
			total += term;
			term = op === "+" ? value : -value;
		} else return NaN;
	}
	const result = total + term;
	return Number.isFinite(result) ? Number(result.toFixed(6)) : NaN;
}

function hexAlpha(css: string): string | null {
	if (/^#[\da-f]{4}$/i.test(css)) return css[4].repeat(2);
	return /^#[\da-f]{8}$/i.test(css) ? css.slice(7) : null;
}

export function colorAlpha(css: string): number {
	if (css.toLowerCase() === "transparent") return 0;
	const hex = hexAlpha(css);
	if (hex !== null) return parseInt(hex, 16) / 255;
	// The shared parser also accepts alpha in exponential notation (e.g. 1e-7).
	if (!validStyle("color", css)) return 1;
	const alpha = css.includes("/") ? css.slice(css.lastIndexOf("/") + 1, -1).trim()
		: /^rgba\(/i.test(css) && css.includes(",") ? css.slice(css.lastIndexOf(",") + 1, -1).trim() : "1";
	return alpha.endsWith("%") ? Number.parseFloat(alpha) / 100 : Number(alpha);
}

export function withAlpha(rgb: string, alpha: number): string {
	if (alpha === 1) return rgb;
	const channels = [1, 3, 5].map((start) => parseInt(rgb.slice(start, start + 2), 16));
	return `rgba(${channels.join(",")},${alpha})`;
}

/** The system picker returns only #rrggbb. Keep all the original alpha bits, not the rounded UI percent. */
export function withPickerColor(css: string, rgb: string): string {
	const hex = hexAlpha(css);
	return hex === null ? withAlpha(rgb, colorAlpha(css)) : rgb + hex;
}

/** Clockwise from top left. Reading an ellipse never rewrites it as pixel radii. */
export function cornerRadii(css: string | number, width: number, height: number): number[] | null {
	if (typeof css === "number" || css === "50%") {
		return Array(4).fill(typeof css === "number" ? css : Math.min(width, height) / 2);
	}
	const parts = css.trim().split(/\s+/);
	return parts.length === 4 && parts.every((part) => /^(?:\d+\.?\d*|\.\d+)px$/.test(part))
		? parts.map((part) => Number.parseFloat(part)) : null;
}
