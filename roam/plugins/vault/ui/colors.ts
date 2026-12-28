// Deterministic constellation palette that works cleanly across light and dark Roam themes.
import type { CanvasColor } from "../contract.ts";

const PALETTE = [
	"#7c6cf6", // obsidian violet
	"#38bdf8", // sky
	"#34d399", // emerald
	"#f59e0b", // amber
	"#fb7185", // rose
	"#2dd4bf", // teal
	"#a78bfa", // lavender
	"#60a5fa", // cobalt
	"#fb923c", // orange
	"#e879f9", // orchid
] as const;

const TYPE_COLORS: Readonly<Record<string, string>> = {
	index: "#7c6cf6",
	moc: "#7c6cf6",
	concept: "#38bdf8",
	person: "#fb7185",
	project: "#34d399",
	decision: "#f59e0b",
	daily: "#2dd4bf",
	curious: "#e879f9",
	reference: "#60a5fa",
	unresolved: "#94a3b8",
};

function hashKey(key: string): number {
	let hash = 2166136261;
	for (let i = 0; i < key.length; i++) {
		hash ^= key.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return Math.abs(hash);
}

export function colorForKey(key: string): string {
	if (!key) return PALETTE[0];
	return PALETTE[hashKey(key) % PALETTE.length]!;
}

export function colorForType(noteType: string): string {
	const lowered = noteType.trim().toLowerCase();
	if (!lowered) return "#8b8fa3";
	return TYPE_COLORS[lowered] ?? colorForKey(lowered);
}

export function colorForSpace(space: string): string {
	if (!space) return PALETTE[0];
	return PALETTE[(hashKey(space) % (PALETTE.length - 1)) + 1]!;
}

export const CANVAS_CARD_COLORS: Readonly<
	Record<CanvasColor, { border: string; tint: string; dot: string }>
> = {
	default: {
		border: "var(--semantic-color-border-primary)",
		tint: "var(--semantic-color-background-surface)",
		dot: "#8b8fa3",
	},
	blue: {
		border:
			"color-mix(in srgb, #38bdf8 55%, var(--semantic-color-border-primary))",
		tint: "color-mix(in srgb, #38bdf8 10%, var(--semantic-color-background-surface))",
		dot: "#38bdf8",
	},
	green: {
		border:
			"color-mix(in srgb, #34d399 55%, var(--semantic-color-border-primary))",
		tint: "color-mix(in srgb, #34d399 10%, var(--semantic-color-background-surface))",
		dot: "#34d399",
	},
	amber: {
		border:
			"color-mix(in srgb, #f59e0b 55%, var(--semantic-color-border-primary))",
		tint: "color-mix(in srgb, #f59e0b 10%, var(--semantic-color-background-surface))",
		dot: "#f59e0b",
	},
	coral: {
		border:
			"color-mix(in srgb, #fb7185 55%, var(--semantic-color-border-primary))",
		tint: "color-mix(in srgb, #fb7185 10%, var(--semantic-color-background-surface))",
		dot: "#fb7185",
	},
	violet: {
		border:
			"color-mix(in srgb, #7c6cf6 55%, var(--semantic-color-border-primary))",
		tint: "color-mix(in srgb, #7c6cf6 10%, var(--semantic-color-background-surface))",
		dot: "#7c6cf6",
	},
	teal: {
		border:
			"color-mix(in srgb, #2dd4bf 55%, var(--semantic-color-border-primary))",
		tint: "color-mix(in srgb, #2dd4bf 10%, var(--semantic-color-background-surface))",
		dot: "#2dd4bf",
	},
};
