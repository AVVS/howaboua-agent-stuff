// SSRF-safe server-side link unfurling for X/Twitter posts and general web links.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { epochNow, epochOf, eq, query } from "@earendil-works/pi-roam/v1";
import {
	type LinkAttachment,
	type LinkPreview,
	type LinkPreviewMedia,
	type LinkPreviewQuote,
	MAX_MEDIA_BYTES,
	type MediaRef,
} from "../contract.ts";
import type { RoamContext } from "../plugin.ts";
import { storeMediaFile } from "./media.ts";
import { PostsTable } from "./tables.ts";
import { safeJson, type StoreEnv } from "./types.ts";

const USER_AGENT =
	"Mozilla/5.0 (compatible; PiRoamFeed/1.0; +https://github.com/IgorWarzocha/howaboua-agent-stuff)";
const FETCH_TIMEOUT_MS = 7_000;
const IMAGE_TIMEOUT_MS = 8_000;
const MAX_HTML_BYTES = 256 * 1024;
const MAX_JSON_BYTES = 512 * 1024;
const MAX_REDIRECTS = 3;
const CACHE_TTL_MS = 5 * 60_000;
const MAX_CACHE = 200;

const X_HOSTS = new Set([
	"x.com",
	"www.x.com",
	"mobile.x.com",
	"twitter.com",
	"www.twitter.com",
	"mobile.twitter.com",
	"fxtwitter.com",
	"www.fxtwitter.com",
	"vxtwitter.com",
	"www.vxtwitter.com",
	"fixupx.com",
	"www.fixupx.com",
	"fixvx.com",
	"www.fixvx.com",
]);

const YOUTUBE_HOSTS = new Set([
	"youtube.com",
	"www.youtube.com",
	"m.youtube.com",
	"youtu.be",
]);

const URL_RE = /https?:\/\/[^\s<>()[\]{}"'`]+/gi;

type CacheEntry = {
	readonly at: number;
	readonly value: LinkAttachment | null;
};

const unfurlCache = new Map<string, CacheEntry>();

export function extractFirstUrl(text: string): string | null {
	URL_RE.lastIndex = 0;
	const match = URL_RE.exec(text);
	if (!match) return null;
	const raw = match[0].replace(/[.,!?;:]+$/g, "");
	try {
		const parsed = new URL(raw);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return null;
		}
		return parsed.toString();
	} catch {
		return null;
	}
}

function isPrivateIpv4(ip: string): boolean {
	const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
	if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
	const [a, b] = parts as [number, number, number, number];
	if (a === 0 || a === 10 || a === 127) return true;
	if (a === 169 && b === 254) return true;
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 168) return true;
	if (a === 100 && b >= 64 && b <= 127) return true;
	if (a >= 224) return true;
	return false;
}

function isPrivateIp(address: string): boolean {
	const ip = address.toLowerCase();
	const family = isIP(ip);
	if (family === 4) return isPrivateIpv4(ip);
	if (family !== 6) return true;
	if (ip === "::" || ip === "::1") return true;
	if (ip.startsWith("::ffff:")) {
		const mapped = ip.slice("::ffff:".length);
		return isIP(mapped) === 4 ? isPrivateIpv4(mapped) : true;
	}
	if (
		ip.startsWith("fc") ||
		ip.startsWith("fd") ||
		ip.startsWith("fe8") ||
		ip.startsWith("fe9") ||
		ip.startsWith("fea") ||
		ip.startsWith("feb") ||
		ip.startsWith("ff")
	) {
		return true;
	}
	return false;
}

async function assertPublicHost(url: URL): Promise<void> {
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("Unsupported protocol");
	}
	const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
	if (
		!host ||
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host.endsWith(".local") ||
		host.endsWith(".internal")
	) {
		throw new Error("Private host blocked");
	}
	if (isIP(host)) {
		if (isPrivateIp(host)) throw new Error("Private IP blocked");
		return;
	}
	const records = await lookup(host, { all: true });
	if (records.length === 0) throw new Error("Unresolvable host");
	for (const rec of records) {
		if (isPrivateIp(rec.address)) {
			throw new Error("Private IP blocked");
		}
	}
}

