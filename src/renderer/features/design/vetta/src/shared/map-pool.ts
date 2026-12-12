/** Bound concurrent work without changing source order (which determines catalog precedence). */
export async function mapPool<T, R>(
	items: readonly T[],
	limit: number,
	mapper: (item: T) => Promise<R>,
	signal?: AbortSignal,
): Promise<R[]> {
	const results: R[] = new Array(items.length);
	let cursor = 0;
	const worker = async (): Promise<void> => {
		while (cursor < items.length) {
			signal?.throwIfAborted();
			const index = cursor++;
			results[index] = await mapper(items[index]);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	signal?.throwIfAborted();
	return results;
}
