// Ported from t3code (MIT): apps/server/src/assets/AttachmentUpload.ts at 9fee7d719e (signed
// upload URL, exact byte count, `.part` then no-overwrite `link`, free-disk floor) and
// attachmentStore.ts (pending ids, claim by copy, sweep).
import { randomUUID } from "crypto";
import {
    copyFile,
    link,
    lstat,
    mkdir,
    open,
    readdir,
    readFile,
    rename,
    statfs,
    unlink,
    writeFile,
    type FileHandle,
} from "fs/promises";
import { dirname } from "path";
import {
    isSendableImageMime,
    MEDIA_LIMITS,
    MEDIA_ROUTE_PREFIX,
    readImageSize,
    sniffImageMime,
    type AttachmentUploadCreateResponse,
} from "@taskflow/shared";
import { KeyedQueue } from "../keyed-queue";
import { displayName, type MediaAccessDeps, type MintPrincipal } from "./media-access";
import { IMAGE_EXTENSIONS, type MediaStore, type Reservation } from "./media-store";
import type { PayloadSigner } from "./payload-signer";
import type { SdkPromptImage } from "../sdk/types";
import { UUID_PATTERN } from "../../utils/uuid";

export interface AttachmentStoreDeps {
    signer: PayloadSigner;
    store: MediaStore;
    now(): number;
    /** Runs `step` in the session's mutation queue (the lifecycle's `sessionQueue.run`). */
    inSessionQueue<T>(sessionId: string, step: () => Promise<T>): Promise<T>;
    /**
     * Async: the session can take a prompt from `principal` (live, published, not closing;
     * mobile: pairing active + mobile-eligible, rechecked synchronously after its last await).
     * Returns the live generation, or null. (Task 4.2 adds the imageInput check inside it.)
     */
    uploadTarget(sessionId: string, principal: MintPrincipal): Promise<string | null>;
    /** Sync: the live, published, not-closed, not-closing session's generation, else null. */
    liveGeneration(sessionId: string): string | null;
    mobileEligible: MediaAccessDeps["mobileEligible"];
    /** Sync: the session's owner still lets a phone send it prompts (checked inside the queue). */
    mobileEligibleSync(sessionId: string): boolean;
    mobilePairingActive: MediaAccessDeps["mobilePairingActive"];
    /** Free bytes on the store's volume; default uses `statfs` from fs/promises. Tests inject. */
    freeDiskBytes?(dir: string): Promise<number>;
}

type ReceiveStatus = 204 | 400 | 404 | 409 | 413 | 507;

export interface AttachmentClaimBudget {
    existingCount: number;
    existingBytes: number;
    existingIds?: ReadonlySet<string>;
}

export interface AttachmentStore {
    /** Rebuilds pending uploads from disk (after `store.init()`, before serving). */
    init(): Promise<void>;
    createUpload(
        principal: MintPrincipal,
        sessionId: string,
        input: { name: string; mimeType: string; sizeBytes: number },
    ): Promise<AttachmentUploadCreateResponse>;
    receive(
        token: string,
        body: ReadableStream<Uint8Array> | null,
        contentLength: number | null,
    ): Promise<ReceiveStatus>;
    /** Each claimed image's `file` is the absolute path of its bytes in `att/`. */
    claim(
        sessionId: string,
        pendingIds: string[],
        budget?: AttachmentClaimBudget,
    ): Promise<SdkPromptImage[]>;
    /** Resolves already-claimed attachment ids from their manifests and files in `att/`. */
    resolveClaimed(sessionId: string, attachmentIds: readonly string[]): Promise<SdkPromptImage[]>;
    /** Reclaims already-claimed `att/` files and quota for unreferenced discarded attachments. */
    discardClaimed(sessionId: string, attachmentIds: readonly string[]): Promise<void>;
    /** Moves already-claimed `att/` files back to `pending/` so the composer can retry or discard them. */
    restorePending(sessionId: string, attachmentIds: readonly string[]): Promise<void>;
    discard(sessionId: string, pendingIds: string[]): Promise<void>;
    lookup(
        sessionId: string,
        attachmentId: string,
    ): Promise<{ name: string; displayName: string; mimeType: string } | null>;
    sweep(): Promise<void>;
}

type ImageMime = keyof typeof IMAGE_EXTENSIONS;

type UploadState = "reserved" | "receiving" | "publishing" | "ready" | "removed";