async function readBoundedBytes(
	response: Response,
	maxBytes: number,
	truncate = false,
): Promise<Uint8Array> {
	if (!truncate) {
		const declared = Number(response.headers.get("content-length") ?? "0");
		if (Number.isFinite(declared) && declared > maxBytes) {
			throw new Error("Response too large");
		}
	}
	const body = response.body;
	if (!body) return new Uint8Array();
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			if (total + value.byteLength > maxBytes) {
				if (truncate) {
					const remaining = maxBytes - total;
					if (remaining > 0) {
						chunks.push(value.subarray(0, remaining));
						total += remaining;
					}
					await reader.cancel().catch(() => {});
					break;
				}
				throw new Error("Response too large");
			}
			total += value.byteLength;
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

async function safeFetch(
	rawUrl: string,
	options: {
		readonly accept: string;
		readonly maxBytes: number;
		readonly timeoutMs: number;
		readonly truncate?: boolean;
		readonly signal?: AbortSignal | undefined;
	},
): Promise<{
	readonly url: string;
	readonly contentType: string;
	readonly bytes: Uint8Array;
}> {
	let current = new URL(rawUrl);
	const timeout = AbortSignal.timeout(options.timeoutMs);
	const signal = options.signal
		? AbortSignal.any([options.signal, timeout])
		: timeout;

	for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
		await assertPublicHost(current);
		const res = await fetch(current.toString(), {
			method: "GET",
			redirect: "manual",
			signal,
			headers: {
				"User-Agent": USER_AGENT,
				Accept: options.accept,
			},
		});
		if (res.status >= 300 && res.status < 400) {
			const loc = res.headers.get("location");
			if (!loc || hop === MAX_REDIRECTS) {
				throw new Error("Redirect limit reached");
			}
			current = new URL(loc, current);
			continue;
		}
		if (!res.ok) {
			throw new Error(`HTTP ${res.status}`);
		}
		const bytes = await readBoundedBytes(
			res,
			options.maxBytes,
			options.truncate ?? false,
		);
		const contentType = (res.headers.get("content-type") ?? "")
			.split(";")[0]!
			.trim()
			.toLowerCase();
		return { url: current.toString(), contentType, bytes };
	}
	throw new Error("Redirect limit reached");
}

function sniffImageMime(bytes: Uint8Array, contentType: string): string | null {
	if (
		contentType.startsWith("image/") &&
		contentType !== "image/svg+xml" &&
		contentType.length <= 64
	) {
		return contentType;
	}
	if (bytes.length >= 4) {
		if (
			bytes[0] === 0x89 &&
			bytes[1] === 0x50 &&
			bytes[2] === 0x4e &&
			bytes[3] === 0x47
		)
			return "image/png";
		if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
			return "image/jpeg";
		if (
			bytes[0] === 0x47 &&
			bytes[1] === 0x49 &&
			bytes[2] === 0x46 &&
			bytes[3] === 0x38
		)
			return "image/gif";
		if (
			bytes.length >= 12 &&
			bytes[0] === 0x52 &&
			bytes[1] === 0x49 &&
			bytes[2] === 0x46 &&
			bytes[3] === 0x46 &&
			bytes[8] === 0x57 &&
			bytes[9] === 0x45 &&
			bytes[10] === 0x42 &&
			bytes[11] === 0x50
		)
			return "image/webp";
	}
	return null;
}

async function cacheRemoteImage(
	env: StoreEnv,
	uploaderId: string,
	url: string,
	alt: string,
	dims: { width?: number | undefined; height?: number | undefined },
	ctx: RoamContext,
): Promise<MediaRef | undefined> {
	try {
		const res = await safeFetch(url, {
			accept: "image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5",
			maxBytes: MAX_MEDIA_BYTES,
			timeoutMs: IMAGE_TIMEOUT_MS,
			signal: ctx.abortSignal,
		});
		const mime = sniffImageMime(res.bytes, res.contentType);
		if (!mime) return undefined;
		const ref = await storeMediaFile(env.runtime().dataDir, {
			mime,
			alt,
			dataBase64: Buffer.from(res.bytes).toString("base64"),
		});
		const width =
			dims.width && dims.width >= 1 && dims.width <= 20_000
				? Math.round(dims.width)
				: undefined;
		const height =
			dims.height && dims.height >= 1 && dims.height <= 20_000
				? Math.round(dims.height)
				: undefined;
		const fullRef: MediaRef = {
			...ref,
			...(width !== undefined ? { width } : {}),
			...(height !== undefined ? { height } : {}),
		};
		await env.tx(async (tx) => {
			tx.put(env.tables.media, {
				id: fullRef.id,
				mime: fullRef.mime,
				size: fullRef.size,
				alt: fullRef.alt,
				uploaderId,
				createdAt: epochNow(),
			});
		}, ctx);
		return fullRef;
	} catch {
		return undefined;
	}
}

