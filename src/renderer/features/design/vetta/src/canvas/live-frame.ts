export interface PressHold {
	frameId: string;
	liveFrameId: string | null;
}

export function pressHoldOrphaned(hold: PressHold | null, frames: readonly { id: string }[]): boolean {
	return hold !== null && !frames.some(({ id }) => id === hold.frameId);
}

/** 按下先选中以便拖动，松手再挂活体；避免把 iframe 冷渲染塞到拖动首帧。 */
export function liveFrameIdOf({ suspended, activeFrameId, pressHold, frames }: {
	suspended: boolean;
	activeFrameId: string | null;
	pressHold: PressHold | null;
	frames: readonly { id: string }[];
}): string | null {
	if (suspended) return null;
	if (pressHold !== null && !pressHoldOrphaned(pressHold, frames)) return pressHold.liveFrameId;
	return activeFrameId;
}
