/** 仅预览引擎识别，导出站点不读取或修改这个参数。 */
export const OFFSCREEN_PARAM = "vetd-offscreen";

export function consumeOffscreenMark(target: {
	location: Pick<Location, "href">;
	history: Pick<History, "state" | "replaceState">;
	name: string;
}): boolean {
	const url = new URL(target.location.href);
	if (url.searchParams.get(OFFSCREEN_PARAM) === "1") {
		url.searchParams.delete(OFFSCREEN_PARAM);
		target.history.replaceState(target.history.state, "", `${url.pathname}${url.search}${url.hash}`);
		// Vite 整页重载后查询串已取掉，但同一窗口的 name 仍然在。
		target.name = OFFSCREEN_PARAM;
	}
	return target.name === OFFSCREEN_PARAM;
}