function parseXStatusUrl(
	raw: string,
): { readonly user: string; readonly id: string } | null {
	try {
		const parsed = new URL(raw);
		const host = parsed.hostname.toLowerCase();
		if (!X_HOSTS.has(host)) return null;
		const match =
			/^\/(?:i\/web\/status|i\/status|([A-Za-z0-9_]{1,32})\/status)\/(\d{1,25})/.exec(
				parsed.pathname,
			);
		if (!match) return null;
		return { user: match[1] || "i", id: match[2]! };
	} catch {
		return null;
	}
}

type FxAuthor = {
	name?: string;
	screen_name?: string;
	avatar_url?: string;
};
type FxPhoto = {
	url?: string;
	width?: number;
	height?: number;
	altText?: string;
};
type FxVideo = {
	url?: string;
	thumbnail_url?: string;
	width?: number;
	height?: number;
	duration?: number;
	type?: string;
};
type FxArticleBlock = { text?: string };
type FxTweet = {
	url?: string;
	text?: string;
	raw_text?: { text?: string };
	author?: FxAuthor;
	created_timestamp?: number;
	media?: {
		photos?: FxPhoto[];
		videos?: FxVideo[];
	};
	article?: {
		title?: string;
		preview_text?: string;
		cover_media?: { media_info?: { original_img_url?: string } };
		content?: { blocks?: FxArticleBlock[] };
	};
	quote?: FxTweet;
};

async function collectFxMedia(
	env: StoreEnv,
	uploaderId: string,
	tweet: FxTweet,
	ctx: RoamContext,
): Promise<LinkPreviewMedia[]> {
	const out: LinkPreviewMedia[] = [];
	const photos = tweet.media?.photos ?? [];
	const videos = tweet.media?.videos ?? [];

	for (const photo of photos.slice(0, 4)) {
		if (!photo.url) continue;
		const alt = (photo.altText ?? "").slice(0, 1_000);
		const cached = await cacheRemoteImage(
			env,
			uploaderId,
			photo.url,
			alt,
			{ width: photo.width, height: photo.height },
			ctx,
		);
		out.push({
			kind: "image",
			...(cached ? { media: cached } : { url: photo.url.slice(0, 2_000) }),
			...(alt ? { alt } : {}),
			...(photo.width ? { width: Math.round(photo.width) } : {}),
			...(photo.height ? { height: Math.round(photo.height) } : {}),
		});
	}

	for (const video of videos.slice(0, Math.max(0, 4 - out.length))) {
		if (!video.url) continue;
		const isGif = video.type === "gif";
		const poster = video.thumbnail_url
			? await cacheRemoteImage(
					env,
					uploaderId,
					video.thumbnail_url,
					"",
					{ width: video.width, height: video.height },
					ctx,
				)
			: undefined;
		const durationSec =
			typeof video.duration === "number" && Number.isFinite(video.duration)
				? Math.max(0, Math.min(86_400, Math.round(video.duration)))
				: undefined;
		out.push({
			kind: isGif ? "gif" : "video",
			url: video.url.slice(0, 2_000),
			...(poster ? { media: poster } : {}),
			...(video.width ? { width: Math.round(video.width) } : {}),
			...(video.height ? { height: Math.round(video.height) } : {}),
			...(durationSec !== undefined ? { durationSec } : {}),
		});
	}

	const coverUrl = tweet.article?.cover_media?.media_info?.original_img_url;
	if (out.length === 0 && coverUrl) {
		const cached = await cacheRemoteImage(
			env,
			uploaderId,
			coverUrl,
			tweet.article?.title ?? "",
			{},
			ctx,
		);
		if (cached) out.push({ kind: "image", media: cached });
	}

	return out;
}

