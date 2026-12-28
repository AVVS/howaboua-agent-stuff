// Focused Vault side pane inside a bot or session chat: shows this slice + connected notes & mini graph.
import {
	AddIcon,
	ArrowBackIcon,
	CalendarMonthIcon,
	EditIcon,
	ErrorLine,
	homePath,
	inEffectOf,
	navigate,
	NotAvailable,
	OpenInNewIcon,
	useAction,
	useHeld,
	useMessages,
	useThings,
	useWatch,
	useWorkspace,
	VisibilityIcon,
} from "@earendil-works/pi-roam/v1/web";
import type { SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	type NoteDetail,
	type OverviewResult,
	VaultApi,
	VaultKind,
} from "../contract.ts";
import { messages } from "../messages.ts";
import { VaultApp } from "../plugin.ts";
import { colorForSpace, colorForType } from "./colors.ts";
import { VAULT_READ } from "./context.tsx";
import { GraphCanvas } from "./graph-view.tsx";
import {
	type EmbedResolver,
	MarkdownView,
	slugifyAnchor,
} from "./markdown-view.tsx";
import { vaultRoute } from "./route.ts";
import styles from "./vault.module.css";

const WORKSPACE_INFO = ["info"] as const;

type SliceMode = "slice" | "all";

export function VaultPane({ session }: { readonly session: SessionId }) {
	const { t } = useMessages(messages);
	const hold = useHeld(VaultApi, {}, VAULT_READ);
	const wsHold = useWorkspace(
		session as unknown as WorkspaceId,
		WORKSPACE_INFO,
	);
	const vaultThings = useThings(session as unknown as WorkspaceId, {
		kind: VaultKind,
	});
	const vaultRow =
		vaultThings.kind === "ready"
			? inEffectOf(vaultThings.rows, VaultKind.name)
			: undefined;
	const vaultWs = vaultRow
		? (vaultRow.from ?? (session as unknown as WorkspaceId))
		: undefined;
	const vaultHeld = useHeld(
		VaultKind.contract,
		vaultRow && vaultWs
			? { workspace: vaultWs, thing: vaultRow.thing }
			: undefined,
		["dailyFolder"] as const,
	);
	const vaultSource =
		vaultHeld.kind === "ready"
			? (vaultHeld.held.can.configure ?? vaultHeld.held.can.read)
			: undefined;
	const dailyFolder = useWatch(vaultSource?.dailyFolder);
	const parentWs =
		wsHold.kind === "ready" ? wsHold.held.data.info.parent : null;
	// If the session belongs to a project, slice by that project; standalone bots slice by their own session.
	const defaultSliceSpace = (parentWs ?? session) as string;

	if (hold.kind === "loading") return null;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind !== "ready") return <NotAvailable />;

	return (
		<VaultPaneInner
			apiHeld={hold.held}
			{...(dailyFolder ? { dailyFolder } : {})}
			sliceSpace={defaultSliceSpace}
			title={t("title")}
		/>
	);
}

