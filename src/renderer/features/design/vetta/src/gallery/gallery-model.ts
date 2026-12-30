/**
 * 画廊的数据模型：把「侧边栏里的项目」变成「设计稿卡片」。
 *
 * 每个项目的可编辑设计和 PS 原稿分开成卡；只浅扫设计包，不递归遍历仓库。
 */
import type { PluginFsApi, PluginOfficialSessionSummary } from "@vetta-org/plugin-sdk";
import type { PsOriginal } from "../../../host/ps-original";
import { designNameOf, MANIFEST_FILE, workspaceDesignsDir } from "../vetd/manifest-types";
import { migrateLegacyDesign } from "../vetd/migrate";

/** 项目里的一份设计。 */
export interface GalleryDesign {
	/** `x.vetd/` 目录的绝对路径。 */
	vetdPath: string;
	/** 去掉 `.vetd` 后缀的名字。 */
	name: string;
	/** design.json 的 mtime；读不到时退回目录自身的 mtime。 */
	modifiedAt: number;
}

/** 原稿没有 .vetd 路径，不可作为编辑、迁移或导出的目标。 */
export type GalleryProject = {
	cwd: string;
	projectId?: string;
	name: string;
	modifiedAt: number;
} & (
	| { designs: GalleryDesign[]; cover: GalleryDesign; psOriginal?: never }
	| { designs: []; cover?: never; psOriginal: PsOriginal }
);

export function galleryCardKey(card: GalleryProject): string {
	return `${card.psOriginal ? "ps" : "vetd"}:${card.cwd}`;
}

/** 目录名去掉尾部分隔符后的最后一段，作为项目名的兜底。 */
export function basenameOf(path: string): string {
	const normalized = path.replace(/[\\/]+$/, "");
	const parts = normalized.split(/[\\/]/);
	return parts[parts.length - 1] || path;
}

/** v1 遗留的旁挂目录后缀（`x.vetd` 文件 + `x.vetd.d/` 目录，见 ADR-0066）。 */
const LEGACY_SIDECAR_SUFFIX = ".vetd.d";

/**
 * 浅扫一个项目，按最近改动排序，并保留对根目录 v1 遗留形态的就地迁移。
 *
 * 迁移放在扫描里而不是「点进去才升级」：画廊是设计的注册中心，旧格式不迁就根本不
 * 会出现在这里，用户看不到自然也点不进去，那份设计等于消失了。
 * {@link migrateLegacyDesign} 幂等且分步崩溃安全，重复扫描不会造成二次伤害。
 *
 * 目录读不了（不存在/权限不足等）只跳过该处，不影响另一处或其它项目。
 */
export async function scanProjectDesigns(fs: PluginFsApi, cwd: string): Promise<GalleryDesign[]> {
	const [entries, defaultEntries] = await Promise.all([
		fs.readDir(cwd).catch(() => []),
		fs.readDir(workspaceDesignsDir(cwd)).catch(() => []),
	]);
	const bundleNames = new Set(entries.filter((entry) => entry.isDirectory).map((entry) => entry.name));
	const designs: GalleryDesign[] = [];
	for (const entry of entries) {
		const legacyPath = legacyDesignPathOf(entry, bundleNames);
		if (legacyPath) {
			// 打包分享文件（zip）也叫 `.vetd`，migrate 靠内容嗅探放过它并返回 false。
			const migrated = await migrateLegacyDesign(fs, legacyPath).catch(() => false);
			if (!migrated) continue;
			designs.push(await describeDesign(fs, legacyPath, entry.modifiedAt));
			continue;
		}
		if (!entry.isDirectory || !entry.name.endsWith(".vetd")) continue;
		designs.push(await describeDesign(fs, entry.path, entry.modifiedAt));
	}
	for (const entry of defaultEntries) {
		if (!entry.isDirectory || !entry.name.endsWith(".vetd")) continue;
		designs.push(await describeDesign(fs, entry.path, entry.modifiedAt));
	}
	return designs.sort((left, right) => right.modifiedAt - left.modifiedAt);
}

/**
 * 这个条目是不是一份等待迁移的 v1 遗留设计，是则给出迁移入口路径（`x.vetd`）。
 *
 * 两种形态：
 * - `x.vetd` **文件**：完整的 v1 工作态（或一个分享包，交给 migrate 去甄别）。
 * - 落单的 `x.vetd.d/` **目录**：上一次迁移停在「旧 manifest 已删、旁挂目录还没改名」
 *   之间。此时磁盘上没有任何叫 `.vetd` 的条目，只按文件名找设计的扫描器会彻底看不见
 *   它——这是唯一能把这份设计捞回来的地方，所以这里认它。
 */
