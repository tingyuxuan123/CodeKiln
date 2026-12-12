export const frame = { width: 1400, height: 900, title: "C · 按需设置" };

import { useState } from 'react';
import { Study, Primary, Quiet } from '../components/Study';
import { subjects } from '../components/data';
import appIcon from '../assets/codekiln.png';

export default function Itinerary() {
	const [steps, setSteps] = useState(subjects);
	const all = steps.length === subjects.length;
	return (
		<Study steps={steps}>
			{({ begin, skip }) => (
				<section className="m-auto w-[584px]">
					<header className="flex items-center gap-5">
						<img alt="" src={appIcon} className="size-16" />
						<div>
							<h1 className="text-[30px] leading-tight font-semibold tracking-[-0.03em]">欢迎使用 CodeKiln</h1>
							<p className="mt-2 text-[14px] text-muted">选择现在要设置的项目，其他项目可以留到以后。</p>
						</div>
					</header>
					<div className="mt-10 mb-2 flex items-center justify-between text-[13px] text-muted">
						<span className="tabular-nums" aria-live="polite">已选 {steps.length} 项</span>
						<button type="button" onClick={() => setSteps(all ? [] : subjects)} className="-mr-2 rounded-md px-2 py-1 hover:bg-hover hover:text-primary">{all ? '取消全选' : '全选'}</button>
					</div>
					<ul className="mb-7 divide-y divide-border border-y border-border" aria-label="可选项目">
						{subjects.map(subject => {
							const checked = steps.includes(subject);
							return (
								<li key={subject.id}>
									<button type="button" role="checkbox" aria-checked={checked}
										onClick={() => setSteps(previous => subjects.filter(item => item === subject ? !previous.includes(item) : previous.includes(item)))}
										className="-mx-3 flex h-[76px] w-[calc(100%+24px)] items-center gap-4 rounded-lg px-3 text-left hover:bg-hover">
										<span className={`${subject.icon} size-5 text-muted`} />
										<span className="flex flex-1 flex-col gap-1">
											<span className="text-[15px] font-medium">{subject.title}</span>
											<span className="text-[13px] text-muted">{subject.detail}</span>
										</span>
										<span className={`grid size-[18px] place-items-center rounded-xs ${checked ? 'bg-brand text-brand-foreground' : 'border border-border-strong'}`}>
											{checked && <span className="icon-[lucide--check] size-[15px]" />}
										</span>
									</button>
								</li>
							);
						})}
					</ul>
					<div className="flex items-center justify-between">
						{steps.length ? <div className="-ml-3"><Quiet onClick={skip}>稍后设置</Quiet></div> : <span className="text-[13px] text-muted">之后可在设置中添加。</span>}
						<Primary onClick={begin}>{steps.length ? '开始设置' : '进入工作台'}</Primary>
					</div>
				</section>
			)}
		</Study>
	);
}