function extractFxText(tweet: FxTweet): {
	readonly title?: string;
	readonly text: string;
} {
	if (tweet.article) {
		const title = tweet.article.title?.trim();
		const blocks = (tweet.article.content?.blocks ?? [])
			.map((b) => b.text?.trim() ?? "")
			.filter(Boolean)
			.join("\n\n");
		const body =
			blocks || tweet.article.preview_text?.trim() || tweet.text?.trim() || "";
		return {
			...(title ? { title: title.slice(0, 300) } : {}),
			text: body.slice(0, 8_000),
		};
	}
	const raw = (tweet.text || tweet.raw_text?.text || "").trim();
	return { text: raw.slice(0, 8_000) };
}

async function fetchFxTweet(
	env: StoreEnv,
	uploaderId: string,
	status: { readonly user: string; readonly id: string },
	canonicalUrl: string,
	ctx: RoamContext,
): Promise<LinkAttachment | null> {
	const res = await safeFetch(
		`https://api.fxtwitter.com/${status.user}/status/${status.id}`,
		{
			accept: "application/json",
			maxBytes: MAX_JSON_BYTES,
			timeoutMs: FETCH_TIMEOUT_MS,
			signal: ctx.abortSignal,
		},
	);
	const payload = JSON.parse(new TextDecoder().decode(res.bytes)) as {
		code?: number;
		tweet?: FxTweet;
	};
	const tweet = payload.tweet;
	if (!tweet) return null;

	const authorName = (
		tweet.author?.name ||
		tweet.author?.screen_name ||
		status.user
	).slice(0, 160);
	const authorHandle = (tweet.author?.screen_name || status.user).slice(0, 80);
	const { title, text } = extractFxText(tweet);

	const [avatar, media, quoteMedia] = await Promise.all([
		tweet.author?.avatar_url
			? cacheRemoteImage(
					env,
					uploaderId,
					tweet.author.avatar_url,
					authorName,
					{},
					ctx,
				)
			: Promise.resolve(undefined),
		collectFxMedia(env, uploaderId, tweet, ctx),
		tweet.quote
			? collectFxMedia(env, uploaderId, tweet.quote, ctx)
			: Promise.resolve([]),
	]);

	let quote: LinkPreviewQuote | undefined;
	if (tweet.quote) {
		const qAuthor = (
			tweet.quote.author?.name ||
			tweet.quote.author?.screen_name ||
			"X"
		).slice(0, 160);
		const qHandle = tweet.quote.author?.screen_name?.slice(0, 80);
		const qText = extractFxText(tweet.quote).text.slice(0, 2_000);
		quote = {
			...(tweet.quote.url ? { url: tweet.quote.url.slice(0, 2_000) } : {}),
			authorName: qAuthor,
			...(qHandle ? { authorHandle: qHandle } : {}),
			text: qText,
			...(quoteMedia.length > 0 ? { media: quoteMedia } : {}),
		};
	}

	const url = (tweet.url || canonicalUrl).slice(0, 2_000);
	const preview: LinkPreview = {
		kind: "x",
		url,
		site: "X",
		...(title ? { title } : {}),
		...(text ? { text } : {}),
		authorName,
		authorHandle,
		...(avatar ? { authorAvatar: avatar } : {}),
		...(typeof tweet.created_timestamp === "number"
			? { publishedAt: epochOf(tweet.created_timestamp * 1_000) }
			: {}),
		...(media.length > 0 ? { media } : {}),
		...(quote ? { quote } : {}),
	};

	return {
		kind: "url",
		label: `@${authorHandle} on X`.slice(0, 200),
		url,
		preview,
	};
}

type VxMedia = {
	type?: string;
	url?: string;
	thumbnail_url?: string;
	altText?: string;
	duration_millis?: number;
	size?: { width?: number; height?: number };
};
type VxTweet = {
	tweetURL?: string;
	text?: string;
	user_name?: string;
	user_screen_name?: string;
	user_profile_image_url?: string;
	date_epoch?: number;
	media_extended?: VxMedia[];
	qrt?: VxTweet | null;
};

