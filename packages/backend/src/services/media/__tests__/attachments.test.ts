import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "fs";
import { mkdir, readdir, readFile, rm, stat, utimes, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { MEDIA_LIMITS } from "@taskflow/shared";
import { expectRejects } from "../../../../tests/expect-rejects";
import { KeyedQueue } from "../../keyed-queue";
import { createAttachmentStore, type AttachmentStore } from "../attachments";
import type { MintPrincipal } from "../media-access";
import { createMediaStore, type MediaStore } from "../media-store";
import { createPayloadSigner } from "../payload-signer";

const SID = "s-1";
const OTHER = "s-2";
const GEN = "gen-1";
const LOCAL: MintPrincipal = { kind: "local" };
const PHONE: MintPrincipal = { kind: "mobile", mobileSessionId: "mob-1" };
const HOUR = 3_600_000;
const SESSION_BUDGET = MEDIA_LIMITS.storeBudgetBytes;

/** A PNG header (signature + IHDR with the given size), padded to `size`. */
function png(width = 4, height = 3, size = 64): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(size);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const data = new DataView(bytes.buffer);
    data.setUint32(8, 13);
    bytes.set([0x49, 0x48, 0x44, 0x52], 12);
    data.setUint32(16, width);
    data.setUint32(20, height);
    return bytes;
}

function gif(size = 64): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(size);
    bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 2, 0, 2, 0]);
    return bytes;
}

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
    return new ReadableStream({
        start(controller) {
            controller.enqueue(bytes);
            controller.close();
        },
    });
}

/** Sends `first` bytes, then waits for `gate` before the rest. */
function pausedStream(
    bytes: Uint8Array,
    first: number,
    gate: Promise<unknown>,
): { stream: ReadableStream<Uint8Array>; started: Promise<unknown> } {
    const started = Promise.withResolvers<undefined>();
    let sent = false;
    const stream = new ReadableStream<Uint8Array>(
        {
            async pull(controller) {
                if (!sent) {
                    sent = true;
                    if (first > 0) controller.enqueue(bytes.subarray(0, first));
                    started.resolve(undefined);
                    return;
                }
                await gate;
                controller.enqueue(bytes.subarray(first));
                controller.close();
            },
        },
        { highWaterMark: 0 },
    );
    return { stream, started: started.promise };
}

async function exists(path: string): Promise<boolean> {
    try {
        await stat(path);
        return true;
    } catch {
        return false;
    }
}

function tokenOf(url: string): string {
    return url.slice("/api/media/upload/".length);
}