interface PendingUpload {
    id: string;
    sessionId: string;
    /** The live generation the upload is bound to; null for uploads restored at startup. */
    generation: string | null;
    name: string;
    mimeType: ImageMime;
    sizeBytes: number;
    expiresAt: number;
    state: UploadState;
    /** Held from `createUpload` until publication commits it; null once ready. */
    reservation: Reservation | null;
    /** The receiving attempt; `discard` and the sweep abort it. */
    attempt: AbortController | null;
    readyAt: number;
    /**
     * Restored by `init()`: `store.init()` counted its body and manifest, so deleting
     * them gives back their sizes on disk. Otherwise only `sizeBytes` was committed.
     */
    recovered: boolean;
}

type UploadClaims = {
    v: 1;
    up: true;
    sid: string;
    msid?: string;
    id: string;
    gen: string;
    exp: number;
    size: number;
    mime: string;
};

interface Manifest {
    name: string;
    mimeType: ImageMime;
    sizeBytes: number;
    width?: number;
    height?: number;
}

const PENDING_ID = new RegExp(`^pending-(${UUID_PATTERN})$`);
const ATT_ID = new RegExp(`^att-${UUID_PATTERN}$`);
const PENDING_FILE = new RegExp(`^(pending-${UUID_PATTERN})\\.(part|json|png|jpg|gif|webp)$`);
const MIN_FREE_DISK_BYTES = 1024 * 1024 * 1024;
/** A part, or half of a body/manifest pair, older than this with no attempt is abandoned. */
const STALE_FILE_MS = 3_600_000;
/** Image headers carry their size near the start; never keep more than this to find it. */
const HEADER_BYTES = 256 * 1024;

function hasCode(error: unknown, ...codes: string[]): boolean {
    return (
        error instanceof Error &&
        "code" in error &&
        typeof error.code === "string" &&
        codes.includes(error.code)
    );
}

const isDiskFull = (error: unknown) => hasCode(error, "ENOSPC", "EDQUOT");

async function ignoreMissing(work: Promise<unknown>): Promise<void> {
    try {
        await work;
    } catch (error) {
        if (!hasCode(error, "ENOENT")) throw error;
    }
}

