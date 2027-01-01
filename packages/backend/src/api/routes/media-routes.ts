// Ported from t3code (MIT): apps/server/src/http.ts at 6e8a3394 (HTML headers and fullscreen escape).
// Ported from t3code (MIT): apps/server/src/http.ts at 9fee7d719e (asset response
// headers, byte ranges, weak ETags and the signed asset route), httpConditional.ts
// (If-None-Match, weak file ETag) and assets/MediaFile.ts (streaming an open fd).
import { read } from "fs";
import { promisify } from "util";
import { gzip } from "zlib";
import {
    MEDIA_LIGHT_PAGE_PARAM,
    MEDIA_PREVIEW_PARAM,
    MEDIA_PREVIEW_SIZES,
    HTML_RENDER_PAGE_CSP,
    HTML_RENDER_ESCAPE_SCRIPT,
    HTML_RENDER_FULLSCREEN_PARAM,
    matchMediaRoute,
} from "@taskflow/shared";
import type { ApiRouter } from "../router";
import type { MediaAccess, ResolvedMedia } from "../../services/media/media-access";
import type { AttachmentStore } from "../../services/media/attachments";
import { lightenPage } from "../../services/html-render/light-page";
import { createLightMedia, readMedia, type LightMedia } from "../../services/media/light-media";

const readFd = promisify(read);
const gzipBytes = promisify(gzip);

const STREAM_CHUNK_BYTES = 64 * 1024;
const MAX_CONCURRENT_STREAMS = 32;
/** How often a phone that stopped reading is checked for its pairing. */
const PAIRING_CHECK_MS = 1000;
const DESKTOP_MAX_AGE_SECONDS = 300;
/** A page may show its media again and again (frames of an animation); after this it asks again. */
const PART_MAX_AGE_SECONDS = 300;
/** Marks the URLs of a page's own media: they wait for a slot instead of being refused. */
const PART_PARAM = "part";
const HOST = /^[\w.-]+(?::\d+)?$/;

const SVG_CONTENT_SECURITY_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
const DOWNLOAD_CONTENT_SECURITY_POLICY = "default-src 'none'; sandbox";
const XML_DOCUMENT_MIME_TYPE_PATTERN = /(?:\/xml(?:$|-)|\+xml$)/i;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const AUDIO_VIDEO_MIME_TYPE_PATTERN = /^(?:audio|video)\//i;

/** Non-credentialed: the token in the path is the credential. */
const CORS_HEADERS = { "Access-Control-Allow-Origin": "*" } as const;

interface MediaRouteDeps {
    apiRouter: ApiRouter;
    /** Absent until the backend builds one; every media request then answers 404. */
    mediaAccess?: MediaAccess;
    /** Absent until the backend builds one; every upload then answers 404. */
    attachments?: AttachmentStore;
}