describe("createAttachmentStore", () => {
    let dataDir: string;
    let store: MediaStore;
    let queue: KeyedQueue;
    let attachments: AttachmentStore;
    let generations: Map<string, string | null>;
    let pairings: Set<string>;
    let eligible: boolean;
    let eligibleSync: boolean;
    let eligibleError: Error | null;
    let clock: number;
    let freeBytes: number;
    /** Runs before each queued step; tests await gates here. */
    let beforeQueued: () => Promise<void>;
    /** Called on every `liveGeneration` read; may act and override. */
    let onLiveGeneration: ((sessionId: string) => void) | null;

    const signer = createPayloadSigner("attachments-test-key");

    function build(): AttachmentStore {
        return createAttachmentStore({
            signer,
            store,
            now: () => clock,
            inSessionQueue: (sessionId, step) =>
                queue.run(sessionId, async () => {
                    await beforeQueued();
                    return step();
                }),
            uploadTarget: async (sessionId, principal) => {
                const generation = generations.get(sessionId) ?? null;
                if (generation === null) return null;
                if (principal.kind === "mobile" && !pairings.has(principal.mobileSessionId)) {
                    return null;
                }
                return generation;
            },
            liveGeneration: (sessionId) => {
                onLiveGeneration?.(sessionId);
                return generations.get(sessionId) ?? null;
            },
            mobileEligible: async () => {
                if (eligibleError) throw eligibleError;
                return eligible;
            },
            mobileEligibleSync: () => eligibleSync,
            mobilePairingActive: (mobileSessionId) => pairings.has(mobileSessionId),
            freeDiskBytes: async () => freeBytes,
        });
    }

    beforeEach(async () => {
        dataDir = realpathSync(mkdtempSync(join(tmpdir(), "taskflow-attachments-")));
        store = createMediaStore(dataDir, "test");
        await store.init();
        queue = new KeyedQueue();
        generations = new Map([
            [SID, GEN],
            [OTHER, "gen-2"],
        ]);
        pairings = new Set(["mob-1"]);
        eligible = true;
        eligibleSync = true;
        eligibleError = null;
        clock = Date.now();
        freeBytes = 100 * 1024 ** 3;
        beforeQueued = async () => undefined;
        onLiveGeneration = null;
        attachments = build();
        await attachments.init();
    });

    afterEach(async () => {
        await rm(dataDir, { recursive: true, force: true });
    });

    const pendingDir = (sessionId = SID) => join(store.sessionDir(sessionId), "pending");
    const attDir = (sessionId = SID) => join(store.sessionDir(sessionId), "att");

    async function listing(dir: string): Promise<string[]> {
        try {
            return (await readdir(dir)).sort();
        } catch {
            return [];
        }
    }

    /** True when the session could still reserve its whole budget. */
    function ledgerEmpty(sessionId = SID): boolean {
        const reservation = store.reserve(sessionId, SESSION_BUDGET);
        reservation?.release();
        return reservation !== null;
    }

    function create(
        bytes: Uint8Array,
        opts: { sessionId?: string; principal?: MintPrincipal; name?: string; mime?: string } = {},
    ) {
        return attachments.createUpload(opts.principal ?? LOCAL, opts.sessionId ?? SID, {
            name: opts.name ?? "shot.png",
            mimeType: opts.mime ?? "image/png",
            sizeBytes: bytes.byteLength,
        });
    }

    function send(url: string, bytes: Uint8Array, length: number | null = bytes.byteLength) {
        return attachments.receive(tokenOf(url), streamOf(bytes), length);
    }

    /** create + receive; returns the pending id. */
    async function upload(
        bytes = png(),
        opts: { sessionId?: string; principal?: MintPrincipal; name?: string } = {},
    ): Promise<string> {
        const created = await create(bytes, opts);
        expect(await send(created.url, bytes)).toBe(204);
        return created.attachmentId;
    }

    test("upload then claim", async () => {
        const bytes = png(4, 3);
        const created = await create(bytes, { name: "My shot.png" });
        expect(created.attachmentId).toMatch(/^pending-[0-9a-f-]{36}$/);
        expect(created.url).toStartWith("/api/media/upload/");
        expect(Date.parse(created.expiresAt)).toBe(clock + MEDIA_LIMITS.uploadTtlMs);
        expect(await send(created.url, bytes)).toBe(204);
        expect(await listing(pendingDir())).toEqual([
            `${created.attachmentId}.json`,
            `${created.attachmentId}.png`,
        ]);

        const [claimed] = await attachments.claim(SID, [created.attachmentId]);
        const uuid = created.attachmentId.slice("pending-".length);
        expect(claimed).toEqual({
            id: `att-${uuid}`,
            name: "My shot.png",
            mimeType: "image/png",
            sizeBytes: bytes.byteLength,
            width: 4,
            height: 3,
            file: join(attDir(), `att-${uuid}.png`),
        });
        expect(new Uint8Array(await readFile(claimed.file))).toEqual(bytes);
        expect(await listing(pendingDir())).toEqual([]);
        // Claimed bytes stay committed.
        expect(ledgerEmpty()).toBe(false);
    });

    test("lookup returns the display name of a claimed attachment only", async () => {
        const id = await upload(png(), { name: "a/b\u0007 picture.png" });
        expect(await attachments.lookup(SID, id)).toBeNull();
        const [claimed] = await attachments.claim(SID, [id]);
        expect(await attachments.lookup(SID, claimed.id)).toEqual({
            name: `${claimed.id}.png`,
            displayName: "ab picture.png",
            mimeType: "image/png",
        });
        expect(await attachments.lookup(OTHER, claimed.id)).toBeNull();
        expect(await attachments.lookup(SID, "att-nope")).toBeNull();
        expect(await attachments.lookup("../x", claimed.id)).toBeNull();
    });

    test("sizeBytes of 0, -1, 1.5, NaN and Infinity, and 11 MiB, are refused and leave the ledger unchanged", async () => {
        for (const sizeBytes of [
            0,
            -1,
            1.5,
            Number.NaN,
            Number.POSITIVE_INFINITY,
            11 * 1024 * 1024,
            MEDIA_LIMITS.maxAttachmentBytes + 1,
        ]) {
            await expectRejects(
                attachments.createUpload(LOCAL, SID, {
                    name: "a.png",
                    mimeType: "image/png",
                    sizeBytes,
                }),
            );
        }
        expect(ledgerEmpty()).toBe(true);
        // The largest allowed size is accepted.
        await attachments.createUpload(LOCAL, SID, {
            name: "a.png",
            mimeType: "image/png",
            sizeBytes: MEDIA_LIMITS.maxAttachmentBytes,
        });
    });

    test("an unsupported type, a session that can't take a prompt and low disk are refused", async () => {
        await expectRejects(create(png(), { mime: "image/svg+xml" }), "Image type not supported");
        generations.set(SID, null);
        await expectRejects(create(png()));
        generations.set(SID, GEN);
        await expectRejects(create(png(), { principal: { kind: "mobile", mobileSessionId: "x" } }));
        freeBytes = 1024 ** 3 - 1;
        await expectRejects(create(png()), "Media storage is full");
        expect(ledgerEmpty()).toBe(true);
    });

    test("a 21st pending upload is refused", async () => {
        for (let i = 0; i < MEDIA_LIMITS.maxPendingPerSession; i += 1) await create(png());
        await expectRejects(create(png()), "Too many pending attachments");
        // Another session has its own slots.
        await create(png(), { sessionId: OTHER });
    });

    test("20 concurrent createUpload calls near the per-session limit: exactly the allowed number succeed", async () => {
        for (let i = 0; i < 15; i += 1) await create(png());
        const results = await Promise.allSettled(Array.from({ length: 20 }, () => create(png())));
        expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(5);
    });

    test("wrong length → 400; a GIF sent as image/png → 400; more bytes → 413; each releases", async () => {
        const bytes = png();
        let created = await create(bytes);
        expect(await send(created.url, bytes, bytes.byteLength + 1)).toBe(400);
        expect(await send(created.url, bytes)).toBe(409);

        created = await create(bytes);
        expect(await send(created.url, bytes, null)).toBe(400);

        created = await create(bytes);
        expect(
            await attachments.receive(
                tokenOf(created.url),
                streamOf(bytes.subarray(0, 10)),
                bytes.byteLength,
            ),
        ).toBe(400);

        created = await create(bytes);
        const longer = new Uint8Array(bytes.byteLength + 5);
        longer.set(bytes);
        expect(
            await attachments.receive(tokenOf(created.url), streamOf(longer), bytes.byteLength),
        ).toBe(413);

        const fake = gif();
        created = await create(fake);
        expect(await send(created.url, fake)).toBe(400);

        created = await create(bytes);
        expect(await attachments.receive(tokenOf(created.url), null, bytes.byteLength)).toBe(400);

        expect(await listing(pendingDir())).toEqual([]);
        expect(ledgerEmpty()).toBe(true);
    });

    test("expired, tampered and foreign tokens → 404; a revoked phone's upload → 404", async () => {
        const bytes = png();
        let created = await create(bytes);
        clock += MEDIA_LIMITS.uploadTtlMs;
        expect(await send(created.url, bytes)).toBe(404);
        clock = Date.now();

        created = await create(bytes);
        const token = tokenOf(created.url);
        const tampered = `${token.slice(0, -2)}${token.endsWith("AA") ? "BB" : "AA"}`;
        expect(await attachments.receive(tampered, streamOf(bytes), bytes.byteLength)).toBe(404);
        // A media read token never passes as an upload token.
        const readToken = signer.sign({
            v: 1,
            sid: SID,
            exp: clock + HOUR,
            name: "a.png",
            src: { kind: "store", area: "att", file: "a.png", mime: "image/png" },
        });
        expect(await attachments.receive(readToken, streamOf(bytes), bytes.byteLength)).toBe(404);
        expect(await send(created.url, bytes)).toBe(204);

        created = await create(bytes, { principal: PHONE });
        pairings.delete("mob-1");
        expect(await send(created.url, bytes)).toBe(404);
        expect(await listing(pendingDir())).not.toContain(`${created.attachmentId}.png`);
    });

    test("a mobile upload is refused once the session is no longer mobile-eligible", async () => {
        const bytes = png();
        const created = await create(bytes, { principal: PHONE });
        eligible = false;
        expect(await send(created.url, bytes)).toBe(404);
        expect(await listing(pendingDir())).toEqual([]);
        expect(ledgerEmpty()).toBe(true);
    });

    test("replay after publish → 409", async () => {
        const bytes = png();
        const created = await create(bytes);
        expect(await send(created.url, bytes)).toBe(204);
        expect(await send(created.url, bytes)).toBe(409);
        await attachments.claim(SID, [created.attachmentId]);
        expect(await send(created.url, bytes)).toBe(409);
    });

    test("two POSTs with one token, the winner paused after opening its part: the loser gets 409 and the winner is intact", async () => {
        const bytes = png();
        const created = await create(bytes);
        const gate = Promise.withResolvers<undefined>();
        const winner = pausedStream(bytes, 8, gate.promise);
        const first = attachments.receive(tokenOf(created.url), winner.stream, bytes.byteLength);
        await winner.started;
        await Bun.sleep(5);
        expect(await listing(pendingDir())).toEqual([`${created.attachmentId}.part`]);
        expect(await send(created.url, bytes)).toBe(409);
        expect(await listing(pendingDir())).toEqual([`${created.attachmentId}.part`]);
        gate.resolve(undefined);
        expect(await first).toBe(204);
        const [claimed] = await attachments.claim(SID, [created.attachmentId]);
        expect(new Uint8Array(await readFile(claimed.file))).toEqual(bytes);
    });

    test("two concurrent uploads to one id → one 204, one 409", async () => {
        const bytes = png();
        const created = await create(bytes);
        const results = await Promise.all([send(created.url, bytes), send(created.url, bytes)]);
        expect(results.sort()).toEqual([204, 409]);
    });

    test("a pairing revoked while publication waits → no claimable upload, files and reservation rolled back", async () => {
        const bytes = png();
        const created = await create(bytes, { principal: PHONE });
        const gate = Promise.withResolvers<undefined>();
        const reached = Promise.withResolvers<undefined>();
        beforeQueued = async () => {
            reached.resolve(undefined);
            await gate.promise;
        };
        const receiving = send(created.url, bytes);
        await reached.promise;
        pairings.delete("mob-1");
        gate.resolve(undefined);
        expect(await receiving).toBe(404);
        expect(await listing(pendingDir())).toEqual([]);
        expect(ledgerEmpty()).toBe(true);
        await expectRejects(attachments.claim(SID, [created.attachmentId]), "Attachment not found");
    });

    test("a pairing revoked after the manifest and link are written rolls both back", async () => {
        const bytes = png();
        const created = await create(bytes, { principal: PHONE });
        let reads = 0;
        onLiveGeneration = () => {
            reads += 1;
            // Reads: receive's check, publication's check, then the synchronous
            // re-check after the manifest and body are written.
            if (reads === 3) pairings.delete("mob-1");
        };
        expect(await send(created.url, bytes)).toBe(404);
        expect(reads).toBe(3);
        expect(await listing(pendingDir())).toEqual([]);
        expect(ledgerEmpty()).toBe(true);
    });

    test("a session that stops while a finished upload waits to publish: part discarded, no deadlock", async () => {
        const bytes = png();
        const created = await create(bytes);
        const gate = Promise.withResolvers<undefined>();
        const reached = Promise.withResolvers<undefined>();
        beforeQueued = async () => {
            reached.resolve(undefined);
            await gate.promise;
        };
        const receiving = send(created.url, bytes);
        await reached.promise;
        generations.set(SID, null);
        gate.resolve(undefined);
        expect(await receiving).toBe(404);
        expect(await listing(pendingDir())).toEqual([]);
        expect(ledgerEmpty()).toBe(true);
    });

    test("closing the session while a finished upload waits for publication: close completes and the part is discarded", async () => {
        const bytes = png();
        const created = await create(bytes);
        const reached = Promise.withResolvers<undefined>();
        let closed = false;
        // The close holds the session queue and removes the store, which waits for writers.
        const close = queue.run(SID, async () => {
            await reached.promise;
            generations.set(SID, null);
            await store.remove(SID);
            closed = true;
        });
        beforeQueued = async () => undefined;
        const receiving = attachments.receive(
            tokenOf(created.url),
            new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(bytes);
                    controller.close();
                    reached.resolve(undefined);
                },
            }),
            bytes.byteLength,
        );
        await close;
        expect(closed).toBe(true);
        expect(await receiving).toBe(404);
        expect(await exists(store.sessionDir(SID))).toBe(false);
    });

    test("a session archived while an upload streams: the part is discarded and the reservation released", async () => {
        const bytes = png();
        const created = await create(bytes);
        const gate = Promise.withResolvers<undefined>();
        const paused = pausedStream(bytes, 8, gate.promise);
        const receiving = attachments.receive(
            tokenOf(created.url),
            paused.stream,
            bytes.byteLength,
        );
        await paused.started;
        await Bun.sleep(5);
        // Archive deletes the session's media: fence, wait for writers, rm.
        const removal = store.remove(SID);
        expect(await receiving).toBe(404);
        await removal;
        gate.resolve(undefined);
        expect(await exists(store.sessionDir(SID))).toBe(false);
    });

    test("discard of a reserved, a receiving (aborts that attempt) and a published upload each frees the slot", async () => {
        const bytes = png();
        // Fill every slot.
        const reserved = await create(bytes);
        const streaming = await create(bytes);
        const published = await create(bytes);
        expect(await send(published.url, bytes)).toBe(204);
        for (let i = 3; i < MEDIA_LIMITS.maxPendingPerSession; i += 1) await create(bytes);
        await expectRejects(create(bytes), "Too many pending attachments");

        await attachments.discard(SID, [reserved.attachmentId]);
        await create(bytes);
        expect(await send(reserved.url, bytes)).toBe(409);

        const gate = Promise.withResolvers<undefined>();
        const paused = pausedStream(bytes, 8, gate.promise);
        const receiving = attachments.receive(
            tokenOf(streaming.url),
            paused.stream,
            bytes.byteLength,
        );
        await paused.started;
        await attachments.discard(SID, [streaming.attachmentId]);
        expect(await receiving).toBe(404);
        gate.resolve(undefined);
        await create(bytes);

        await attachments.discard(SID, [published.attachmentId]);
        await create(bytes);
        expect(await listing(pendingDir())).toEqual([]);
        await expectRejects(
            attachments.claim(SID, [published.attachmentId]),
            "Attachment not found",
        );
    });

    test("discard gives a published upload's bytes back to the ledger", async () => {
        const big = new Uint8Array(1024 * 1024);
        big.set(png());
        const id = await upload(big);
        // Only the store is left with the rest of the budget.
        const rest = store.reserve(SID, SESSION_BUDGET - big.byteLength);
        expect(rest).not.toBeNull();
        expect(store.reserve(SID, 1)).toBeNull();
        await attachments.discard(SID, [id]);
        const freed = store.reserve(SID, big.byteLength);
        expect(freed).not.toBeNull();
    });

    test("discard of an unknown, another session's or an already-claimed id is a no-op", async () => {
        const id = await upload();
        const other = await upload(png(), { sessionId: OTHER });
        await attachments.discard(SID, ["pending-unknown", "bogus", other]);
        expect(await listing(pendingDir(OTHER))).toHaveLength(2);
        const [claimed] = await attachments.claim(SID, [id]);
        await attachments.discard(SID, [id]);
        expect(await exists(claimed.file)).toBe(true);
        expect((await attachments.claim(SID, [id]))[0]).toEqual(claimed);
    });

    test("two add-ten-then-discard rounds: a further upload still succeeds", async () => {
        for (let round = 0; round < 2; round += 1) {
            const ids: string[] = [];
            for (let i = 0; i < 10; i += 1) ids.push(await upload());
            await attachments.discard(SID, ids);
        }
        await upload();
        // Ten more fit beside it.
        for (let i = 0; i < 10; i += 1) await upload();
    });

    test("after two successful ten-image sends a third upload still has slots", async () => {
        for (let round = 0; round < 2; round += 1) {
            const ids: string[] = [];
            for (let i = 0; i < 10; i += 1) ids.push(await upload());
            expect(await attachments.claim(SID, ids)).toHaveLength(10);
        }
        for (let i = 0; i < MEDIA_LIMITS.maxPendingPerSession; i += 1) await create(png());
    });

    test("claim validates the batch before promoting anything", async () => {
        const a = await upload();
        const b = await upload();
        // Duplicate.
        await expectRejects(attachments.claim(SID, [a, a]));
        // Another session's id.
        const foreign = await upload(png(), { sessionId: OTHER });
        await expectRejects(attachments.claim(SID, [a, foreign]), "Attachment not found");
        // Not an id at all, and more than ten.
        await expectRejects(attachments.claim(SID, [a, "../x"]), "Attachment not found");
        await expectRejects(
            attachments.claim(SID, [
                a,
                b,
                ...(await Promise.all(Array.from({ length: 9 }, () => upload()))),
            ]),
            "Too many attachments",
        );
        expect(await listing(attDir())).toEqual([]);
        expect(await listing(pendingDir())).toHaveLength(22);
        // A session that is no longer live.
        generations.set(SID, null);
        await expectRejects(attachments.claim(SID, [a, b]));
        expect(await listing(attDir())).toEqual([]);
    });

    test("a batch totalling more than 20 MiB is refused before promotion", async () => {
        const big = new Uint8Array(MEDIA_LIMITS.maxAttachmentBytes);
        big.set(png());
        const ids: string[] = [];
        for (let i = 0; i < 6; i += 1) ids.push(await upload(big));
        await expectRejects(attachments.claim(SID, ids));
        expect(await listing(attDir())).toEqual([]);
        expect(await attachments.claim(SID, ids.slice(0, 5))).toHaveLength(5);
    });

    test("claim twice (retry) → the same attachment, one file on disk; two simultaneous claims → the same", async () => {
        const id = await upload();
        const [first] = await attachments.claim(SID, [id]);
        const [second] = await attachments.claim(SID, [id]);
        expect(second).toEqual(first);
        expect(await listing(attDir())).toEqual([`${first.id}.json`, `${first.id}.png`]);

        const other = await upload();
        const [x, y] = await Promise.all([
            attachments.claim(SID, [other]),
            attachments.claim(SID, [other]),
        ]);
        expect(x).toEqual(y);
    });

    test("a failure injected after step 2 of promotion, then a retry → the same attachment", async () => {
        const id = await upload();
        let reads = 0;
        // Reads: the queue check, before step 1, before step 2, before step 3.
        const original = generations.get(SID) ?? null;
        onLiveGeneration = () => {
            reads += 1;
            generations.set(SID, reads === 4 ? null : original);
        };
        await expectRejects(attachments.claim(SID, [id]));
        onLiveGeneration = null;
        generations.set(SID, original);
        const uuid = id.slice("pending-".length);
        expect(await listing(attDir())).toEqual([`att-${uuid}.json`, `att-${uuid}.png`]);
        const [claimed] = await attachments.claim(SID, [id]);
        expect(claimed.id).toBe(`att-${uuid}`);
        expect(await listing(attDir())).toEqual([`att-${uuid}.json`, `att-${uuid}.png`]);
        expect(await listing(pendingDir())).toEqual([]);
    });

    test("a close while a claim is paused between manifest and rename: no media directory is recreated", async () => {
        const id = await upload();
        let reads = 0;
        onLiveGeneration = (sessionId) => {
            reads += 1;
            // Before step 2 (the rename), the session's store disappears.
            if (reads === 3) rmSync(store.sessionDir(sessionId), { recursive: true, force: true });
        };
        await expectRejects(attachments.claim(SID, [id]));
        expect(await exists(store.sessionDir(SID))).toBe(false);

        // A store that is gone before step 1: the att dir is not made.
        onLiveGeneration = null;
        const other = await upload(png(), { sessionId: OTHER });
        rmSync(store.sessionDir(OTHER), { recursive: true, force: true });
        await expectRejects(attachments.claim(OTHER, [other]));
        expect(await exists(store.sessionDir(OTHER))).toBe(false);
    });

    test("upload → backend restart → claim keeps the original display name", async () => {
        const id = await upload(png(7, 5), { name: "Holiday photo.png" });
        const half = await upload();
        await rm(join(pendingDir(), `${half}.json`));
        await writeFile(join(pendingDir(), "pending-stray.part"), "x");

        store = createMediaStore(dataDir, "test");
        await store.init();
        queue = new KeyedQueue();
        attachments = build();
        await attachments.init();

        expect(await listing(pendingDir())).toEqual([`${id}.json`, `${id}.png`]);
        const [claimed] = await attachments.claim(SID, [id]);
        expect(claimed.name).toBe("Holiday photo.png");
        expect(claimed.width).toBe(7);
        expect(claimed.height).toBe(5);
        // The restored upload still counts against the pending slots.
        await attachments.discard(SID, [id]);
    });

    test("restored pending uploads count against the slots and can be discarded", async () => {
        for (let i = 0; i < MEDIA_LIMITS.maxPendingPerSession; i += 1) await upload();
        store = createMediaStore(dataDir, "test");
        await store.init();
        attachments = build();
        await attachments.init();
        await expectRejects(create(png()), "Too many pending attachments");
        const ids = (await listing(pendingDir()))
            .filter((name) => name.endsWith(".json"))
            .map((name) => name.slice(0, -".json".length));
        await attachments.discard(SID, ids);
        expect(await listing(pendingDir())).toEqual([]);
        expect(ledgerEmpty()).toBe(true);
    });

    test("the sweep removes an old pending file, expired reservations and stale parts", async () => {
        const id = await upload();
        const reserved = await create(png());
        const stalePart = join(pendingDir(), "pending-11111111-1111-4111-8111-111111111111.part");
        await writeFile(stalePart, "x");
        const strayBody = join(pendingDir(), "pending-00000000-0000-4000-8000-000000000000.png");
        await writeFile(strayBody, png());

        // Nothing is old yet.
        await attachments.sweep();
        expect(await listing(pendingDir())).toHaveLength(4);

        clock += 2 * HOUR;
        const old = new Date(clock - 2 * HOUR);
        await utimes(stalePart, old, old);
        await utimes(strayBody, old, old);
        await attachments.sweep();
        // The stale part and the body without a manifest are gone; the expired reservation is released.
        expect(await listing(pendingDir())).toEqual([`${id}.json`, `${id}.png`]);
        expect(await send(reserved.url, png())).toBe(404);

        clock += MEDIA_LIMITS.pendingSweepMs;
        await attachments.sweep();
        expect(await listing(pendingDir())).toEqual([]);
        expect(ledgerEmpty()).toBe(true);
        await expectRejects(attachments.claim(SID, [id]), "Attachment not found");
    });

    test("publication paused, sweep runs, publication finishes → the upload is still claimable", async () => {
        const bytes = png();
        const created = await create(bytes);
        const gate = Promise.withResolvers<undefined>();
        const reached = Promise.withResolvers<undefined>();
        beforeQueued = async () => {
            reached.resolve(undefined);
            await gate.promise;
        };
        const receiving = send(created.url, bytes);
        await reached.promise;
        clock += 2 * HOUR;
        const old = new Date(clock - 2 * HOUR);
        await utimes(join(pendingDir(), `${created.attachmentId}.part`), old, old);
        await attachments.sweep();
        expect(await listing(pendingDir())).toEqual([`${created.attachmentId}.part`]);
        gate.resolve(undefined);
        expect(await receiving).toBe(204);
        beforeQueued = async () => undefined;
        await attachments.sweep();
        expect(await attachments.claim(SID, [created.attachmentId])).toHaveLength(1);
    });

    test("an unexpected storage failure rejects and still releases the reservation", async () => {
        const bytes = png();
        const created = await create(bytes);
        // The pending path is a file, so making the directory fails.
        await mkdir(store.sessionDir(SID), { recursive: true });
        await writeFile(pendingDir(), "not a dir");
        await expectRejects(send(created.url, bytes));
        expect(ledgerEmpty()).toBe(true);
    });

    test("a session that stops being mobile-eligible while publication waits in the queue → 404, rolled back", async () => {
        const bytes = png();
        const created = await create(bytes, { principal: PHONE });
        const gate = Promise.withResolvers<undefined>();
        const reached = Promise.withResolvers<undefined>();
        beforeQueued = async () => {
            reached.resolve(undefined);
            await gate.promise;
        };
        const receiving = send(created.url, bytes);
        await reached.promise;
        eligibleSync = false;
        gate.resolve(undefined);
        expect(await receiving).toBe(404);
        expect(await listing(pendingDir())).toEqual([]);
        expect(ledgerEmpty()).toBe(true);
    });

    test("a mobile-eligibility lookup that throws during publication frees the part, slot and reservation", async () => {
        const bytes = png();
        const created = await create(bytes, { principal: PHONE });
        eligibleError = new Error("lookup failed");
        await expectRejects(send(created.url, bytes), "lookup failed");
        eligibleError = null;
        expect(await listing(pendingDir())).toEqual([]);
        expect(ledgerEmpty()).toBe(true);
        for (let i = 0; i < MEDIA_LIMITS.maxPendingPerSession; i += 1) await create(png());
    });

    test("a batch where one id is discarded while the claim waits promotes nothing", async () => {
        const a = await upload();
        const b = await upload();
        const gate = Promise.withResolvers<undefined>();
        const reached = Promise.withResolvers<undefined>();
        beforeQueued = async () => {
            reached.resolve(undefined);
            await gate.promise;
        };
        const claiming = attachments.claim(SID, [a, b]);
        await reached.promise;
        await attachments.discard(SID, [b]);
        gate.resolve(undefined);
        await expectRejects(claiming, "Attachment not found");
        expect(await listing(attDir())).toEqual([]);
        expect(await listing(pendingDir())).toEqual([`${a}.json`, `${a}.png`]);
        beforeQueued = async () => undefined;
        expect(await attachments.claim(SID, [a])).toHaveLength(1);
    });

    test("an invalid att manifest left by an interrupted copy is replaced before the body moves", async () => {
        const id = await upload(png(), { name: "kept.png" });
        const uuid = id.slice("pending-".length);
        await mkdir(attDir(), { recursive: true });
        await writeFile(join(attDir(), `att-${uuid}.json`), '{"name":');
        const [claimed] = await attachments.claim(SID, [id]);
        expect(await attachments.lookup(SID, claimed.id)).toEqual({
            name: `${claimed.id}.png`,
            displayName: "kept.png",
            mimeType: "image/png",
        });
        expect((await attachments.claim(SID, [id]))[0]).toEqual(claimed);
        expect(await listing(attDir())).toEqual([`att-${uuid}.json`, `att-${uuid}.png`]);
    });

    test("discard of a receiving upload frees the slot at once but the bytes only after its part is gone", async () => {
        const bytes = png();
        const created = await create(bytes);
        const rest = store.reserve(SID, SESSION_BUDGET - bytes.byteLength);
        expect(rest).not.toBeNull();
        const gate = Promise.withResolvers<undefined>();
        const paused = pausedStream(bytes, 8, gate.promise);
        const receiving = attachments.receive(
            tokenOf(created.url),
            paused.stream,
            bytes.byteLength,
        );
        await paused.started;
        await Bun.sleep(5);
        const discarding = attachments.discard(SID, [created.attachmentId]);
        // Synchronously after the discard: the receiving attempt still holds the bytes.
        const early = store.reserve(SID, 1);
        early?.release();
        expect(early).toBeNull();
        await discarding;
        expect(await receiving).toBe(404);
        gate.resolve(undefined);
        expect(await listing(pendingDir())).toEqual([]);
        const freed = store.reserve(SID, bytes.byteLength);
        expect(freed).not.toBeNull();
        freed?.release();
        rest?.release();
        expect(ledgerEmpty()).toBe(true);
    });

    test("discard of a published upload gives back exactly its body's committed bytes", async () => {
        const big = new Uint8Array(1024 * 1024);
        big.set(png());
        const a = await upload(big);
        await upload(big);
        await attachments.discard(SID, [a]);
        // Only the other body is still committed.
        const over = store.reserve(SID, SESSION_BUDGET - big.byteLength + 1);
        over?.release();
        expect(over).toBeNull();
        const rest = store.reserve(SID, SESSION_BUDGET - big.byteLength);
        expect(rest).not.toBeNull();
        rest?.release();
    });

    test("the sweep aborts an upload still streaming past its deadline", async () => {
        const bytes = png();
        const created = await create(bytes);
        const gate = Promise.withResolvers<undefined>();
        const paused = pausedStream(bytes, 8, gate.promise);
        const receiving = attachments.receive(
            tokenOf(created.url),
            paused.stream,
            bytes.byteLength,
        );
        await paused.started;
        await Bun.sleep(5);
        clock += MEDIA_LIMITS.uploadTtlMs;
        await attachments.sweep();
        const early = await Promise.race([receiving, Bun.sleep(100).then(() => "pending")]);
        gate.resolve(undefined);
        expect(early).toBe(404);
        expect(await receiving).toBe(404);
        expect(await listing(pendingDir())).toEqual([]);
        expect(ledgerEmpty()).toBe(true);
    });

    test("the upload deadline passing while the body streams → 404, part removed, reservation released", async () => {
        const bytes = png();
        // Checked per chunk against the clock.
        let created = await create(bytes);
        let gate = Promise.withResolvers<undefined>();
        let paused = pausedStream(bytes, 8, gate.promise);
        let receiving = attachments.receive(tokenOf(created.url), paused.stream, bytes.byteLength);
        await paused.started;
        clock += MEDIA_LIMITS.uploadTtlMs;
        gate.resolve(undefined);
        expect(await receiving).toBe(404);
        expect(await listing(pendingDir())).toEqual([]);
        expect(ledgerEmpty()).toBe(true);

        // A stalled body is cut off by a timer at the deadline.
        created = await create(bytes);
        clock = Date.parse(created.expiresAt) - 30;
        gate = Promise.withResolvers<undefined>();
        paused = pausedStream(bytes, 8, gate.promise);
        receiving = attachments.receive(tokenOf(created.url), paused.stream, bytes.byteLength);
        await paused.started;
        const early = await Promise.race([receiving, Bun.sleep(300).then(() => "pending")]);
        gate.resolve(undefined);
        expect(early).toBe(404);
        expect(await listing(pendingDir())).toEqual([]);
        expect(ledgerEmpty()).toBe(true);
    });

    test("discardClaimed removes att/ files and releases committed bytes back to the ledger", async () => {
        const pendingId = await upload();
        const [claimed] = await attachments.claim(SID, [pendingId]);
        expect(await listing(attDir())).toEqual([`${claimed.id}.json`, `${claimed.id}.png`]);
        expect(ledgerEmpty()).toBe(false);

        await attachments.discardClaimed(SID, [claimed.id]);
        expect(await listing(attDir())).toEqual([]);
        expect(ledgerEmpty()).toBe(true);
    });

    test("restorePending moves claimed att/ files back to pending/ so retry claim and discard both work", async () => {
        const pendingId = await upload();
        const [claimed] = await attachments.claim(SID, [pendingId]);
        expect(await listing(attDir())).toEqual([`${claimed.id}.json`, `${claimed.id}.png`]);

        await attachments.restorePending(SID, [claimed.id]);
        expect(await listing(attDir())).toEqual([]);
        expect(await listing(pendingDir())).toEqual([`${pendingId}.json`, `${pendingId}.png`]);

        // Retrying claim succeeds on the restored pending upload
        const [reclaimed] = await attachments.claim(SID, [pendingId]);
        expect(reclaimed.id).toBe(claimed.id);

        // Restoring again and discarding cleans up pending/ and frees committed bytes
        await attachments.restorePending(SID, [reclaimed.id]);
        await attachments.discard(SID, [pendingId]);
        expect(await listing(pendingDir())).toEqual([]);
        expect(ledgerEmpty()).toBe(true);
    });
});
