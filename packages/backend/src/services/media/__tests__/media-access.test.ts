import { MEDIA_LIMITS } from "@taskflow/shared";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "fs";
import { mkdtempSync, readdirSync, realpathSync } from "fs";
import * as fsp from "fs/promises";
import { mkdir, rm, symlink, unlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
    createMediaAccess,
    devMediaUrlTtl,
    MediaError,
    type MediaAccess,
    type MediaAccessDeps,
} from "../media-access";
import { createMediaStore, type MediaStore } from "../media-store";
import { createPayloadSigner } from "../payload-signer";
import { createViewedImages, type ViewedImages } from "../viewed-images";

const posixOnly = test.skipIf(process.platform === "win32");

const SID = "session-1";
const MSID = "pairing-1";
const START = 1_800_000_000_000;

function openFdCount(): number {
    return readdirSync("/dev/fd").length;
}

/** A PNG header: signature + IHDR with the given size. */
function png(width: number, height: number): Uint8Array {
    const bytes = new Uint8Array(33);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const data = new DataView(bytes.buffer);
    data.setUint32(8, 13);
    bytes.set([0x49, 0x48, 0x44, 0x52], 12);
    data.setUint32(16, width);
    data.setUint32(20, height);
    return bytes;
}

interface Deferred {
    promise: Promise<void>;
    resolve(): void;
}

