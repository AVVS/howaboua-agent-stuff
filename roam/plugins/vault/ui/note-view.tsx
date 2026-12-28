import {
	CheckIcon,
	DeleteIcon,
	DockToRightIcon,
	DownloadIcon,
	EditIcon,
	ErrorLine,
	KeepIcon,
	KeepOffIcon,
	LanIcon,
	LinkIcon,
	useAction,
	useMessages,
	VisibilityIcon,
} from "@earendil-works/pi-roam/v1/web";
import {
	type KeyboardEvent,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type {
	CompletionItem,
	DiagnosticItem,
	NoteDetail,
	UnlinkedMention,
} from "../contract.ts";
import { extractHeadings, updateFrontmatter } from "../markdown.ts";
import { messages } from "../messages.ts";
import { colorForSpace, colorForType } from "./colors.ts";
import { useVault } from "./context.tsx";
import { GraphCanvas } from "./graph-view.tsx";
import {
	type EmbedResolver,
	MarkdownView,
	slugifyAnchor,
} from "./markdown-view.tsx";
import styles from "./vault.module.css";

type ViewMode = "read" | "split" | "edit";

export function NoteView({ noteId }: { readonly noteId: string }) {
	const { t } = useMessages(messages);
	const {
		api,
		revision,
		go,
		replace,
		openNote,
		pendingAnchor,
		consumePendingAnchor,
		flushSaveNote,
		openOrCreateLink,
		setTagFilter,
	} = useVault();
	const { overlap } = useAction(api);

	const [note, setNote] = useState<NoteDetail | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [mode, setMode] = useState<ViewMode>("split");
	const [draft, setDraft] = useState("");
	const [dirty, setDirty] = useState(false);
	const [saving, setSaving] = useState(false);
	const [inspectorOpen, setInspectorOpen] = useState(true);
	const [localDepth, setLocalDepth] = useState<1 | 2>(1);
	const [propsOpen, setPropsOpen] = useState(true);
	const [renaming, setRenaming] = useState(false);
	const [renameDraft, setRenameDraft] = useState("");
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [newPropKey, setNewPropKey] = useState("");
	const [newPropVal, setNewPropVal] = useState("");

	// [[wikilink]] / #heading / ^block / daily autocomplete powered by Blood Oxide
	const [wikiSuggest, setWikiSuggest] = useState<{
		query: string;
		start: number;
		end: number;
		index: number;
	} | null>(null);
	const [wikiCandidates, setWikiCandidates] = useState<CompletionItem[]>([]);
	const [diagnostics, setDiagnostics] = useState<DiagnosticItem[]>([]);
	const [unlinkedMentions, setUnlinkedMentions] = useState<UnlinkedMention[]>(
		[],
	);

	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	const readerPaneRef = useRef<HTMLDivElement | null>(null);
	const renameInputRef = useRef<HTMLInputElement | null>(null);
	const dirtyRef = useRef(false);
	const draftRef = useRef("");
	const noteRef = useRef<NoteDetail | null>(null);
	const flushSaveNoteRef = useRef(flushSaveNote);
	const saveInFlightRef = useRef(false);
	const deletingRef = useRef(false);
	const mountedRef = useRef(true);

	useEffect(() => {
		dirtyRef.current = dirty;
	}, [dirty]);

	useEffect(() => {
		draftRef.current = draft;
	}, [draft]);

	useEffect(() => {
		noteRef.current = note;
	}, [note]);

	useEffect(() => {
		flushSaveNoteRef.current = flushSaveNote;
	}, [flushSaveNote]);

	// Flush pending dirty edits via VaultProvider when navigating away or unmounting.
	useEffect(() => {
		mountedRef.current = true;
		deletingRef.current = false;
		return () => {
			mountedRef.current = false;
			if (
				dirtyRef.current &&
				!deletingRef.current &&
				noteRef.current &&
				noteRef.current.id === noteId
			) {
				const n = noteRef.current;
				dirtyRef.current = false;
				flushSaveNoteRef.current({
					id: n.id,
					space: n.space,
					path: n.path,
					content: draftRef.current,
				});
			}
		};
	}, [noteId]);

	useEffect(() => {
		if (renaming) renameInputRef.current?.focus();
	}, [renaming]);

	useEffect(() => {
		let cancelled = false;
		void overlap(async (ctx) => {
			try {
				const loaded = await api.plain.getNote({ id: noteId }, ctx);
				if (cancelled) return;
				setNote(loaded);
				noteRef.current = loaded;
				if (!dirtyRef.current) {
					setDraft(loaded.content);
					draftRef.current = loaded.content;
				}
				setRenameDraft(loaded.path);
				setError(null);
				setLoading(false);
			} catch (err) {
				if (cancelled) return;
				setError(err instanceof Error ? err.message : "Note not found");
				setLoading(false);
			}
		});
		return () => {
			cancelled = true;
		};
	}, [api, noteId, overlap, revision]);

	const persistContent = useCallback(
		async (initialContent: string) => {
			if (saveInFlightRef.current || !noteRef.current || deletingRef.current)
				return;
			saveInFlightRef.current = true;
			if (mountedRef.current) setSaving(true);
			await overlap(async (ctx) => {
				try {
					let nextContent = initialContent;
					while (true) {
						const currentNote = noteRef.current;
						if (!currentNote || deletingRef.current) break;
						const saved = await api.plain.saveNote(
							{
								id: currentNote.id,
								space: currentNote.space,
								path: currentNote.path,
								content: nextContent,
							},
							ctx,
						);
						if (!mountedRef.current || deletingRef.current) return;
						setNote(saved);
						noteRef.current = saved;
						// Only clear dirty if no newer edits arrived while this save was in flight.
						if (draftRef.current === nextContent) {
							setDirty(false);
							dirtyRef.current = false;
							setError(null);
							break;
						}
						setDirty(true);
						dirtyRef.current = true;
						nextContent = draftRef.current;
					}
				} catch (err) {
					if (!mountedRef.current) return;
					setError(err instanceof Error ? err.message : "Could not save note");
				} finally {
					saveInFlightRef.current = false;
					if (mountedRef.current) setSaving(false);
				}
			});
		},
		[api, overlap],
	);

	// Debounced autosave
	useEffect(() => {
		if (!dirty || !note) return;
		const timer = setTimeout(() => {
			void persistContent(draft);
		}, 650);
		return () => clearTimeout(timer);
	}, [dirty, draft, note, persistContent]);

	const scrollToAnchor = useCallback((anchor: string) => {
		const container = readerPaneRef.current;
		if (!container) return;
		const trimmed = anchor.trim();
		if (!trimmed) return;
		if (trimmed.startsWith("^")) {
			const key = trimmed.slice(1).toLowerCase();
			const el = container.querySelector<HTMLElement>(
				`[data-vault-block="${CSS.escape(key)}"]`,
			);
			el?.scrollIntoView({ behavior: "smooth", block: "center" });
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
		const headings = container.querySelectorAll<HTMLElement>(
			"h1, h2, h3, h4, h5, h6",
		);
		for (const h of headings) {
			if ((h.textContent ?? "").trim().toLowerCase() === want) {
				h.scrollIntoView({ behavior: "smooth", block: "start" });
				return;
			}
		}
	}, []);

	useEffect(() => {
		if (!pendingAnchor || !note || loading) return;
		const raf = requestAnimationFrame(() => {
			if (mode === "edit") {
				setMode("split");
				return;
			}
			scrollToAnchor(pendingAnchor);
			consumePendingAnchor();
		});
		return () => cancelAnimationFrame(raf);
	}, [
		consumePendingAnchor,
		loading,
		mode,
		note,
		pendingAnchor,
		scrollToAnchor,
	]);

	const updateProperty = (key: string, value: string | null) => {
		const next = updateFrontmatter(draftRef.current, { [key]: value });
		draftRef.current = next;
		dirtyRef.current = true;
		setDraft(next);
		setDirty(true);
		void persistContent(next);
	};

	const commitRename = async () => {
		if (!note) return;
		const trimmed = renameDraft.trim();
		if (!trimmed || trimmed === note.path) {
			setRenaming(false);
			return;
		}
		await overlap(async (ctx) => {
			try {
				const renamed = await api.plain.renameNote(
					{ id: note.id, path: trimmed, updateLinks: true },
					ctx,
				);
				noteRef.current = renamed;
				setNote(renamed);
				setRenameDraft(renamed.path);
				setRenaming(false);
				if (renamed.id !== note.id) {
					replace({ kind: "note", noteId: renamed.id });
				}
			} catch (err) {
				setError(err instanceof Error ? err.message : "Could not rename note");
			}
		});
	};

	const handleTogglePin = () => {
		if (!note) return;
		void overlap(async (ctx) => {
			await api.plain.togglePin({ id: note.id, pinned: !note.pinned }, ctx);
		});
	};

	const handleDelete = () => {
		if (!note || deletingRef.current) return;
		deletingRef.current = true;
		dirtyRef.current = false;
		setDirty(false);
		void overlap(async (ctx) => {
			try {
				await api.plain.deleteNote({ id: note.id }, ctx);
				go({ kind: "graph" });
			} catch (err) {
				deletingRef.current = false;
				if (mountedRef.current) {
					setError(
						err instanceof Error ? err.message : "Could not delete note",
					);
				}
			}
		});
	};

	const handleDownloadMd = () => {
		if (!note) return;
		const blob = new Blob([draft], { type: "text/markdown;charset=utf-8" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = note.path.split("/").pop() ?? "note.md";
		a.click();
		URL.revokeObjectURL(url);
	};

	// Fetch Blood Oxide diagnostics and unlinked mentions for this note
	useEffect(() => {
		let cancelled = false;
		void overlap(async (ctx) => {
			try {
				const [diagRes, unlinkedRes] = await Promise.all([
					api.plain.diagnose({ noteId }, ctx),
					api.plain.unlinkedMentions({ noteId }, ctx),
				]);
				if (cancelled) return;
				setDiagnostics(diagRes.diagnostics);
				setUnlinkedMentions(unlinkedRes.mentions);
			} catch {
				// Non-critical inspector data
			}
		});
		return () => {
			cancelled = true;
		};
	}, [api, noteId, overlap, revision]);

	// Fetch Blood Oxide completions (notes, #headings, ^blocks, natural daily dates) while typing `[[...`
	const suggestQuery = wikiSuggest?.query;
	useEffect(() => {
		if (suggestQuery === undefined) return;
		let cancelled = false;
		const timer = setTimeout(
			() => {
				void overlap(async (ctx) => {
					try {
						const res = await api.plain.complete(
							{
								query: suggestQuery,
								mode: "link",
								fromNoteId: noteId,
							},
							ctx,
						);
						if (!cancelled) setWikiCandidates(res.items.slice(0, 10));
					} catch {
						if (!cancelled) setWikiCandidates([]);
					}
				});
			},
			suggestQuery.length > 0 ? 70 : 0,
		);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [api, noteId, overlap, suggestQuery]);

	const resolveEmbed = useCallback<EmbedResolver>(
		(targetRaw, subpath, subpathKind, fromNoteId) =>
			new Promise((resolve, reject) => {
				void overlap(async (ctx) => {
					try {
						const res = await api.plain.embed(
							{
								fromNoteId: fromNoteId ?? noteId,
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
		[api, noteId, overlap],
	);

	const handleLinkMention = (mention: UnlinkedMention) => {
		void overlap(async (ctx) => {
			try {
				await api.plain.linkMention(
					{
						sourceNoteId: mention.sourceId,
						targetNoteId: noteId,
						line: mention.line,
						matchedText: mention.matchedText,
					},
					ctx,
				);
			} catch (err) {
				if (mountedRef.current) {
					setError(
						err instanceof Error ? err.message : "Could not link mention",
					);
				}
			}
		});
	};

	const headings = useMemo(() => extractHeadings(draft), [draft]);

	const applyWikiSuggestion = (insertText: string) => {
		if (!wikiSuggest) return;
		const currentDraft = draftRef.current;
		const before = currentDraft.slice(0, wikiSuggest.start);
		const after = currentDraft.slice(wikiSuggest.end);
		const inserted = `[[${insertText}]]`;
		const next = `${before}${inserted}${after}`;
		draftRef.current = next;
		dirtyRef.current = true;
		setDraft(next);
		setDirty(true);
		setWikiSuggest(null);
		setWikiCandidates([]);
		requestAnimationFrame(() => {
			const el = textareaRef.current;
			if (!el) return;
			const caret = before.length + inserted.length;
			el.focus();
			el.setSelectionRange(caret, caret);
		});
	};

	const handleEditorChange = (nextValue: string, caretPos: number) => {
		draftRef.current = nextValue;
		dirtyRef.current = true;
		setDraft(nextValue);
		setDirty(true);
		const prefix = nextValue.slice(Math.max(0, caretPos - 80), caretPos);
		const open = /\[\[([^\]\n]*)$/.exec(prefix);
		if (open) {
			const start = caretPos - open[0].length;
			setWikiSuggest({
				query: open[1] ?? "",
				start,
				end: caretPos,
				index: 0,
			});
		} else {
			setWikiSuggest(null);
		}
	};

	const handleEditorKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
			e.preventDefault();
			void persistContent(draft);
			return;
		}
		if (wikiSuggest && wikiCandidates.length > 0) {
			if (e.key === "ArrowDown") {
				e.preventDefault();
				setWikiSuggest((prev) =>
					prev
						? { ...prev, index: (prev.index + 1) % wikiCandidates.length }
						: null,
				);
				return;
			}
			if (e.key === "ArrowUp") {
				e.preventDefault();
				setWikiSuggest((prev) =>
					prev
						? {
								...prev,
								index:
									(prev.index - 1 + wikiCandidates.length) %
									wikiCandidates.length,
							}
						: null,
				);
				return;
			}
			if (e.key === "Enter" || e.key === "Tab") {
				e.preventDefault();
				const picked = wikiCandidates[wikiSuggest.index];
				if (picked) applyWikiSuggestion(picked.insertText);
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				setWikiSuggest(null);
			}
		}
	};

	if (loading && !note) {
		return <div className={styles["centerEmpty"]}>Loading note…</div>;
	}
	if (error && !note) {
		return (
			<div className={styles["centerEmpty"]}>
				<ErrorLine text={error} />
			</div>
		);
	}
	if (!note) return null;

	const extraProps = Object.entries(note.properties).filter(
		([k]) => !["type", "title", "description", "tags", "aliases"].includes(k),
	);

	return (
		<div className={styles["noteWorkspace"]}>
			<div className={styles["noteMain"]}>
				{/* Top bar */}
				<header className={styles["noteToolbar"]}>
					<div className={styles["breadcrumb"]}>
						<span
							className={styles["spaceTag"]}
							style={{ borderColor: colorForSpace(note.space) }}
						>
							<span
								className={styles["spaceDot"]}
								style={{ background: colorForSpace(note.space) }}
							/>
							{note.spaceName}
						</span>
						<span className={styles["crumbSep"]}>/</span>
						{renaming ? (
							<form
								className={styles["renameForm"]}
								onSubmit={(e) => {
									e.preventDefault();
									void commitRename();
								}}
							>
								<input
									aria-label="Note path"
									className={styles["renameInput"]}
									onChange={(e) => setRenameDraft(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === "Escape") setRenaming(false);
									}}
									ref={renameInputRef}
									value={renameDraft}
								/>
								<button
									aria-label={t("save")}
									className={styles["iconBtn"]}
									type="submit"
								>
									<CheckIcon />
								</button>
							</form>
						) : (
							<button
								className={styles["pathBtn"]}
								onClick={() => setRenaming(true)}
								title="Click to rename or move path"
								type="button"
							>
								{note.path}
							</button>
						)}
						<span className={styles["saveStatus"]}>
							{saving ? "Saving…" : dirty ? "Unsaved" : "Saved"}
						</span>
					</div>

					<div className={styles["toolbarRight"]}>
						<div className={styles["segmented"]}>
							{(
								[
									["read", VisibilityIcon, t("read")],
									["split", DockToRightIcon, t("split")],
									["edit", EditIcon, t("edit")],
								] as const
							).map(([m, Icon, label]) => (
								<button
									aria-label={label}
									aria-pressed={mode === m}
									className={styles["segBtn"]}
									data-active={mode === m ? "true" : undefined}
									key={m}
									onClick={() => setMode(m)}
									title={label}
									type="button"
								>
									<Icon />
									<span className={styles["segLabel"]}>{label}</span>
								</button>
							))}
						</div>

						<button
							aria-label={note.pinned ? t("unpin") : t("pin")}
							className={styles["iconBtn"]}
							data-active={note.pinned ? "true" : undefined}
							onClick={handleTogglePin}
							title={note.pinned ? t("unpin") : t("pin")}
							type="button"
						>
							{note.pinned ? <KeepOffIcon /> : <KeepIcon />}
						</button>
						<button
							aria-label="Export Markdown"
							className={styles["iconBtn"]}
							onClick={handleDownloadMd}
							title="Download .md"
							type="button"
						>
							<DownloadIcon />
						</button>
						<button
							aria-label="Open in Graph"
							className={styles["iconBtn"]}
							onClick={() => go({ kind: "graph" })}
							title="Open full Graph"
							type="button"
						>
							<LanIcon />
						</button>
						{confirmDelete ? (
							<div className={styles["confirmInline"]}>
								<button
									className={styles["dangerBtnSmall"]}
									onClick={handleDelete}
									type="button"
								>
									Confirm
								</button>
								<button
									className={styles["ghostBtnSmall"]}
									onClick={() => setConfirmDelete(false)}
									type="button"
								>
									{t("cancel")}
								</button>
							</div>
						) : (
							<button
								aria-label={t("delete")}
								className={styles["iconBtn"]}
								onClick={() => setConfirmDelete(true)}
								title={t("delete")}
								type="button"
							>
								<DeleteIcon />
							</button>
						)}
						<button
							aria-label="Toggle inspector"
							aria-pressed={inspectorOpen}
							className={styles["iconBtn"]}
							data-active={inspectorOpen ? "true" : undefined}
							onClick={() => setInspectorOpen((v) => !v)}
							title="Toggle backlinks & local graph"
							type="button"
						>
							<LinkIcon />
						</button>
					</div>
				</header>

				{error ? (
					<div className={styles["inlineError"]}>
						<ErrorLine text={error} />
					</div>
				) : null}

				{/* Obsidian Properties Bar */}
				<section className={styles["propertiesBox"]}>
					<button
						aria-expanded={propsOpen}
						className={styles["propertiesToggle"]}
						onClick={() => setPropsOpen((v) => !v)}
						type="button"
					>
						<span>{t("properties")}</span>
						<span className={styles["propsSummary"]}>
							{note.noteType ? (
								<span
									className={styles["typePill"]}
									style={{ borderColor: colorForType(note.noteType) }}
								>
									{note.noteType}
								</span>
							) : null}
							{note.tags.slice(0, 4).map((tg) => (
								<span className={styles["miniTag"]} key={tg}>
									#{tg}
								</span>
							))}
						</span>
					</button>
					{propsOpen ? (
						<div className={styles["propertiesGrid"]}>
							<label className={styles["propRow"]}>
								<span className={styles["propKey"]}>type</span>
								<input
									className={styles["propInput"]}
									defaultValue={note.noteType}
									key={`type-${note.id}-${note.noteType}`}
									onBlur={(e) => {
										if (e.target.value.trim() !== note.noteType) {
											updateProperty("type", e.target.value);
										}
									}}
									placeholder="concept, person, project, index…"
								/>
							</label>
							<label className={styles["propRow"]}>
								<span className={styles["propKey"]}>tags</span>
								<input
									className={styles["propInput"]}
									defaultValue={note.properties["tags"] ?? note.tags.join(", ")}
									key={`tags-${note.id}-${note.properties["tags"] ?? ""}`}
									onBlur={(e) => {
										const current =
											note.properties["tags"] ?? note.tags.join(", ");
										if (e.target.value.trim() !== current.trim()) {
											updateProperty("tags", e.target.value);
										}
									}}
									placeholder="tag1, tag2"
								/>
							</label>
							<label className={styles["propRow"]}>
								<span className={styles["propKey"]}>aliases</span>
								<input
									className={styles["propInput"]}
									defaultValue={note.aliases.join(", ")}
									key={`aliases-${note.id}-${note.aliases.join(",")}`}
									onBlur={(e) => {
										if (e.target.value.trim() !== note.aliases.join(", ")) {
											updateProperty("aliases", e.target.value);
										}
									}}
									placeholder="Alternate names for [[wikilinks]]"
								/>
							</label>
							<label className={styles["propRow"]}>
								<span className={styles["propKey"]}>description</span>
								<input
									className={styles["propInput"]}
									defaultValue={note.properties["description"] ?? ""}
									key={`desc-${note.id}-${note.properties["description"] ?? ""}`}
									onBlur={(e) => {
										if (
											e.target.value.trim() !==
											(note.properties["description"] ?? "")
										) {
											updateProperty("description", e.target.value);
										}
									}}
									placeholder="One-line summary"
								/>
							</label>
							{extraProps.map(([k, v]) => (
								<label className={styles["propRow"]} key={k}>
									<span className={styles["propKey"]}>{k}</span>
									<input
										className={styles["propInput"]}
										defaultValue={v}
										onBlur={(e) => {
											if (e.target.value.trim() !== v) {
												updateProperty(k, e.target.value);
											}
										}}
									/>
								</label>
							))}
							<form
								className={styles["addPropRow"]}
								onSubmit={(e) => {
									e.preventDefault();
									const k = newPropKey.trim().replace(/[^A-Za-z0-9_-]/g, "");
									if (!k || !newPropVal.trim()) return;
									updateProperty(k, newPropVal.trim());
									setNewPropKey("");
									setNewPropVal("");
								}}
							>
								<input
									className={styles["propKeyInput"]}
									onChange={(e) => setNewPropKey(e.target.value)}
									placeholder="+ property"
									value={newPropKey}
								/>
								<input
									className={styles["propInput"]}
									onChange={(e) => setNewPropVal(e.target.value)}
									placeholder="value"
									value={newPropVal}
								/>
								{newPropKey.trim() && newPropVal.trim() ? (
									<button className={styles["ghostBtnSmall"]} type="submit">
										Add
									</button>
								) : null}
							</form>
						</div>
					) : null}
				</section>

				{/* Editor / Reader Stage */}
				<div className={styles["noteBodyStage"]} data-mode={mode}>
					{mode === "edit" || mode === "split" ? (
						<div className={styles["editorPane"]}>
							<textarea
								aria-label="Note markdown editor"
								className={styles["markdownEditor"]}
								onChange={(e) =>
									handleEditorChange(e.target.value, e.target.selectionStart)
								}
								onKeyDown={handleEditorKeyDown}
								placeholder="Write markdown… type [[ to link another note or #tag to categorize."
								ref={textareaRef}
								spellCheck
								value={draft}
							/>
							{wikiSuggest && wikiCandidates.length > 0 ? (
								<div className={styles["wikiAutocomplete"]}>
									{wikiCandidates.map((cand, idx) => (
										<button
											className={styles["wikiOption"]}
											data-active={
												idx === wikiSuggest.index ? "true" : undefined
											}
											key={`${cand.kind}-${cand.insertText}-${idx}`}
											onMouseDown={(e) => {
												e.preventDefault();
												applyWikiSuggestion(cand.insertText);
											}}
											type="button"
										>
											<span className={styles["wikiOptionTop"]}>
												<span>{cand.label}</span>
												<span className={styles["completionBadge"]}>
													{cand.kind}
												</span>
											</span>
											<span className={styles["wikiOptionMeta"]}>
												{cand.spaceName} · {cand.detail}
											</span>
										</button>
									))}
								</div>
							) : null}
						</div>
					) : null}

					{mode === "read" || mode === "split" ? (
						<div className={styles["readerPane"]} ref={readerPaneRef}>
							<MarkdownView
								content={draft}
								onOpenLink={(raw, targetId, subpath, fromId) => {
									if (!raw && subpath) {
										if (fromId && fromId !== note.id) {
											openNote(fromId, subpath);
										} else {
											scrollToAnchor(subpath);
										}
										return;
									}
									if (targetId) {
										if (targetId === note.id && subpath) {
											scrollToAnchor(subpath);
										} else {
											openNote(targetId, subpath);
										}
										return;
									}
									void openOrCreateLink(
										raw,
										{ id: fromId ?? note.id, space: note.space },
										subpath,
									);
								}}
								onSelectTag={(tg) => setTagFilter(tg)}
								outgoing={note.outgoing}
								resolveEmbed={resolveEmbed}
							/>
						</div>
					) : null}
				</div>
			</div>

			{/* Right Inspector: Local Graph, Backlinks, Outgoing Links, Outline */}
			{inspectorOpen ? (
				<aside className={styles["inspector"]}>
					<div className={styles["inspectorSection"]}>
						<div className={styles["inspectorHeader"]}>
							<span>{t("localGraph")}</span>
							<div className={styles["depthToggle"]}>
								{([1, 2] as const).map((d) => (
									<button
										className={styles["miniPill"]}
										data-active={localDepth === d ? "true" : undefined}
										key={d}
										onClick={() => setLocalDepth(d)}
										type="button"
									>
										{d} hop
									</button>
								))}
							</div>
						</div>
						<div className={styles["localGraphBox"]}>
							<GraphCanvas
								centerNoteId={note.id}
								compact
								depth={localDepth}
								onOpenNote={openNote}
								onCreateGhost={(label) =>
									void openOrCreateLink(label, {
										id: note.id,
										space: note.space,
									})
								}
							/>
						</div>
					</div>

					<div className={styles["inspectorSection"]}>
						<div className={styles["inspectorHeader"]}>
							<span>
								{t("backlinks")} ({note.backlinks.length})
							</span>
						</div>
						{note.backlinks.length === 0 ? (
							<div className={styles["mutedLine"]}>{t("emptyBacklinks")}</div>
						) : (
							<div className={styles["linkList"]}>
								{note.backlinks.map((bl) => (
									<button
										className={styles["backlinkCard"]}
										key={`${bl.sourceId}-${bl.context}`}
										onClick={() => openNote(bl.sourceId)}
										type="button"
									>
										<div className={styles["backlinkTop"]}>
											<span className={styles["backlinkTitle"]}>
												{bl.sourceTitle}
											</span>
											<span className={styles["backlinkSpace"]}>
												{bl.sourceSpaceName}
											</span>
										</div>
										{bl.context ? (
											<div className={styles["backlinkContext"]}>
												{bl.context}
											</div>
										) : null}
									</button>
								))}
							</div>
						)}
					</div>

					<div className={styles["inspectorSection"]}>
						<div className={styles["inspectorHeader"]}>
							<span>
								{t("outgoingLinks")} ({note.outgoing.length})
							</span>
						</div>
						{note.outgoing.length === 0 ? (
							<div className={styles["mutedLine"]}>{t("emptyOutgoing")}</div>
						) : (
							<div className={styles["linkList"]}>
								{note.outgoing.map((out, idx) => (
									<button
										className={styles["outgoingRow"]}
										key={`${out.targetRaw}-${idx}`}
										onClick={() => {
											if (out.targetId) openNote(out.targetId);
											else
												void openOrCreateLink(out.targetRaw, {
													id: note.id,
													space: note.space,
												});
										}}
										type="button"
									>
										<span
											className={
												out.resolved
													? styles["outgoingDot"]
													: styles["outgoingDotGhost"]
											}
										/>
										<span className={styles["outgoingTitle"]}>
											{out.targetTitle}
										</span>
										{!out.resolved ? (
											<span className={styles["createHint"]}>+ create</span>
										) : null}
									</button>
								))}
							</div>
						)}
					</div>

					{diagnostics.length > 0 ? (
						<div className={styles["inspectorSection"]}>
							<div className={styles["inspectorHeader"]}>
								<span>Diagnostics ({diagnostics.length})</span>
							</div>
							<div className={styles["linkList"]}>
								{diagnostics.map((d, idx) => (
									<button
										className={styles["diagRow"]}
										key={`${d.kind}-${d.line}-${idx}`}
										onClick={() => {
											if (d.kind === "unresolved_note") {
												const cleanTarget = d.targetRaw
													.split("|")[0]!
													.split("#")[0]!
													.trim();
												void openOrCreateLink(cleanTarget, {
													id: note.id,
													space: note.space,
												});
											} else if (d.targetNoteId) {
												openNote(d.targetNoteId);
											}
										}}
										type="button"
									>
										<span className={styles["diagLine"]}>L{d.line}</span>
										<span className={styles["diagMsg"]}>{d.message}</span>
									</button>
								))}
							</div>
						</div>
					) : null}

					{unlinkedMentions.length > 0 ? (
						<div className={styles["inspectorSection"]}>
							<div className={styles["inspectorHeader"]}>
								<span>Unlinked mentions ({unlinkedMentions.length})</span>
							</div>
							<div className={styles["linkList"]}>
								{unlinkedMentions.map((m, idx) => (
									<div
										className={styles["unlinkedCard"]}
										key={`${m.sourceId}-${m.line}-${idx}`}
									>
										<div className={styles["backlinkTop"]}>
											<button
												className={styles["unlinkedTitleBtn"]}
												onClick={() => openNote(m.sourceId)}
												type="button"
											>
												{m.sourceTitle}
											</button>
											<button
												className={styles["linkActionBtn"]}
												onClick={() => handleLinkMention(m)}
												title={`Wrap "${m.matchedText}" in [[${note.title}]]`}
												type="button"
											>
												Link
											</button>
										</div>
										<div className={styles["backlinkContext"]}>
											L{m.line}: {m.context}
										</div>
									</div>
								))}
							</div>
						</div>
					) : null}

					<div className={styles["inspectorSection"]}>
						<div className={styles["inspectorHeader"]}>
							<span>{t("outline")}</span>
						</div>
						{headings.length === 0 ? (
							<div className={styles["mutedLine"]}>{t("emptyOutline")}</div>
						) : (
							<nav className={styles["outlineList"]}>
								{headings.map((h) => (
									<a
										className={styles["outlineLink"]}
										href={`#${h.slug}`}
										key={h.slug}
										style={{ paddingInlineStart: `${(h.level - 1) * 10}px` }}
									>
										{h.text}
									</a>
								))}
							</nav>
						)}
					</div>
				</aside>
			) : null}
		</div>
	);
}
