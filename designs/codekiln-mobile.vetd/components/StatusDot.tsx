/** 会话状态：NodeStatus 只有 idle / running / failed 三个值 */
export function StatusDot(props: { status: "idle" | "running" | "failed" }) {
	const { status } = props;
	if (status === "running") {
		return (
			<span className="inline-flex items-center gap-1.5 text-[12px] text-blue">
				<span className="size-1.5 rounded-full bg-blue" />
				运行中
			</span>
		);
	}
	if (status === "failed") {
		return (
			<span className="inline-flex items-center gap-1.5 text-[12px] text-red">
				<span className="size-1.5 rounded-full bg-red" />
				失败
			</span>
		);
	}
	return <span className="text-[12px] text-dim">空闲</span>;
}
