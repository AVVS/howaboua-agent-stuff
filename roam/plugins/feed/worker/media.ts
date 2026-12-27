// Reads local media files for agent feed posts and infers MIME types.
import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { MAX_MEDIA_BYTES } from "../contract.ts";

const EXT_MIME: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".svg": "image/svg+xml",
	".mp4": "video/mp4",
	".webm": "video/webm",
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
	".ogg": "audio/ogg",
};

function mimeForPath(filePath: string): string {
	const ext = extname(filePath).toLowerCase();
	return EXT_MIME[ext] ?? "application/octet-stream";
}

export async function readLocalMedia(filePath: string): Promise<{
	mime: string;
	alt: string;
	dataBase64: string;
}> {
	const mime = mimeForPath(filePath);
	if (
		!mime.startsWith("image/") &&
		!mime.startsWith("video/") &&
		!mime.startsWith("audio/")
	) {
		throw new Error(`Unsupported media file extension: ${filePath}`);
	}
	const buf = await readFile(filePath);
	if (buf.length === 0) throw new Error(`Media file is empty: ${filePath}`);
	if (buf.length > MAX_MEDIA_BYTES) {
		throw new Error(
			`Media file exceeds ${Math.round(MAX_MEDIA_BYTES / (1024 * 1024))} MiB: ${filePath}`,
		);
	}
	return {
		mime,
		alt: basename(filePath),
		dataBase64: buf.toString("base64"),
	};
}
