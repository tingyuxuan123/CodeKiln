export const frame = { width: 1080, height: 1440, title: "CodeKiln · 三版更新，创作再进阶", radius: 0 };

import { BrickWall, GoldFloor, PixelCoin, PixelHero } from "../components/PixelStage";

const releases = [
	{
		version: "0.3.27",
		top: 168,
		title: ["先选风格", "再开稿"],
		lines: ["独立设计开稿页，先选定风格。", "悬浮预览样稿，失败可重新加载。"],
		color: "text-gold",
	},
	{
		version: "0.3.26",
		top: 548,
		title: ["大稿更顺", "长图不漏"],
		lines: ["可见画板优先渲染，", "未改动设计复用缓存。", "长图完整复制，不止首屏。"],
		color: "text-blue-light",
	},
	{
		version: "0.3.25",
		top: 928,
		title: ["菜单看全", "输入轻装"],
		lines: ["Mac 下拉菜单完整展开。", "能力命令就地插入为 chip，", "终端输出默认折叠。"],
		color: "text-primary",
	},
];

const stars = [
	[652, 104],
	[844, 128],
	[988, 104],
	[1020, 496],
	[628, 508],
	[980, 876],
	[652, 884],
	[1004, 1272],
];

export default function UpdatePoster() {
	return (
		<main className="relative h-full overflow-hidden bg-surface font-body text-surface-foreground">
			<BrickWall />
			<div className="pointer-events-none absolute inset-0" aria-hidden="true">
				{stars.map(([left, top]) => (
					<span key={`${left}-${top}`} className="absolute size-1 bg-star" style={{ left, top }} />
				))}
			</div>

			<header className="absolute inset-x-14 top-14 flex items-center justify-between">
				<p className="wall-type font-game text-2xl leading-8">CODEKILN</p>
				<p className="font-pixel text-2xl leading-8 text-gold">最近三次更新</p>
			</header>

			<div className="absolute left-14 top-[172px]">
				<h1 className="title-type font-pixel text-[96px] font-normal leading-[112px]">
					<span className="block">创作</span>
					<span className="block">再进阶</span>
				</h1>
				<p className="wall-type mt-10 text-2xl leading-10">
					<span className="block">从选定风格，到完整出图。</span>
					<span className="block">把创作体验，再往前推一步。</span>
				</p>
			</div>

			<div className="wall-type absolute left-14 top-[640px]">
				<p className="font-pixel text-2xl leading-8 text-gold">三次更新，一路升级</p>
				<p className="mt-6 font-game text-base leading-8">0.3.25 — 0.3.27</p>
			</div>

			<div className="absolute left-[76px] top-[932px]">
				<PixelCoin />
			</div>
			<div className="absolute left-[204px] top-[860px]">
				<PixelCoin />
			</div>
			<div className="absolute left-[332px] top-[932px]">
				<PixelCoin />
			</div>
			<div className="absolute bottom-16 left-16">
				<PixelHero />
			</div>

			<div className="absolute inset-y-0 left-[608px] right-14">
				{releases.map((release) => (
					<section key={release.version} className="absolute inset-x-0" style={{ top: release.top }}>
						<p className={`font-game text-base leading-8 ${release.color}`}>V{release.version}</p>
						<h2 className="mt-5 font-pixel text-5xl font-normal leading-[60px]">
							{release.title.map((line) => (
								<span key={line} className="block">{line}</span>
							))}
						</h2>
						<p className="mt-6 text-2xl leading-10">
							{release.lines.map((line) => (
								<span key={line} className="block">{line}</span>
							))}
						</p>
					</section>
				))}
				<footer className="absolute inset-x-0 bottom-[104px] flex items-center gap-3">
					<span className="h-3 w-3 bg-gold" aria-hidden="true" />
					<p className="font-pixel text-2xl leading-8 text-gold">继续创作，进入下一关。</p>
				</footer>
			</div>

			<GoldFloor />
		</main>
	);
}
