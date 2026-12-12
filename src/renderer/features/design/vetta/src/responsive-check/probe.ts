import type { RequiredElement } from "./model";

/** Read-only geometry and hit testing in the existing sandboxed, offscreen design window. */
export function responsiveProbeScript(required: readonly RequiredElement[]): string {
	return `(() => {
	const required = ${JSON.stringify(required)};
	const width = window.innerWidth, height = window.innerHeight;
	const root = document.documentElement;
	if (!document.body || typeof document.elementFromPoint !== "function") return null;
	const page = document.scrollingElement || root;
	const controls = 'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="tab"]';
	const normalize = (text) => (text || "").trim().slice(0, 120);
	const label = (el) => normalize(el.getAttribute("aria-label") || el.textContent || el.getAttribute("title") || el.tagName.toLowerCase());
	const sourceOf = (el) => el.closest("[data-vetd-source]")?.getAttribute("data-vetd-source") ?? null;
	const onScreen = (r) => r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < width && r.top < height;
	const within = (r) => r.width > 0 && r.height > 0 && r.left >= -0.5 && r.top >= -0.5 && r.right <= width + 0.5 && r.bottom <= height + 0.5;
	const hides = (style) => style.visibility === "hidden" || style.visibility === "collapse" || style.display === "none" || style.opacity === "0";
	const containsRect = (el, r) => {
		if (!within(r)) return false;
		for (let node = el; node; node = node.parentElement) {
			const style = getComputedStyle(node);
			if (hides(style)) return false;
			if (node === el || node === root || node === page) continue;
			const clipX = /^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowX);
			const clipY = /^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowY);
			if (!(clipX || clipY)) continue;
			const bounds = node.getBoundingClientRect();
			const left = bounds.left + node.clientLeft, top = bounds.top + node.clientTop;
			const right = left + node.clientWidth, bottom = top + node.clientHeight;
			if ((clipX && (r.left < left - 1 || r.right > right + 1)) || (clipY && (r.top < top - 1 || r.bottom > bottom + 1))) return false;
		}
		return true;
	};
	const disabled = (el) => el.matches(":disabled") || Boolean(el.closest('[aria-disabled="true"], [inert]'));
	const hit = (el, r, control) => [[0.5,0.5],[0.2,0.2],[0.8,0.2],[0.2,0.8],[0.8,0.8]].every(([x,y]) => {
		const picked = document.elementFromPoint(r.left + r.width * x, r.top + r.height * y);
		return picked && (el.contains(picked) || (!control && picked.contains(el)));
	});
	const locate = (mark) => {
		if (!mark.source && !mark.text) return "missing";
		// A source marker survives reflow. A different source with the same label is not a match.
		let found = null;
		for (const el of document.getElementsByTagName(mark.tag)) {
			if (mark.source && sourceOf(el) !== mark.source) continue;
			if (mark.text && normalize(el.textContent) !== mark.text) continue;
			if (found) return "ambiguous";
			found = el;
		}
		if (!found) return "missing";
		if (mark.source) return found;
		// Without instrumentation require both a unique label and the recorded path.
		try { return found.matches(mark.domPath) ? found : "missing"; } catch { return "missing"; }
	};
	const measure = (mark) => {
		const located = locate(mark);
		if (typeof located === "string") return located;
		const control = located.closest(controls);
		const rect = located.getBoundingClientRect();
		if (!containsRect(located, rect)) return "clipped";
		if (control && disabled(control)) return "disabled";
		if (!hit(located, rect, control === located)) return "blocked";
		if (control && control !== located) {
			const bounds = control.getBoundingClientRect();
			if (!containsRect(control, bounds)) return "clipped";
			if (!hit(control, bounds, true)) return "blocked";
		}
		return control ? "hittable" : "visible";
	};
	const clippedText = [], blockedControls = [];
	const all = document.body.querySelectorAll("*");
	// Main marks the capture document inert. Only lift that guard synchronously to read
	// hit targets, after the pixels are taken; never dispatch input or leave it lifted.
	const inert = root.inert;
	try {
		if (inert) root.inert = false;
		for (let i = 0; i < Math.min(all.length, 5_000); i += 1) {
			const el = all[i];
			const control = blockedControls.length < 8 && el.matches(controls);
			const text = clippedText.length < 8 && el.childElementCount === 0 && normalize(el.textContent);
			if (!(control || text)) continue;
			const rect = el.getBoundingClientRect();
			if (!onScreen(rect)) continue;
			const style = getComputedStyle(el);
			if (hides(style)) continue;
			if (text && style.textOverflow !== "ellipsis" && !(Number.parseInt(style.webkitLineClamp, 10) > 0)) {
				const clippedX = /^(hidden|clip)$/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1;
				const clippedY = /^(hidden|clip)$/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1;
				if (clippedX || clippedY) clippedText.push(label(el));
			}
			if (control && !disabled(el) && containsRect(el, rect) && !hit(el, rect, true)) blockedControls.push(label(el));
		}
		return {
			width, height, overflow: Math.max(0, page.scrollWidth - page.clientWidth),
			clippedText, blockedControls, required: required.map(measure), limited: all.length > 5_000
		};
	} finally {
		if (inert) root.inert = true;
	}
})()`;
}