function legacyDesignPathOf(
	entry: { name: string; path: string; isDirectory: boolean },
	bundleNames: ReadonlySet<string>,
): string | null {
	if (!entry.isDirectory && entry.name.endsWith(".vetd")) return entry.path;
	if (entry.isDirectory && entry.name.endsWith(LEGACY_SIDECAR_SUFFIX)) {
		const base = entry.name.slice(0, -".d".length);
		// 同名 `.vetd` 目录已经在了，说明迁移早就完成、这个旁挂目录是别的东西的残留，
		// 不要去动它（rename 会撞上已存在的目标）。
		if (bundleNames.has(base)) return null;
		return entry.path.slice(0, -".d".length);
	}
	return null;
}

async function describeDesign(fs: PluginFsApi, vetdPath: string, fallbackModifiedAt: number): Promise<GalleryDesign> {
	// 拖动画框时只有 design.json 的 mtime 会更新，目录 mtime 只在增删文件时变。
	const manifestStat = await fs.stat(`${vetdPath}/${MANIFEST_FILE}`).catch(() => null);
	return {
		vetdPath,
		name: designNameOf(vetdPath),
		modifiedAt: manifestStat?.modifiedAt ?? fallbackModifiedAt,
	};
}

/** 按最近改动倒序的 .vetd 合为一张卡，卡面代表最近改动的那份。 */
export function toGalleryProject(
	project: { path: string; name?: string; projectId?: string },
	designs: readonly GalleryDesign[],
) {
	const cover = designs[0];
	if (!cover) return null;
	return {
		cwd: project.path,
		projectId: project.projectId,
		name: project.name?.trim() || basenameOf(project.path),
		designs: [...designs],
		cover,
		modifiedAt: cover.modifiedAt,
	};
}

/** 卡片排序：最近改动在前；同时间按名字稳定排，避免每次扫描顺序抖动。 */
export function sortGalleryProjects<T extends GalleryProject>(projects: readonly T[]): T[] {
	return [...projects].sort(
		(left, right) => right.modifiedAt - left.modifiedAt || left.name.localeCompare(right.name),
	);
}

/** 同项目两张卡都能按项目名命中；设计名、原稿名和画板名只匹配各自的卡。 */
export function filterGalleryProjects<T extends GalleryProject>(
	projects: readonly T[],
	keyword: string,
	psLabel = "PS",
): T[] {
	const needle = keyword.trim().toLowerCase();
	if (!needle) return [...projects];
	const matches = (value: string) => value.toLowerCase().includes(needle);
	return projects.filter(({ name, psOriginal, designs }) => {
		if (matches(name)) return true;
		if (!psOriginal) return designs.some((design) => matches(design.name));
		return matches(psLabel) || matches(psOriginal.name) || psOriginal.boards.some((board) => matches(board.title));
	});
}

/**
 * 点开一张卡时该去哪：最近一个**能续聊**的会话。
 *
 * 只读（`readHistory` 但不能 `interactiveResume`）和完全不可用的会话都跳过，而不是
 * 打开只读查看器：从画廊进来的意图是「继续做这份设计」，塞给用户一个改不了的历史
 * 页面既没用又难解释。一个都没有就返回 null，由调用方落到新建会话页。
 */
export function pickResumableSession(
	sessions: readonly PluginOfficialSessionSummary[],
): PluginOfficialSessionSummary | null {
	// 宿主已按 modifiedAt 倒序返回，这里仍显式排一次：这个选择是跳转的唯一依据，
	// 不值得赌上游实现不变。
	const ordered = [...sessions].sort((left, right) => (right.modifiedAt ?? 0) - (left.modifiedAt ?? 0));
	return ordered.find((session) => session.access?.interactiveResume === true) ?? null;
}

/** 「N 份设计」角标：只有真的不止一份才显示，否则每张卡都挂个「1 份设计」是噪声。 */
export function designCountBadge(project: GalleryProject): number | null {
	return project.designs.length > 1 ? project.designs.length : null;
}

/** 路径比较用的归一形式：统一分隔符、去掉尾部分隔符。大小写按原样保留。 */
function normalizePath(path: string): string {
	return path.replaceAll("\\", "/").replace(/\/+$/, "");
}

/**
 * 项目里是否有会话在跑。
 *
 * 入参是宿主给的**项目 cwd** 列表（`official.sessions.listRunningCwds`），不是会话文件
 * 路径：会话文件默认落在按 cwd 编码的分片目录下，那个编码不可逆，拿路径反推项目会张冠李戴。
 */
export function hasRunningSession(cwd: string, runningCwds: readonly string[]): boolean {
	const target = normalizePath(cwd);
	return runningCwds.some((candidate) => normalizePath(candidate) === target);
}