async function fetchVxTweet(
	env: StoreEnv,
	uploaderId: string,
	status: { readonly user: string; readonly id: string },
	canonicalUrl: string,
	ctx: RoamContext,
): Promise<LinkAttachment | null> {
	const res = await safeFetch(
		`https://api.vxtwitter.com/${status.user}/status/${status.id}`,
		{
			accept: "application/json",
			maxBytes: MAX_JSON_BYTES,
			timeoutMs: FETCH_TIMEOUT_MS,
			signal: ctx.abortSignal,
		},
	);
	const tweet = JSON.parse(new TextDecoder().decode(res.bytes)) as VxTweet;
	if (!tweet.text && !(tweet.media_extended?.length ?? 0)) return null;

	const authorName = (
		tweet.user_name ||
		tweet.user_screen_name ||
		status.user
	).slice(0, 160);
	const authorHandle = (tweet.user_screen_name || status.user).slice(0, 80);
	const avatar = tweet.user_profile_image_url
		? await cacheRemoteImage(
				env,
				uploaderId,
				tweet.user_profile_image_url,
				authorName,
				{},
				ctx,
			)
		: undefined;

	const media: LinkPreviewMedia[] = [];
	for (const item of (tweet.media_extended ?? []).slice(0, 4)) {
		if (!item.url) continue;
		const alt = (item.altText ?? "").slice(0, 1_000);
		if (item.type === "video" || item.type === "gif") {
			const poster = item.thumbnail_url
				? await cacheRemoteImage(
						env,
						uploaderId,
						item.thumbnail_url,
						alt,
						{ width: item.size?.width, height: item.size?.height },
						ctx,
					)
				: undefined;
			const durationSec =
				typeof item.duration_millis === "number"
					? Math.max(
							0,
							Math.min(86_400, Math.round(item.duration_millis / 1000)),
						)
					: undefined;
			media.push({
				kind: item.type === "gif" ? "gif" : "video",
				url: item.url.slice(0, 2_000),
				...(poster ? { media: poster } : {}),
				...(item.size?.width ? { width: Math.round(item.size.width) } : {}),
				...(item.size?.height ? { height: Math.round(item.size.height) } : {}),
				...(durationSec !== undefined ? { durationSec } : {}),
			});
		} else {
			const cached = await cacheRemoteImage(
				env,
				uploaderId,
				item.url,
				alt,
				{ width: item.size?.width, height: item.size?.height },
				ctx,
			);
			media.push({
				kind: "image",
				...(cached ? { media: cached } : { url: item.url.slice(0, 2_000) }),
				...(alt ? { alt } : {}),
				...(item.size?.width ? { width: Math.round(item.size.width) } : {}),
				...(item.size?.height ? { height: Math.round(item.size.height) } : {}),
			});
		}
	}

	const qrt = tweet.qrt;
	const quote: LinkPreviewQuote | undefined = qrt
		? {
				...(qrt.tweetURL ? { url: qrt.tweetURL.slice(0, 2_000) } : {}),
				authorName: (qrt.user_name || qrt.user_screen_name || "X").slice(
					0,
					160,
				),
				...(qrt.user_screen_name
					? { authorHandle: qrt.user_screen_name.slice(0, 80) }
					: {}),
				text: (qrt.text ?? "").trim().slice(0, 2_000),
			}
		: undefined;

	const url = (tweet.tweetURL || canonicalUrl).slice(0, 2_000);
	const text = (tweet.text ?? "").trim().slice(0, 8_000);
	return {
		kind: "url",
		label: `@${authorHandle} on X`.slice(0, 200),
		url,
		preview: {
			kind: "x",
			url,
			site: "X",
			...(text ? { text } : {}),
			authorName,
			authorHandle,
			...(avatar ? { authorAvatar: avatar } : {}),
			...(typeof tweet.date_epoch === "number"
				? { publishedAt: epochOf(tweet.date_epoch * 1_000) }
				: {}),
			...(media.length > 0 ? { media } : {}),
			...(quote ? { quote } : {}),
		},
	};
}

function decodeHtml(raw: string): string {
	return raw
		.replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
			const code = Number.parseInt(hex, 16);
			return Number.isFinite(code) ? String.fromCodePoint(code) : "";
		})
		.replace(/&#(\d+);/g, (_, dec: string) => {
			const code = Number.parseInt(dec, 10);
			return Number.isFinite(code) ? String.fromCodePoint(code) : "";
		})
		.replace(/&quot;/gi, '"')
		.replace(/&apos;|&#39;/gi, "'")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&amp;/gi, "&")
		.replace(/\s+/g, " ")
		.trim();
}

