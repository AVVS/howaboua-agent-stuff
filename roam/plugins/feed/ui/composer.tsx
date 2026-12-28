import { Button, Input, Switch } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	CloseIcon,
	ErrorLine,
	ImageIcon,
	PublicIcon,
	useAction,
	useMessages,
	usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import {
	type ChangeEvent,
	type ClipboardEvent,
	type DragEvent,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type LinkAttachment,
	MAX_MEDIA_PER_POST,
	MAX_POST_TEXT,
	type MediaRef,
	type PollSpec,
	type Post,
} from "../contract.ts";
import { messages } from "../messages.ts";
import { ActorAvatar } from "./avatar.tsx";
import { useFeed } from "./context.tsx";
import { readFileAsBase64 } from "./format.ts";
import { PollIcon } from "./icons.tsx";
import { LinkPreviewCard } from "./link-preview.tsx";
import { webMessages } from "./messages.ts";
import styles from "./composer.module.css";
import { FeedDraftSlot } from "./slots.ts";
import { TipIconButton } from "./tooltip-button.tsx";

type DraftMedia = {
	readonly ref: MediaRef;
	readonly previewUrl: string;
};

const COMPOSER_URL_RE = /https?:\/\/[^\s<>()[\]{}"'`]+/i;

function extractComposerUrl(text: string): string | null {
	const match = COMPOSER_URL_RE.exec(text);
	if (!match) return null;
	const cleaned = match[0].replace(/[.,!?;:]+$/g, "");
	try {
		const parsed = new URL(cleaned);
		return parsed.protocol === "http:" || parsed.protocol === "https:"
			? parsed.toString()
			: null;
	} catch {
		return null;
	}
}

function findMentionQuery(
	text: string,
	caret: number,
): { readonly start: number; readonly query: string } | null {
	const before = text.slice(0, caret);
	const match = /(^|[\s([{"'])@([a-zA-Z0-9._-]{0,32})$/.exec(before);
	if (!match) return null;
	const query = match[2] ?? "";
	return { start: before.length - query.length - 1, query };
}

export function Composer({
	workspace = null,
	replyTo,
	quoteOf,
	persistDraft = false,
	compact = false,
	placeholder,
	onPosted,
}: {
	readonly workspace?: WorkspaceId | null;
	readonly replyTo?: Post;
	readonly quoteOf?: Post;
	readonly persistDraft?: boolean;
	readonly compact?: boolean;
	readonly placeholder?: string;
	readonly onPosted?: (post: Post) => void;
}) {
	const { t } = useMessages(webMessages);
	const { t: coreT } = useMessages(messages);
	const { api, apiHeld, directory, meActorId, personName, notifyChanged } =
		useFeed();
	const submitAction = useAction(apiHeld);
	const uploadAction = useAction(apiHeld);
	const unfurlAction = useAction(apiHeld);

	const [storedDraft, setStoredDraft] = usePageSlot(
		FeedDraftSlot,
		persistDraft ? "global" : "ephemeral",
	);
	const [localText, setLocalText] = useState("");
	const text = persistDraft ? storedDraft : localText;
	const setText = persistDraft ? setStoredDraft : setLocalText;

	const [media, setMedia] = useState<DraftMedia[]>([]);
	const [pollOpen, setPollOpen] = useState(false);
	const [pollQuestion, setPollQuestion] = useState("");
	const [pollOptions, setPollOptions] = useState<string[]>(["", ""]);
	const [pollMulti, setPollMulti] = useState(false);

	const [scopeGlobal, setScopeGlobal] = useState(workspace === null);
	const [caret, setCaret] = useState(0);
	const [dragging, setDragging] = useState(false);
	const [expanded, setExpanded] = useState(!compact);
	const [linkPreview, setLinkPreview] = useState<{
		readonly sourceUrl: string;
		readonly attachment: LinkAttachment;
	} | null>(null);
	const [dismissedUrls, setDismissedUrls] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const [unfurlingUrl, setUnfurlingUrl] = useState<string | null>(null);
	const unfurlSeq = useRef(0);
	const dragDepthRef = useRef(0);
	const isExpanded =
		expanded ||
		text.length > 0 ||
		media.length > 0 ||
		pollOpen ||
		Boolean(linkPreview) ||
		Boolean(quoteOf);

	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const mediaRef = useRef<DraftMedia[]>(media);
	useEffect(() => {
		mediaRef.current = media;
	}, [media]);
	useEffect(() => {
		return () => {
			for (const item of mediaRef.current) URL.revokeObjectURL(item.previewUrl);
		};
	}, []);

	const meActor = useMemo(
		() =>
			directory.actors.find((actor) => actor.id === meActorId) ?? {
				id: meActorId ?? "me",
				kind: "person" as const,
				name: personName ?? "You",
				face: "",
			},
		[directory.actors, meActorId, personName],
	);

	const mention = useMemo(() => findMentionQuery(text, caret), [text, caret]);
	const mentionOpen = mention !== null;
	const { reload: reloadDirectory } = directory;
	useEffect(() => {
		if (mentionOpen) reloadDirectory();
	}, [mentionOpen, reloadDirectory]);

	const mentionSuggestions = useMemo(() => {
		if (!mention) return [];
		const q = mention.query.toLowerCase();
		return directory.actors
			.filter(
				(actor) =>
					!q ||
					actor.handle.toLowerCase().includes(q) ||
					actor.name.toLowerCase().includes(q),
			)
			.sort((a, b) => {
				const aMe = a.id === meActorId ? 1 : 0;
				const bMe = b.id === meActorId ? 1 : 0;
				return aMe - bMe;
			});
	}, [directory.actors, meActorId, mention]);

	const insertMention = (handle: string) => {
		if (!mention) return;
		const next = `${text.slice(0, mention.start)}@${handle} ${text.slice(caret)}`;
		setText(next);
		const nextCaret = mention.start + handle.length + 2;
		setCaret(nextCaret);
		requestAnimationFrame(() => {
			textareaRef.current?.focus();
			textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
		});
	};

	const uploadFiles = async (incoming: readonly File[]) => {
		const valid = incoming.filter(
			(file) =>
				!file.type ||
				file.type.startsWith("image/") ||
				file.type.startsWith("video/") ||
				file.type.startsWith("audio/"),
		);
		if (valid.length === 0) return;
		setExpanded(true);
		const remaining = MAX_MEDIA_PER_POST - mediaRef.current.length;
		for (const file of valid.slice(0, Math.max(0, remaining))) {
			const res = await uploadAction.overlap(async (ctx) => {
				const dataBase64 = await readFileAsBase64(file);
				const ref = await api.uploadMedia(
					{ mime: file.type || "image/png", alt: "", dataBase64 },
					ctx,
				);
				return { ref, previewUrl: URL.createObjectURL(file) };
			});
			if (res.kind === "done") {
				setMedia((prev) => [...prev, res.value]);
			}
		}
	};

	const handleFiles = async (event: ChangeEvent<HTMLInputElement>) => {
		const files: File[] = event.target.files
			? Array.from(event.target.files)
			: [];
		event.target.value = "";
		await uploadFiles(files);
	};

	const hasDraggedFiles = (event: DragEvent) =>
		Array.from(event.dataTransfer.types).includes("Files");

	const handleDragEnter = (event: DragEvent) => {
		if (!hasDraggedFiles(event)) return;
		event.preventDefault();
		dragDepthRef.current += 1;
		setDragging(true);
	};

	const handleDragOver = (event: DragEvent) => {
		if (!hasDraggedFiles(event)) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = "copy";
	};

	const handleDragLeave = (event: DragEvent) => {
		if (!hasDraggedFiles(event)) return;
		event.preventDefault();
		dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
		if (dragDepthRef.current === 0) setDragging(false);
	};

	const handleDrop = (event: DragEvent) => {
		if (!hasDraggedFiles(event)) return;
		event.preventDefault();
		dragDepthRef.current = 0;
		setDragging(false);
		const files = Array.from(event.dataTransfer.files);
		if (files.length > 0) void uploadFiles(files);
	};

	const handlePaste = (event: ClipboardEvent) => {
		const items = Array.from(event.clipboardData.items);
		const files = items
			.filter((item) => item.kind === "file")
			.map((item) => item.getAsFile())
			.filter((file): file is File => file !== null);
		if (files.length === 0) return;
		event.preventDefault();
		void uploadFiles(files);
	};

	const removeMedia = (id: string) => {
		setMedia((prev) => {
			const target = prev.find((item) => item.ref.id === id);
			if (target) URL.revokeObjectURL(target.previewUrl);
			return prev.filter((item) => item.ref.id !== id);
		});
	};

	const updateAlt = (id: string, alt: string) => {
		setMedia((prev) =>
			prev.map((item) =>
				item.ref.id === id ? { ...item, ref: { ...item.ref, alt } } : item,
			),
		);
	};

	const builtPoll = useMemo((): PollSpec | null => {
		if (!pollOpen) return null;
		const cleanOptions = pollOptions
			.map((label) => label.trim())
			.filter(Boolean);
		if (cleanOptions.length < 2) return null;
		return {
			...(pollQuestion.trim() ? { question: pollQuestion.trim() } : {}),
			options: cleanOptions.map((label, idx) => ({
				id: `opt-${idx + 1}`,
				label,
			})),
			multi: pollMulti,
		};
	}, [pollOpen, pollQuestion, pollOptions, pollMulti]);

	const detectedUrl = useMemo(() => extractComposerUrl(text), [text]);
	const activePreview =
		detectedUrl &&
		!dismissedUrls.has(detectedUrl) &&
		linkPreview?.sourceUrl === detectedUrl
			? linkPreview
			: null;
	const showUnfurlLoading =
		Boolean(detectedUrl) &&
		!dismissedUrls.has(detectedUrl!) &&
		!activePreview &&
		unfurlingUrl === detectedUrl;

	useEffect(() => {
		if (!detectedUrl || dismissedUrls.has(detectedUrl)) return;
		if (linkPreview?.sourceUrl === detectedUrl) return;
		const seq = ++unfurlSeq.current;
		const timer = window.setTimeout(() => {
			setUnfurlingUrl(detectedUrl);
			void unfurlAction
				.overlap((ctx) => api.unfurl({ url: detectedUrl }, ctx))
				.then((res) => {
					if (unfurlSeq.current !== seq) return;
					setUnfurlingUrl(null);
					if (res.kind === "done" && res.value?.preview) {
						setLinkPreview({
							sourceUrl: detectedUrl,
							attachment: res.value,
						});
					}
				});
		}, 350);
		return () => window.clearTimeout(timer);
	}, [api, detectedUrl, dismissedUrls, linkPreview?.sourceUrl, unfurlAction]);

	const canSubmit =
		!submitAction.pending &&
		!uploadAction.pending &&
		(text.trim().length > 0 || media.length > 0 || builtPoll !== null);

	const submit = async () => {
		if (!canSubmit) return;
		const skipUnfurl = Boolean(detectedUrl && dismissedUrls.has(detectedUrl));
		const res = await submitAction.run((ctx) =>
			api.compose(
				{
					text: text.trim(),
					workspace: scopeGlobal ? null : workspace,
					...(replyTo ? { replyTo: replyTo.id } : {}),
					...(quoteOf ? { quoteOf: quoteOf.id } : {}),
					...(media.length > 0 ? { media: media.map((m) => m.ref) } : {}),
					...(builtPoll ? { poll: builtPoll } : {}),
					...(activePreview ? { links: [activePreview.attachment] } : {}),
					...(skipUnfurl ? { skipUnfurl: true } : {}),
				},
				ctx,
			),
		);
		if (res.kind === "done") {
			for (const item of media) URL.revokeObjectURL(item.previewUrl);
			setText("");
			setMedia([]);
			setLinkPreview(null);
			setDismissedUrls(new Set());
			setUnfurlingUrl(null);
			setPollOpen(false);
			setPollQuestion("");
			setPollOptions(["", ""]);
			setPollMulti(false);
			notifyChanged();
			onPosted?.(res.value);
		}
	};

	const remainingChars = MAX_POST_TEXT - text.length;

	return (
		<div
			className={styles["composer"]}
			data-compact={!isExpanded || undefined}
			data-dragging={dragging || undefined}
			onDragEnter={handleDragEnter}
			onDragLeave={handleDragLeave}
			onDragOver={handleDragOver}
			onDrop={handleDrop}
			onPaste={handlePaste}
		>
			<div className={styles["composerAvatar"]}>
				<ActorAvatar actor={meActor} size={40} />
			</div>

			<div className={styles["composerBody"]}>
				{replyTo && isExpanded ? (
					<div className={styles["replyContext"]}>
						{t("replyingTo", replyTo.author.handle)}
					</div>
				) : null}

				<div className={styles["inlineRow"]}>
					<div className={styles["textareaWrap"]}>
						<textarea
							aria-label={
								placeholder ??
								(replyTo
									? t("replyPlaceholder")
									: quoteOf
										? t("quotePlaceholder")
										: t("composerPlaceholder"))
							}
							className={styles["textarea"]}
							data-compact={!isExpanded || undefined}
							maxLength={MAX_POST_TEXT}
							onChange={(event) => {
								const value = event.currentTarget.value;
								setText(value);
								setCaret(event.currentTarget.selectionStart ?? value.length);
							}}
							onClick={(event) =>
								setCaret(event.currentTarget.selectionStart ?? text.length)
							}
							onFocus={() => setExpanded(true)}
							onKeyDown={(event) => {
								if (
									(event.metaKey || event.ctrlKey) &&
									event.key === "Enter" &&
									!event.nativeEvent.isComposing
								) {
									event.preventDefault();
									void submit();
								}
							}}
							onKeyUp={(event) =>
								setCaret(event.currentTarget.selectionStart ?? text.length)
							}
							placeholder={
								placeholder ??
								(replyTo
									? t("replyPlaceholder")
									: quoteOf
										? t("quotePlaceholder")
										: t("composerPlaceholder"))
							}
							ref={textareaRef}
							rows={isExpanded ? 2 : 1}
							value={text}
						/>

						{mentionSuggestions.length > 0 ? (
							<div className={styles["mentionPopover"]}>
								{mentionSuggestions.map((actor) => (
									<button
										className={styles["mentionItem"]}
										key={actor.id}
										onClick={() => insertMention(actor.handle)}
										type="button"
									>
										<ActorAvatar actor={actor} size={24} />
										<span className={styles["mentionName"]}>{actor.name}</span>
										<span className={styles["mentionHandle"]}>
											@{actor.handle}
										</span>
									</button>
								))}
							</div>
						) : null}
					</div>

					{!isExpanded ? (
						<button
							className={styles["submitPill"]}
							disabled={!canSubmit}
							onClick={() => void submit()}
							type="button"
						>
							{replyTo ? coreT("reply") : coreT("post")}
						</button>
					) : null}
				</div>

				{activePreview?.attachment.preview ? (
					<LinkPreviewCard
						onDismiss={() => {
							setDismissedUrls((prev) => {
								const next = new Set(prev);
								next.add(activePreview.sourceUrl);
								return next;
							});
							setLinkPreview(null);
						}}
						preview={activePreview.attachment.preview}
					/>
				) : showUnfurlLoading ? (
					<div className={styles["unfurlLoading"]}>{t("loading")}</div>
				) : null}

				{media.length > 0 ? (
					<div className={styles["mediaPreviews"]}>
						{media.map((item) => (
							<div className={styles["mediaPreviewItem"]} key={item.ref.id}>
								<img
									alt={item.ref.alt}
									className={styles["mediaPreviewImg"]}
									src={item.previewUrl}
								/>
								<TipIconButton
									className={styles["mediaRemoveBtn"]}
									label={t("removeImage")}
									onClick={() => removeMedia(item.ref.id)}
								>
									<CloseIcon />
								</TipIconButton>
								<Input
									aria-label={t("altText")}
									className={styles["altInput"]}
									onChange={(event) =>
										updateAlt(item.ref.id, event.currentTarget.value)
									}
									placeholder={t("altText")}
									value={item.ref.alt}
								/>
							</div>
						))}
					</div>
				) : null}

				{pollOpen ? (
					<div className={styles["attachmentBox"]}>
						<div className={styles["attachmentHead"]}>
							<Input
								aria-label={t("pollQuestion")}
								onChange={(event) => setPollQuestion(event.currentTarget.value)}
								placeholder={t("pollQuestion")}
								value={pollQuestion}
							/>
							<TipIconButton
								label={t("removePoll")}
								onClick={() => setPollOpen(false)}
							>
								<CloseIcon />
							</TipIconButton>
						</div>
						{pollOptions.map((opt, idx) => (
							<Input
								aria-label={t("pollOption", idx + 1)}
								key={idx}
								onChange={(event) => {
									const next = [...pollOptions];
									next[idx] = event.currentTarget.value;
									setPollOptions(next);
								}}
								placeholder={t("pollOption", idx + 1)}
								value={opt}
							/>
						))}
						<div className={styles["pollControls"]}>
							{pollOptions.length < 4 ? (
								<Button
									density="compact"
									hierarchy="tertiary"
									iconStart={<AddIcon />}
									onClick={() => setPollOptions((prev) => [...prev, ""])}
								>
									{t("addOption")}
								</Button>
							) : (
								<span />
							)}
							<label className={styles["switchLabel"]}>
								<span>{t("multiSelect")}</span>
								<Switch.Root checked={pollMulti} onCheckedChange={setPollMulti}>
									<Switch.Thumb />
								</Switch.Root>
							</label>
						</div>
					</div>
				) : null}

				{quoteOf ? (
					<div className={styles["quotePreview"]}>
						<span className={styles["mentionName"]}>{quoteOf.author.name}</span>
						<span className={styles["mentionHandle"]}>
							@{quoteOf.author.handle}
						</span>
						<div className={styles["quotePreviewText"]}>{quoteOf.text}</div>
					</div>
				) : null}

				{isExpanded ? (
					<div className={styles["toolbar"]}>
						<div className={styles["tools"]}>
							<input
								accept="image/*,video/*,audio/*"
								className={styles["hiddenInput"]}
								multiple
								onChange={(event) => void handleFiles(event)}
								ref={fileInputRef}
								type="file"
							/>
							<TipIconButton
								className={styles["toolBtn"]}
								disabled={
									media.length >= MAX_MEDIA_PER_POST || uploadAction.pending
								}
								label={t("attachImage")}
								onClick={() => fileInputRef.current?.click()}
							>
								<ImageIcon />
							</TipIconButton>
							<TipIconButton
								aria-pressed={pollOpen}
								className={styles["toolBtn"]}
								label={t("addPoll")}
								onClick={() => setPollOpen((v) => !v)}
							>
								<PollIcon />
							</TipIconButton>
							{workspace ? (
								<button
									className={styles["scopePill"]}
									onClick={() => setScopeGlobal((v) => !v)}
									type="button"
								>
									<PublicIcon />
									<span>
										{scopeGlobal ? t("scopeGlobal") : t("scopeProject")}
									</span>
								</button>
							) : null}
						</div>

						<div className={styles["submitGroup"]}>
							{remainingChars <= 400 ? (
								<span
									className={styles["charCount"]}
									data-low={remainingChars <= 50 || undefined}
								>
									{t("charRemaining", remainingChars)}
								</span>
							) : null}
							<button
								className={styles["submitPill"]}
								disabled={!canSubmit}
								onClick={() => void submit()}
								type="button"
							>
								{replyTo ? coreT("reply") : coreT("post")}
							</button>
						</div>
					</div>
				) : null}

				{submitAction.error ? <ErrorLine text={submitAction.error} /> : null}
				{uploadAction.error ? <ErrorLine text={uploadAction.error} /> : null}
			</div>
		</div>
	);
}
