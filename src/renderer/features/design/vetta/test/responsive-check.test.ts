import { expect, it } from "vitest";
import { checkStatus, parseCheckProbe, parseCheckViewport, type CheckProbe } from "../src/responsive-check/model";

const size = { width: 2560, height: 1324 };
const probe: CheckProbe = { ...size, overflow: 0, clippedText: [], blockedControls: [], required: ["hittable"], limited: false };
const shot = { dataUrl: "data:image/jpeg;base64,YQ==", probe, revision: "source:1", requiredKey: "r1" };

it(" accepts CSS viewports by real width and height, not resized artboard pixels", () => {
	expect(parseCheckViewport("2560", "1324")).toEqual(size);
	expect(parseCheckViewport(568, 320)).toEqual({ width: 568, height: 320 });
	for (const width of [0, "", "4e2", 320.5, 5000, Infinity]) expect(parseCheckViewport(width, 320)).toBeNull();
});

it(" only accepts a probe for the requested CSS viewport and all marked elements", () => {
	expect(parseCheckProbe(probe, size, 1)).toEqual(probe);
	expect(parseCheckProbe({ ...probe, height: 2400 }, size, 1)).toBeUndefined();
	expect(parseCheckProbe({ ...probe, required: [] }, size, 1)).toBeUndefined();
	expect(parseCheckProbe({ ...probe, required: ["probably"] }, size, 1)).toBeUndefined();
});

it(" distinguishes untested, image-only, failed, partial, and verified evidence", () => {
	expect(checkStatus(undefined, "source:1", "r1")).toBe("untested");
	expect(checkStatus(shot, "source:1", "r1")).toBe("passed");
	expect(checkStatus({ ...shot, probe: undefined }, "source:1", "r1")).toBe("unverified");
	expect(checkStatus({ ...shot, probe: { ...probe, limited: true } }, "source:1", "r1")).toBe("unverified");
	expect(checkStatus({ ...shot, error: "engine offline" }, "source:1", "r1")).toBe("failed");
	expect(checkStatus({ ...shot, probe: { ...probe, required: ["blocked"] } }, "source:1", "r1")).toBe("issues");
});

it(" marks old results stale if source or the marked-element list changed", () => {
	expect(checkStatus(shot, "source:2", "r1")).toBe("stale");
	expect(checkStatus(shot, "source:1", "r2")).toBe("stale");
	expect(checkStatus(shot, null, "r1")).toBe("stale");
});
