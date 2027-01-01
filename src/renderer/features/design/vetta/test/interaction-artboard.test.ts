import { afterEach, expect, it } from "vitest";
import { interactionArtboard } from "@design-engine/src/interaction-artboard";

afterEach(() => { document.body.innerHTML = ""; });

it("extends old clipped Studio frames after lazy mount, never an unrelated route or a responsive page", () => {
	document.body.innerHTML = '<div id="root"></div>';
	const root = document.getElementById("root")!;
	const sizing = interactionArtboard();
	const height = () => root.style.getPropertyValue("--vetd-artboard-height");
	sizing.configure("home", 1680);
	root.innerHTML = '<div class="h-full bg-white" style="position:relative;width:100%;height:100%;overflow:hidden"><div style="position:absolute;top:1600px">Bottom</div></div>';
	sizing.rendered("home");
	expect(height()).toBe("1680px");
	expect(root.firstElementChild?.getAttribute("style")).toContain("overflow:hidden");
	sizing.rendered("other");
	expect(height()).toBe("");
	sizing.configure("other", 2100);
	expect(height()).toBe("2100px");
	sizing.configure("other", null);
	expect(height()).toBe("");
	for (const invalid of ["2000", 1e7, -2, 0, NaN, Infinity]) {
		sizing.configure("other", invalid);
		expect(height()).toBe("");
	}
	root.innerHTML = '<main class="h-full" style="overflow:hidden"><section>Responsive</section></main>';
	sizing.configure("other", 1800);
	expect(height()).toBe("");
});
