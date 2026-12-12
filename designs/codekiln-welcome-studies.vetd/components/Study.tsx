import { useState, type ReactNode } from 'react';
import { subjects, type Subject } from './data';
import { WorkbenchDemo } from './WorkbenchDemo';
import fox from '../assets/fox-at-work.webp';

export function Progress({ current, total }: { current: number; total: number }) {
	return (
		<div className="flex items-center justify-center gap-2" role="progressbar" aria-label="引导进度" aria-valuenow={current} aria-valuemin={1} aria-valuemax={total}>
			{Array.from({ length: total }, (_, index) => (
				<span key={index} className={`h-[6px] rounded-full ${index + 1 === current ? 'w-5 bg-brand' : index + 1 < current ? 'w-[6px] bg-primary' : 'w-[6px] bg-border-strong'}`} />
			))}
		</div>
	);
}

export function Primary({ onClick, children, wide = false }: { onClick: () => void; children: ReactNode; wide?: boolean }) {
	return (
		<button type="button" onClick={onClick} className={`inline-flex h-10 items-center justify-center gap-3 rounded-md bg-primary px-6 text-[14px] font-medium text-primary-foreground hover:bg-primary/85 active:bg-primary/75 ${wide ? 'min-w-[192px]' : ''}`}>
			{children}
			<span aria-hidden="true" className="icon-[lucide--arrow-right] size-4" />
		</button>
	);
}

export function Quiet({ onClick, children }: { onClick: () => void; children: ReactNode }) {
	return (
		<button type="button" onClick={onClick} className="inline-flex h-9 items-center justify-center gap-2 rounded-md px-3 text-[14px] text-muted hover:bg-hover hover:text-primary">
			{children}
		</button>
	);
}

type Actions = { begin: () => void; skip: () => void };

// This is an interaction study: selections demonstrate the route without
// scanning local apps, collecting credentials or creating real settings.
function SetupPreview({ steps, page, onPage, exit }: {
	steps: Subject[];
	page: number;
	onPage: (page: number) => void;
	exit: () => void;
}) {
	const [choices, setChoices] = useState<Record<string, string>>({});
	const subject = steps[page - 1];
	const change = (option: string) => setChoices(previous => ({ ...previous, [subject.id]: option }));
	return (
		<section className="relative flex h-full flex-col items-center justify-center">
			<div className="absolute top-5 right-6">
				<Quiet onClick={exit}>退出引导</Quiet>
			</div>
			{subject ? (
				<div className="w-[512px]">
					<span className={`${subject.icon} mb-5 size-9`} />
					<h1 className="text-[32px] font-semibold tracking-[-0.02em]">{subject.title}</h1>
					<p className="mt-2 text-[15px] leading-6 text-muted">{subject.detail}</p>
					<div className="mt-8 flex min-h-[124px] flex-col gap-3" role="group" aria-label="设置方式">
						{subject.options.map(option => {
							const selected = choices[subject.id] === option;
							return (
								<button key={option} type="button" aria-pressed={selected} onClick={() => change(selected ? '' : option)}
									className={`flex h-14 items-center gap-3 rounded-lg border px-4 text-[14px] font-medium ${selected ? 'border-selection-border bg-selection' : 'border-border hover:bg-hover'}`}>
									<span className={`grid size-4 place-items-center rounded-full border ${selected ? 'border-brand bg-brand' : 'border-border-strong'}`}>
										{selected && <span className="size-[6px] rounded-full bg-surface" />}
									</span>
									{option}
								</button>
							);
						})}
					</div>
					<p className="mt-3 text-[13px] text-muted">交互预览，不会读取本机文件或保存设置。</p>
					<div className="mt-10 -ml-3 flex items-center justify-between">
						<Quiet onClick={() => onPage(page - 1)}>
							<span className="icon-[lucide--arrow-left] size-4" />
							上一步
						</Quiet>
						<div className="flex items-center gap-2">
							<Quiet onClick={() => { change(''); onPage(page + 1); }}>跳过此步</Quiet>
							<Primary onClick={() => onPage(page + 1)}>下一步</Primary>
						</div>
					</div>
				</div>
			) : (
				<div className="flex flex-col items-center text-center">
					<img src={fox} alt="" className="mb-6 w-56" />
					<h1 className="text-[32px] font-semibold">引导已完成</h1>
					<p className="mt-3 mb-8 text-[15px] text-muted">你可以随时在设置中添加模型或导入更多配置。</p>
					<Primary onClick={exit}>进入工作台</Primary>
					<div className="mt-2"><Quiet onClick={() => onPage(page - 1)}>上一步</Quiet></div>
				</div>
			)}
			<div className="absolute inset-x-0 bottom-12">
				<Progress current={page + 1} total={steps.length + 2} />
			</div>
		</section>
	);
}

export function Study({ children, steps = subjects }: { children: (actions: Actions) => ReactNode; steps?: Subject[] }) {
	const [page, setPage] = useState<number | 'workbench'>(0);
	const skip = () => setPage('workbench');
	const begin = () => setPage(steps.length ? 1 : 'workbench');
	return (
		<main className="first-run relative flex h-full w-full flex-col overflow-hidden bg-surface font-sans text-[14px] text-surface-foreground">
			<div aria-hidden="true" className="pointer-events-none absolute top-4 left-4 z-10 flex gap-2">
				<span className="size-[13px] rounded-full border border-hover bg-window-close" />
				<span className="size-[13px] rounded-full border border-hover bg-window-minimise" />
				<span className="size-[13px] rounded-full border border-hover bg-window-expand" />
			</div>
			{page === 0 ? children({ begin, skip }) : page === 'workbench' ? (
				<div className="flex h-full flex-col items-center justify-center gap-6 bg-shell">
					<WorkbenchDemo />
					<Quiet onClick={() => setPage(0)}>
						<span className="icon-[lucide--arrow-left] size-4" />
						返回欢迎页
					</Quiet>
				</div>
			) : (
				<SetupPreview steps={steps} page={page} onPage={setPage} exit={skip} />
			)}
		</main>
	);
}
