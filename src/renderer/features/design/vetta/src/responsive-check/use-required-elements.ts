import { useMemo, useSyncExternalStore } from "react";
import { MAX_REQUIRED, parseRequiredElement, type RequiredElement } from "./model";

const EMPTY: readonly RequiredElement[] = [];

function createMarks(path: string) {
	const key = `vetta-ui-design:check-marks:${path}`;
	const entries = new Map<string, readonly RequiredElement[]>();
	const listeners = new Set<() => void>();
	try {
		const data = localStorage.getItem(key);
		const saved: unknown = data && data.length <= 256_000 ? JSON.parse(data) : null;
		if (Array.isArray(saved)) for (const entry of saved.slice(0, 64)) {
			if (!Array.isArray(entry) || typeof entry[0] !== "string" || !Array.isArray(entry[1])) continue;
			entries.set(entry[0], entry[1].slice(0, MAX_REQUIRED).map(parseRequiredElement).filter((mark): mark is RequiredElement => mark !== null));
		}
	} catch {
		// Corrupt or unavailable storage can't disable the checker.
	}
	return {
		get: (id: string) => entries.get(id) ?? EMPTY,
		set(id: string, marks: readonly RequiredElement[]) {
			if (marks.length) entries.set(id, marks);
			else entries.delete(id);
			try { localStorage.setItem(key, JSON.stringify([...entries].slice(-64))); } catch { /* in-memory marks still work */ }
			for (const listener of listeners) listener();
		},
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => { listeners.delete(listener); };
		},
	};
}

export function useRequiredElements(path: string, frameId: string | null) {
	const store = useMemo(() => createMarks(path), [path]);
	const marks = useSyncExternalStore(store.subscribe, () => frameId ? store.get(frameId) : EMPTY);
	return { marks, get: store.get, set: store.set };
}