function extractMetaMap(html: string): Map<string, string> {
	const map = new Map<string, string>();
	const metaRe = /<meta\b([^>]{1,2000})>/gi;
	let m: RegExpExecArray | null;
	while ((m = metaRe.exec(html)) !== null) {
		const attrs = m[1]!;
		const keyMatch =
			/\b(?:property|name)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(
				attrs,
			);
		const contentMatch =
			/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
		const key = (keyMatch?.[1] ?? keyMatch?.[2] ?? keyMatch?.[3] ?? "")
			.trim()
			.toLowerCase();
		const val = contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3];
		if (key && val !== undefined && !map.has(key)) {
			map.set(key, decodeHtml(val));
		}
	}
	return map;
}

async function unfurlYouTube(
	env: StoreEnv,
	uploaderId: string,
	rawUrl: string,
	ctx: RoamContext,
): Promise<LinkAttachment | null> {
	const res = await safeFetch(
		`https://www.youtube.com/oembed?url=${encodeURIComponent(rawUrl)}&format=json`,
		{
			accept: "application/json",
			maxBytes: 64 * 1024,
			timeoutMs: FETCH_TIMEOUT_MS,
			signal: ctx.abortSignal,
		},
	);
	const data = JSON.parse(new TextDecoder().decode(res.bytes)) as {
		title?: string;
		author_name?: string;
		thumbnail_url?: string;
	};
	if (!data.title) return null;
	const cached = data.thumbnail_url
		? await cacheRemoteImage(
				env,
				uploaderId,
				data.thumbnail_url,
				data.title,
				{},
				ctx,
			)
		: undefined;
	const title = data.title.slice(0, 300);
	return {
		kind: "url",
		label: title.slice(0, 200),
		url: rawUrl.slice(0, 2_000),
		preview: {
			kind: "link",
			url: rawUrl.slice(0, 2_000),
			site: "YouTube",
			title,
			...(data.author_name
				? { authorName: data.author_name.slice(0, 160) }
				: {}),
			...(cached ? { media: [{ kind: "image", media: cached }] } : {}),
		},
	};
}

async function unfurlWebUrl(
	env: StoreEnv,
	uploaderId: string,
	rawUrl: string,
	ctx: RoamContext,
): Promise<LinkAttachment | null> {
	const parsed = new URL(rawUrl);
	if (YOUTUBE_HOSTS.has(parsed.hostname.toLowerCase())) {
		const yt = await unfurlYouTube(env, uploaderId, rawUrl, ctx).catch(
			() => null,
		);
		if (yt) return yt;
	}

	const res = await safeFetch(rawUrl, {
		accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
		maxBytes: MAX_HTML_BYTES,
		timeoutMs: FETCH_TIMEOUT_MS,
		truncate: true,
		signal: ctx.abortSignal,
	});
	if (res.contentType && !res.contentType.includes("html")) {
		return null;
	}
	const html = new TextDecoder().decode(res.bytes);
	const headEnd = html.search(/<\/head>/i);
	const head = headEnd > 0 ? html.slice(0, headEnd) : html.slice(0, 64_000);
	const meta = extractMetaMap(head);
	const titleMatch = /<title[^>]*>([\s\S]{1,500}?)<\/title>/i.exec(head);
	const pageTitle = titleMatch ? decodeHtml(titleMatch[1]!) : "";

	const title = (
		meta.get("og:title") ||
		meta.get("twitter:title") ||
		pageTitle
	).slice(0, 300);
	const description = (
		meta.get("og:description") ||
		meta.get("twitter:description") ||
		meta.get("description") ||
		""
	).slice(0, 1_000);
	const finalUrl = res.url.slice(0, 2_000);
	const site = (
		meta.get("og:site_name") || new URL(finalUrl).hostname.replace(/^www\./, "")
	).slice(0, 120);
	const rawImage =
		meta.get("og:image") ||
		meta.get("og:image:secure_url") ||
		meta.get("twitter:image") ||
		meta.get("twitter:image:src");

	if (!title && !description && !rawImage) return null;

	let cachedImage: MediaRef | undefined;
	if (rawImage) {
		try {
			const resolved = new URL(rawImage, finalUrl).toString();
			cachedImage = await cacheRemoteImage(
				env,
				uploaderId,
				resolved,
				title || site,
				{},
				ctx,
			);
		} catch {
			// Ignore malformed og:image URLs.
		}
	}

	const ogType = (meta.get("og:type") ?? "").toLowerCase();
	const kind: LinkPreview["kind"] = ogType.includes("article")
		? "article"
		: "link";

	return {
		kind: "url",
		label: (title || site).slice(0, 200),
		url: finalUrl,
		preview: {
			kind,
			url: finalUrl,
			site,
			...(title ? { title } : {}),
			...(description ? { text: description } : {}),
			...(cachedImage
				? { media: [{ kind: "image", media: cachedImage }] }
				: {}),
		},
	};
}

