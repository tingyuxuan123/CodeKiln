import { describe, expect, it } from "vitest";
import { phonePageFit, resolvePhoneDevice } from "../src/interaction/device-shell";

describe("phonePageFit", () => {
	const screen = { width: 440, height: 956 };

	it.each([[750, 1547], [780, 1688], [1080, 2400], [1179, 2556]])("按 %i × %i 手机稿的原宽排版，使用设备的长宽比", (width, height) => {
		const fit = phonePageFit({ width, height }, screen)!;
		expect(fit.width).toBe(width);
		expect(fit.width * fit.scale).toBeCloseTo(screen.width);
		expect(fit.height * fit.scale).toBeGreaterThanOrEqual(screen.height - 0.01);
		expect(fit.height * fit.scale).toBeLessThan(screen.height + 1);
	});

	it("常规手机、平板、桌面和无效尺寸不按倍图缩放", () => {
		for (const home of [null, { width: 375, height: 812 }, { width: 820, height: 1180 }, { width: 1440, height: 900 },
			{ width: 1440, height: 3000 }, { width: NaN, height: 1547 }, { width: 750, height: Infinity }]) {
			expect(phonePageFit(home, screen)).toBeNull();
		}
	});
});

describe("resolvePhoneDevice", () => {
	it("跟随非预设稿件时只借用机身，保留画框的实际宽高", () => {
		const device = resolvePhoneDevice({ selectedId: null, home: { width: 375, height: 700 } });
		expect(device).toEqual({ viewport: { width: 375, height: 700 }, radius: 49, kind: "island" });
	});

	it("缺失或无效的画框尺寸仍回退到默认机型", () => {
		for (const home of [null, { width: 0, height: 844 }, { width: 750, height: NaN }, { width: Infinity, height: 400 }]) {
			expect(resolvePhoneDevice({ selectedId: null, home }).viewport).toEqual({ width: 402, height: 874 });
		}
	});

	it("尺寸正好是手机预设：视口不变，圆角用外壳自己的", () => {
		const device = resolvePhoneDevice({ selectedId: null, home: { width: 390, height: 844 } });
		expect(device).toEqual({ viewport: { width: 390, height: 844 }, radius: 49, kind: "notch" });
	});

	it("跟随设计稿时机身款式看状态栏设置：390 × 844 的灵动岛稿子不配刘海外壳", () => {
		const home = { width: 390, height: 844 };
		expect(resolvePhoneDevice({ selectedId: null, home, statusBar: "island" })).toEqual({
			viewport: home,
			radius: 49,
			kind: "island",
		});
		expect(resolvePhoneDevice({ selectedId: null, home, statusBar: "notch" }).kind).toBe("notch");
		expect(resolvePhoneDevice({ selectedId: null, home, statusBar: "none" }).kind).toBe("notch");
		expect(resolvePhoneDevice({ selectedId: null, home: null, statusBar: "notch" }).kind).toBe("notch");
	});

	it("手选机型时不受状态栏设置影响", () => {
		const device = resolvePhoneDevice({ selectedId: "iphone-14", home: null, statusBar: "island" });
		expect(device.kind).toBe("notch");
	});

	it("稿子声明了圆角也不套：外壳已经定了屏幕圆角", () => {
		expect(resolvePhoneDevice({ selectedId: null, home: { width: 393, height: 852, radius: 40 } }).radius).toBe(49);
	});

	it("工具条里选了机型就用所选，Home 键款是直角", () => {
		const device = resolvePhoneDevice({ selectedId: "iphone-se", home: { width: 393, height: 852, radius: 62 } });
		expect(device).toEqual({ viewport: { width: 375, height: 667 }, radius: 4, kind: "home" });
	});
});

describe("DeviceShell 圆角", () => {
	it("不覆盖机身和屏幕的圆角，交给外壳库", async () => {
		const { createRoot } = await import("react-dom/client");
		const { act } = await import("react");
		const { DeviceShell } = await import("../src/interaction/DeviceShell");
		(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		const host = document.createElement("div");
		document.body.appendChild(host);
		act(() => createRoot(host).render(<DeviceShell kind="island" viewport={{ width: 402, height: 874 }}>x</DeviceShell>));
		expect((host.querySelector(".device-frame") as HTMLElement).style.borderRadius).toBe("");
		expect((host.querySelector(".device-screen") as HTMLElement).style.borderRadius).toBe("");
		host.remove();
	});
});
