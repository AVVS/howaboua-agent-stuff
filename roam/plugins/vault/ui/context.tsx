import type { Static } from "@earendil-works/pi-roam/v1";
import { type Held, useAction, useWatch } from "@earendil-works/pi-roam/v1/web";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type {
	NoteDetail,
	OverviewResult,
	SaveCanvasInput,
	SaveNoteInput,
	VaultApi,
} from "../contract.ts";
import type { VaultRoute } from "./route.ts";

export const VAULT_READ = ["revision"] as const;

export type VaultApiHeld = Held<typeof VaultApi, typeof VAULT_READ>;

export type NewNoteRequest = {
	readonly initialTitle?: string;
	readonly initialPath?: string;
	readonly initialSpace?: string;
};

export interface VaultContextValue {
	readonly api: VaultApiHeld;
	readonly revision: number;
	readonly route: VaultRoute;
	readonly go: (next: VaultRoute) => void;
	readonly replace: (next: VaultRoute) => void;
	readonly spaceFilter: string | undefined;
	readonly setSpaceFilter: (space: string | undefined) => void;
	readonly includeConnected: boolean;
	readonly setIncludeConnected: (next: boolean) => void;
	readonly tagFilter: string | undefined;
	readonly setTagFilter: (tag: string | undefined) => void;
	readonly typeFilter: string | undefined;
	readonly setTypeFilter: (type: string | undefined) => void;
	readonly overview: OverviewResult | null;
	readonly loadingOverview: boolean;
	readonly overviewError: string | null;
	readonly refreshOverview: () => void;
	readonly openNote: (noteId: string, anchor?: string) => void;
	readonly pendingAnchor: string | null;
	readonly consumePendingAnchor: () => void;
	readonly flushSaveNote: (payload: Static<typeof SaveNoteInput>) => void;
	readonly flushSaveCanvas: (payload: Static<typeof SaveCanvasInput>) => void;
	readonly openOrCreateLink: (
		targetRaw: string,
		fromNote?: { id: string; space: string },
		subpath?: string,
	) => Promise<void>;
	readonly openTodayDaily: (spaceOverride?: string) => Promise<void>;
	readonly openQuickSwitcher: () => void;
	readonly openNewNoteModal: (req?: NewNoteRequest) => void;
	readonly openImportExport: () => void;
	readonly defaultWriteSpace: string;
	readonly dailyFolder: string | undefined;
}

const VaultContext = createContext<VaultContextValue | null>(null);

export function useVault(): VaultContextValue {
	const value = useContext(VaultContext);
	if (!value) throw new Error("useVault must be used within VaultProvider");
	return value;
}

