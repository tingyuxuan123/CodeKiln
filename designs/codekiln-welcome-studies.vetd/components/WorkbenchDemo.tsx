import { useState } from 'react';
import { examples } from './data';
import mark from '../assets/codekiln-mono.svg';

export function WorkbenchDemo() {
	const [index, setIndex] = useState(1);
	const example = examples[index];
	const next = (index + 1) % examples.length;
	const added = example.lines.filter(line => line.startsWith('+')).length;
	const removed = example.lines.filter(line => line.startsWith('-')).length;
	return (
		<div className="w-[608px] max-w-[92%] overflow-hidden rounded-2xl border border-border bg-surface">
			<header className="flex h-[60px] items-center justify-between border-b border-border px-5">
				<div className="flex items-center gap-2 text-[14px] font-semibold">
					<img alt="" src={mark} className="size-6" />
					工作台示例
				</div>
				<div role="group" aria-label="切换示例任务" className="flex items-center rounded-md bg-panel p-[3px] text-[13px]">
					{examples.map(({ tab }, i) => (
						<button key={tab} type="button" aria-pressed={index === i} onClick={() => setIndex(i)} className={`h-7 rounded-sm px-4 ${index === i ? 'bg-surface font-medium shadow-card' : 'text-muted hover:text-primary'}`}>
							{tab}
						</button>
					))}
				</div>
			</header>
			<div className="flex flex-col px-7 pt-7 pb-5" aria-live="polite">
				<div className="self-end rounded-[16px] bg-panel px-4 py-[10px] text-[14px] leading-6">{example.prompt}</div>
				<ol className="relative mt-6 flex flex-col gap-3 before:absolute before:top-5 before:bottom-5 before:left-[10px] before:w-px before:bg-border">
					{example.actions.map(action => {
						const [verb, ...detail] = action.split(' ');
						return (
							<li key={action} className="flex h-5 items-center gap-2 text-[13px] text-muted">
								<span aria-hidden="true" className="icon-[lucide--check] mx-[2px] size-4" />
								{verb}
								<code className="font-mono text-[12px]">{detail.join(' ')}</code>
							</li>
						);
					})}
				</ol>
				<div className="mt-4 ml-7 overflow-hidden rounded-lg border border-border font-mono text-[12px]">
					<div className="flex h-9 items-center gap-2 border-b border-border bg-nav px-3">
						<span className={`${example.file === '终端' ? 'icon-[lucide--terminal]' : 'icon-[lucide--file-code-2]'} size-4 text-muted`} />
						{example.file}
						{added > 0 && <span className="ml-auto text-success tabular-nums">+{added}</span>}
						{removed > 0 && <span className="text-danger tabular-nums">−{removed}</span>}
					</div>
					<pre className="py-2 font-mono text-[12px] leading-[23px]">
						{example.lines.map(line => (
							<code key={line} className={`block px-4 ${line.startsWith('+') ? 'bg-success/10 text-success' : line.startsWith('-') ? 'bg-danger/10 text-danger' : line.startsWith('✓') ? 'text-success' : ''}`}>{line}</code>
						))}
					</pre>
				</div>
				<p className="mt-5 min-h-12 text-[14px] leading-6">{example.reply}</p>
				<button type="button" aria-label={`演示下一条消息：${examples[next].prompt}`} onClick={() => setIndex(next)} className="mt-4 flex flex-col gap-4 rounded-xl border border-border bg-surface px-4 pt-4 pb-3 text-left shadow-composer hover:border-border-strong">
					<span className="text-[15px] leading-6">{examples[next].prompt}</span>
					<span className="flex w-full items-center justify-between text-[12px] text-muted">
						<span className="inline-flex items-center gap-2">
							<span className="icon-[lucide--folder-closed] size-4" />
							示例项目
						</span>
						<span className="grid size-7 place-items-center rounded-full bg-brand text-brand-foreground">
							<span className="icon-[lucide--arrow-up] size-[18px]" />
						</span>
					</span>
				</button>
			</div>
		</div>
	);
}
