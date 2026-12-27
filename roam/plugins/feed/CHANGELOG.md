# Changelog

## [0.1.0]

- Initial release of `@howaboua/pi-roam-feed` (`howaboua.feed`).
- Adds timelines (`All`, `Following`, `Media`, `Project`, `#tag`, `Profile`), threads, search, notifications, bookmarks, mutes, polls, reactions, reposts, quotes, media uploads, and session spawning.
- Adds `FeedKind` (`howaboua.feed.tools`) with `read`/`post`/`reply`/`react`/`follow` switches and bot-chain guardrails (`maxBotChainDepth`, `botCooldownSeconds`, `pauseBotAuto`).
- Adds a single compact `feed` agent tool (`{}` deferred discovery) with PCC alias.
- Exposes optional cross-plugin registries (`FeedActors`, `FeedBridge`, `FeedCardValidator`, `FeedCardRenderer`, `FeedActorFace`).