function deferred(): Deferred {
    let resolve = (): void => {};
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

/**
 * Fake backend state. `sessionContext` models the guarded lookup: an async
 * step, then a synchronous check of the session's current state. `phone` is
 * whether a phone may open the session.
 */
interface FakeState {
    sessions: Map<string, { cwd: string | null; phone: boolean; closing: boolean }>;
    paired: boolean;
    mobileEnabled: boolean;
    clock: number;
    /** Pauses the Nth `sessionContext` / `mobileEligible` call (1-based) until released. */
    pauseSession?: { call: number; gate: Deferred; reached: Deferred };
    pauseMobile?: { call: number; gate: Deferred; reached: Deferred };
    sessionCalls: number;
    mobileCalls: number;
    toolImages: Map<string, { name: string; mimeType: string }>;
    attachments: Map<string, { name: string; displayName: string; mimeType: string }>;
}

describe("MediaAccess", () => {
    let dir: string;
    let work: string;
    let dataDir: string;
    let store: MediaStore;
    let state: FakeState;
    let fdsBefore: number;

    beforeEach(async () => {
        dir = realpathSync(mkdtempSync(join(tmpdir(), "taskflow-media-access-")));
        work = join(dir, "work");
        dataDir = join(dir, "data");
        await mkdir(work, { recursive: true });
        store = createMediaStore(dataDir, "main");
        state = {
            sessions: new Map([[SID, { cwd: work, phone: true, closing: false }]]),
            paired: true,
            mobileEnabled: true,
            clock: START,
            sessionCalls: 0,
            mobileCalls: 0,
            toolImages: new Map(),
            attachments: new Map(),
        };
        fdsBefore = openFdCount();
    });

    afterEach(async () => {
        expect(openFdCount()).toBe(fdsBefore);
        await rm(dir, { recursive: true, force: true });
    });

    function deps(overrides: Partial<MediaAccessDeps> = {}): MediaAccessDeps {
        return {
            signer: createPayloadSigner("media-test-key"),
            store,
            now: () => state.clock,
            forbiddenRoots: [dataDir],
            async sessionContext(sessionId) {
                state.sessionCalls += 1;
                const pause = state.pauseSession;
                if (pause && pause.call === state.sessionCalls) {
                    pause.reached.resolve();
                    await pause.gate.promise;
                } else {
                    await Promise.resolve();
                }
                const session = state.sessions.get(sessionId);
                if (!session || session.closing) return null;
                return { cwd: session.cwd };
            },
            async mobileEligible(sessionId) {
                state.mobileCalls += 1;
                // Decided before the await: a change during the lookup goes unseen here.
                const eligible = state.sessions.get(sessionId)?.phone === true;
                const pause = state.pauseMobile;
                if (pause && pause.call === state.mobileCalls) {
                    pause.reached.resolve();
                    await pause.gate.promise;
                } else {
                    await Promise.resolve();
                }
                return eligible;
            },
            mobilePairingActive(mobileSessionId) {
                return mobileSessionId === MSID && state.paired && state.mobileEnabled;
            },
            async toolOutputImage(sessionId, itemId, index) {
                return state.toolImages.get(`${sessionId}/${itemId}/${index}`) ?? null;
            },
            async attachment(sessionId, attachmentId) {
                return state.attachments.get(`${sessionId}/${attachmentId}`) ?? null;
            },
            ...overrides,
        };
    }

    const local = { kind: "local" } as const;
    const mobile = { kind: "mobile", mobileSessionId: MSID } as const;

    async function writeWork(name: string, body: Uint8Array | string = png(4, 3)): Promise<string> {
        const path = join(work, name);
        await writeFile(path, body);
        return path;
    }

    /** Splits a minted URL into the token and the decoded display name the route would pass. */
    function parts(url: string): { token: string; name: string } {
        const match = /^\/api\/media\/([^/]+)\/([^/]+)$/.exec(url);
        if (!match) throw new Error(`unexpected url ${url}`);
        return { token: match[1], name: decodeURIComponent(match[2]) };
    }

    async function expectMintError(promise: Promise<unknown>, code: MediaError["code"]) {
        const error = await promise.then(
            () => null,
            (caught: unknown) => caught,
        );
        expect(error).toBeInstanceOf(MediaError);
        if (error instanceof MediaError) expect(error.code).toBe(code);
    }

    test("render URLs use strict next boundaries, resolve html claims and isolate sessions", async () => {
        const access = createMediaAccess(deps());
        const path = store.path(SID, "html", "abc.html");
        await mkdir(join(store.sessionDir(SID), "html"), { recursive: true });
        await writeFile(path, "<html>hello");
        const resource = { kind: "html-render" as const, renderId: "abc" };
        const first = await access.mint({ kind: "local" }, SID, resource);
        expect(first.url).toEndWith("/abc.html");
        expect(Date.parse(first.expiresAt) - START).toBe(90 * 60 * 1000);
        state.clock += 1000;
        expect((await access.mint({ kind: "local" }, SID, resource)).url).toBe(first.url);
        state.clock = START + 1800000 - 1;
        const before = await access.mint({ kind: "local" }, SID, resource);
        state.clock++;
        expect((await access.mint({ kind: "local" }, SID, resource)).url).not.toBe(before.url);
        const [token, name] = first.url.split("/").slice(3);
        const resolved = await access.resolve(token, name);
        expect(resolved?.mimeType).toBe("text/html");
        await resolved?.media.close();
        expect(
            await access
                .mint({ kind: "local" }, SID, { ...resource, renderId: "missing" })
                .catch((e: unknown) => e),
        ).toMatchObject({ message: "Media not-found" });
        state.sessions.set("other", { cwd: work, phone: true, closing: false });
        expect(
            await access.mint({ kind: "local" }, "other", resource).catch((e: unknown) => e),
        ).toMatchObject({ message: "Media not-found" });
    });

    test("an injected URL lifetime replaces the default", async () => {
        const path = await writeWork("short.png");
        const minted = await createMediaAccess(deps({ urlTtlMs: 120_000 })).mint(local, SID, {
            kind: "file",
            path,
        });
        expect(minted.expiresAt).toBe(new Date(START + 120_000).toISOString());
    });

    test("the dev URL lifetime is read only in dev, and never below a minute", () => {
        const ttl = "120000";
        expect(devMediaUrlTtl({ TASKFLOW_DEV: "1", TASKFLOW_MEDIA_URL_TTL_MS: ttl })).toEqual({
            urlTtlMs: 120_000,
        });
        expect(devMediaUrlTtl({ TASKFLOW_MEDIA_URL_TTL_MS: ttl })).toEqual({});
        expect(devMediaUrlTtl({ TASKFLOW_DEV: "1", TASKFLOW_MEDIA_URL_TTL_MS: "500" })).toEqual({});
        expect(devMediaUrlTtl({ TASKFLOW_DEV: "1" })).toEqual({});
    });

    test("mints an absolute image path and resolves it to an open fd", async () => {
        const path = await writeWork("shot.png");
        const access = createMediaAccess(deps());
        const minted = await access.mint(local, SID, { kind: "file", path });
        expect(minted.expiresAt).toBe(new Date(START + MEDIA_LIMITS.urlTtlMs).toISOString());
        const { token, name } = parts(minted.url);
        expect(name).toBe("shot.png");
        const resolved = await access.resolve(token, name);
        expect(resolved).not.toBeNull();
        if (!resolved) return;
        expect(resolved.mimeType).toBe("image/png");
        expect(resolved.download).toBe(false);
        expect(resolved.cache).toBe("desktop");
        expect(resolved.expiresAt).toBe(START + MEDIA_LIMITS.urlTtlMs);
        expect(resolved.media.size).toBe(33);
        await resolved.media.close();
    });

    test("width, height and revision are present for a PNG", async () => {
        const path = await writeWork("dims.png", png(640, 480));
        const info = fs.statSync(path);
        const minted = await createMediaAccess(deps()).mint(local, SID, { kind: "file", path });
        expect(minted.width).toBe(640);
        expect(minted.height).toBe(480);
        expect(minted.revision).toBe(`${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}`);
    });

    test("a relative path resolves against the session cwd", async () => {
        await mkdir(join(work, "out"));
        await writeWork("out/rel.png");
        const access = createMediaAccess(deps());
        const minted = await access.mint(local, SID, { kind: "file", path: "out/rel.png" });
        const { token, name } = parts(minted.url);
        const resolved = await access.resolve(token, name);
        expect(resolved).not.toBeNull();
        await resolved?.media.close();
    });

    test("a relative path without a session cwd is refused", async () => {
        state.sessions.set(SID, { cwd: null, phone: true, closing: false });
        await expectMintError(
            createMediaAccess(deps()).mint(local, SID, { kind: "file", path: "a.png" }),
            "not-found",
        );
    });

    test("~/x.png is forbidden", async () => {
        await expectMintError(
            createMediaAccess(deps()).mint(local, SID, { kind: "file", path: "~/x.png" }),
            "forbidden",
        );
    });

    test("an image under the data dir is forbidden", async () => {
        await mkdir(dataDir, { recursive: true });
        const secret = join(dataDir, "x.png");
        await writeFile(secret, png(1, 1));
        await expectMintError(
            createMediaAccess(deps()).mint(local, SID, { kind: "file", path: secret }),
            "forbidden",
        );
    });

    posixOnly("a symlink into a forbidden root is forbidden", async () => {
        await mkdir(dataDir, { recursive: true });
        const secret = join(dataDir, "x.png");
        await writeFile(secret, png(1, 1));
        await symlink(secret, join(work, "link.png"));
        await expectMintError(
            createMediaAccess(deps()).mint(local, SID, {
                kind: "file",
                path: join(work, "link.png"),
            }),
            "forbidden",
        );
    });

    test("a .txt file is not media", async () => {
        const path = await writeWork("notes.txt", "hello");
        await expectMintError(
            createMediaAccess(deps()).mint(local, SID, { kind: "file", path }),
            "not-media",
        );
    });

    test("a missing file is not found", async () => {
        await expectMintError(
            createMediaAccess(deps()).mint(local, SID, {
                kind: "file",
                path: join(work, "gone.png"),
            }),
            "not-found",
        );
    });

    describe("an image the agent viewed", () => {
        let viewed: ViewedImages;
        let access: MediaAccess;

        beforeEach(() => {
            const all = deps();
            viewed = createViewedImages(all);
            access = createMediaAccess({ ...all, viewedImage: viewed.lookup });
        });

        async function served(path: string): Promise<{ bytes: Buffer; mimeType: string }> {
            const { url } = await access.mint(local, SID, { kind: "file", path });
            const { token, name } = parts(url);
            const resolved = await access.resolve(token, name);
            if (!resolved) throw new Error("not served");
            const bytes = Buffer.alloc(resolved.media.size);
            fs.readSync(resolved.media.fd, bytes, 0, bytes.length, 0);
            await resolved.media.close();
            return { bytes, mimeType: resolved.mimeType };
        }

        test("still shows after its folder is deleted, with its size and name", async () => {
            const path = await writeWork("shot.png", png(40, 30));
            await viewed.keep(SID, path);
            await rm(work, { recursive: true });

            const minted = await access.mint(local, SID, { kind: "file", path });
            expect(minted).toMatchObject({ width: 40, height: 30 });
            expect(minted.url).toEndWith("/shot.png");
            expect(minted.revision).toBeDefined();
            expect(await served(path)).toEqual({
                bytes: Buffer.from(png(40, 30)),
                mimeType: "image/png",
            });
        });

        test("shows from its own file while that is there", async () => {
            const path = await writeWork("shot.png", png(1, 1));
            await viewed.keep(SID, path);
            await writeFile(path, png(2, 2));
            expect((await served(path)).bytes).toEqual(Buffer.from(png(2, 2)));
        });

        test("a second view replaces the copy, whatever its type", async () => {
            const path = await writeWork("shot.png", png(1, 1));
            await viewed.keep(SID, path);
            const gif = Buffer.from("R0lGODlhAQABAAAAACwAAAAAAQABAAACAkQBADs=", "base64");
            await writeFile(path, gif);
            await viewed.keep(SID, path);
            await unlink(path);
            expect(await served(path)).toEqual({ bytes: gif, mimeType: "image/gif" });
            expect(readdirSync(join(store.sessionDir(SID), "tool"))).toHaveLength(1);
        });

        test("viewing it again and again uses the space of one copy", async () => {
            const body = Buffer.concat([png(4, 4), Buffer.alloc(1024 * 1024)]);
            const path = await writeWork("shot.png", body);
            for (let i = 0; i < 3; i += 1) await viewed.keep(SID, path);
            const left = MEDIA_LIMITS.storeBudgetBytes - body.length;
            expect(store.reserve(SID, left + 1)).toBeNull();
            const reservation = store.reserve(SID, left);
            expect(reservation).not.toBeNull();
            reservation?.release();
        });

        test("a relative path is the session's", async () => {
            const path = await writeWork("shot.png");
            await viewed.keep(SID, "shot.png");
            await unlink(path);
            expect((await served(path)).mimeType).toBe("image/png");
            expect((await served("shot.png")).mimeType).toBe("image/png");
        });

        test("another chat has no copy", async () => {
            const path = await writeWork("shot.png");
            await viewed.keep(SID, path);
            await unlink(path);
            state.sessions.set("other", { cwd: work, phone: true, closing: false });
            await expectMintError(access.mint(local, "other", { kind: "file", path }), "not-found");
        });

        test("keeps nothing off limits, too large, missing or not an image", async () => {
            const secret = join(dataDir, "secret.png");
            await writeFile(secret, png(1, 1));
            const large = await writeWork("large.png");
            await fsp.truncate(large, MEDIA_LIMITS.maxImageBytes + 1);
            const text = await writeWork("text.png", "hello");
            const notes = await writeWork("notes.txt", "hello");
            for (const path of [secret, large, text, notes, join(work, "gone.png"), "~/x.png"]) {
                await viewed.keep(SID, path);
            }
            expect(fs.existsSync(join(store.sessionDir(SID), "tool"))).toBe(false);
        });
    });

    test("an unknown session is not found", async () => {
        const path = await writeWork("a.png");
        await expectMintError(
            createMediaAccess(deps()).mint(local, "other", { kind: "file", path }),
            "not-found",
        );
    });

    test("a mobile principal cannot mint without an active pairing", async () => {
        const path = await writeWork("a.png");
        state.paired = false;
        await expectMintError(
            createMediaAccess(deps()).mint(mobile, SID, { kind: "file", path }),
            "forbidden",
        );
    });

    describe("Windows path flavour", () => {
        const refused = [
            String.raw`\\host\share\a.png`,
            "//host/share/a.png",
            String.raw`\\?\C:\a.png`,
            String.raw`\\.\pipe\x.png`,
            "//?/C:/a.png",
            "//./pipe/x.png",
            String.raw`C:\a.png:stream`,
        ];

        function spyFs() {
            const spies = [
                spyOn(fsp, "realpath"),
                spyOn(fsp, "stat"),
                spyOn(fsp, "lstat"),
                spyOn(fsp, "open"),
                spyOn(fs, "open"),
                spyOn(fs, "realpathSync"),
            ];
            return {
                calls: () => spies.reduce((total, spy) => total + spy.mock.calls.length, 0),
                restore: () => {
                    for (const spy of spies) spy.mockRestore();
                },
            };
        }

        for (const path of refused) {
            test(`${path} is refused without touching the filesystem`, async () => {
                const spies = spyFs();
                try {
                    await expectMintError(
                        createMediaAccess(deps({ platform: "win32" })).mint(local, SID, {
                            kind: "file",
                            path,
                        }),
                        "forbidden",
                    );
                    expect(spies.calls()).toBe(0);
                } finally {
                    spies.restore();
                }
            });
        }

        test("a relative path under a UNC session cwd is refused", async () => {
            state.sessions.set(SID, {
                cwd: String.raw`\\host\share\project`,
                phone: true,
                closing: false,
            });
            const spies = spyFs();
            try {
                await expectMintError(
                    createMediaAccess(deps({ platform: "win32" })).mint(local, SID, {
                        kind: "file",
                        path: "shot.png",
                    }),
                    "forbidden",
                );
                expect(spies.calls()).toBe(0);
            } finally {
                spies.restore();
            }
        });

        test(String.raw`~\x.png is forbidden`, async () => {
            await expectMintError(
                createMediaAccess(deps({ platform: "win32" })).mint(local, SID, {
                    kind: "file",
                    path: String.raw`~\x.png`,
                }),
                "forbidden",
            );
        });
    });

    test("display names are capped at 100 bytes and stripped of separators and controls", async () => {
        const long = `${"é".repeat(80)}\u0007.png`;
        await writeWork(long);
        const minted = await createMediaAccess(deps()).mint(local, SID, {
            kind: "file",
            path: join(work, long),
        });
        const { name } = parts(minted.url);
        expect(Buffer.byteLength(name)).toBeLessThanOrEqual(100);
        expect(name.endsWith(".png")).toBe(true);
        expect(name.includes("/") || name.includes("\\")).toBe(false);
        for (let index = 0; index < name.length; index += 1) {
            expect(name.charCodeAt(index)).toBeGreaterThanOrEqual(0x20);
        }
    });

    posixOnly("mint, then swap the file for a symlink: resolve is null", async () => {
        const path = await writeWork("swap.png");
        const other = await writeWork("other.png");
        const access = createMediaAccess(deps());
        const { token, name } = parts((await access.mint(local, SID, { kind: "file", path })).url);
        await unlink(path);
        await symlink(other, path);
        expect(await access.resolve(token, name)).toBeNull();
    });

    test("mint, then replace the file with a new one: resolve is null", async () => {
        const path = await writeWork("swap.png");
        const access = createMediaAccess(deps());
        const { token, name } = parts((await access.mint(local, SID, { kind: "file", path })).url);
        await unlink(path);
        await writeFile(path, png(9, 9));
        expect(await access.resolve(token, name)).toBeNull();
    });

    test("past 1 h the URL is dead", async () => {
        const path = await writeWork("a.png");
        const access = createMediaAccess(deps());
        const { token, name } = parts((await access.mint(local, SID, { kind: "file", path })).url);
        state.clock = START + MEDIA_LIMITS.urlTtlMs;
        expect(await access.resolve(token, name)).toBeNull();
    });

    test("a wrong file name is refused", async () => {
        const path = await writeWork("a.png");
        const access = createMediaAccess(deps());
        const { token } = parts((await access.mint(local, SID, { kind: "file", path })).url);
        expect(await access.resolve(token, "b.png")).toBeNull();
    });

    test("a tampered or foreign token is refused", async () => {
        const path = await writeWork("a.png");
        const access = createMediaAccess(deps());
        const { token, name } = parts((await access.mint(local, SID, { kind: "file", path })).url);
        const foreign = createMediaAccess(deps({ signer: createPayloadSigner("other-key") }));
        expect(await foreign.resolve(token, name)).toBeNull();
        const notClaims = createPayloadSigner("media-test-key").sign({ v: 2, sid: SID });
        expect(await access.resolve(notClaims, name)).toBeNull();
        expect(await access.resolve("a.b.c", name)).toBeNull();
    });

    test("a session deleted after minting is refused", async () => {
        const path = await writeWork("a.png");
        const access = createMediaAccess(deps());
        const { token, name } = parts((await access.mint(local, SID, { kind: "file", path })).url);
        state.sessions.delete(SID);
        expect(await access.resolve(token, name)).toBeNull();
    });

    test("a closing session is refused", async () => {
        const path = await writeWork("a.png");
        const access = createMediaAccess(deps());
        const { token, name } = parts((await access.mint(local, SID, { kind: "file", path })).url);
        state.sessions.set(SID, { cwd: work, phone: true, closing: true });
        expect(await access.resolve(token, name)).toBeNull();
    });

    test("a live, never-persisted session mints and resolves", async () => {
        // The fake lookup answers for a live session with no transcript on disk.
        state.sessions.set("live-only", { cwd: work, phone: true, closing: false });
        const path = await writeWork("live.png");
        const access = createMediaAccess(deps());
        const { token, name } = parts(
            (await access.mint(local, "live-only", { kind: "file", path })).url,
        );
        const resolved = await access.resolve(token, name);
        expect(resolved).not.toBeNull();
        await resolved?.media.close();
    });

    test("after a restart a saved session's URL resolves", async () => {
        const path = await writeWork("saved.png");
        const before = createMediaAccess(deps());
        const { token, name } = parts((await before.mint(local, SID, { kind: "file", path })).url);
        // A new process: same signing key, fresh deps, the session only on disk.
        const after = createMediaAccess(deps());
        const resolved = await after.resolve(token, name);
        expect(resolved).not.toBeNull();
        await resolved?.media.close();
    });

    test("closed to phones: a local claim stays valid, a mobile claim does not", async () => {
        const path = await writeWork("both.png");
        const access = createMediaAccess(deps());
        const localUrl = parts((await access.mint(local, SID, { kind: "file", path })).url);
        const mobileUrl = parts((await access.mint(mobile, SID, { kind: "file", path })).url);
        state.sessions.set(SID, { cwd: work, phone: false, closing: false });
        const resolved = await access.resolve(localUrl.token, localUrl.name);
        expect(resolved).not.toBeNull();
        await resolved?.media.close();
        expect(await access.resolve(mobileUrl.token, mobileUrl.name)).toBeNull();
    });

    test("a local principal mints for a session closed to phones; a mobile one is refused", async () => {
        state.sessions.set(SID, { cwd: null, phone: false, closing: false });
        const path = await writeWork("desktop.png");
        const minted = await createMediaAccess(deps()).mint(local, SID, { kind: "file", path });
        expect(minted.url).toEndWith("/desktop.png");
        await expectMintError(
            createMediaAccess(deps()).mint(mobile, SID, { kind: "file", path }),
            "forbidden",
        );
    });

    test("a local claim expiring while the final session lookup is paused: null, fd closed", async () => {
        const path = await writeWork("late.png");
        const access = createMediaAccess(deps());
        const { token, name } = parts((await access.mint(local, SID, { kind: "file", path })).url);
        const callsSoFar = state.sessionCalls;
        const gate = deferred();
        const reached = deferred();
        state.pauseSession = { call: callsSoFar + 2, gate, reached };
        const pending = access.resolve(token, name);
        await reached.promise;
        state.clock = START + MEDIA_LIMITS.urlTtlMs;
        gate.resolve();
        expect(await pending).toBeNull();
        expect(openFdCount()).toBe(fdsBefore);
    });

    posixOnly("a shot.png symlink to an extensionless PNG is served as image/png", async () => {
        const blob = await writeWork("blob", png(5, 5));
        const link = join(work, "shot.png");
        await symlink(blob, link);
        const access = createMediaAccess(deps());
        const minted = await access.mint(local, SID, { kind: "file", path: link });
        expect(minted.width).toBe(5);
        const { token, name } = parts(minted.url);
        expect(name).toBe("shot.png");
        const resolved = await access.resolve(token, name);
        expect(resolved?.mimeType).toBe("image/png");
        await resolved?.media.close();
    });

    posixOnly("a .txt symlink to a PNG is not media", async () => {
        const image = await writeWork("real.png");
        const link = join(work, "notes.txt");
        await symlink(image, link);
        await expectMintError(
            createMediaAccess(deps()).mint(local, SID, { kind: "file", path: link }),
            "not-media",
        );
    });

    describe("mobile claims", () => {
        async function mintMobile(): Promise<{ token: string; name: string }> {
            const path = await writeWork("phone.png");
            const access = createMediaAccess(deps());
            return parts((await access.mint(mobile, SID, { kind: "file", path })).url);
        }

        test("resolve with the pairing active, cached as mobile", async () => {
            const { token, name } = await mintMobile();
            const resolved = await createMediaAccess(deps()).resolve(token, name);
            expect(resolved?.cache).toBe("mobile");
            await resolved?.media.close();
        });

        test("after the pairing is revoked: null", async () => {
            const { token, name } = await mintMobile();
            state.paired = false;
            expect(await createMediaAccess(deps()).resolve(token, name)).toBeNull();
        });

        test("after Mobile Access is turned off: null", async () => {
            const { token, name } = await mintMobile();
            state.mobileEnabled = false;
            expect(await createMediaAccess(deps()).resolve(token, name)).toBeNull();
        });

        test("pairing revoked while the last eligibility lookup is paused: null, fd closed", async () => {
            const { token, name } = await mintMobile();
            const callsSoFar = state.mobileCalls;
            const gate = deferred();
            const reached = deferred();
            // The second lookup of this redemption is the post-open re-check.
            state.pauseMobile = { call: callsSoFar + 2, gate, reached };
            const pending = createMediaAccess(deps()).resolve(token, name);
            await reached.promise;
            state.paired = false;
            gate.resolve();
            expect(await pending).toBeNull();
        });

        test("closing while the final eligibility lookup is paused: null, fd closed", async () => {
            const { token, name } = await mintMobile();
            const callsSoFar = state.mobileCalls;
            const gate = deferred();
            const reached = deferred();
            state.pauseMobile = { call: callsSoFar + 2, gate, reached };
            const pending = createMediaAccess(deps()).resolve(token, name);
            await reached.promise;
            state.sessions.set(SID, { cwd: work, phone: true, closing: true });
            gate.resolve();
            expect(await pending).toBeNull();
            expect(openFdCount()).toBe(fdsBefore);
        });

        test("expiring while the final eligibility lookup is paused: null, fd closed", async () => {
            const { token, name } = await mintMobile();
            const callsSoFar = state.mobileCalls;
            const gate = deferred();
            const reached = deferred();
            state.pauseMobile = { call: callsSoFar + 2, gate, reached };
            const pending = createMediaAccess(deps()).resolve(token, name);
            await reached.promise;
            state.clock = START + MEDIA_LIMITS.urlTtlMs;
            gate.resolve();
            expect(await pending).toBeNull();
            expect(openFdCount()).toBe(fdsBefore);
        });

        test("closing during the last lookup, pairing active: null", async () => {
            const { token, name } = await mintMobile();
            const callsSoFar = state.sessionCalls;
            const gate = deferred();
            const reached = deferred();
            state.pauseSession = { call: callsSoFar + 2, gate, reached };
            const pending = createMediaAccess(deps()).resolve(token, name);
            await reached.promise;
            state.sessions.set(SID, { cwd: work, phone: true, closing: true });
            gate.resolve();
            expect(await pending).toBeNull();
        });
    });

    describe("store resources", () => {
        test("tool-output resolves through the callback and its store file", async () => {
            const file = store.path(SID, "tool", "item-1-0.png");
            await mkdir(join(store.sessionDir(SID), "tool"), { recursive: true });
            await writeFile(file, png(10, 20));
            state.toolImages.set(`${SID}/item-1/0`, {
                name: "item-1-0.png",
                mimeType: "image/png",
            });
            const access = createMediaAccess(deps());
            const minted = await access.mint(local, SID, {
                kind: "tool-output",
                itemId: "item-1",
                index: 0,
            });
            expect(minted.width).toBe(10);
            expect(minted.height).toBe(20);
            const { token, name } = parts(minted.url);
            const resolved = await access.resolve(token, name);
            expect(resolved?.mimeType).toBe("image/png");
            await resolved?.media.close();
        });

        test("an unknown tool output is not found", async () => {
            await expectMintError(
                createMediaAccess(deps()).mint(local, SID, {
                    kind: "tool-output",
                    itemId: "nope",
                    index: 0,
                }),
                "not-found",
            );
        });

        test("a callback naming a missing store file is not found", async () => {
            state.toolImages.set(`${SID}/item-1/0`, { name: "missing.png", mimeType: "image/png" });
            await expectMintError(
                createMediaAccess(deps()).mint(local, SID, {
                    kind: "tool-output",
                    itemId: "item-1",
                    index: 0,
                }),
                "not-found",
            );
        });

        test("a callback naming an invalid store file is not found", async () => {
            state.toolImages.set(`${SID}/item-1/0`, { name: "../x.png", mimeType: "image/png" });
            await expectMintError(
                createMediaAccess(deps()).mint(local, SID, {
                    kind: "tool-output",
                    itemId: "item-1",
                    index: 0,
                }),
                "not-found",
            );
        });

        test("attachment resolves with its display name, and download is carried", async () => {
            await mkdir(join(store.sessionDir(SID), "att"), { recursive: true });
            await writeFile(store.path(SID, "att", "att-1.jpg"), png(2, 2));
            state.attachments.set(`${SID}/att-1`, {
                name: "att-1.jpg",
                displayName: "holiday photo.jpg",
                mimeType: "image/jpeg",
            });
            const access = createMediaAccess(deps());
            const minted = await access.mint(
                local,
                SID,
                { kind: "attachment", attachmentId: "att-1" },
                { download: true },
            );
            const { token, name } = parts(minted.url);
            expect(name).toBe("holiday photo.jpg");
            const resolved = await access.resolve(token, name);
            expect(resolved?.mimeType).toBe("image/jpeg");
            expect(resolved?.download).toBe(true);
            await resolved?.media.close();
        });

        posixOnly("a store file swapped for a symlink after minting: null", async () => {
            const file = store.path(SID, "tool", "item-2-0.png");
            await mkdir(join(store.sessionDir(SID), "tool"), { recursive: true });
            await writeFile(file, png(1, 1));
            const outside = await writeWork("outside.png");
            state.toolImages.set(`${SID}/item-2/0`, {
                name: "item-2-0.png",
                mimeType: "image/png",
            });
            const access = createMediaAccess(deps());
            const { token, name } = parts(
                (await access.mint(local, SID, { kind: "tool-output", itemId: "item-2", index: 0 }))
                    .url,
            );
            await unlink(file);
            await symlink(outside, file);
            expect(await access.resolve(token, name)).toBeNull();
        });
    });
});
