/**
 * 设计体系的公开入口。
 *
 * 本地项目参考包与缓存或网络中的远端清单合并展示。插件不随包内置任何一套，
 * 所以「一套都没有」是真实状态：读列表的地方
 * 用 `designSystems()`，需要区分「还在拉」和「拉失败」的 UI 用 `useCatalogState()`。
 */
export { DESIGN_CATALOG_SOURCES, refreshDesignCatalog, refreshLocalDesignSystems } from "./catalog-sync";
export { designSystemCategoryLabel, designSystemTagline } from "./labels";
export {
	loadLocalDesignSystems,
	type LocalDesignEntry,
	type LocalPackInput,
	mergeDesignSystems,
	parseLocalDesignSystem,
} from "./local-catalog";
export { parseRemoteCatalog } from "./remote-catalog";
export {
	type CatalogState,
	type CatalogStatus,
	catalogState,
	designSystemById,
	designSystems,
	markCatalogFailed,
	markCatalogLoading,
	resetDesignSystems,
	setDesignSystems,
	subscribeDesignSystems,
	useCatalogState,
	useDesignSystems,
} from "./registry";
export type { DesignSystem } from "./types";