async function readdirOrEmpty(dir: string): Promise<string[]> {
    try {
        return await readdir(dir);
    } catch {
        return [];
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isImageMime(value: unknown): value is ImageMime {
    return typeof value === "string" && isSendableImageMime(value);
}

/** Read-media claims carry `src`; upload claims never do, so neither passes for the other. */
function isUploadClaims(value: unknown): value is UploadClaims {
    return (
        isRecord(value) &&
        value.v === 1 &&
        value.up === true &&
        !("src" in value) &&
        typeof value.sid === "string" &&
        (value.msid === undefined || typeof value.msid === "string") &&
        typeof value.id === "string" &&
        typeof value.gen === "string" &&
        Number.isFinite(value.exp) &&
        Number.isSafeInteger(value.size) &&
        typeof value.mime === "string"
    );
}

function isDimension(value: unknown): boolean {
    return value === undefined || (Number.isSafeInteger(value) && Number(value) > 0);
}

function isManifest(value: unknown): value is Manifest {
    return (
        isRecord(value) &&
        typeof value.name === "string" &&
        isImageMime(value.mimeType) &&
        Number.isSafeInteger(value.sizeBytes) &&
        Number(value.sizeBytes) > 0 &&
        isDimension(value.width) &&
        isDimension(value.height)
    );
}

async function readManifest(path: string): Promise<Manifest | null> {
    try {
        const parsed: unknown = JSON.parse(await readFile(path, "utf-8"));
        return isManifest(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

async function defaultFreeDiskBytes(dir: string): Promise<number> {
    try {
        const disk = await statfs(dir);
        return disk.bavail * disk.bsize;
    } catch {
        // A file system that does not report free space must not block uploads.
        return Number.POSITIVE_INFINITY;
    }
}

async function writeAll(handle: FileHandle, chunk: Uint8Array): Promise<void> {
    let offset = 0;
    while (offset < chunk.byteLength) {
        const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset);
        offset += bytesWritten;
    }
}

/**
 * Chat image uploads: a signed one-shot POST URL per pending upload, received into
 * `pending/` and promoted to `att/` when a prompt claims it. Every byte is reserved in
 * the media store's ledger before anything is written.
 */
export function createAttachmentStore(deps: AttachmentStoreDeps): AttachmentStore {
    const { store } = deps;
    const uploads = new Map<string, PendingUpload>();
    /** Claimed attachments created in this process (whose `.json` manifest was not committed to MediaStore). */
    const inProcessClaimed = new Set<string>();
    const claimedKey = (sessionId: string, attId: string) => `${sessionId}/${attId}`;
    /** One lock per pending id: publication, promotion, discard and sweep. */
    const locks = new KeyedQueue();
    const freeDiskBytes = deps.freeDiskBytes ?? defaultFreeDiskBytes;

    const pendingFile = (sessionId: string, id: string, ext: string) =>
        store.path(sessionId, "pending", `${id}.${ext}`);

    const pendingTally = (sessionId: string): { count: number; bytes: number } => {
        let count = 0;
        let bytes = 0;
        for (const upload of uploads.values()) {
            if (upload.sessionId !== sessionId || upload.state === "removed") continue;
            count += 1;
            bytes += upload.sizeBytes;
        }
        return { count, bytes };
    };

    /** Frees the slot and any reservation. Idempotent. */
    const abandon = (upload: PendingUpload): void => {
        upload.reservation?.release();
        upload.reservation = null;
        upload.attempt = null;
        upload.state = "removed";
    };

    /**
     * Frees the slot of a receiving or publishing upload at once and aborts its attempt.
     * The attempt (or publication) releases the reservation once its part is gone.
     */
    const stopInFlight = (upload: PendingUpload): void => {
        upload.state = "removed";
        upload.attempt?.abort();
    };

    /**
     * Deletes the pending files of `id` (manifest, body of any type, part) and gives
     * committed bytes back to the ledger: `committedBytes` when given (an upload published
     * in this process committed exactly its body), else the sizes on disk of the body and
     * manifest (files `store.init()` counted).
     */
    const deletePendingFiles = async (
        sessionId: string,
        id: string,
        committedBytes?: number,
    ): Promise<void> => {
        let onDisk = 0;
        let bodyGone = false;
        for (const ext of ["json", ...Object.values(IMAGE_EXTENSIONS), "part"]) {
            const file = pendingFile(sessionId, id, ext);
            const info = await lstat(file).catch(() => null);
            if (!info?.isFile()) continue;
            await ignoreMissing(unlink(file));
            if (ext === "part") continue;
            onDisk += info.size;
            if (ext !== "json") bodyGone = true;
        }
        const released = committedBytes === undefined ? onDisk : bodyGone ? committedBytes : 0;
        if (released > 0) store.releaseCommitted(sessionId, released);
    };

    /** Deletes a ready upload's pending files; the caller holds its lock. */
    const deleteReady = (upload: PendingUpload): Promise<void> =>
        deletePendingFiles(
            upload.sessionId,
            upload.id,
            upload.recovered ? undefined : upload.sizeBytes,
        );

    /** Runs `step` holding the lock of every id, taken in sorted order. */
    const withLocks = <T>(ids: string[], step: () => Promise<T>): Promise<T> =>
        [...ids]
            .sort()
            .reduceRight<() => Promise<T>>((inner, id) => () => locks.run(id, inner), step)();

    /** Owns the attempt: streams the body into the part, then publishes it. */
    const receiveOwned = async (
        upload: PendingUpload,
        reservation: Reservation,
        attempt: AbortController,
        claims: UploadClaims,
        body: ReadableStream<Uint8Array> | null,
        contentLength: number | null,
    ): Promise<ReceiveStatus> => {
        if (body === null || contentLength === null || contentLength !== upload.sizeBytes) {
            abandon(upload);
            return 400;
        }
        const endWriter = reservation.openWriter();
        if (!endWriter) {
            abandon(upload);
            return 404;
        }

        // The token's deadline also holds while the body streams.
        const deadline = new AbortController();
        const deadlineTimer = setTimeout(
            () => deadline.abort(),
            Math.max(0, upload.expiresAt - deps.now()),
        );
        const signal = AbortSignal.any([reservation.signal, attempt.signal, deadline.signal]);
        const expired = () => signal.aborted || deps.now() >= upload.expiresAt;
        const part = pendingFile(upload.sessionId, upload.id, "part");
        const header = new Uint8Array(Math.min(upload.sizeBytes, HEADER_BYTES));
        let created = false;
        const file: { handle: FileHandle | null } = { handle: null };

        const stream = async (): Promise<ReceiveStatus> => {
            // The only recursive mkdir, under the writer lease: a removal waits for it.
            await mkdir(dirname(part), { recursive: true, mode: 0o700 });
            let handle: FileHandle;
            try {
                handle = await open(part, "wx", 0o600);
            } catch (error) {
                if (hasCode(error, "EEXIST")) return 409;
                throw error;
            }
            file.handle = handle;
            created = true;

            const reader = body.getReader();
            const cancel = () => void reader.cancel().catch(() => undefined);
            signal.addEventListener("abort", cancel, { once: true });
            let received = 0;
            try {
                for (;;) {
                    if (expired()) return 404;
                    const chunk = await reader.read().catch(() => null);
                    if (expired()) return 404;
                    // A body that errors mid-stream (a dropped client) is short.
                    if (chunk === null) return 400;
                    if (chunk.done) break;
                    const bytes = chunk.value;
                    if (received + bytes.byteLength > upload.sizeBytes) {
                        cancel();
                        return 413;
                    }
                    if (received < header.byteLength) {
                        header.set(bytes.subarray(0, header.byteLength - received), received);
                    }
                    received += bytes.byteLength;
                    await writeAll(handle, bytes);
                }
            } finally {
                signal.removeEventListener("abort", cancel);
            }
            if (received !== upload.sizeBytes) return 400;
            if (sniffImageMime(header) !== upload.mimeType) return 400;
            return 204;
        };

        let status: ReceiveStatus;
        let thrown: { error: unknown } | null = null;
        try {
            status = await stream();
        } catch (error) {
            status = 404;
            if (isDiskFull(error)) status = 507;
            else thrown = { error };
        } finally {
            clearTimeout(deadlineTimer);
        }
        // A close failure means the bytes may not all be on disk.
        if (file.handle !== null) {
            try {
                await file.handle.close();
            } catch (error) {
                if (status === 204) status = isDiskFull(error) ? 507 : 404;
            }
        }
        if (status === 204 && (expired() || upload.state !== "receiving")) status = 404;

        if (status !== 204) {
            // A part this attempt did not create belongs to someone else.
            if (created) await ignoreMissing(unlink(part)).catch(() => undefined);
            endWriter();
            abandon(upload);
            if (thrown) throw thrown.error;
            return status;
        }

        // The writer lease ends before publication queues, so a close holding the
        // session queue never waits on a writer that waits on the queue.
        endWriter();
        upload.state = "publishing";
        upload.attempt = null;
        const size = readImageSize(header);
        const manifest: Manifest = {
            name: upload.name,
            mimeType: upload.mimeType,
            sizeBytes: upload.sizeBytes,
            ...(size ? { width: size.width, height: size.height } : {}),
        };
        return publish(upload, reservation, claims.msid, manifest);
    };

    const publish = async (
        upload: PendingUpload,
        reservation: Reservation,
        msid: string | undefined,
        manifest: Manifest,
    ): Promise<ReceiveStatus> => {
        const { sessionId, id } = upload;
        const part = pendingFile(sessionId, id, "part");
        const discardPart = async (): Promise<404> => {
            await ignoreMissing(unlink(part)).catch(() => undefined);
            abandon(upload);
            return 404;
        };
        if (msid !== undefined) {
            let eligible: boolean;
            try {
                eligible = await deps.mobileEligible(sessionId);
            } catch (error) {
                await discardPart();
                throw error;
            }
            if (!eligible) return discardPart();
        }

        const stillValid = () =>
            upload.state === "publishing" &&
            deps.liveGeneration(sessionId) === upload.generation &&
            (msid === undefined ||
                (deps.mobilePairingActive(msid) && deps.mobileEligibleSync(sessionId)));

        return deps.inSessionQueue(sessionId, () =>
            locks.run(id, async (): Promise<ReceiveStatus> => {
                if (!stillValid()) return discardPart();
                const json = pendingFile(sessionId, id, "json");
                const bodyFile = pendingFile(sessionId, id, IMAGE_EXTENSIONS[manifest.mimeType]);
                const written: string[] = [];
                const rollback = async (): Promise<void> => {
                    for (const file of written) {
                        await ignoreMissing(unlink(file)).catch(() => undefined);
                    }
                    await discardPart();
                };
                try {
                    // The manifest lands first, so a restart can recover a published body.
                    await writeFile(json, JSON.stringify(manifest), { flag: "wx", mode: 0o600 });
                    written.push(json);
                    await link(part, bodyFile);
                    written.push(bodyFile);
                    await unlink(part);
                } catch (error) {
                    await rollback();
                    return isDiskFull(error) ? 507 : 404;
                }
                // Synchronous from here: pairing, generation and discard, then the commit.
                if (!stillValid() || !reservation.commit()) {
                    await rollback();
                    return 404;
                }
                upload.reservation = null;
                upload.state = "ready";
                upload.readyAt = deps.now();
                return 204;
            }),
        );
    };

    /** Creates `att/` without recursion: a session whose store is gone is never recreated. */
    const makeAttDir = async (sessionId: string): Promise<void> => {
        try {
            await mkdir(dirname(store.path(sessionId, "att", "x.json")), { mode: 0o700 });
        } catch (error) {
            if (hasCode(error, "EEXIST")) return;
            if (hasCode(error, "ENOENT")) throw new Error("Attachment not found", { cause: error });
            throw error;
        }
    };

    /** Idempotent promotion of one pending upload; the caller holds its lock and the session queue. */
    const promote = async (sessionId: string, id: string): Promise<SdkPromptImage> => {
        const attId = `att-${id.slice("pending-".length)}`;
        const requireLive = () => {
            if (deps.liveGeneration(sessionId) === null) {
                throw new Error("Session is not running");
            }
        };
        const attJson = store.path(sessionId, "att", `${attId}.json`);
        const pendingJson = pendingFile(sessionId, id, "json");

        requireLive();
        let manifest = await readManifest(attJson);
        if (!manifest) {
            // Missing, or invalid (an interrupted write): replaced whole from the pending one.
            manifest = await readManifest(pendingJson);
            if (!manifest) throw new Error("Attachment not found");
            await makeAttDir(sessionId);
            const temp = store.path(sessionId, "att", `${attId}-tmp.json`);
            await copyFile(pendingJson, temp);
            await rename(temp, attJson);
        }

        const ext = IMAGE_EXTENSIONS[manifest.mimeType];
        const attBody = store.path(sessionId, "att", `${attId}.${ext}`);
        requireLive();
        await ignoreMissing(rename(pendingFile(sessionId, id, ext), attBody));
        const info = await lstat(attBody).catch(() => null);
        if (!info?.isFile()) throw new Error("Attachment not found");

        requireLive();
        const upload = uploads.get(id);
        if (upload?.sessionId === sessionId && !upload.recovered) {
            inProcessClaimed.add(claimedKey(sessionId, attId));
        }
        if (upload?.sessionId === sessionId && upload.state === "ready") abandon(upload);
        await ignoreMissing(unlink(pendingJson));
        return {
            id: attId,
            name: manifest.name,
            mimeType: manifest.mimeType,
            sizeBytes: manifest.sizeBytes,
            ...(manifest.width !== undefined ? { width: manifest.width } : {}),
            ...(manifest.height !== undefined ? { height: manifest.height } : {}),
            file: attBody,
        };
    };

    const isFile = async (path: string): Promise<boolean> =>
        (await lstat(path).catch(() => null))?.isFile() === true;

    /**
     * Size of a claimable id, the caller holding its lock: ready here with its body on
     * disk (pending, or already moved by an interrupted promotion), or already promoted.
     */
    const claimableSize = async (sessionId: string, id: string): Promise<number> => {
        const match = PENDING_ID.exec(id);
        if (!match) throw new Error("Attachment not found");
        const attId = `att-${match[1]}`;
        const upload = uploads.get(id);
        let attJson: string;
        try {
            attJson = store.path(sessionId, "att", `${attId}.json`);
        } catch {
            throw new Error("Attachment not found");
        }
        if (upload?.sessionId === sessionId && upload.state === "ready") {
            const ext = IMAGE_EXTENSIONS[upload.mimeType];
            if (
                (await readManifest(pendingFile(sessionId, id, "json"))) !== null &&
                ((await isFile(pendingFile(sessionId, id, ext))) ||
                    (await isFile(store.path(sessionId, "att", `${attId}.${ext}`))))
            ) {
                return upload.sizeBytes;
            }
            throw new Error("Attachment not found");
        }
        const manifest = await readManifest(attJson);
        const body = manifest
            ? store.path(sessionId, "att", `${attId}.${IMAGE_EXTENSIONS[manifest.mimeType]}`)
            : null;
        if (!manifest || body === null || !(await isFile(body))) {
            throw new Error("Attachment not found");
        }
        return manifest.sizeBytes;
    };

    /** The pending files on disk, grouped by pending id, per session. */
    const scanPending = async (): Promise<Map<string, Map<string, Set<string>>>> => {
        const bySession = new Map<string, Map<string, Set<string>>>();
        for (const sessionId of await readdirOrEmpty(store.root)) {
            let dir: string;
            try {
                dir = dirname(store.path(sessionId, "pending", "x.json"));
            } catch {
                continue;
            }
            const byId = new Map<string, Set<string>>();
            for (const name of await readdirOrEmpty(dir)) {
                const match = PENDING_FILE.exec(name);
                if (!match) continue;
                const exts = byId.get(match[1]) ?? new Set<string>();
                exts.add(match[2]);
                byId.set(match[1], exts);
            }
            if (byId.size > 0) bySession.set(sessionId, byId);
        }
        return bySession;
    };

    const bodyExt = (exts: Set<string>): string | null => {
        for (const ext of Object.values(IMAGE_EXTENSIONS)) if (exts.has(ext)) return ext;
        return null;
    };

    return {
        async init() {
            for (const [sessionId, byId] of await scanPending()) {
                for (const [id, exts] of byId) {
                    const ext = bodyExt(exts);
                    const manifest = exts.has("json")
                        ? await readManifest(pendingFile(sessionId, id, "json"))
                        : null;
                    const body =
                        ext !== null &&
                        manifest !== null &&
                        IMAGE_EXTENSIONS[manifest.mimeType] === ext
                            ? await lstat(pendingFile(sessionId, id, ext)).catch(() => null)
                            : null;
                    if (manifest === null || body === null || !body.isFile()) {
                        await deletePendingFiles(sessionId, id);
                        continue;
                    }
                    // Its bytes are already committed by `store.init()`.
                    uploads.set(id, {
                        id,
                        sessionId,
                        generation: null,
                        name: manifest.name,
                        mimeType: manifest.mimeType,
                        sizeBytes: manifest.sizeBytes,
                        expiresAt: 0,
                        state: "ready",
                        reservation: null,
                        attempt: null,
                        readyAt: body.mtimeMs,
                        recovered: true,
                    });
                }
            }
        },

        async createUpload(principal, sessionId, input) {
            // Validates the id: it must name a store.
            store.sessionDir(sessionId);
            const mimeType = input.mimeType.toLowerCase();
            if (!isImageMime(mimeType)) throw new Error("Image type not supported");
            const { sizeBytes } = input;
            if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
                throw new Error("Invalid attachment size");
            }
            if (sizeBytes > MEDIA_LIMITS.maxAttachmentBytes) throw new Error("Image is too large");
            const name = displayName(input.name);

            if ((await freeDiskBytes(store.root)) < MIN_FREE_DISK_BYTES) {
                throw new Error("Media storage is full");
            }
            const generation = await deps.uploadTarget(sessionId, principal);
            if (generation === null) throw new Error("This session can't take attachments");

            // Synchronous from here: the tally, the reservation and the signature.
            const tally = pendingTally(sessionId);
            if (
                tally.count >= MEDIA_LIMITS.maxPendingPerSession ||
                tally.bytes + sizeBytes > MEDIA_LIMITS.maxPendingBytesPerSession
            ) {
                throw new Error("Too many pending attachments");
            }
            const reservation = store.reserve(sessionId, sizeBytes);
            if (!reservation) throw new Error("Media storage is full");
            const id = `pending-${randomUUID()}`;
            const expiresAt = deps.now() + MEDIA_LIMITS.uploadTtlMs;
            uploads.set(id, {
                id,
                sessionId,
                generation,
                name,
                mimeType,
                sizeBytes,
                expiresAt,
                state: "reserved",
                reservation,
                attempt: null,
                readyAt: 0,
                recovered: false,
            });
            const claims: UploadClaims = {
                v: 1,
                up: true,
                sid: sessionId,
                ...(principal.kind === "mobile" ? { msid: principal.mobileSessionId } : {}),
                id,
                gen: generation,
                exp: expiresAt,
                size: sizeBytes,
                mime: mimeType,
            };
            return {
                attachmentId: id,
                url: `${MEDIA_ROUTE_PREFIX}/upload/${deps.signer.sign(claims)}`,
                expiresAt: new Date(expiresAt).toISOString(),
            };
        },

        async receive(token, body, contentLength) {
            const claims = deps.signer.verify(token, isUploadClaims);
            if (claims === null) return 404;
            const upload = uploads.get(claims.id);
            if (upload?.sessionId !== claims.sid || upload.generation !== claims.gen) return 404;
            // Decided synchronously, before touching disk or the ledger.
            const valid =
                claims.exp > deps.now() &&
                (claims.msid === undefined || deps.mobilePairingActive(claims.msid)) &&
                deps.liveGeneration(claims.sid) === claims.gen;
            if (upload.state !== "reserved") return valid ? 409 : 404;
            const reservation = upload.reservation;
            if (!valid || reservation === null || reservation.signal.aborted) {
                abandon(upload);
                return 404;
            }
            upload.state = "receiving";
            const attempt = new AbortController();
            upload.attempt = attempt;
            return receiveOwned(upload, reservation, attempt, claims, body, contentLength);
        },

        async claim(sessionId, pendingIds, budget) {
            const existingCount = budget?.existingCount ?? 0;
            const existingBytes = budget?.existingBytes ?? 0;
            const existingIds = budget?.existingIds;
            if (existingCount + pendingIds.length > MEDIA_LIMITS.maxAttachments) {
                throw new Error("Too many attachments");
            }
            if (new Set(pendingIds).size !== pendingIds.length) {
                throw new Error("Duplicate attachment");
            }
            if (pendingIds.some((id) => !PENDING_ID.test(id))) {
                throw new Error("Attachment not found");
            }
            if (existingIds && existingIds.size > 0) {
                for (const id of pendingIds) {
                    const attId = `att-${id.slice("pending-".length)}`;
                    if (existingIds.has(attId)) {
                        throw new Error("Duplicate attachment");
                    }
                }
            }
            return deps.inSessionQueue(sessionId, () =>
                // The whole batch is validated under its locks before anything is promoted.
                withLocks(pendingIds, async () => {
                    if (deps.liveGeneration(sessionId) === null) {
                        throw new Error("Session is not running");
                    }
                    let total = existingBytes;
                    for (const id of pendingIds) total += await claimableSize(sessionId, id);
                    if (total > MEDIA_LIMITS.maxAttachmentBytesPerMessage) {
                        throw new Error("Attachments are too large");
                    }
                    const claimed: SdkPromptImage[] = [];
                    for (const id of pendingIds) claimed.push(await promote(sessionId, id));
                    return claimed;
                }),
            );
        },

        async resolveClaimed(sessionId, attachmentIds) {
            if (attachmentIds.length === 0) return [];
            if (attachmentIds.length > MEDIA_LIMITS.maxAttachments) {
                throw new Error("Too many attachments");
            }
            if (new Set(attachmentIds).size !== attachmentIds.length) {
                throw new Error("Duplicate attachment");
            }
            const resolved: SdkPromptImage[] = [];
            for (const attachmentId of attachmentIds) {
                if (!ATT_ID.test(attachmentId)) {
                    throw new Error(`Attachment not found: ${attachmentId}`);
                }
                const attJson = store.path(sessionId, "att", `${attachmentId}.json`);
                const manifest = await readManifest(attJson);
                if (!manifest) {
                    throw new Error(`Attachment not found: ${attachmentId}`);
                }
                const ext = IMAGE_EXTENSIONS[manifest.mimeType];
                const attBody = store.path(sessionId, "att", `${attachmentId}.${ext}`);
                const info = await lstat(attBody).catch(() => null);
                if (!info?.isFile()) {
                    throw new Error(`Attachment file missing: ${attachmentId}`);
                }
                resolved.push({
                    id: attachmentId,
                    name: manifest.name,
                    mimeType: manifest.mimeType,
                    sizeBytes: manifest.sizeBytes,
                    ...(manifest.width !== undefined ? { width: manifest.width } : {}),
                    ...(manifest.height !== undefined ? { height: manifest.height } : {}),
                    file: attBody,
                });
            }
            return resolved;
        },

        async discardClaimed(sessionId, attachmentIds) {
            const validIds = [...new Set(attachmentIds)].filter((id) => ATT_ID.test(id));
            if (validIds.length === 0) return;
            await deps.inSessionQueue(sessionId, async () => {
                for (const attId of validIds) {
                    const createdInProcess = inProcessClaimed.delete(claimedKey(sessionId, attId));
                    let released = 0;
                    for (const ext of ["json", ...Object.values(IMAGE_EXTENSIONS)]) {
                        let file: string;
                        try {
                            file = store.path(sessionId, "att", `${attId}.${ext}`);
                        } catch {
                            continue;
                        }
                        const info = await lstat(file).catch(() => null);
                        if (!info?.isFile()) continue;
                        await ignoreMissing(unlink(file));
                        // Uploads created in this process only committed image bytes;
                        // recovered attachments from a prior process also had `.json`
                        // counted during store.init().
                        if (!createdInProcess || ext !== "json") {
                            released += info.size;
                        }
                    }
                    if (released > 0) store.releaseCommitted(sessionId, released);
                }
            });
        },

        async restorePending(sessionId, attachmentIds) {
            const validIds = [...new Set(attachmentIds)].filter((id) => ATT_ID.test(id));
            if (validIds.length === 0) return;
            await deps.inSessionQueue(sessionId, async () => {
                const liveGen = deps.liveGeneration(sessionId);
                if (liveGen === null) return;
                for (const attId of validIds) {
                    const pendingId = `pending-${attId.slice("att-".length)}`;
                    await locks.run(pendingId, async () => {
                        if (deps.liveGeneration(sessionId) === null) return;
                        let attJson: string;
                        try {
                            attJson = store.path(sessionId, "att", `${attId}.json`);
                        } catch {
                            return;
                        }
                        const manifest = await readManifest(attJson);
                        if (!manifest) return;
                        const ext = IMAGE_EXTENSIONS[manifest.mimeType];
                        const attBody = store.path(sessionId, "att", `${attId}.${ext}`);
                        if (!(await isFile(attBody))) return;
                        const pendingJson = pendingFile(sessionId, pendingId, "json");
                        const pendingBody = pendingFile(sessionId, pendingId, ext);
                        await mkdir(dirname(pendingJson), { recursive: true, mode: 0o700 });
                        await rename(attBody, pendingBody);
                        await rename(attJson, pendingJson);
                        const createdInProcess = inProcessClaimed.delete(
                            claimedKey(sessionId, attId),
                        );
                        uploads.set(pendingId, {
                            id: pendingId,
                            sessionId,
                            generation: liveGen,
                            name: manifest.name,
                            mimeType: manifest.mimeType,
                            sizeBytes: manifest.sizeBytes,
                            expiresAt: 0,
                            state: "ready",
                            reservation: null,
                            attempt: null,
                            readyAt: deps.now(),
                            recovered: !createdInProcess,
                        });
                    });
                }
            });
        },

        async discard(sessionId, pendingIds) {
            for (const id of pendingIds) {
                const upload = uploads.get(id);
                if (upload?.sessionId !== sessionId) continue;
                if (upload.state === "reserved") {
                    abandon(upload);
                } else if (upload.state === "receiving" || upload.state === "publishing") {
                    stopInFlight(upload);
                } else if (upload.state === "ready") {
                    await locks.run(id, async () => {
                        // A claim holding the lock may have promoted it meanwhile.
                        if (upload.state !== "ready") return;
                        abandon(upload);
                        await deleteReady(upload);
                    });
                }
            }
        },

        async lookup(sessionId, attachmentId) {
            if (!ATT_ID.test(attachmentId)) return null;
            let json: string;
            try {
                json = store.path(sessionId, "att", `${attachmentId}.json`);
            } catch {
                return null;
            }
            const manifest = await readManifest(json);
            if (!manifest) return null;
            return {
                name: `${attachmentId}.${IMAGE_EXTENSIONS[manifest.mimeType]}`,
                displayName: manifest.name,
                mimeType: manifest.mimeType,
            };
        },

        async sweep() {
            const now = deps.now();
            for (const upload of [...uploads.values()]) {
                if (upload.state === "reserved" && upload.expiresAt <= now) {
                    abandon(upload);
                } else if (upload.state === "receiving" && upload.expiresAt <= now) {
                    stopInFlight(upload);
                } else if (upload.state === "removed" && upload.expiresAt <= now) {
                    // Tombstones answer 409 until the token expires; then the id is forgotten.
                    uploads.delete(upload.id);
                } else if (
                    upload.state === "ready" &&
                    now - upload.readyAt >= MEDIA_LIMITS.pendingSweepMs
                ) {
                    await locks.run(upload.id, async () => {
                        if (upload.state !== "ready") return;
                        abandon(upload);
                        await deleteReady(upload);
                    });
                }
            }

            for (const [sessionId, byId] of await scanPending()) {
                for (const id of byId.keys()) {
                    const known = uploads.get(id);
                    if (known && known.state !== "removed") continue;
                    await locks.run(id, async () => {
                        // Re-checked under the lock: publication may have finished meanwhile.
                        const current = uploads.get(id);
                        if (current && current.state !== "removed") return;
                        const ages = new Map<string, number>();
                        for (const ext of ["json", ...Object.values(IMAGE_EXTENSIONS), "part"]) {
                            const info = await lstat(pendingFile(sessionId, id, ext)).catch(
                                () => null,
                            );
                            if (info?.isFile()) ages.set(ext, now - info.mtimeMs);
                        }
                        const partAge = ages.get("part");
                        if (partAge !== undefined && partAge >= STALE_FILE_MS) {
                            await ignoreMissing(unlink(pendingFile(sessionId, id, "part")));
                        }
                        ages.delete("part");
                        if (ages.size === 0) return;
                        const complete = ages.has("json") && ages.size === 2;
                        const youngest = Math.min(...ages.values());
                        if (youngest >= (complete ? MEDIA_LIMITS.pendingSweepMs : STALE_FILE_MS)) {
                            await deletePendingFiles(sessionId, id);
                        }
                    });
                }
            }
        },
    };
}
