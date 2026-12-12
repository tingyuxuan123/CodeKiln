export const frame = { width: 1400, height: 900, title: "B · 工作台预览" };

import logo from '../assets/codekiln-mono.svg';
import { Study, Primary, Quiet } from '../components/Study';
import { WorkbenchDemo } from '../components/WorkbenchDemo';

export default function Workbench() {
	return (
		<Study>
			{({ begin, skip }) => (
				<div className="grid h-full grid-cols-[43%_57%]">
					<section className="m-auto w-[396px]">
						<img alt="" src={logo} className="-ml-2 size-[72px]" />
						<h1 className="mt-7 text-[40px] leading-[1.2] font-semibold tracking-[-0.04em]">欢迎使用 CodeKiln</h1>
						<p className="mt-5 text-[16px] leading-7 text-muted">用你熟悉的模型读代码、改文件、跑测试。<br />支持从 Claude Code、Codex 等应用导入配置。</p>
						<div className="mt-9 flex items-center gap-3">
							<Primary onClick={begin}>开始设置</Primary>
							<Quiet onClick={skip}>稍后设置</Quiet>
						</div>
					</section>
					<section className="grid place-items-center bg-shell" aria-label="工作台示例">
						<WorkbenchDemo />
					</section>
				</div>
			)}
		</Study>
	);
}
