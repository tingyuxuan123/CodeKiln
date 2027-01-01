/** Only the Studio scaffold needs a definite containing block taller than the iframe.
 * Keep its authored overflow clip at the artboard edge, not at the first fold. */
export function interactionArtboard() {
	let requested: { id: string; height: number } | null = null;
	let painted: string | null = null;
	function apply() {
		const root = document.getElementById("root");
		if (!root) return;
		const page = root.firstElementChild;
		const scaffold = page instanceof HTMLDivElement && page.classList.contains("h-full") &&
			page.style.position === "relative" && page.style.width === "100%" && page.style.height === "100%" && page.style.overflow === "hidden";
		if (scaffold && requested && requested.id === painted) root.style.setProperty("--vetd-artboard-height", `${requested.height}px`);
		else root.style.removeProperty("--vetd-artboard-height");
	}
	return {
		configure(id: string, height: unknown) {
			requested = typeof height === "number" && Number.isInteger(height) && height > 0 && height <= 16384 ? { id, height } : null;
			apply();
		},
		rendered(id: string | null) {
			painted = id;
			apply();
		},
	};
}
