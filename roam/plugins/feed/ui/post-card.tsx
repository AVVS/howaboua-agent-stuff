import { Menu, Popover } from "@earendil-works/elanor-react";
import {
	ChatBubbleIcon,
	CheckIcon,
	DeleteIcon,
	ErrorLine,
	homePath,
	LinkIcon,
	MoreHorizIcon,
	OpenInNewIcon,
	ReplyIcon,
	useAction,
	useLinks,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { Post, PostSummary } from "../contract.ts";
import { messages } from "../messages.ts";
import { FeedApp } from "../plugin.ts";
import { ActorAvatar } from "./avatar.tsx";
import { CardEmbed } from "./card-embed.tsx";
import { useFeed } from "./context.tsx";
import {
	actorKindLabel,
	copyToClipboard,
	formatCount,
	formatFullTime,
	formatRelativeTime,
} from "./format.ts";
import {
	BookmarkFilledIcon,
	BookmarkIcon,
	HashIcon,
	MuteIcon,
	QuoteIcon,
	RepostIcon,
	SparkleIcon,
} from "./icons.tsx";
import { LinksChips } from "./links-chips.tsx";
import { MediaGrid } from "./media-grid.tsx";
import { webMessages } from "./messages.ts";
import { PollView } from "./poll.tsx";
import { PostBody } from "./post-body.tsx";
import styles from "./post.module.css";
import { useReactionControls } from "./reactions.tsx";
import { TipIconButton } from "./tooltip-button.tsx";

function QuotedEmbed({ summary }: { readonly summary: PostSummary }) {
	const { t } = useMessages(webMessages);
	const { openPost } = useFeed();

	return (
		<div className={styles["quoteCard"]}>
			<button
				aria-label={t("openThread")}
				className={styles["quoteOverlayBtn"]}
				onClick={() => openPost(summary.id)}
				type="button"
			/>
			{summary.deleted ? (
				<span className={styles["deletedText"]}>{t("deletedPost")}</span>
			) : (
				<>
					<div className={styles["quoteHeader"]}>
						<ActorAvatar actor={summary.author} size={18} />
						<span className={styles["authorName"]}>{summary.author.name}</span>
						<span className={styles["authorHandle"]}>
							@{summary.author.handle}
						</span>
						<span className={styles["dot"]}>·</span>
						<time
							className={styles["time"]}
							dateTime={new Date(summary.createdAt).toISOString()}
							title={formatFullTime(summary.createdAt)}
						>
							{formatRelativeTime(summary.createdAt)}
						</time>
					</div>
					<PostBody text={summary.text} />
					{summary.media.length > 0 ? (
						<MediaGrid media={summary.media.slice(0, 2)} />
					) : null}
				</>
			)}
		</div>
	);
}

export function PostCard({
	post,
	variant = "feed",
	connectAbove = false,
	connectBelow = false,
	onDeleted,
}: {
	readonly post: Post;
	readonly variant?: "feed" | "hero" | "parent";
	readonly connectAbove?: boolean;
	readonly connectBelow?: boolean;
	readonly onDeleted?: (postId: string) => void;
}) {
	const { t } = useMessages(webMessages);
	const { t: coreT } = useMessages(messages);
	const {
		api,
		apiHeld,
		meActorId,
		openPost,
		openProfile,
		openCompose,
		notifyChanged,
	} = useFeed();
	const roamLinks = useLinks();

	const bookmarkAction = useAction(apiHeld);
	const repostAction = useAction(apiHeld);
	const deleteAction = useAction(apiHeld);
	const muteAction = useAction(apiHeld);
	const sessionAction = useAction(apiHeld);

	const repostTarget = post.repostOf ? post.repostedPost : null;
	const isRepostBanner = Boolean(repostTarget);
	const targetId = repostTarget ? repostTarget.id : post.id;
	const displayAuthor = repostTarget ? repostTarget.author : post.author;
	const displayCreatedAt = repostTarget
		? repostTarget.createdAt
		: post.createdAt;
	const displayText = repostTarget ? repostTarget.text : post.text;
	const displayMedia = repostTarget ? repostTarget.media : post.media;
	const displayPoll = repostTarget ? repostTarget.poll : post.poll;
	const displayCard = repostTarget ? repostTarget.card : post.card;
	const displayLinks = repostTarget ? repostTarget.links : post.links;
	const displayWorkspace = repostTarget
		? repostTarget.workspace
		: post.workspace;
	const displayWorkspaceName = repostTarget
		? repostTarget.workspaceName
		: post.workspaceName;
	const displaySourceSession = repostTarget
		? repostTarget.sourceSession
		: post.sourceSession;

	// Compose target points at the original post when replying/quoting a repost card.
	const composeTarget: Post = repostTarget
		? {
				...post,
				id: repostTarget.id,
				author: repostTarget.author,
				text: repostTarget.text,
				createdAt: repostTarget.createdAt,
				workspace: repostTarget.workspace,
				...(repostTarget.workspaceName !== undefined
					? { workspaceName: repostTarget.workspaceName }
					: {}),
				sourceSession: repostTarget.sourceSession,
				sourceEntry: repostTarget.sourceEntry,
				media: repostTarget.media,
				card: repostTarget.card,
				poll: repostTarget.poll,
				links: repostTarget.links,
				repostOf: null,
				repostedPost: null,
			}
		: post;

	const [bookmarkState, setBookmarkState] = useState<{
		readonly id: string;
		readonly value: boolean;
	} | null>(null);
	const [repostState, setRepostState] = useState<{
		readonly id: string;
		readonly reposted: boolean;
		readonly count: number;
	} | null>(null);
	const [deletedId, setDeletedId] = useState<string | null>(null);
	const [repostMenuOpen, setRepostMenuOpen] = useState(false);
	const [copied, setCopied] = useState(false);

	const bookmarked =
		bookmarkState?.id === targetId ? bookmarkState.value : post.bookmarked;
	const reposted =
		repostState?.id === targetId ? repostState.reposted : post.reposted;
	const repostCount =
		repostState?.id === targetId ? repostState.count : post.repostCount;
	const deleted = deletedId === post.id || post.deleted;

	const reaction = useReactionControls({
		postId: targetId,
		reactions: post.reactions,
	});

	const isHero = variant === "hero";
	const isOwnWrapper = meActorId === post.author.id;
	const isOwnAuthor = meActorId === displayAuthor.id;
	const kindLabel = actorKindLabel(displayAuthor.kind);

	const toggleBookmark = async () => {
		const res = await bookmarkAction.overlap((ctx) =>
			api.toggleBookmark({ postId: targetId }, ctx),
		);
		if (res.kind === "done") {
			setBookmarkState({ id: targetId, value: res.value.bookmarked });
		}
	};

	const toggleRepost = async () => {
		setRepostMenuOpen(false);
		const res = await repostAction.overlap((ctx) =>
			api.repost({ postId: targetId }, ctx),
		);
		if (res.kind === "done") {
			setRepostState({
				id: targetId,
				reposted: res.value.reposted,
				count: res.value.count,
			});
		}
	};

	const handleDelete = async () => {
		const res = await deleteAction.run((ctx) =>
			api.deletePost({ postId: post.id }, ctx),
		);
		if (res.kind === "done") {
			setDeletedId(post.id);
			onDeleted?.(post.id);
			notifyChanged();
		}
	};

	const handleMuteAuthor = async () => {
		const res = await muteAction.run((ctx) =>
			api.toggleMute({ targetKind: "actor", targetId: displayAuthor.id }, ctx),
		);
		if (res.kind === "done") notifyChanged();
	};

	const handleMuteTag = async (tag: string) => {
		const res = await muteAction.run((ctx) =>
			api.toggleMute({ targetKind: "tag", targetId: tag }, ctx),
		);
		if (res.kind === "done") notifyChanged();
	};

	const handleStartSession = async () => {
		const res = await sessionAction.run((ctx) =>
			api.startSession(
				{
					postId: targetId,
					...(displayWorkspace ? { workspace: displayWorkspace } : {}),
				},
				ctx,
			),
		);
		if (res.kind === "done") {
			roamLinks.open({
				kind: "workspace",
				workspace: res.value.session as unknown as NonNullable<
					typeof displayWorkspace
				>,
			});
		}
	};

	const handleCopyLink = async () => {
		const target = `${window.location.origin}${homePath(["~post", targetId], FeedApp)}`;
		if (await copyToClipboard(target)) {
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1800);
		}
	};

	const openSourceSession = () => {
		if (!displaySourceSession) return;
		roamLinks.open({
			kind: "workspace",
			workspace: displaySourceSession as unknown as NonNullable<
				typeof displayWorkspace
			>,
		});
	};

	const errorText =
		bookmarkAction.error ??
		repostAction.error ??
		deleteAction.error ??
		muteAction.error ??
		sessionAction.error;

	if (deleted) {
		return (
			<article className={styles["post"]} data-variant={variant}>
				<div className={styles["deletedBanner"]}>{t("deletedPost")}</div>
			</article>
		);
	}

	const moreMenu = (
		<Menu.Root>
			<Menu.Trigger
				aria-label={t("moreActions")}
				className={styles["moreTrigger"]}
				title={t("moreActions")}
			>
				<MoreHorizIcon />
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner align="end" sideOffset={4}>
					<Menu.Popup className={styles["dropdownMenu"]}>
						<Menu.Item onClick={() => void handleCopyLink()}>
							{copied ? <CheckIcon /> : <LinkIcon />}
							<span>{copied ? t("copied") : t("copyLink")}</span>
						</Menu.Item>
						{displaySourceSession ? (
							<Menu.Item onClick={openSourceSession}>
								<OpenInNewIcon />
								<span>{t("openSource")}</span>
							</Menu.Item>
						) : null}
						{!isOwnAuthor ? (
							<Menu.Item onClick={() => void handleMuteAuthor()}>
								<MuteIcon size={16} />
								<span>{t("muteAuthor", displayAuthor.handle)}</span>
							</Menu.Item>
						) : null}
						{post.tags.map((tag) => (
							<Menu.Item key={tag} onClick={() => void handleMuteTag(tag)}>
								<HashIcon size={16} />
								<span>{t("muteTag", tag)}</span>
							</Menu.Item>
						))}
						{isOwnWrapper ? (
							<>
								<Menu.Separator />
								<Menu.Item
									disabled={deleteAction.pending}
									onClick={() => void handleDelete()}
								>
									<DeleteIcon />
									<span>{t("delete")}</span>
								</Menu.Item>
							</>
						) : null}
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);

	const attachments = (
		<div className={styles["interactiveLayer"]}>
			<MediaGrid media={displayMedia} />

			{displayPoll ? (
				<PollView
					{...(post.pollCounts ? { counts: post.pollCounts } : {})}
					{...(post.myPollVotes ? { mine: post.myPollVotes } : {})}
					poll={displayPoll}
					postId={targetId}
				/>
			) : null}

			{displayCard ? <CardEmbed card={displayCard} postId={targetId} /> : null}

			{post.quotedPost ? <QuotedEmbed summary={post.quotedPost} /> : null}

			<LinksChips links={displayLinks} />

			{reaction.pills}
		</div>
	);

	const actionBar = (
		<footer className={styles["actionBar"]} data-hero={isHero || undefined}>
			<div className={styles["actionPrimary"]}>
				<span className={styles["actionGroup"]}>
					<TipIconButton
						label={coreT("reply")}
						onClick={() => openCompose({ kind: "reply", post: composeTarget })}
					>
						<ReplyIcon />
					</TipIconButton>
					{post.replyCount > 0 ? (
						<span className={styles["actionCount"]}>
							{formatCount(post.replyCount)}
						</span>
					) : null}
				</span>

				<span className={styles["actionGroup"]}>
					<Popover.Root onOpenChange={setRepostMenuOpen} open={repostMenuOpen}>
						<Popover.Trigger
							aria-label={coreT("repost")}
							className={`${styles["bareIconTrigger"]} ${reposted ? styles["actionReposted"] : ""}`}
							title={coreT("repost")}
						>
							<RepostIcon size={17} />
						</Popover.Trigger>
						<Popover.Portal>
							<Popover.Positioner side="top" sideOffset={6}>
								<Popover.Popup className={styles["miniMenu"]}>
									<button
										className={styles["miniMenuItem"]}
										disabled={repostAction.pending}
										onClick={() => void toggleRepost()}
										type="button"
									>
										<RepostIcon size={16} />
										<span>{reposted ? t("undoRepost") : coreT("repost")}</span>
									</button>
									<button
										className={styles["miniMenuItem"]}
										onClick={() => {
											setRepostMenuOpen(false);
											openCompose({ kind: "quote", post: composeTarget });
										}}
										type="button"
									>
										<QuoteIcon size={16} />
										<span>{coreT("quote")}</span>
									</button>
								</Popover.Popup>
							</Popover.Positioner>
						</Popover.Portal>
					</Popover.Root>
					{repostCount + post.quoteCount > 0 ? (
						<span className={styles["actionCount"]}>
							{formatCount(repostCount + post.quoteCount)}
						</span>
					) : null}
				</span>

				{reaction.heartButton}
				{reaction.pickerButton}
			</div>

			<div className={styles["actionSecondary"]}>
				<TipIconButton
					disabled={sessionAction.pending}
					label={t("workOnThis")}
					onClick={() => void handleStartSession()}
				>
					<SparkleIcon size={17} />
				</TipIconButton>

				{displaySourceSession ? (
					<TipIconButton label={t("openSource")} onClick={openSourceSession}>
						<ChatBubbleIcon />
					</TipIconButton>
				) : null}

				<TipIconButton
					aria-pressed={bookmarked}
					className={bookmarked ? styles["actionBookmarked"] : undefined}
					label={bookmarked ? t("removeBookmark") : coreT("bookmark")}
					onClick={() => void toggleBookmark()}
				>
					{bookmarked ? (
						<BookmarkFilledIcon size={17} />
					) : (
						<BookmarkIcon size={17} />
					)}
				</TipIconButton>

				<TipIconButton
					label={copied ? t("copied") : t("copyLink")}
					onClick={() => void handleCopyLink()}
				>
					{copied ? <CheckIcon /> : <LinkIcon />}
				</TipIconButton>
			</div>
		</footer>
	);

	if (isHero) {
		return (
			<article className={styles["post"]} data-variant="hero">
				{isRepostBanner ? (
					<div className={styles["contextBanner"]}>
						<RepostIcon size={14} />
						<span>{t("repostedBy", post.author.name)}</span>
					</div>
				) : null}

				<div className={styles["heroStack"]}>
					<header className={styles["heroHeader"]}>
						<button
							aria-label={displayAuthor.name}
							className={styles["avatarBtn"]}
							onClick={() => openProfile(displayAuthor.id)}
							type="button"
						>
							<ActorAvatar actor={displayAuthor} showBusy size={42} />
						</button>

						<button
							className={styles["heroAuthorBtn"]}
							onClick={() => openProfile(displayAuthor.id)}
							type="button"
						>
							<span className={styles["heroNameRow"]}>
								<span className={styles["authorName"]}>
									{displayAuthor.name}
								</span>
								{kindLabel ? (
									<span
										className={styles["kindChip"]}
										data-kind={displayAuthor.kind}
									>
										{kindLabel}
									</span>
								) : null}
							</span>
							<span className={styles["authorHandle"]}>
								@{displayAuthor.handle}
							</span>
						</button>

						<div className={styles["headerEnd"]}>{moreMenu}</div>
					</header>

					<div className={styles["heroBody"]}>
						<PostBody alwaysExpanded text={displayText} />
					</div>

					{attachments}

					<div className={styles["heroMeta"]}>
						<time
							className={styles["time"]}
							dateTime={new Date(displayCreatedAt).toISOString()}
						>
							{formatFullTime(displayCreatedAt)}
						</time>
						{displayWorkspaceName ? (
							<>
								<span className={styles["dot"]}>·</span>
								<span className={styles["workspacePill"]}>
									{displayWorkspaceName}
								</span>
							</>
						) : null}
					</div>

					{actionBar}
					{errorText ? <ErrorLine text={errorText} /> : null}
				</div>
			</article>
		);
	}

	return (
		<article
			className={styles["post"]}
			data-connected={connectBelow ? "true" : undefined}
			data-variant={variant}
		>
			<button
				aria-label={t("openThread")}
				className={styles["postOverlayBtn"]}
				onClick={() => openPost(targetId)}
				type="button"
			/>

			{isRepostBanner ? (
				<div className={styles["contextBanner"]}>
					<RepostIcon size={14} />
					<span>{t("repostedBy", post.author.name)}</span>
				</div>
			) : null}

			<div className={styles["postGrid"]}>
				<div className={styles["avatarCol"]}>
					{connectAbove ? <span className={styles["threadLineAbove"]} /> : null}
					<button
						aria-label={displayAuthor.name}
						className={styles["avatarBtn"]}
						onClick={() => openProfile(displayAuthor.id)}
						type="button"
					>
						<ActorAvatar actor={displayAuthor} showBusy size={40} />
					</button>
					{connectBelow ? <span className={styles["threadLineBelow"]} /> : null}
				</div>

				<div className={styles["contentCol"]}>
					<header className={styles["postHeader"]}>
						<div className={styles["headerMeta"]}>
							<button
								className={styles["authorBtn"]}
								onClick={() => openProfile(displayAuthor.id)}
								type="button"
							>
								<span className={styles["authorName"]}>
									{displayAuthor.name}
								</span>
								{kindLabel ? (
									<span
										className={styles["kindChip"]}
										data-kind={displayAuthor.kind}
									>
										{kindLabel}
									</span>
								) : null}
								<span className={styles["authorHandle"]}>
									@{displayAuthor.handle}
								</span>
							</button>

							<span className={styles["dot"]}>·</span>
							<time
								className={styles["time"]}
								dateTime={new Date(displayCreatedAt).toISOString()}
								title={formatFullTime(displayCreatedAt)}
							>
								{formatRelativeTime(displayCreatedAt)}
							</time>

							{displayWorkspaceName ? (
								<span className={styles["workspacePill"]}>
									{displayWorkspaceName}
								</span>
							) : null}
						</div>

						<div className={styles["headerEnd"]}>{moreMenu}</div>
					</header>

					<PostBody text={displayText} />

					{attachments}

					{actionBar}

					{errorText ? <ErrorLine text={errorText} /> : null}
				</div>
			</div>
		</article>
	);
}