export function VaultProvider({
	apiHeld,
	route,
	go,
	replace,
	initialSpace,
	dailyFolder,
	onOpenQuickSwitcher,
	onOpenNewNote,
	onOpenImportExport,
	children,
}: {
	readonly apiHeld: VaultApiHeld;
	readonly route: VaultRoute;
	readonly go: (next: VaultRoute) => void;
	readonly replace: (next: VaultRoute) => void;
	readonly initialSpace?: string;
	readonly dailyFolder?: string;
	readonly onOpenQuickSwitcher: () => void;
	readonly onOpenNewNote: (req?: NewNoteRequest) => void;
	readonly onOpenImportExport: () => void;
	readonly children: ReactNode;
}) {
	const revision = useWatch(apiHeld.plain.revision) ?? 0;
	const { overlap } = useAction(apiHeld);
	const [spaceFilter, setSpaceFilter] = useState<string | undefined>(
		initialSpace,
	);
	const [includeConnected, setIncludeConnected] = useState(true);
	const [tagFilter, setTagFilter] = useState<string | undefined>(undefined);
	const [typeFilter, setTypeFilter] = useState<string | undefined>(undefined);
	const [overview, setOverview] = useState<OverviewResult | null>(null);
	const [loadingOverview, setLoadingOverview] = useState(true);
	const [overviewError, setOverviewError] = useState<string | null>(null);
	const [manualRefresh, setManualRefresh] = useState(0);
	const lastRefreshRef = useRef(0);
	const [pendingAnchor, setPendingAnchor] = useState<string | null>(null);

	const refreshOverview = useCallback(() => {
		setManualRefresh((n) => n + 1);
	}, []);

	useEffect(() => {
		let cancelled = false;
		const forceRefresh = manualRefresh !== lastRefreshRef.current;
		lastRefreshRef.current = manualRefresh;
		void overlap(async (ctx) => {
			try {
				const res = await apiHeld.plain.overview(
					{
						...(spaceFilter !== undefined ? { space: spaceFilter } : {}),
						includeConnected,
						...(forceRefresh ? { refresh: true } : {}),
					},
					ctx,
				);
				if (cancelled) return;
				setOverview(res);
				setOverviewError(null);
				setLoadingOverview(false);
			} catch (err) {
				if (cancelled) return;
				setOverviewError(
					err instanceof Error ? err.message : "Could not load Vault",
				);
				setLoadingOverview(false);
			}
		});
		return () => {
			cancelled = true;
		};
	}, [
		apiHeld,
		includeConnected,
		manualRefresh,
		overlap,
		revision,
		spaceFilter,
	]);

	const defaultWriteSpace = spaceFilter ?? initialSpace ?? "";

	const openNote = useCallback(
		(noteId: string, anchor?: string) => {
			setPendingAnchor(anchor?.trim() || null);
			go({ kind: "note", noteId });
		},
		[go],
	);

	const consumePendingAnchor = useCallback(() => {
		setPendingAnchor(null);
	}, []);

	// Fire-and-forget save executed in VaultProvider's scope so edits survive NoteView unmount.
	const flushSaveNote = useCallback(
		(payload: Static<typeof SaveNoteInput>) => {
			void overlap(async (ctx) => {
				try {
					await apiHeld.plain.saveNote(payload, ctx);
				} catch {
					// If the background flush fails, the next revision keeps the stored copy intact.
				}
			});
		},
		[apiHeld, overlap],
	);

	// Fire-and-forget save executed in VaultProvider's scope so edits survive CanvasBoardView unmount.
	const flushSaveCanvas = useCallback(
		(payload: Static<typeof SaveCanvasInput>) => {
			void overlap(async (ctx) => {
				try {
					await apiHeld.plain.saveCanvas(payload, ctx);
				} catch {
					// If the background flush fails, the next revision keeps the stored copy intact.
				}
			});
		},
		[apiHeld, overlap],
	);

	const openOrCreateLink = useCallback(
		async (
			targetRaw: string,
			fromNote?: { id: string; space: string },
			subpath?: string,
		) => {
			const clean = targetRaw.trim();
			if (!clean) return;
			await overlap(async (ctx) => {
				const resolved = await apiHeld.plain.resolveTarget(
					{
						...(fromNote ? { fromNoteId: fromNote.id } : {}),
						space: fromNote?.space ?? defaultWriteSpace,
						targetRaw: clean,
					},
					ctx,
				);
				if (resolved.note) {
					setPendingAnchor(subpath?.trim() || null);
					go({ kind: "note", noteId: resolved.note.id });
					return;
				}
				const title = clean
					.replace(/\.(md|markdown|txt)$/iu, "")
					.split("/")
					.pop()!;
				const created: NoteDetail = await apiHeld.plain.saveNote(
					{
						space: resolved.suggestedSpace,
						path: resolved.suggestedPath,
						content: [
							"---",
							"type: concept",
							`title: ${title}`,
							"---",
							"",
							`# ${title}`,
							"",
						].join("\n"),
					},
					ctx,
				);
				setPendingAnchor(null);
				go({ kind: "note", noteId: created.id });
			});
		},
		[apiHeld, defaultWriteSpace, go, overlap],
	);

	const openTodayDaily = useCallback(
		async (spaceOverride?: string) => {
			await overlap(async (ctx) => {
				const daily = await apiHeld.plain.openDaily(
					{
						space: spaceOverride ?? defaultWriteSpace,
						...(dailyFolder ? { folder: dailyFolder } : {}),
					},
					ctx,
				);
				setPendingAnchor(null);
				go({ kind: "note", noteId: daily.id });
			});
		},
		[apiHeld, dailyFolder, defaultWriteSpace, go, overlap],
	);

	const value = useMemo<VaultContextValue>(
		() => ({
			api: apiHeld,
			revision,
			route,
			go,
			replace,
			spaceFilter,
			setSpaceFilter,
			includeConnected,
			setIncludeConnected,
			tagFilter,
			setTagFilter,
			typeFilter,
			setTypeFilter,
			overview,
			loadingOverview,
			overviewError,
			refreshOverview,
			openNote,
			pendingAnchor,
			consumePendingAnchor,
			flushSaveNote,
			flushSaveCanvas,
			openOrCreateLink,
			openTodayDaily,
			openQuickSwitcher: onOpenQuickSwitcher,
			openNewNoteModal: onOpenNewNote,
			openImportExport: onOpenImportExport,
			defaultWriteSpace,
			dailyFolder,
		}),
		[
			apiHeld,
			consumePendingAnchor,
			dailyFolder,
			defaultWriteSpace,
			flushSaveCanvas,
			flushSaveNote,
			go,
			includeConnected,
			loadingOverview,
			onOpenImportExport,
			onOpenNewNote,
			onOpenQuickSwitcher,
			openNote,
			openOrCreateLink,
			openTodayDaily,
			overview,
			overviewError,
			pendingAnchor,
			refreshOverview,
			replace,
			revision,
			route,
			spaceFilter,
			tagFilter,
			typeFilter,
		],
	);

	return (
		<VaultContext.Provider value={value}>{children}</VaultContext.Provider>
	);
}
