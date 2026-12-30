/** Local freshness hint, not authorization. Writes still compare the complete file in Main. */
export function verificationHash(value: string): string {
	let hash = 0x811c9dc5;
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(16).padStart(8, "0");
}

// The compiler appends a style-registration module after this data-only comment.
// Neither the comment nor its generated registration can move a JSX opening tag.
export function elementRevision(source: string): string {
	const at = source.indexOf("\n// @vetd-element-styles ");
	return verificationHash(at < 0 ? source : source.slice(0, source[at - 1] === "\r" ? at - 1 : at));
}
