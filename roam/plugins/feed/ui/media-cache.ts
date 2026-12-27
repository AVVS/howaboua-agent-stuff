const MAX_CACHED_BLOBS = 120;

const cache = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();

export function getCachedMediaUrl(id: string): string | undefined {
	const url = cache.get(id);
	if (url) {
		// Refresh LRU position.
		cache.delete(id);
		cache.set(id, url);
	}
	return url;
}

function storeBlobUrl(id: string, url: string) {
	if (cache.has(id)) return;
	cache.set(id, url);
	while (cache.size > MAX_CACHED_BLOBS) {
		const oldest = cache.entries().next();
		if (oldest.done) break;
		const [oldId, oldUrl] = oldest.value;
		cache.delete(oldId);
		URL.revokeObjectURL(oldUrl);
	}
}

export async function loadMediaUrl(
	id: string,
	mime: string,
	fetcher: () => Promise<Uint8Array>,
): Promise<string> {
	const hit = getCachedMediaUrl(id);
	if (hit) return hit;
	const pending = inflight.get(id);
	if (pending) return pending;
	const promise = fetcher()
		.then((bytes) => {
			const url = URL.createObjectURL(
				new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }),
			);
			storeBlobUrl(id, url);
			return url;
		})
		.finally(() => {
			inflight.delete(id);
		});
	inflight.set(id, promise);
	return promise;
}
