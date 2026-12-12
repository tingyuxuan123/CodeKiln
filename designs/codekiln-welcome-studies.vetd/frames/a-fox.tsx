export const frame = { width: 1400, height: 900, title: "A · 狐狸迎新" };

import fox from '../assets/fox-at-work.webp';
import { Study, Primary, Quiet, Progress } from '../components/Study';
import { subjects } from '../components/data';

export default function Fox() {
	return (
		<Study>
			{({ begin, skip }) => (
				<section className="relative flex h-full flex-col items-center justify-center pb-8 text-center">
					<img alt="一只正在敲代码的狐狸" src={fox} className="w-[360px]" />
					<h1 className="mt-8 text-[40px] leading-[1.25] font-semibold tracking-[-0.035em]">欢迎使用 CodeKiln</h1>
					<p className="mt-4 text-[16px] leading-7 text-muted">接入常用的模型，或从本地 AI 应用导入已有配置。</p>
					<div className="mt-9 flex flex-col items-center gap-2">
						<Primary onClick={begin} wide>开始设置</Primary>
						<Quiet onClick={skip}>稍后设置</Quiet>
					</div>
					<div className="absolute inset-x-0 bottom-12">
						<Progress current={1} total={subjects.length + 2} />
					</div>
				</section>
			)}
		</Study>
	);
}
