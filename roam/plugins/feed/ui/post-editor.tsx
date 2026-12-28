import {
	ErrorLine,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useMemo, useRef, useState } from "react";
import { type Actor, MAX_POST_TEXT, type Post } from "../contract.ts";
import { ActorAvatar } from "./avatar.tsx";
import composerStyles from "./composer.module.css";
import { useFeed } from "./context.tsx";
import {
	extractMentionHandles,
	findMentionQuery,
	MentionTextarea,
} from "./mention-textarea.tsx";
import { webMessages } from "./messages.ts";
import styles from "./post.module.css";

export function PostEditor({
	post,
	onCancel,
	onSaved,
}: {
	readonly post: Post;
	readonly onCancel: () => void;
	readonly onSaved: (updated: Post) => void;
}) {
	const { t } = useMessages(webMessages);
	const { api, apiHeld, directory, meActorId, notifyChanged } = useFeed();
	const saveAction = useAction(apiHeld);

	const [text, setText] = useState(post.text);
	const [caret, setCaret] = useState(post.text.length);
	const [mentionIndex, setMentionIndex] = useState(0);
	const [dismissedMentionAt, setDismissedMentionAt] = useState<number | null>(
		null,
	);
	const [pickedMentions, setPickedMentions] = useState<
		readonly { readonly handle: string; readonly actorId: string }[]
	>([]);
	const textareaRef = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		const el = textareaRef.current;
		if (!el) return;
		el.focus();
		el.setSelectionRange(el.value.length, el.value.length);
	}, []);

	const knownHandles = useMemo(
		() => new Set(directory.actors.map((actor) => actor.handle.toLowerCase())),
		[directory.actors],
	);

	const mention = useMemo(() => findMentionQuery(text, caret), [text, caret]);
	const mentionDismissed =
		mention !== null && dismissedMentionAt === mention.start;
	const mentionOpen = mention !== null && !mentionDismissed;
	const { reload: reloadDirectory } = directory;
	useEffect(() => {
		if (mentionOpen) reloadDirectory();
	}, [mentionOpen, reloadDirectory]);

	const mentionSuggestions = useMemo(() => {
		if (!mention || mentionDismissed) return [];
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
	}, [directory.actors, meActorId, mention, mentionDismissed]);

	const collidingMentionHandles = useMemo(() => {
		const counts = new Map<string, number>();
		for (const actor of mentionSuggestions) {
			const h = actor.handle.toLowerCase();
			counts.set(h, (counts.get(h) ?? 0) + 1);
		}
		return new Set(
			[...counts.entries()].filter(([, n]) => n > 1).map(([h]) => h),
		);
	}, [mentionSuggestions]);

	const activeMentionIndex =
		mentionSuggestions.length > 0
			? Math.min(mentionIndex, mentionSuggestions.length - 1)
			: 0;

	const insertMention = (actor: Actor) => {
		if (!mention) return;
		const handle = actor.handle;
		const handleLower = handle.toLowerCase();
		const beforeMention = `${text.slice(0, mention.start)}${text.slice(caret)}`;
		const alreadyPresent =
			extractMentionHandles(beforeMention).has(handleLower);
		const next = `${text.slice(0, mention.start)}@${handle} ${text.slice(caret)}`;
		setText(next);
		setPickedMentions((prev) => {
			const base = alreadyPresent
				? prev
				: prev.filter((item) => item.handle !== handleLower);
			if (
				base.some(
					(item) => item.handle === handleLower && item.actorId === actor.id,
				)
			) {
				return base;
			}
			return [...base, { handle: handleLower, actorId: actor.id }];
		});
		const nextCaret = mention.start + handle.length + 2;
		setCaret(nextCaret);
		setMentionIndex(0);
		setDismissedMentionAt(null);
		requestAnimationFrame(() => {
			textareaRef.current?.focus();
			textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
		});
	};

	const trimmed = text.trim();
	const hasAttachment =
		post.media.length > 0 ||
		Boolean(post.poll) ||
		Boolean(post.card) ||
		Boolean(post.quoteOf);
	const changed = trimmed !== post.text.trim();
	const canSave =
		!saveAction.pending && changed && (trimmed.length > 0 || hasAttachment);
	const remainingChars = MAX_POST_TEXT - text.length;

	const save = async () => {
		if (!canSave) return;
		const activeHandles = extractMentionHandles(trimmed);
		const mentionedActorIds = [
			...new Set(
				pickedMentions
					.filter((item) => activeHandles.has(item.handle))
					.map((item) => item.actorId),
			),
		];
		const res = await saveAction.run((ctx) =>
			api.editPost(
				{
					postId: post.id,
					text: trimmed,
					...(mentionedActorIds.length > 0 ? { mentionedActorIds } : {}),
				},
				ctx,
			),
		);
		if (res.kind === "done") {
			notifyChanged();
			onSaved(res.value);
		}
	};

	return (
		<div className={styles["editBox"]}>
			<div className={composerStyles["textareaWrap"]}>
				<MentionTextarea
					ariaLabel={t("edit")}
					compact
					knownHandles={knownHandles}
					maxLength={MAX_POST_TEXT}
					onChange={(event) => {
						const value = event.currentTarget.value;
						setText(value);
						setCaret(event.currentTarget.selectionStart ?? value.length);
						setMentionIndex(0);
						setDismissedMentionAt(null);
					}}
					onClick={(event) =>
						setCaret(event.currentTarget.selectionStart ?? text.length)
					}
					onFocus={() => {}}
					onKeyDown={(event) => {
						if (
							mentionSuggestions.length > 0 &&
							!event.nativeEvent.isComposing
						) {
							if (event.key === "ArrowDown") {
								event.preventDefault();
								setMentionIndex((i) => (i + 1) % mentionSuggestions.length);
								return;
							}
							if (event.key === "ArrowUp") {
								event.preventDefault();
								setMentionIndex(
									(i) =>
										(i - 1 + mentionSuggestions.length) %
										mentionSuggestions.length,
								);
								return;
							}
							if (
								(event.key === "Enter" && !event.metaKey && !event.ctrlKey) ||
								event.key === "Tab"
							) {
								const picked = mentionSuggestions[activeMentionIndex];
								if (picked) {
									event.preventDefault();
									insertMention(picked);
									return;
								}
							}
							if (event.key === "Escape" && mention) {
								event.preventDefault();
								setDismissedMentionAt(mention.start);
								return;
							}
						}
						if (event.key === "Escape" && !event.nativeEvent.isComposing) {
							event.preventDefault();
							onCancel();
							return;
						}
						if (
							(event.metaKey || event.ctrlKey) &&
							event.key === "Enter" &&
							!event.nativeEvent.isComposing
						) {
							event.preventDefault();
							void save();
						}
					}}
					onKeyUp={(event) =>
						setCaret(event.currentTarget.selectionStart ?? text.length)
					}
					placeholder={t("composerPlaceholder")}
					textareaRef={textareaRef}
					value={text}
				/>

				{mentionSuggestions.length > 0 ? (
					<div className={composerStyles["mentionPopover"]}>
						{mentionSuggestions.map((actor, idx) => (
							<button
								className={composerStyles["mentionItem"]}
								data-active={idx === activeMentionIndex || undefined}
								key={actor.id}
								onClick={() => insertMention(actor)}
								onMouseDown={(event) => event.preventDefault()}
								onMouseEnter={() => setMentionIndex(idx)}
								type="button"
							>
								<ActorAvatar actor={actor} size={24} />
								<span className={composerStyles["mentionName"]}>
									{actor.name}
								</span>
								<span className={composerStyles["mentionHandle"]}>
									@{actor.handle}
									{collidingMentionHandles.has(actor.handle.toLowerCase())
										? ` · ${actor.kind}`
										: ""}
								</span>
							</button>
						))}
					</div>
				) : null}
			</div>

			<div className={styles["editActions"]}>
				{remainingChars <= 400 ? (
					<span
						className={composerStyles["charCount"]}
						data-low={remainingChars <= 50 || undefined}
					>
						{t("charRemaining", remainingChars)}
					</span>
				) : null}
				<button
					className={styles["editCancelBtn"]}
					disabled={saveAction.pending}
					onClick={onCancel}
					type="button"
				>
					{t("cancel")}
				</button>
				<button
					className={composerStyles["submitPill"]}
					disabled={!canSave}
					onClick={() => void save()}
					type="button"
				>
					{t("save")}
				</button>
			</div>

			{saveAction.error ? <ErrorLine text={saveAction.error} /> : null}
		</div>
	);
}
