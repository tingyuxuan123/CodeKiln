/**
 * 传输遥测：ConnectionState 的 status / transport / standby / rtt 拼成一行等宽字。
 * 等宽只用在设备遥测上（方向表里声明的 device）。
 */
export function TransportLabel(props: {
	status: "online" | "connecting" | "offline";
	transport: "direct" | "relay";
	standby?: boolean;
	rtt?: number | null;
}) {
	const { status, transport, standby, rtt } = props;
	const text =
		status === "connecting"
			? "连接中"
			: status === "offline"
				? "离线"
				: transport === "direct"
					? "直连 TCP"
					: "中继";
	return (
		<span className="inline-flex items-center gap-1.5 font-mono text-[12px] tabular-nums">
			<span
				className={`size-1.5 rounded-full ${
					status === "online" ? "bg-green" : status === "connecting" ? "bg-yellow" : "bg-faint"
				}`}
			/>
			<span className={status === "online" ? "text-ink2" : "text-dim"}>{text}</span>
			{standby ? <span className="text-dim">· 热备</span> : null}
			{status === "online" && rtt != null ? <span className="text-dim">· {rtt}ms</span> : null}
		</span>
	);
}