const TRACKING_PARAMS = new Set([
	"s",
	"t",
	"fbclid",
	"gclid",
	"ref_src",
	"ref_url",
	"utm_source",
	"utm_medium",
	"utm_campaign",
	"utm_term",
	"utm_content",
]);

function canonicalUnfurlKey(raw: string): string {
	const xStatus = parseXStatusUrl(raw);
	if (xStatus) return `x:status:${xStatus.id}`;
	try {
		const u = new URL(raw);
		for (const key of [...u.searchParams.keys()]) {
			if (TRACKING_PARAMS.has(key.toLowerCase())) u.searchParams.delete(key);
		}
		u.hash = "";
		return u.toString().replace(/\/+$/, "");
	} catch {
		return raw.trim();
	}
}

async function findStoredPreview(
	env: StoreEnv,
	canonicalKey: string,
	ctx: RoamContext,
): Promise<LinkAttachment | null> {
	try {
		const rows = await env.tx(
			async (tx) =>
				(
					await tx.page(
						env.tables.posts,
						query(PostsTable)
							.where((r) => eq(r.deleted, false))
							.orderBy((r) => r.createdAt, "desc"),
						250,
					)
				).items,
			ctx,
		);
		for (const row of rows) {
			if (!row.linksJson || row.linksJson === "[]") continue;
			const links = safeJson<LinkAttachment[]>(row.linksJson, []);
			for (const link of links) {
				if (!link.preview) continue;
				const url = link.preview.url || link.url;
				if (url && canonicalUnfurlKey(url) === canonicalKey) {
					return link;
				}
			}
		}
	} catch {
		// Fall through to live fetch.
	}
	return null;
}

export async function unfurlLink(
	env: StoreEnv,
	uploaderId: string,
	rawUrl: string,
	ctx: RoamContext,
): Promise<LinkAttachment | null> {
	const cleaned = rawUrl.trim();
	if (!cleaned) return null;
	let parsed: URL;
	try {
		parsed = new URL(cleaned);
	} catch {
		return null;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return null;
	}
	const key = parsed.toString();
	const cacheKey = canonicalUnfurlKey(key);
	const hit = unfurlCache.get(cacheKey);
	if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
		return hit.value;
	}

	const stored = await findStoredPreview(env, cacheKey, ctx);
	if (stored) {
		unfurlCache.set(cacheKey, { at: Date.now(), value: stored });
		return stored;
	}

	let result: LinkAttachment | null = null;
	try {
		const xStatus = parseXStatusUrl(key);
		if (xStatus) {
			const canonical = `https://x.com/${xStatus.user}/status/${xStatus.id}`;
			result = await fetchFxTweet(
				env,
				uploaderId,
				xStatus,
				canonical,
				ctx,
			).catch(() => null);
			if (!result) {
				result = await fetchVxTweet(
					env,
					uploaderId,
					xStatus,
					canonical,
					ctx,
				).catch(() => null);
			}
		} else {
			result = await unfurlWebUrl(env, uploaderId, key, ctx).catch(() => null);
		}
	} catch {
		result = null;
	}

	if (unfurlCache.size >= MAX_CACHE) {
		const oldest = unfurlCache.keys().next().value;
		if (oldest !== undefined) unfurlCache.delete(oldest);
	}
	unfurlCache.set(cacheKey, { at: Date.now(), value: result });
	return result;
}
