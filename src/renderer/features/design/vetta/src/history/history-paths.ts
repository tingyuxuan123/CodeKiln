import { HISTORY_DIR } from "@shared/design/ignore";

/**
 * 历史仓库的 gitdir，在设计包内部。
 *
 * 刻意不叫 `.git`：设计经常被放进用户自己的代码仓库，叫 `.git` 会让它变成
 * embedded repository——`git add` 报警告、clone 下来是个空壳。
 */
export { HISTORY_DIR };

export function historyDirOf(designDir: string): string {
	return `${designDir}/${HISTORY_DIR}`;
}
