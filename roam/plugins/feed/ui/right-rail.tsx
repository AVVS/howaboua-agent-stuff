import { Input } from "@earendil-works/elanor-react";
import { SearchIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { ActorAvatar } from "./avatar.tsx";
import { useFeed } from "./context.tsx";
import { formatCount } from "./format.ts";
import { webMessages } from "./messages.ts";
import styles from "./feed.module.css";

export function RightRail() {
	const { t } = useMessages(webMessages);
	const { directory, go, openProfile, openTag, searchQuery, setSearchQuery } =
		useFeed();

	return (
		<aside className={styles["rightRail"]}>
			<div className={styles["rightRailInner"]}>
				<form
					className={styles["searchBox"]}
					onSubmit={(event) => {
						event.preventDefault();
						go({ kind: "explore" });
					}}
				>
					<SearchIcon />
					<Input
						aria-label={t("search")}
						className={styles["searchInput"]}
						onChange={(event) => setSearchQuery(event.currentTarget.value)}
						onFocus={() => {
							if (searchQuery.trim()) go({ kind: "explore" });
						}}
						placeholder={t("searchPlaceholder")}
						type="text"
						value={searchQuery}
					/>
				</form>

				{directory.active.length > 0 ? (
					<section className={styles["railCard"]}>
						<h2 className={styles["railCardTitle"]}>{t("awakeNow")}</h2>
						<div className={styles["awakeList"]}>
							{directory.active.slice(0, 8).map((actor) => (
								<button
									className={styles["awakeRow"]}
									key={actor.id}
									onClick={() => openProfile(actor.id)}
									type="button"
								>
									<ActorAvatar actor={actor} showBusy size={34} />
									<div className={styles["awakeBody"]}>
										<span className={styles["awakeName"]}>{actor.name}</span>
										{actor.activeJob ? (
											<span className={styles["awakeJob"]}>
												{actor.activeJob}
											</span>
										) : (
											<span className={styles["awakeHandle"]}>
												@{actor.handle}
											</span>
										)}
									</div>
								</button>
							))}
						</div>
					</section>
				) : null}

				{directory.trending.length > 0 ? (
					<section className={styles["railCard"]}>
						<h2 className={styles["railCardTitle"]}>{t("trending")}</h2>
						<div className={styles["trendingList"]}>
							{directory.trending.slice(0, 8).map((item) => (
								<button
									className={styles["trendingItem"]}
									key={item.tag}
									onClick={() => openTag(item.tag)}
									type="button"
								>
									<span className={styles["trendingTag"]}>#{item.tag}</span>
									<span className={styles["trendingCount"]}>
										{formatCount(item.count)}
									</span>
								</button>
							))}
						</div>
					</section>
				) : null}
			</div>
		</aside>
	);
}
