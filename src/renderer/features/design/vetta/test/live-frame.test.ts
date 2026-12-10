import { expect, it } from "vitest";
import { liveFrameIdOf, pressHoldOrphaned } from "../src/canvas/live-frame";

const frames = [{ id: "home" }, { id: "detail" }];
const pressHold = { frameId: "detail", liveFrameId: "home" };

it("拖动新选中的画板时不启动它的 iframe，松手后再切换", () => {
	const selection = { suspended: false, activeFrameId: "detail", frames };
	expect(liveFrameIdOf({ ...selection, pressHold })).toBe("home");
	expect(liveFrameIdOf({ ...selection, pressHold: { ...pressHold, liveFrameId: null } })).toBeNull();
	expect(liveFrameIdOf({ ...selection, pressHold: null })).toBe("detail");
});

it("按住的画板被删后释放活体锁，交互模式不留画布活体", () => {
	expect(pressHoldOrphaned(pressHold, [frames[0]])).toBe(true);
	expect(liveFrameIdOf({ suspended: false, activeFrameId: "home", frames: [frames[0]], pressHold })).toBe("home");
	expect(liveFrameIdOf({ suspended: true, activeFrameId: "detail", frames, pressHold })).toBeNull();
});
