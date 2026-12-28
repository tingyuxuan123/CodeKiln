import { type LayerRemap, remapLocks } from "../vetd/layer-remap";

/** 每个设计会话一份。仅已知源码版本上的 DOM 下标能标识被锁图层。 */
export class LayerLocks {
	private readonly frames = new Map<string, { source: string; locked: ReadonlySet<number> }>();

	save(id: string, source: string, locked: ReadonlySet<number>): void {
		if (locked.size === 0) this.drop(id);
		else this.frames.set(id, { source, locked: new Set(locked) });
	}

	read(id: string, source: string): ReadonlySet<number> {
		const frame = this.frames.get(id);
		if (frame?.source === source) return new Set(frame.locked);
		this.drop(id);
		return new Set();
	}

	replay(id: string, before: string, after: string, remap?: LayerRemap): void {
		const frame = this.frames.get(id);
		if (!frame) return;
		if (frame.source !== before) return this.drop(id);
		if (remap) this.save(id, after, remapLocks(frame.locked, remap));
		else frame.source = after;
	}

	drop(id: string): void {
		this.frames.delete(id);
	}

	prune(ids: readonly string[]): void {
		const live = new Set(ids);
		for (const id of this.frames.keys()) if (!live.has(id)) this.drop(id);
	}
}
