import { isHomePath, isRefusedWindowsPath } from "./path-rules";
// Ported from t3code (MIT): apps/server/src/assets/AssetAccess.ts at 9fee7d719e
// (media-file mint, token claims and the exact-file fetch checks).
import {
    fileMediaMimeType,
    isSendableImageMime,
    MEDIA_LIMITS,
    MEDIA_ROUTE_PREFIX,
    readImageSize,
    type MediaUrlCreateResponse,
    type SdkMediaResource,
} from "@taskflow/shared";
import { read } from "fs";
import { realpath } from "fs/promises";
import { posix, win32 } from "path";
import { promisify } from "util";
import type { MediaPart } from "./light-media";
import type { MediaStore } from "./media-store";
import { isForbidden, openMediaFile, type OpenedMedia } from "./open-media-file";
import type { PayloadSigner } from "./payload-signer";

const readFd = promisify(read);

const DISPLAY_NAME_MAX_BYTES = 100;
/** Image headers carry their size near the start; never read more than this to find it. */
const HEADER_READ_BYTES = 256 * 1024;
/** A page left open asks for some of its media late; the pairing is still checked each time. */
const PART_TTL_MS = 24 * 3_600_000;

type MediaErrorCode = "not-found" | "forbidden" | "not-media";

export class MediaError extends Error {
    constructor(readonly code: MediaErrorCode) {
        super(`Media ${code}`);
        this.name = "MediaError";
    }
}

export type MintPrincipal = { kind: "local" } | { kind: "mobile"; mobileSessionId: string };

export interface MediaAccessDeps {
    signer: PayloadSigner;
    store: MediaStore;
    now(): number;
    forbiddenRoots: string[];
    /**
     * Live sessions (published or not) and saved transcripts alike; null when
     * the session no longer exists or its owner is being removed. Its tail is a
     * synchronous check of the session's current owner and closing state. Not
     * `loadSdkTranscript`, which rejects live sessions.
     */
    sessionContext(sessionId: string): Promise<{ cwd: string | null } | null>;
    /** The async mobile eligibility lookup only; pairing and Mobile Access are `mobilePairingActive`. */
    mobileEligible(sessionId: string): Promise<boolean>;
    /** Synchronous: the pairing is active and Mobile Access is on. */
    mobilePairingActive(mobileSessionId: string): boolean;
    /** The store file name in `tool/`. */
    toolOutputImage(
        sessionId: string,
        itemId: string,
        index: number,
    ): Promise<{ name: string; mimeType: string } | null>;
    /** The copy kept of an image the agent viewed; `name` is the store file in `tool/`. */
    viewedImage?(
        sessionId: string,
        absolutePath: string,
    ): Promise<{ name: string; mimeType: string } | null>;
    /** From `att/<id>.json`; `name` is the store file in `att/`. */
    attachment(
        sessionId: string,
        attachmentId: string,
    ): Promise<{ name: string; displayName: string; mimeType: string } | null>;
    /** Path flavour for string checks; defaults to `process.platform`. Tests inject `"win32"`. */
    platform?: NodeJS.Platform;
    /** URL lifetime; defaults to `MEDIA_LIMITS.urlTtlMs`. Dev sandboxes shorten it. */
    urlTtlMs?: number;
}

export interface ResolvedMedia {
    /** The caller owns the fd and closes it on every response path. */
    media: OpenedMedia;
    mimeType: string;
    download: boolean;
    cache: "desktop" | "mobile";
    expiresAt: number;
    /** Only for a phone, asked while its bytes are sent: false once it is unpaired. */
    stillAllowed?: () => boolean;
    /** The URL names only this base64 run of the file; `mimeType` is the type of what it encodes. */
    part?: MediaPart;
    /** Only for a page shown on a phone: a URL (path) for media embedded in it. */
    partUrl?: (part: MediaPart, mimeType: string) => string;
}

export interface MediaAccess {
    /** Throws `MediaError`. */
    mint(
        principal: MintPrincipal,
        sessionId: string,
        resource: SdkMediaResource,
        opts?: { download?: boolean },
    ): Promise<MediaUrlCreateResponse>;
    /** `fileName` is the decoded last URL segment. Null means 404. */
    resolve(token: string, fileName: string): Promise<ResolvedMedia | null>;
}

type StoreArea = "tool" | "att" | "html";

type MediaClaims = {
    v: 1;
    sid: string;
    msid?: string;
    exp: number;
    dl?: true;
    name: string;
    /** `mime` is decided at mint: the file's from the literal path, the store entry's sniffed. */
    src:
        | { kind: "file"; path: string; dev: number; ino: number; mime: string }
        | { kind: "store"; area: StoreArea; file: string; mime: string; part?: MediaPart };
};

