import type { PluginFsApi } from "@vetta-org/plugin-sdk";
import { expect, it, vi } from "vitest";
import { scaffoldDesign } from "../src/vetd/scaffold";

it('新建避开刚被其他窗口导入的目录，绝不写入对方包',async()=>{
	const reserveDesign=vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
	const writeFile=vi.fn();
	const fs={stat:async()=>null,reserveDesign,createDirectory:vi.fn(),writeFile} as unknown as PluginFsApi;
	expect((await scaffoldDesign(fs,'/w','设计')).vetdPath).toBe('/w/designs/设计-1.vetd');
	expect(writeFile.mock.calls.every(([path])=>path.startsWith('/w/designs/设计-1.vetd/'))).toBe(true);
});

it("在盘符根的 designs/ 里新建，避开新旧位置的同名设计", async () => {
	const existing = new Set(["C:/设计.vetd", "C:/designs/设计-1.vetd"]);
	const stat = vi.fn(async (path: string) => (existing.has(path) ? { size: 1 } : null));
	const writeFile = vi.fn(async () => {});
	const fs = { stat, writeFile, reserveDesign:async(path:string)=>!existing.has(path),createDirectory: async () => {} } as unknown as PluginFsApi;
	const vetdPath = "C:/designs/设计-2.vetd";
	expect(await scaffoldDesign(fs, "C:/", "设计")).toEqual({ vetdPath, dirPath: vetdPath });
	expect(writeFile).toHaveBeenCalledWith(`${vetdPath}/design.json`, expect.any(String));
});
