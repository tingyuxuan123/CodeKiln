const bayer = [
	[0, 8, 2, 10],
	[12, 4, 14, 6],
	[3, 11, 1, 9],
	[15, 7, 13, 5],
];

const spriteColors: Record<string, string> = {
	ink: "bg-ink",
	primary: "bg-primary",
	accent: "bg-accent",
	"blue-light": "bg-blue-light",
	"blue-deep": "bg-blue-deep",
};

const spriteBounds = [
	[12, 19],
	[9, 22],
	[7, 24],
	[6, 25],
	[5, 26],
	[4, 27],
	[4, 27],
	[3, 28],
	[2, 29],
	[2, 29],
	[2, 29],
	[1, 30],
	[1, 30],
	[1, 30],
	[1, 30],
	[1, 30],
	[1, 30],
	[1, 30],
	[1, 30],
	[2, 29],
	[2, 29],
	[3, 28],
	[3, 28],
	[4, 27],
	[6, 25],
	[8, 23],
	[10, 21],
	[12, 19],
];

function occupied(x: number, y: number) {
	const bounds = spriteBounds[y];
	return bounds && x >= bounds[0] && x <= bounds[1];
}

function spriteColor(x: number, y: number) {
	if (
		!occupied(x - 1, y) ||
		!occupied(x + 1, y) ||
		!occupied(x, y - 1) ||
		!occupied(x, y + 1)
	) {
		return "ink";
	}
	for (const eyeX of [9, 20]) {
		if (x >= eyeX && x <= eyeX + 5 && y >= 9 && y <= 18) {
			if (x === eyeX || x === eyeX + 5 || y === 9 || y === 18) {
				return "ink";
			}
			if (x === eyeX + 3 && y >= 11 && y <= 16) return "blue-deep";
			return "primary";
		}
	}
	if (y >= 4 && y <= 6 && x === 8 - (y - 4)) return "primary";
	const diagonal = x + y;
	if (diagonal < 20 || (diagonal < 25 && bayer[y % 4][x % 4] < 8)) {
		return "blue-light";
	}
	if (diagonal > 43 || (diagonal > 37 && bayer[y % 4][x % 4] < 8)) {
		return "blue-deep";
	}
	return "accent";
}

export function BrickWall() {
	return (
		<div className="pointer-events-none absolute inset-y-0 left-0 w-[592px]" aria-hidden="true">
			<div className="absolute inset-y-0 left-0 w-[448px] overflow-hidden bg-mortar">
				{Array.from({ length: 45 }, (_, row) =>
					Array.from({ length: 8 }, (_, column) => (
						<div
							key={`${row}-${column}`}
							className="stage-brick"
							style={{ left: column * 64 - (row % 2) * 32, top: row * 32 + 4 }}
						/>
					)),
				)}
			</div>
			{Array.from({ length: 120 }, (_, row) =>
				Array.from({ length: 12 }, (_, column) => {
					const threshold = Math.round(((12 - column) / 13) * 16);
					if (bayer[row % 4][column % 4] >= threshold) return null;
					return (
						<div
							key={`${row}-${column}`}
							className="absolute size-3 bg-wall"
							style={{ left: 448 + column * 12, top: row * 12 }}
						/>
					);
				}),
			)}
		</div>
	);
}

export function PixelHero() {
	return (
		<div
			className="relative h-[336px] w-[384px]"
			role="img"
			aria-label="站在金币砖块上的蓝色像素精灵"
		>
			{spriteBounds.flatMap(([start, end], y) =>
				Array.from({ length: end - start + 1 }, (_, index) => {
					const x = start + index;
					return (
						<span
							key={`${x}-${y}`}
							className={`absolute size-3 ${spriteColors[spriteColor(x, y)]}`}
							style={{
								left: x * 12,
								top: y * 12,
							}}
						/>
					);
				}),
			)}
		</div>
	);
}

const coin = [
	"..IIII..",
	".IGGGGI.",
	"IGGPGGDI",
	"IGGPGGDI",
	"IGGPGGDI",
	"IGGGGGDI",
	".IDDDDI.",
	"..IIII..",
];

const coinColors: Record<string, string> = {
	I: "ink",
	G: "gold",
	D: "gold-deep",
	P: "primary",
};

export function PixelCoin({ cell = 8 }: { cell?: number }) {
	return (
		<div className="relative" style={{ width: cell * 8, height: cell * 8 }} aria-hidden="true">
			{coin.flatMap((row, y) =>
				[...row].map((color, x) =>
					color === "." ? null : (
						<span
							key={`${x}-${y}`}
							className="absolute"
							style={{
								left: x * cell,
								top: y * cell,
								width: cell,
								height: cell,
								backgroundColor: `var(--color-${coinColors[color]})`,
							}}
						/>
					),
				),
			)}
		</div>
	);
}

export function GoldFloor() {
	return (
		<div className="absolute inset-x-0 bottom-0 h-16 overflow-hidden bg-ink" aria-hidden="true">
			{[0, 1].flatMap((row) =>
				Array.from({ length: 18 }, (_, column) => (
					<div
						key={`${row}-${column}`}
						className="floor-brick"
						style={{ left: column * 64 - row * 32, top: row * 32 + 4 }}
					/>
				)),
			)}
		</div>
	);
}