type MediaSessionHooks = Pick<
    MediaAccessDeps,
    "sessionContext" | "mobileEligible" | "mobilePairingActive"
>;

/** The session hooks of `MediaAccessDeps`, wired the same way by the backend and its tests. */
export function mediaSessionHooks(source: {
    lifecycle: {
        getMediaSessionContext: MediaAccessDeps["sessionContext"];
        isSessionMobileEligible: MediaAccessDeps["mobileEligible"];
    };
    isMobileSessionActive(mobileSessionId: string): boolean;
    isMobileEnabled(): boolean;
}): MediaSessionHooks {
    return {
        sessionContext: (sessionId) => source.lifecycle.getMediaSessionContext(sessionId),
        mobileEligible: (sessionId) => source.lifecycle.isSessionMobileEligible(sessionId),
        mobilePairingActive: (mobileSessionId) =>
            source.isMobileSessionActive(mobileSessionId) && source.isMobileEnabled(),
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isClaimsSource(value: unknown): value is MediaClaims["src"] {
    if (!isRecord(value)) return false;
    if (typeof value.mime !== "string") return false;
    if (value.kind === "file") {
        return (
            typeof value.path === "string" &&
            Number.isFinite(value.dev) &&
            Number.isFinite(value.ino)
        );
    }
    return (
        value.kind === "store" &&
        (value.area === "tool" || value.area === "att" || value.area === "html") &&
        typeof value.file === "string" &&
        (value.part === undefined || isMediaPart(value.part))
    );
}

function isMediaPart(value: unknown): value is MediaPart {
    return (
        isRecord(value) && Number.isSafeInteger(value.offset) && Number.isSafeInteger(value.length)
    );
}

function isMediaClaims(value: unknown): value is MediaClaims {
    return (
        isRecord(value) &&
        value.v === 1 &&
        typeof value.sid === "string" &&
        (value.msid === undefined || typeof value.msid === "string") &&
        Number.isFinite(value.exp) &&
        (value.dl === undefined || value.dl === true) &&
        typeof value.name === "string" &&
        isClaimsSource(value.src)
    );
}

/** Path separators and C0/C1 control characters. */
function isStrippedChar(char: string): boolean {
    const code = char.codePointAt(0) ?? 0;
    return char === "/" || char === "\\" || code < 0x20 || (code >= 0x7f && code <= 0x9f);
}

function truncateUtf8(value: string, maxBytes: number): string {
    let out = "";
    let bytes = 0;
    for (const char of value) {
        const size = Buffer.byteLength(char);
        if (bytes + size > maxBytes) break;
        out += char;
        bytes += size;
    }
    return out;
}

/** ≤ 100 bytes, no separators or control characters; a cut keeps the extension. */
export function displayName(raw: string): string {
    let kept = "";
    for (const char of raw) if (!isStrippedChar(char)) kept += char;
    const clean = kept.trim();
    const extension = /\.[A-Za-z0-9-]{1,16}$/.exec(clean)?.[0] ?? "";
    const stem = clean.slice(0, clean.length - extension.length);
    const cut = truncateUtf8(stem, DISPLAY_NAME_MAX_BYTES - Buffer.byteLength(extension));
    return cut.length > 0 ? `${cut}${extension}` : `media${extension}`;
}

/** Displayed size from at most `HEADER_READ_BYTES` of the file's start. */
async function headerImageSize(
    media: OpenedMedia,
    mimeType: string,
): Promise<{ width: number; height: number } | null> {
    if (!mimeType.startsWith("image/")) return null;
    const length = Math.min(media.size, HEADER_READ_BYTES);
    if (length <= 0) return null;
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await readFd(media.fd, buffer, 0, length, 0);
    return readImageSize(buffer.subarray(0, bytesRead));
}

/**
 * The absolute path a client or agent named, or a `MediaError`; touches no filesystem. `cwd` is
 * null when a relative path has nothing to resolve against.
 */
export function requestedFilePath(
    raw: string,
    cwd: string | null,
    platform: NodeJS.Platform = process.platform,
): string {
    const windows = platform === "win32";
    const flavour = windows ? win32 : posix;
    if (raw.length === 0 || raw.includes("\0")) throw new MediaError("not-found");
    if (isHomePath(raw, windows)) throw new MediaError("forbidden");
    if (windows && isRefusedWindowsPath(raw)) throw new MediaError("forbidden");
    if (flavour.isAbsolute(raw)) return flavour.resolve(raw);
    if (cwd === null) throw new MediaError("not-found");
    if (windows && isRefusedWindowsPath(cwd)) throw new MediaError("forbidden");
    if (!flavour.isAbsolute(cwd)) throw new MediaError("not-found");
    return flavour.resolve(cwd, raw);
}

/**
 * `TASKFLOW_MEDIA_URL_TTL_MS` shortens media URL lifetimes for manual re-mint checks; it is read
 * only when `TASKFLOW_DEV=1`.
 */
export function devMediaUrlTtl(env: Record<string, string | undefined>): { urlTtlMs?: number } {
    if (env.TASKFLOW_DEV !== "1") return {};
    const ttl = Number(env.TASKFLOW_MEDIA_URL_TTL_MS);
    return Number.isInteger(ttl) && ttl >= 60_000 ? { urlTtlMs: ttl } : {};
}

/** Signs per-file media URLs and redeems them, rechecking the session at every step. */
export function createMediaAccess(deps: MediaAccessDeps): MediaAccess {
    const platform = deps.platform ?? process.platform;
    const flavour = platform === "win32" ? win32 : posix;

    /**
     * The mobile eligibility lookup first, then the session lookup (whose tail
     * checks the current owner synchronously), then, with no await after it,
     * the pairing and Mobile Access. `context` is null when the session is not
     * readable; `allowed` is false when the mobile checks fail.
     */
    const sessionChecks = async (
        sid: string,
        msid: string | undefined,
    ): Promise<{ context: { cwd: string | null } | null; allowed: boolean }> => {
        const eligible = msid === undefined || (await deps.mobileEligible(sid));
        const context = await deps.sessionContext(sid);
        const allowed = eligible && (msid === undefined || deps.mobilePairingActive(msid));
        return { context, allowed };
    };

    /** Redemption: session and pairing checks, then expiry, all decided after the last await. */
    const claimsStillValid = async (claims: MediaClaims): Promise<boolean> => {
        const { context, allowed } = await sessionChecks(claims.sid, claims.msid);
        return context !== null && allowed && claims.exp > deps.now();
    };

    const storeEntry = async (
        sessionId: string,
        resource: Exclude<SdkMediaResource, { kind: "file" }>,
    ): Promise<{ area: StoreArea; file: string; displayName: string; mimeType: string }> => {
        if (resource.kind === "html-render") {
            if (!/^[a-z0-9-]{1,64}$/.test(resource.renderId)) throw new MediaError("not-found");
            return {
                area: "html",
                file: resource.renderId + ".html",
                displayName: resource.renderId + ".html",
                mimeType: "text/html",
            };
        }
        if (resource.kind === "tool-output") {
            const entry = await deps.toolOutputImage(sessionId, resource.itemId, resource.index);
            if (!entry) throw new MediaError("not-found");
            return {
                area: "tool",
                file: entry.name,
                displayName: entry.name,
                mimeType: entry.mimeType,
            };
        }
        const entry = await deps.attachment(sessionId, resource.attachmentId);
        if (!entry) throw new MediaError("not-found");
        return {
            area: "att",
            file: entry.name,
            displayName: entry.displayName,
            mimeType: entry.mimeType,
        };
    };

    const storePathOrNull = (sessionId: string, area: StoreArea, file: string): string | null => {
        try {
            return deps.store.path(sessionId, area, file);
        } catch {
            return null;
        }
    };

    const partUrl = (
        claims: MediaClaims,
        src: Extract<MediaClaims["src"], { kind: "store" }>,
        part: MediaPart,
        mime: string,
    ): string => {
        const name = mime.replace("/", ".");
        const token = deps.signer.sign({
            ...claims,
            exp: deps.now() + PART_TTL_MS,
            name,
            src: { ...src, mime, part },
        } satisfies MediaClaims);
        return `${MEDIA_ROUTE_PREFIX}/${token}/${encodeURIComponent(name)}`;
    };

    return {
        async mint(principal, sessionId, resource, opts) {
            if (resource.kind === "file") {
                // Refuse a bad path before anything is looked up; "/" is any absolute directory.
                requestedFilePath(resource.path, flavour.sep, platform);
            }

            const { context, allowed } = await sessionChecks(
                sessionId,
                principal.kind === "mobile" ? principal.mobileSessionId : undefined,
            );
            if (context === null) throw new MediaError("not-found");
            if (!allowed) throw new MediaError("forbidden");

            const target = deps.now() + (deps.urlTtlMs ?? MEDIA_LIMITS.urlTtlMs);
            const expiresAt =
                resource.kind === "html-render"
                    ? (Math.floor(target / 1_800_000) + 1) * 1_800_000
                    : target;
            let src: MediaClaims["src"];
            let name: string;
            let media: OpenedMedia | null;
            let mimeType: string;

            if (resource.kind === "file") {
                const requested = requestedFilePath(resource.path, context.cwd, platform);
                // Eligibility and type come from the path the client named, not its target.
                const requestedMime = fileMediaMimeType(requested);
                if (requestedMime === null) throw new MediaError("not-media");
                const canonical = await realpath(requested).catch(() => null);
                if (canonical !== null && (await isForbidden(canonical, deps.forbiddenRoots))) {
                    throw new MediaError("forbidden");
                }
                media =
                    canonical === null
                        ? null
                        : await openMediaFile(canonical, { canonical }, deps.forbiddenRoots);
                if (canonical !== null && media !== null) {
                    mimeType = requestedMime;
                    src = {
                        kind: "file",
                        path: canonical,
                        dev: media.dev,
                        ino: media.ino,
                        mime: requestedMime,
                    };
                } else {
                    // Agents delete their screenshots; the copy kept when it was viewed stays.
                    const kept = await deps.viewedImage?.(sessionId, requested);
                    const path = kept ? storePathOrNull(sessionId, "tool", kept.name) : null;
                    media = path ? await openMediaFile(path, { canonical: path }, []) : null;
                    if (!kept || media === null) throw new MediaError("not-found");
                    mimeType = kept.mimeType;
                    src = { kind: "store", area: "tool", file: kept.name, mime: kept.mimeType };
                }
                name = displayName(flavour.basename(requested));
            } else {
                const entry = await storeEntry(sessionId, resource);
                if (resource.kind !== "html-render" && !isSendableImageMime(entry.mimeType))
                    throw new MediaError("not-media");
                const path = storePathOrNull(sessionId, entry.area, entry.file);
                if (path === null) throw new MediaError("not-found");
                media = await openMediaFile(path, { canonical: path }, []);
                if (media === null) throw new MediaError("not-found");
                mimeType = entry.mimeType;
                src = { kind: "store", area: entry.area, file: entry.file, mime: entry.mimeType };
                name = displayName(entry.displayName);
            }

            let size: { width: number; height: number } | null;
            try {
                size = await headerImageSize(media, mimeType);
            } finally {
                await media.close();
            }

            const claims: MediaClaims = {
                v: 1,
                sid: sessionId,
                ...(principal.kind === "mobile" ? { msid: principal.mobileSessionId } : {}),
                exp: expiresAt,
                ...(opts?.download ? { dl: true } : {}),
                name,
                src,
            };
            const token = deps.signer.sign(claims);
            return {
                url: `${MEDIA_ROUTE_PREFIX}/${token}/${encodeURIComponent(name)}`,
                expiresAt: new Date(expiresAt).toISOString(),
                ...(resource.kind === "file"
                    ? { revision: `${media.dev}:${media.ino}:${media.size}:${media.mtimeMs}` }
                    : {}),
                ...(size ? { width: size.width, height: size.height } : {}),
            };
        },

        async resolve(token, fileName) {
            const claims = deps.signer.verify(token, isMediaClaims);
            if (claims === null) return null;
            if (claims.exp <= deps.now()) return null;
            if (claims.name !== fileName) return null;
            if (!(await claimsStillValid(claims))) return null;

            const { src } = claims;
            let media: OpenedMedia | null;
            if (src.kind === "file") {
                media = await openMediaFile(
                    src.path,
                    { dev: src.dev, ino: src.ino },
                    deps.forbiddenRoots,
                );
            } else {
                const path = storePathOrNull(claims.sid, src.area, src.file);
                if (path === null) return null;
                media = await openMediaFile(path, { canonical: path }, []);
            }
            if (media === null) return null;

            // The session, pairing or clock may have moved while the file was opened.
            let stillAllowed = false;
            try {
                stillAllowed = await claimsStillValid(claims);
            } finally {
                if (!stillAllowed) await media.close();
            }
            if (!stillAllowed) return null;

            const { msid } = claims;
            return {
                media,
                mimeType: src.mime,
                download: claims.dl === true,
                cache: msid === undefined ? "desktop" : "mobile",
                expiresAt: claims.exp,
                ...(msid === undefined
                    ? {}
                    : { stillAllowed: () => deps.mobilePairingActive(msid) }),
                ...(src.kind === "store" && src.part ? { part: src.part } : {}),
                ...(src.kind === "store" &&
                src.area === "html" &&
                !src.part &&
                !claims.dl &&
                msid !== undefined
                    ? { partUrl: (part, mime) => partUrl(claims, src, part, mime) }
                    : {}),
            };
        },
    };
}
