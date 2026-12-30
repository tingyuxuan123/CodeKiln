/**
 * 设计包的 `.gitignore`：让设计放进用户自己的代码仓库时，改动仍然是一份可读的
 * 源码 diff，而不是掺着几千个二进制对象和截图。
 */
import type { PluginFsApi } from "@vetta-org/plugin-sdk";
import { mergeIgnoreLines } from "@shared/design/ignore";
export { DESIGN_IGNORE_LINES, mergeIgnoreLines } from "@shared/design/ignore";

/** 幂等地补齐设计包的 `.gitignore`。写失败不影响任何功能，静默吞掉。 */
export async function ensureDesignIgnored(fs: PluginFsApi, dirPath: string): Promise<void> {
	const path = `${dirPath}/.gitignore`;
	try {
		let existing: string | null = null;
		if (await fs.stat(path)) existing = (await fs.readFile(path)).content;
		const merged = mergeIgnoreLines(existing);
		if (merged !== null) await fs.writeFile(path, merged);
	} catch {
		// Best-effort housekeeping.
	}
}
