const C =
	"M712.74 734.94 A300 300 0 1 1 712.74 289.06 L639.13 370.80 A190 190 0 1 0 639.13 653.20 Z";
const DOT = "M772 512 a40 40 0 1 0 80 0 a40 40 0 1 0 -80 0 Z";
const NAVY = "#101B29";
const SNOW = "#F2F3F5";
const BLUE = "#3B82F6";

/** 定稿标识：一个 C，开口朝右 96°，口子中间一颗蓝点。 */
export function CkMark({
	size = 240,
	plate = true,
	mono = false,
}: {
	size?: number;
	plate?: boolean;
	mono?: boolean;
}) {
	const fg = mono ? "#101B29" : plate ? SNOW : "#101B29";
	return (
		<svg viewBox="0 0 1024 1024" width={size} height={size} aria-hidden>
			{plate ? <rect width="1024" height="1024" rx="224" fill={NAVY} /> : null}
			<path d={C} fill={fg} />
			<path d={DOT} fill={mono ? fg : BLUE} />
		</svg>
	);
}