function VaultPaneInner({
	apiHeld,
	dailyFolder,
	sliceSpace,
}: {
	readonly apiHeld: ReturnType<
		typeof useHeld<typeof VaultApi, typeof VAULT_READ>
	> extends infer H
		? H extends { kind: "ready"; held: infer V }
			? V
			: never
		: never;
	readonly dailyFolder?: string;
	readonly sliceSpace: string;
	readonly title: string;
}) {
	const { t } = useMessages(messages);
	const revision = useWatch(apiHeld.plain.revision) ?? 0;
	const { overlap } = useAction(apiHeld);

	const [sliceMode, setSliceMode] = useState<SliceMode>("slice");
	const [overview, setOverview] = useState<OverviewResult | null>(null);
	const [activeNoteId, setActiveNoteId] = useState<string | null>(null);
	const [activeNote, setActiveNote] = useState<NoteDetail | null>(null);
	const [pendingAnchor, setPendingAnchor] = useState<string | null>(null);
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState("");
	const [filter, setFilter] = useState("");
	const [creatingPath, setCreatingPath] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const createInputRef = useRef<HTMLInputElement | null>(null);
	const noteBodyRef = useRef<HTMLDivElement | null>(null);

	const isCreating = creatingPath !== null;

	useEffect(() => {
		if (isCreating) createInputRef.current?.focus();
	}, [isCreating]);

	const spaceArg = sliceMode === "slice" ? sliceSpace : undefined;

	const clearActiveNote = () => {
		setActiveNoteId(null);
		setActiveNote(null);
		setEditing(false);
	};

	useEffect(() => {
		let cancelled = false;
		void overlap(async (ctx) => {
			try {
				const res = await apiHeld.plain.overview(
					{
						...(spaceArg !== undefined ? { space: spaceArg } : {}),
						includeConnected: true,
					},
					ctx,
				);
				if (!cancelled) {
					setOverview(res);
					setError(null);
				}
			} catch (err) {
				if (!cancelled) {
					setError(err instanceof Error ? err.message : "Could not load slice");
				}
			}
		});
		return () => {
			cancelled = true;
		};
	}, [apiHeld, overlap, revision, spaceArg]);

	useEffect(() => {
		if (!activeNoteId) return;
		let cancelled = false;
		void overlap(async (ctx) => {
			try {
				const loaded = await apiHeld.plain.getNote({ id: activeNoteId }, ctx);
				if (!cancelled) {
					setActiveNote(loaded);
					setDraft(loaded.content);
				}
			} catch {
				if (!cancelled) {
					setActiveNoteId(null);
					setActiveNote(null);
				}
			}
		});
		return () => {
			cancelled = true;
		};
	}, [activeNoteId, apiHeld, overlap, revision]);

	const filteredNotes = useMemo(() => {
		const notes = overview?.notes ?? [];
		const q = filter.trim().toLowerCase();
		if (!q) return notes;
		return notes.filter((n) =>
			`${n.title} ${n.path} ${n.tags.join(" ")}`.toLowerCase().includes(q),
		);
	}, [filter, overview?.notes]);

	const scrollToAnchor = useCallback((anchor: string) => {
		const container = noteBodyRef.current;
		if (!container) return;
		const trimmed = anchor.trim();
		if (!trimmed) return;
		if (trimmed.startsWith("^")) {
			const key = trimmed.slice(1).toLowerCase();
			container
				.querySelector<HTMLElement>(`[data-vault-block="${CSS.escape(key)}"]`)
				?.scrollIntoView({ behavior: "smooth", block: "center" });
			return;
		}
		const slug = slugifyAnchor(trimmed);
		const byId = container.querySelector<HTMLElement>(
			`[id="${CSS.escape(slug)}"]`,
		);
		if (byId) {
			byId.scrollIntoView({ behavior: "smooth", block: "start" });
			return;
		}
		const want = trimmed.toLowerCase();
		for (const h of container.querySelectorAll<HTMLElement>(
			"h1, h2, h3, h4, h5, h6",
		)) {
			if ((h.textContent ?? "").trim().toLowerCase() === want) {
				h.scrollIntoView({ behavior: "smooth", block: "start" });
				return;
			}
		}
	}, []);

	useEffect(() => {
		if (!pendingAnchor || !activeNote || editing) return;
		const raf = requestAnimationFrame(() => {
			scrollToAnchor(pendingAnchor);
			setPendingAnchor(null);
		});
		return () => cancelAnimationFrame(raf);
	}, [activeNote, editing, pendingAnchor, scrollToAnchor]);

	const openOrCreate = async (raw: string, subpath?: string) => {
		await overlap(async (ctx) => {
			const res = await apiHeld.plain.resolveTarget(
				{
					...(activeNote ? { fromNoteId: activeNote.id } : {}),
					space: sliceSpace,
					targetRaw: raw,
				},
				ctx,
			);
			if (res.note) {
				setPendingAnchor(subpath?.trim() || null);
				setActiveNoteId(res.note.id);
				return;
			}
			const created = await apiHeld.plain.saveNote(
				{
					space: res.suggestedSpace,
					path: res.suggestedPath,
					content: `---\ntype: concept\ntitle: ${raw}\n---\n\n# ${raw}\n\n`,
				},
				ctx,
			);
			setPendingAnchor(null);
			setActiveNoteId(created.id);
			setEditing(true);
		});
	};

	const saveEdit = async () => {
		if (!activeNote) return;
		await overlap(async (ctx) => {
			const saved = await apiHeld.plain.saveNote(
				{
					id: activeNote.id,
					space: activeNote.space,
					path: activeNote.path,
					content: draft,
					pinned: activeNote.pinned,
				},
				ctx,
			);
			setActiveNote(saved);
			setEditing(false);
		});
	};

	const resolveEmbed = useCallback<EmbedResolver>(
		(targetRaw, subpath, subpathKind, fromNoteId) =>
			new Promise((resolve, reject) => {
				void overlap(async (ctx) => {
					try {
						const effectiveFrom = fromNoteId ?? activeNoteId;
						const res = await apiHeld.plain.embed(
							{
								...(effectiveFrom ? { fromNoteId: effectiveFrom } : {}),
								space: sliceSpace,
								targetRaw,
								subpath,
								subpathKind,
							},
							ctx,
						);
						resolve(res);
					} catch (err) {
						reject(err);
					}
				});
			}),
		[activeNoteId, apiHeld, overlap, sliceSpace],
	);

	const openFull = () => {
		const target = activeNoteId
			? vaultRoute.format({ kind: "note", noteId: activeNoteId })
			: vaultRoute.format({ kind: "graph" });
		navigate(homePath(target, VaultApp));
	};

	return (
		<div className={styles["sidePane"]}>
			<div className={styles["sidePaneBar"]}>
				<div className={styles["segmentedSmall"]}>
					<button
						className={styles["miniPill"]}
						data-active={sliceMode === "slice" ? "true" : undefined}
						onClick={() => setSliceMode("slice")}
						type="button"
					>
						{t("scopeSlice")}
					</button>
					<button
						className={styles["miniPill"]}
						data-active={sliceMode === "all" ? "true" : undefined}
						onClick={() => setSliceMode("all")}
						type="button"
					>
						{t("scopeAll")}
					</button>
				</div>

				<div className={styles["iconRow"]}>
					<button
						aria-label={t("dailyNote")}
						className={styles["iconBtn"]}
						onClick={() => {
							void overlap(async (ctx) => {
								const daily = await apiHeld.plain.openDaily(
									{
										space: sliceSpace,
										...(dailyFolder ? { folder: dailyFolder } : {}),
									},
									ctx,
								);
								setActiveNoteId(daily.id);
							});
						}}
						title={t("dailyNote")}
						type="button"
					>
						<CalendarMonthIcon />
					</button>
					<button
						aria-label={t("newNote")}
						className={styles["iconBtn"]}
						onClick={() => setCreatingPath("")}
						title={t("newNote")}
						type="button"
					>
						<AddIcon />
					</button>
					<button
						aria-label={t("openFullVault")}
						className={styles["iconBtn"]}
						onClick={openFull}
						title={t("openFullVault")}
						type="button"
					>
						<OpenInNewIcon />
					</button>
				</div>
			</div>

			{error ? <ErrorLine text={error} /> : null}

			{creatingPath !== null ? (
				<form
					className={styles["sideCreateForm"]}
					onSubmit={(e) => {
						e.preventDefault();
						const title = creatingPath.trim();
						if (!title) return;
						setCreatingPath(null);
						void openOrCreate(title);
					}}
				>
					<input
						className={styles["filterInput"]}
						onChange={(e) => setCreatingPath(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Escape") setCreatingPath(null);
						}}
						placeholder="New note title or path…"
						ref={createInputRef}
						value={creatingPath}
					/>
					<button className={styles["primaryBtnSmall"]} type="submit">
						{t("create")}
					</button>
				</form>
			) : null}

			{/* Compact interactive slice graph */}
			<div className={styles["sideGraphBox"]}>
				<GraphCanvas
					apiOverride={apiHeld}
					{...(activeNoteId ? { centerNoteId: activeNoteId } : {})}
					compact
					depth={1}
					includeConnectedOverride={true}
					onCreateGhost={(label) => void openOrCreate(label)}
					onOpenNote={(id) => setActiveNoteId(id)}
					revisionOverride={revision}
					{...(!activeNoteId && spaceArg !== undefined
						? { spaceOverride: spaceArg }
						: {})}
				/>
			</div>

			{activeNote ? (
				<div className={styles["sideNoteDetail"]}>
					<div className={styles["sideNoteHead"]}>
						<button
							aria-label="Back to list"
							className={styles["iconBtn"]}
							onClick={clearActiveNote}
							type="button"
						>
							<ArrowBackIcon />
						</button>
						<div className={styles["sideNoteTitles"]}>
							<span className={styles["sideNoteTitle"]}>
								{activeNote.title}
							</span>
							<span className={styles["sideNotePath"]}>
								{activeNote.spaceName} · {activeNote.path}
							</span>
						</div>
						<button
							aria-label={editing ? t("read") : t("edit")}
							className={styles["iconBtn"]}
							onClick={() => {
								if (editing) void saveEdit();
								else setEditing(true);
							}}
							title={editing ? "Save & read" : t("edit")}
							type="button"
						>
							{editing ? <VisibilityIcon /> : <EditIcon />}
						</button>
					</div>

					<div className={styles["sideNoteBody"]} ref={noteBodyRef}>
						{editing ? (
							<div className={styles["sideEditorWrap"]}>
								<textarea
									aria-label="Edit note"
									className={styles["sideTextarea"]}
									onChange={(e) => setDraft(e.target.value)}
									value={draft}
								/>
								<div className={styles["sideEditorActions"]}>
									<button
										className={styles["primaryBtnSmall"]}
										onClick={() => void saveEdit()}
										type="button"
									>
										{t("save")}
									</button>
									<button
										className={styles["ghostBtnSmall"]}
										onClick={() => {
											setDraft(activeNote.content);
											setEditing(false);
										}}
										type="button"
									>
										{t("cancel")}
									</button>
								</div>
							</div>
						) : (
							<MarkdownView
								content={activeNote.content}
								onOpenLink={(raw, id, subpath, fromId) => {
									if (!raw && subpath) {
										if (fromId && fromId !== activeNote.id) {
											setPendingAnchor(subpath);
											setActiveNoteId(fromId);
										} else {
											scrollToAnchor(subpath);
										}
										return;
									}
									if (id) {
										if (id === activeNote.id && subpath) {
											scrollToAnchor(subpath);
										} else {
											setPendingAnchor(subpath?.trim() || null);
											setActiveNoteId(id);
										}
										return;
									}
									void openOrCreate(raw, subpath);
								}}
								outgoing={activeNote.outgoing}
								resolveEmbed={resolveEmbed}
							/>
						)}
					</div>
				</div>
			) : (
				<div className={styles["sideListWrap"]}>
					<input
						aria-label="Filter slice notes"
						className={styles["filterInput"]}
						onChange={(e) => setFilter(e.target.value)}
						placeholder="Filter notes…"
						type="search"
						value={filter}
					/>
					<div className={styles["sideNoteList"]}>
						{filteredNotes.length === 0 ? (
							<div className={styles["mutedLine"]}>{t("emptySlice")}</div>
						) : (
							filteredNotes.map((n) => (
								<button
									className={styles["sideNoteRow"]}
									key={n.id}
									onClick={() => setActiveNoteId(n.id)}
									type="button"
								>
									<span
										className={styles["noteDot"]}
										style={{
											background: n.noteType
												? colorForType(n.noteType)
												: colorForSpace(n.space),
										}}
									/>
									<div className={styles["sideRowText"]}>
										<span className={styles["sideRowTitle"]}>{n.title}</span>
										<span className={styles["sideRowSub"]}>
											{n.spaceName} · {n.path}
										</span>
									</div>
									{n.outLinkCount + n.backlinkCount > 0 ? (
										<span className={styles["treeCount"]}>
											{n.outLinkCount + n.backlinkCount}
										</span>
									) : null}
								</button>
							))
						)}
					</div>
				</div>
			)}
		</div>
	);
}
