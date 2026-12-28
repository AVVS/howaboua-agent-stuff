// Theme-native Elanor semantic color tokens for graph nodes, notes, and canvases.
// Zero hardcoded hex colors: respects every Roam theme (light, dark, and custom).
import type { CanvasColor } from "../contract.ts";

const PALETTE = [
	"var(--semantic-color-text-link)",
	"var(--semantic-color-text-positive)",
	"var(--semantic-color-text-information)",
	"var(--semantic-color-text-negative)",
	"var(--semantic-color-text-message-sender-1)",
	"var(--semantic-color-text-message-sender-2)",
	"var(--semantic-color-text-message-sender-3)",
	"var(--semantic-color-text-message-sender-4)",
	"var(--semantic-color-text-message-sender-5)",
	"var(--semantic-color-text-message-sender-6)",
] as const;

const TYPE_COLORS: Readonly<Record<string, string>> = {
	index: "var(--semantic-color-text-link)",
	moc: "var(--semantic-color-text-link)",
	concept: "var(--semantic-color-text-information)",
	person: "var(--semantic-color-text-message-sender-1)",
	project: "var(--semantic-color-text-positive)",
	decision: "var(--semantic-color-text-message-sender-4)",
	daily: "var(--semantic-color-text-message-sender-3)",
	curious: "var(--semantic-color-text-message-sender-5)",
	reference: "var(--semantic-color-text-message-sender-2)",
	unresolved: "var(--semantic-color-text-secondary)",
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
	if (!lowered) return "var(--semantic-color-text-secondary)";
	return TYPE_COLORS[lowered] ?? colorForKey(lowered);
}

export function colorForSpace(space: string): string {
	if (!space) return PALETTE[0];
	return PALETTE[(hashKey(space) % (PALETTE.length - 1)) + 1]!;
}

const VAR_TOKEN_RE = /var\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g;

/** Resolves CSS `var(--semantic-color-*)` expressions to live computed color strings for HTML5 `<canvas>`. */
export function resolveCssColor(
	computed: CSSStyleDeclaration,
	expr: string,
	fallback?: string,
): string {
	let current = expr;
	for (let depth = 0; depth < 4; depth++) {
		if (!current.includes("var(")) break;
		const next = current.replace(VAR_TOKEN_RE, (_m, token: string) =>
			computed.getPropertyValue(token).trim(),
		);
		if (next === current) break;
		current = next.trim();
	}
	if (current && !current.includes("var(")) return current;
	if (fallback) return resolveCssColor(computed, fallback);
	return "currentColor";
}

export const CANVAS_CARD_COLORS: Readonly<
	Record<CanvasColor, { border: string; tint: string; dot: string }>
> = {
	default: {
		border: "var(--semantic-color-border-primary)",
		tint: "var(--semantic-color-background-surface)",
		dot: "var(--semantic-color-icon-secondary)",
	},
	blue: {
		border: "var(--semantic-color-border-information)",
		tint: "var(--semantic-color-background-fill-secondary-information)",
		dot: "var(--semantic-color-text-information)",
	},
	green: {
		border: "var(--semantic-color-border-positive)",
		tint: "var(--semantic-color-background-fill-secondary-positive)",
		dot: "var(--semantic-color-text-positive)",
	},
	amber: {
		border: "var(--semantic-color-border-warning)",
		tint: "var(--semantic-color-background-fill-secondary-warning)",
		dot: "var(--semantic-color-text-on-secondary-fill-warning)",
	},
	coral: {
		border: "var(--semantic-color-border-negative)",
		tint: "var(--semantic-color-background-fill-secondary-negative)",
		dot: "var(--semantic-color-text-negative)",
	},
	violet: {
		border: "var(--semantic-color-border-primary)",
		tint: "var(--semantic-color-background-fill-selected)",
		dot: "var(--semantic-color-text-link)",
	},
	teal: {
		border: "var(--semantic-color-border-information)",
		tint: "var(--semantic-color-background-fill-secondary)",
		dot: "var(--semantic-color-text-message-sender-3)",
	},
};