function emptyResponse(status: number, body: string | null = null): Response {
    return new Response(body, {
        status,
        headers: {
            ...CORS_HEADERS,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    });
}

function notFound(): Response {
    return emptyResponse(404, "Not Found");
}

/** Always names the file both ways: an ASCII fallback and the exact UTF-8 name. */
function downloadContentDisposition(fileName: string): string {
    // encodeURIComponent throws URIError on unpaired surrogates (t3code: toWellFormed).
    const sanitized = fileName.replace(LONE_SURROGATE, "\uFFFD").replace(/[\p{Cc}"\\]/gu, "_");
    const asciiFallback = sanitized.replace(/[^\u0020-\u007e]/g, "_");
    const extendedName = encodeURIComponent(sanitized).replace(
        /['()*]/g,
        (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${extendedName}`;
}

function cacheControl(resolved: ResolvedMedia): string {
    if (resolved.cache === "mobile" || AUDIO_VIDEO_MIME_TYPE_PATTERN.test(resolved.mimeType)) {
        return "private, no-store";
    }
    const secondsLeft = Math.floor((resolved.expiresAt - Date.now()) / 1000);
    return `private, max-age=${Math.max(0, Math.min(DESKTOP_MAX_AGE_SECONDS, secondsLeft))}`;
}

function mediaHeaders(resolved: ResolvedMedia, fileName: string): Record<string, string> {
    const base = {
        ...CORS_HEADERS,
        "Cache-Control": cacheControl(resolved),
        "X-Content-Type-Options": "nosniff",
    };
    if (resolved.download) {
        return {
            ...base,
            "Content-Disposition": downloadContentDisposition(fileName),
            "Content-Security-Policy": DOWNLOAD_CONTENT_SECURITY_POLICY,
            "Content-Type": "application/octet-stream",
        };
    }
    return {
        ...base,
        "Content-Type":
            resolved.mimeType === "text/html" ? "text/html; charset=utf-8" : resolved.mimeType,
        ...(resolved.mimeType === "text/html"
            ? { "Content-Security-Policy": HTML_RENDER_PAGE_CSP }
            : {}),
        // XML types render as documents, so they get the same policy as SVG.
        ...(XML_DOCUMENT_MIME_TYPE_PATTERN.test(resolved.mimeType)
            ? { "Content-Security-Policy": SVG_CONTENT_SECURITY_POLICY }
            : {}),
    };
}

function weakFileEtag(size: number, mtimeMs: number): string {
    return `W/"${size.toString(16)}-${Math.trunc(mtimeMs).toString(16)}"`;
}

function matchesIfNoneMatch(ifNoneMatch: string | null, etag: string): boolean {
    if (ifNoneMatch === null) return false;
    const target = etag.trim().replace(/^W\//i, "");
    if (target.length === 0) return false;
    return ifNoneMatch.split(",").some((value) => {
        const candidate = value.trim();
        return candidate === "*" || candidate.replace(/^W\//i, "") === target;
    });
}

type ByteRange =
    | { kind: "unsatisfiable" }
    | { kind: "range"; offset: number; length: number; contentRange: string };

/** A single `bytes=` range; null means "ignore the header and send everything". */
function byteRange(header: string, size: number): ByteRange | null {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
    if (!match || (!match[1] && !match[2])) return null;
    const first = match[1] ? Number(match[1]) : null;
    const last = match[2] ? Number(match[2]) : null;
    if (first !== null && last !== null && last < first) return null;
    if (size === 0 || (first !== null && first >= size) || (first === null && last === 0)) {
        return { kind: "unsatisfiable" };
    }
    const start = first ?? (last !== null && last >= size ? 0 : size - (last ?? 0));
    const end = first === null || last === null || last >= size ? size - 1 : last;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
        return { kind: "unsatisfiable" };
    }
    return {
        kind: "range",
        offset: start,
        length: end - start + 1,
        contentRange: `bytes ${start}-${end}/${size}`,
    };
}

/** Fills as much of `chunk` as it can from `position`. */
type ReadBytes = (chunk: Uint8Array, position: number) => Promise<{ bytesRead: number }>;

function fdReader(resolved: ResolvedMedia): ReadBytes {
    return (chunk, position) => readFd(resolved.media.fd, chunk, 0, chunk.byteLength, position);
}

function memoryReader(bytes: Uint8Array): ReadBytes {
    return (chunk, position) => {
        const slice = bytes.subarray(position, position + chunk.byteLength);
        chunk.set(slice);
        return Promise.resolve({ bytesRead: slice.byteLength });
    };
}

/**
 * Reads `length` bytes from `offset` in 64 KiB chunks. `release` (which closes
 * the fd) runs once: at the end, on a read error, when the client cancels, or
 * when its phone is unpaired; a cancel waits for a read in flight so the fd is
 * never closed under it.
 */
function mediaStream(
    { stillAllowed }: ResolvedMedia,
    readBytes: ReadBytes,
    offset: number,
    length: number,
    release: () => Promise<void>,
    suffix?: Uint8Array,
): ReadableStream<Uint8Array> {
    let position = offset;
    let remaining = length;
    let reading: Promise<unknown> = Promise.resolve();
    let pairingCheck: ReturnType<typeof setInterval> | undefined;
    const finish = (): Promise<void> => {
        clearInterval(pairingCheck);
        return release();
    };
    const checkAllowed = (): void => {
        if (stillAllowed?.() === false) throw new Error("Media access was revoked");
    };
    return new ReadableStream<Uint8Array>(
        {
            start(controller) {
                if (!stillAllowed) return;
                // A phone that stopped reading pulls no more chunks, so nothing else would notice.
                pairingCheck = setInterval(() => {
                    try {
                        checkAllowed();
                    } catch (error) {
                        clearInterval(pairingCheck);
                        void reading.then(finish).finally(() => controller.error(error));
                    }
                }, PAIRING_CHECK_MS);
            },
            async pull(controller) {
                try {
                    checkAllowed();
                    const chunk = new Uint8Array(Math.min(STREAM_CHUNK_BYTES, remaining));
                    const pending = readBytes(chunk, position);
                    reading = pending.catch(() => undefined);
                    const { bytesRead } = await pending;
                    checkAllowed();
                    position += bytesRead;
                    remaining -= bytesRead;
                    if (bytesRead > 0) controller.enqueue(chunk.subarray(0, bytesRead));
                    // A file that shrank since it was opened ends early.
                    if (remaining <= 0 || bytesRead === 0) {
                        if (suffix) controller.enqueue(suffix);
                        await finish();
                        controller.close();
                    }
                } catch (error) {
                    await finish();
                    controller.error(error);
                }
            },
            async cancel() {
                await reading;
                await finish();
            },
        },
        { highWaterMark: 0 },
    );
}

async function mediaResponse(
    req: Request,
    resolved: ResolvedMedia,
    fileName: string,
    finish: () => Promise<void>,
): Promise<Response> {
    const { media } = resolved;
    const method = req.method === "HEAD" ? "HEAD" : "GET";
    const headers = mediaHeaders(resolved, fileName);

    if (
        resolved.mimeType === "text/html" &&
        !resolved.download &&
        new URL(req.url).searchParams.has(HTML_RENDER_FULLSCREEN_PARAM)
    ) {
        const suffix = Buffer.from(HTML_RENDER_ESCAPE_SCRIPT);
        headers["Content-Length"] = String(media.size + suffix.byteLength);
        if (method === "HEAD") {
            await finish();
            return new Response(null, { status: 200, headers });
        }
        return new Response(
            mediaStream(resolved, fdReader(resolved), 0, media.size, finish, suffix),
            {
                status: 200,
                headers,
            },
        );
    }

    // Every type carries the validator; audio, video and mobile claims stay `no-store`.
    headers["Last-Modified"] = new Date(media.mtimeMs).toUTCString();
    headers.ETag = weakFileEtag(media.size, media.mtimeMs);
    if (matchesIfNoneMatch(req.headers.get("if-none-match"), headers.ETag)) {
        await finish();
        return new Response(null, {
            status: 304,
            headers: { ...headers, Vary: "Accept-Encoding" },
        });
    }

    let status = 200;
    let offset = 0;
    let length = media.size;
    headers["Accept-Ranges"] = "bytes";
    // If-Range requires a matching validator. A full response is safe when we cannot validate it.
    const rangeHeader = req.headers.get("range");
    if (method === "GET" && rangeHeader && !req.headers.has("if-range")) {
        const range = byteRange(rangeHeader, media.size);
        if (range?.kind === "unsatisfiable") {
            await finish();
            return new Response(null, {
                status: 416,
                headers: { ...headers, "Content-Range": `bytes */${media.size}` },
            });
        }
        if (range?.kind === "range") {
            status = 206;
            offset = range.offset;
            length = range.length;
            headers["Content-Range"] = range.contentRange;
        }
    }

    headers["Content-Length"] = String(length);
    if (method === "HEAD" || length === 0) {
        await finish();
        return new Response(null, { status, headers });
    }
    return new Response(mediaStream(resolved, fdReader(resolved), offset, length, finish), {
        status,
        headers,
    });
}

/**
 * What a phone gets in place of the stored file: a page without its media, that media, or a small
 * copy of an image. Null when the file itself is to be sent.
 */
async function lightResponse(
    req: Request,
    resolved: ResolvedMedia,
    light: LightMedia,
): Promise<Response | null> {
    const { media, part, partUrl } = resolved;
    const query = new URL(req.url).searchParams;
    const headers = mediaHeaders(resolved, "");
    let bytes: Uint8Array;
    if (partUrl) {
        if (!query.has(MEDIA_LIGHT_PAGE_PARAM)) return null;
        const html = (await readMedia(media)).toString("latin1");
        const page = lightenPage(
            html,
            (found, mimeType) => `${partUrl(found, mimeType)}?${PART_PARAM}`,
        );
        const suffix = query.has(HTML_RENDER_FULLSCREEN_PARAM) ? HTML_RENDER_ESCAPE_SCRIPT : "";
        bytes = Buffer.concat([Buffer.from(page, "latin1"), Buffer.from(suffix)]);
        // The policy allows media over https only; a phone on plain http needs the host named.
        const host = req.headers.get("host");
        if (host && HOST.test(host)) {
            headers["Content-Security-Policy"] = HTML_RENDER_PAGE_CSP.replace(
                "default-src https:",
                `default-src https: ${host}`,
            );
        }
        headers.Vary = "Accept-Encoding";
        if (/\bgzip\b/i.test(req.headers.get("accept-encoding") ?? "")) {
            bytes = await gzipBytes(bytes);
            headers["Content-Encoding"] = "gzip";
        }
    } else {
        if (part) {
            headers["Cache-Control"] = `private, max-age=${PART_MAX_AGE_SECONDS}`;
            headers.ETag = `W/"${part.offset.toString(16)}-${part.length.toString(16)}"`;
            if (matchesIfNoneMatch(req.headers.get("if-none-match"), headers.ETag)) {
                return new Response(null, { status: 304, headers });
            }
        }
        // Only a phone asks for small copies.
        const size = resolved.cache === "mobile" ? Number(query.get(MEDIA_PREVIEW_PARAM)) : 0;
        const made = part
            ? await light.part(media, resolved.mimeType, part)
            : !resolved.download && Object.values<number>(MEDIA_PREVIEW_SIZES).includes(size)
              ? await light.preview(media, resolved.mimeType, size)
              : null;
        if (!made) return null;
        bytes = made.bytes;
        headers["Content-Type"] = made.mimeType;
        headers["Accept-Ranges"] = "bytes";
    }
    if (resolved.stillAllowed?.() === false) return notFound();

    let status = 200;
    let offset = 0;
    let length = bytes.byteLength;
    const rangeHeader = req.headers.get("range");
    if (!partUrl && req.method === "GET" && rangeHeader && !req.headers.has("if-range")) {
        const range = byteRange(rangeHeader, bytes.byteLength);
        if (range?.kind === "unsatisfiable") {
            return new Response(null, {
                status: 416,
                headers: { ...headers, "Content-Range": `bytes */${bytes.byteLength}` },
            });
        }
        if (range?.kind === "range") {
            status = 206;
            offset = range.offset;
            length = range.length;
            headers["Content-Range"] = range.contentRange;
        }
    }
    headers["Content-Length"] = String(length);
    if (req.method === "HEAD" || length === 0) return new Response(null, { status, headers });
    const body = mediaStream(resolved, memoryReader(bytes), offset, length, () =>
        Promise.resolve(),
    );
    return new Response(body, { status, headers });
}

/** A `Content-Length` that is a plain non-negative integer, else null. */
function contentLength(req: Request): number | null {
    const header = req.headers.get("content-length");
    if (header === null || !/^\d+$/.test(header.trim())) return null;
    const length = Number(header.trim());
    return Number.isSafeInteger(length) ? length : null;
}

/**
 * `GET|HEAD /api/media/<token>/<name>` serves a signed media file;
 * `POST /api/media/upload/<token>` receives the bytes of a signed chat
 * attachment upload (an empty response whose status is the outcome), and
 * `OPTIONS` on the same path answers its preflight.
 */
function registerMediaRoutes({ apiRouter, mediaAccess, attachments }: MediaRouteDeps): void {
    let activeStreams = 0;
    const light = createLightMedia();

    /** Answers from memory, so the file is closed before the first byte is sent. */
    const serveLight = async (req: Request): Promise<Response | null> => {
        const match = matchMediaRoute(req.method, new URL(req.url).pathname);
        if (match?.kind !== "read" || !mediaAccess) return notFound();
        const resolved = await mediaAccess.resolve(match.token, match.name);
        if (resolved === null) return notFound();
        try {
            return await lightResponse(req, resolved, light);
        } finally {
            await resolved.media.close();
        }
    };

    const serveRead = async (req: Request): Promise<Response> => {
        const { pathname, searchParams } = new URL(req.url);
        const match = matchMediaRoute(req.method, pathname);
        if (match?.kind !== "read" || !mediaAccess) return notFound();
        if (searchParams.has(PART_PARAM) || searchParams.has(MEDIA_PREVIEW_PARAM)) {
            const served = light.run(() => serveLight(req));
            if (served === null) return emptyResponse(503, "Too many media requests");
            const response = await served;
            if (response) return response;
        }
        if (activeStreams >= MAX_CONCURRENT_STREAMS) {
            return emptyResponse(503, "Too many media streams");
        }

        // The slot is held from here until the fd is closed, however the response ends.
        activeStreams += 1;
        let resolved: ResolvedMedia | null = null;
        let finished = false;
        const finish = async (): Promise<void> => {
            if (finished) return;
            finished = true;
            try {
                await resolved?.media.close();
            } finally {
                activeStreams -= 1;
            }
        };
        try {
            resolved = await mediaAccess.resolve(match.token, match.name);
            if (resolved === null) {
                await finish();
                return notFound();
            }
            if (resolved.part || (resolved.partUrl && searchParams.has(MEDIA_LIGHT_PAGE_PARAM))) {
                const current = resolved;
                const served = light.run(() => lightResponse(req, current, light));
                const response = served && (await served);
                if (response || !served) {
                    await finish();
                    return response ?? emptyResponse(503, "Too many media requests");
                }
            }
            return await mediaResponse(req, resolved, match.name, finish);
        } catch (error) {
            await finish();
            throw error;
        }
    };

    apiRouter.register("GET", "/api/media/:token/:name", serveRead);
    apiRouter.register("HEAD", "/api/media/:token/:name", serveRead);

    apiRouter.register("OPTIONS", "/api/media/upload/:token", async (req) => {
        if (matchMediaRoute(req.method, new URL(req.url).pathname)?.kind !== "preflight") {
            return notFound();
        }
        return new Response(null, {
            status: 204,
            headers: {
                ...CORS_HEADERS,
                "Access-Control-Allow-Methods": "POST",
                "Access-Control-Allow-Headers": "Content-Type",
            },
        });
    });
    apiRouter.register("POST", "/api/media/upload/:token", async (req) => {
        const match = matchMediaRoute(req.method, new URL(req.url).pathname);
        if (match?.kind !== "upload" || !attachments) return notFound();
        // An upload body streams too, so it takes one of the same slots.
        if (activeStreams >= MAX_CONCURRENT_STREAMS) {
            return emptyResponse(503, "Too many media streams");
        }
        activeStreams += 1;
        try {
            const status = await attachments.receive(match.token, req.body, contentLength(req));
            return emptyResponse(status);
        } finally {
            activeStreams -= 1;
        }
    });
}

export { registerMediaRoutes };
