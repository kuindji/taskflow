import { describe, expect, test } from "bun:test";
import {
    MSG,
    type MediaUrlCreatePayload,
    type MediaUrlCreateResponse,
    type SdkMediaResource,
    type WsEvent,
} from "@taskflow/shared";
import type { SdkTransport } from "../types";
import { createMediaUrlCache, type MediaUrlState } from "./media-url-cache";

const ORIGIN = "http://127.0.0.1:4000";
const SESSION = "s1";
const MINUTE = 60_000;

interface PendingCall {
    type: string;
    payload: MediaUrlCreatePayload;
    resolve: (response: MediaUrlCreateResponse) => void;
    reject: (error: Error) => void;
}

function fileResource(path: string): SdkMediaResource {
    return { kind: "file", path };
}

function pathOf(call: PendingCall): string | null {
    const { resource } = call.payload;
    return resource.kind === "file" ? resource.path : null;
}

function readyUrl(state: MediaUrlState): string {
    if (state.status !== "ready") throw new Error(`expected a ready URL, got ${state.status}`);
    return state.url;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error("expected a rejection");
}

function isMediaUrlCreatePayload(value: unknown): value is MediaUrlCreatePayload {
    return (
        typeof value === "object" && value !== null && "sessionId" in value && "resource" in value
    );
}

function setup(opts: { supported?: boolean; maxInFlight?: number } = {}) {
    let clock = 1_000_000;
    let timerSeq = 0;
    const timers = new Map<number, { at: number; fn: () => void }>();
    const calls: PendingCall[] = [];
    const reconnectHandlers = new Set<() => void>();

    const transport: SdkTransport = {
        sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
            if (!isMediaUrlCreatePayload(payload)) throw new Error("unexpected payload");
            return new Promise<TRes>((resolve, reject) => {
                calls.push({
                    type,
                    payload,
                    // The fake answers with the shape the cache asked for.
                    resolve: (response) => resolve(response as TRes),
                    reject,
                });
            });
        },
        subscribeEvents(_handler: (event: WsEvent) => void) {
            return () => {};
        },
        onReconnect(handler: () => void) {
            reconnectHandlers.add(handler);
            return () => reconnectHandlers.delete(handler);
        },
    };

    const cache = createMediaUrlCache({
        transport,
        origin: ORIGIN,
        supported: opts.supported ?? true,
        now: () => clock,
        setTimer: (fn, ms) => {
            const id = ++timerSeq;
            timers.set(id, { at: clock + ms, fn });
            return () => {
                timers.delete(id);
            };
        },
        ...(opts.maxInFlight !== undefined ? { maxInFlight: opts.maxInFlight } : {}),
    });

    let notifications = 0;
    cache.subscribe(() => {
        notifications += 1;
    });

    const flush = async () => {
        for (let i = 0; i < 5; i += 1) await Promise.resolve();
    };

    const advance = async (ms: number) => {
        const target = clock + ms;
        for (;;) {
            let nextId: number | null = null;
            let nextAt = Infinity;
            for (const [id, timer] of timers) {
                if (timer.at <= target && timer.at < nextAt) {
                    nextAt = timer.at;
                    nextId = id;
                }
            }
            if (nextId === null) break;
            const timer = timers.get(nextId);
            timers.delete(nextId);
            clock = nextAt;
            timer?.fn();
            await flush();
        }
        clock = target;
        await flush();
    };

    let urlSeq = 0;
    /** Answers the oldest pending call with a URL valid for `ttlMs`. */
    const answer = async (ttlMs = 60 * MINUTE, extra: Partial<MediaUrlCreateResponse> = {}) => {
        const call = calls.shift();
        if (!call) throw new Error("no pending call");
        urlSeq += 1;
        call.resolve({
            url: `/api/media/tok${urlSeq}/a.png`,
            expiresAt: new Date(clock + ttlMs).toISOString(),
            ...extra,
        });
        await flush();
        return call;
    };
    const fail = async (message: string) => {
        const call = calls.shift();
        if (!call) throw new Error("no pending call");
        call.reject(new Error(message));
        await flush();
        return call;
    };
    const reconnect = async () => {
        for (const handler of reconnectHandlers) handler();
        await flush();
    };

    return {
        cache,
        calls,
        timers,
        advance,
        answer,
        fail,
        flush,
        reconnect,
        notifications: () => notifications,
    };
}

describe("createMediaUrlCache", () => {
    test("get is a pure read: loading, no request", () => {
        const t = setup();
        expect(t.cache.get(SESSION, fileResource("/a.png"))).toEqual({
            status: "loading",
            url: null,
        });
        expect(t.calls).toHaveLength(0);
    });

    test("two retains of one resource send one request", async () => {
        const t = setup();
        const r = fileResource("/a.png");
        t.cache.retain(SESSION, r);
        t.cache.retain(SESSION, { kind: "file", path: "/a.png" });
        await t.flush();
        expect(t.calls).toHaveLength(1);
        expect(t.calls[0]?.type).toBe(MSG.MEDIA_URL_CREATE);
        expect(t.calls[0]?.payload).toEqual({ sessionId: SESSION, resource: r });

        await t.answer(60 * MINUTE, { revision: "1:2:3:4", width: 10, height: 20 });
        const state = t.cache.get(SESSION, r);
        expect(state).toMatchObject({
            status: "ready",
            url: `${ORIGIN}/api/media/tok1/a.png`,
            revision: "1:2:3:4",
            width: 10,
            height: 20,
        });
        // Stable reference for useSyncExternalStore.
        expect(t.cache.get(SESSION, r)).toBe(state);
        expect(t.notifications()).toBeGreaterThan(0);
    });

    test("a 7th concurrent mint waits for a free slot", async () => {
        const t = setup();
        for (let i = 0; i < 7; i += 1) t.cache.retain(SESSION, fileResource(`/${i}.png`));
        await t.flush();
        expect(t.calls).toHaveLength(6);
        await t.answer();
        expect(t.calls).toHaveLength(6);
        expect(t.calls[5]?.payload.resource).toEqual(fileResource("/6.png"));
    });

    test("a retained resource re-mints at 30 min with no get call and swaps the URL", async () => {
        const t = setup();
        const r = fileResource("/a.png");
        t.cache.retain(SESSION, r);
        await t.flush();
        await t.answer();
        const first = t.cache.get(SESSION, r);

        await t.advance(30 * MINUTE - 1);
        expect(t.calls).toHaveLength(0);
        await t.advance(1);
        expect(t.calls).toHaveLength(1);
        // The shown URL stays until the new one is ready.
        expect(t.cache.get(SESSION, r)).toBe(first);
        await t.answer();
        expect(t.cache.get(SESSION, r)).toMatchObject({
            status: "ready",
            url: `${ORIGIN}/api/media/tok2/a.png`,
        });
    });

    test("an unretained resource does not re-mint", async () => {
        const t = setup();
        const r = fileResource("/a.png");
        const release = t.cache.retain(SESSION, r);
        await t.flush();
        await t.answer();
        release();
        await t.advance(120 * MINUTE);
        expect(t.calls).toHaveLength(0);
        expect(t.timers.size).toBe(0);
    });

    test("a retained resource with a stale URL re-mints on retain", async () => {
        const t = setup();
        const r = fileResource("/a.png");
        const release = t.cache.retain(SESSION, r);
        await t.flush();
        await t.answer();
        release();
        await t.advance(45 * MINUTE);
        t.cache.retain(SESSION, r);
        await t.flush();
        expect(t.calls).toHaveLength(1);
    });

    test("with a 120 s TTL a retained resource re-mints every 60 s and never more often", async () => {
        const t = setup();
        t.cache.retain(SESSION, fileResource("/a.png"));
        await t.flush();
        await t.answer(120_000);
        for (let round = 0; round < 4; round += 1) {
            await t.advance(59_999);
            expect(t.calls).toHaveLength(0);
            await t.advance(1);
            expect(t.calls).toHaveLength(1);
            await t.answer(120_000);
        }
    });

    test("No handler for message type → unsupported, no further requests", async () => {
        const t = setup();
        const a = fileResource("/a.png");
        t.cache.retain(SESSION, a);
        await t.flush();
        await t.fail("No handler for message type: media:url-create");
        const unsupported: MediaUrlState = {
            status: "unavailable",
            url: null,
            reason: "unsupported",
        };
        expect(t.cache.get(SESSION, a)).toEqual(unsupported);
        expect(t.cache.get(SESSION, fileResource("/b.png"))).toEqual(unsupported);

        t.cache.retain(SESSION, fileResource("/b.png"));
        await t.reconnect();
        await t.advance(120 * MINUTE);
        expect(t.calls).toHaveLength(0);
        expect(await rejection(t.cache.whenReady(SESSION, a))).toBeInstanceOf(Error);
        expect(await rejection(t.cache.mintFresh(SESSION, a))).toBeInstanceOf(Error);
        await t.flush();
        expect(t.calls).toHaveLength(0);
    });

    test("supported: false → unsupported, no requests", async () => {
        const t = setup({ supported: false });
        const a = fileResource("/a.png");
        t.cache.retain(SESSION, a);
        await t.flush();
        expect(t.calls).toHaveLength(0);
        expect(t.cache.get(SESSION, a)).toEqual({
            status: "unavailable",
            url: null,
            reason: "unsupported",
        });
    });

    test("forbidden / not-found / not-media are permanent", async () => {
        const t = setup();
        const reasons = ["forbidden", "not-found", "not-media"] as const;
        for (const reason of reasons) {
            const r = fileResource(`/${reason}.png`);
            t.cache.retain(SESSION, r);
            await t.flush();
            await t.fail(`Media ${reason}`);
            expect(t.cache.get(SESSION, r)).toEqual({ status: "unavailable", url: null, reason });
            t.cache.retain(SESSION, r);
            t.cache.reportLoadError(SESSION, r, "");
        }
        await t.reconnect();
        await t.advance(120 * MINUTE);
        expect(t.calls).toHaveLength(0);
    });

    test("an offline failure retries on reconnect", async () => {
        const t = setup();
        const r = fileResource("/a.png");
        t.cache.retain(SESSION, r);
        await t.flush();
        await t.fail("Connection lost");
        expect(t.cache.get(SESSION, r)).toEqual({
            status: "unavailable",
            url: null,
            reason: "offline",
        });
        // No retry loop on its own.
        await t.advance(120 * MINUTE);
        t.cache.retain(SESSION, r);
        await t.flush();
        expect(t.calls).toHaveLength(0);

        await t.reconnect();
        expect(t.calls).toHaveLength(1);
        await t.answer();
        expect(t.cache.get(SESSION, r)).toMatchObject({ status: "ready" });
    });

    test("an offline refresh keeps the shown URL and retries on reconnect", async () => {
        const t = setup();
        const r = fileResource("/a.png");
        t.cache.retain(SESSION, r);
        await t.flush();
        await t.answer();
        const shown = t.cache.get(SESSION, r);
        await t.advance(30 * MINUTE);
        await t.fail("Not connected to Taskflow");
        expect(t.cache.get(SESSION, r)).toBe(shown);
        await t.reconnect();
        expect(t.calls).toHaveLength(1);
    });

    test("a load error whose re-mint fails offline drops the broken URL, then reconnect mints", async () => {
        const t = setup();
        const r = fileResource("/a.png");
        t.cache.retain(SESSION, r);
        await t.flush();
        await t.answer();
        t.cache.reportLoadError(SESSION, r, readyUrl(t.cache.get(SESSION, r)));
        await t.flush();
        await t.fail("Connection lost");
        expect(t.cache.get(SESSION, r)).toEqual({
            status: "unavailable",
            url: null,
            reason: "offline",
        });
        await t.reconnect();
        expect(t.calls).toHaveLength(1);
        await t.answer();
        expect(t.cache.get(SESSION, r)).toMatchObject({ status: "ready" });
    });

    test("reportLoadError re-mints once; a second error within 10 s → unavailable", async () => {
        const t = setup();
        const r = fileResource("/a.png");
        t.cache.retain(SESSION, r);
        await t.flush();
        await t.answer();

        t.cache.reportLoadError(SESSION, r, readyUrl(t.cache.get(SESSION, r)));
        await t.flush();
        expect(t.calls).toHaveLength(1);
        await t.answer();
        expect(t.cache.get(SESSION, r)).toMatchObject({ status: "ready" });

        await t.advance(5_000);
        t.cache.reportLoadError(SESSION, r, readyUrl(t.cache.get(SESSION, r)));
        await t.flush();
        expect(t.calls).toHaveLength(0);
        expect(t.cache.get(SESSION, r)).toMatchObject({ status: "unavailable" });
    });

    test("reportLoadError more than 10 s apart re-mints each time", async () => {
        const t = setup();
        const r = fileResource("/a.png");
        t.cache.retain(SESSION, r);
        await t.flush();
        await t.answer();
        t.cache.reportLoadError(SESSION, r, readyUrl(t.cache.get(SESSION, r)));
        await t.flush();
        await t.answer();
        await t.advance(10_001);
        t.cache.reportLoadError(SESSION, r, readyUrl(t.cache.get(SESSION, r)));
        await t.flush();
        expect(t.calls).toHaveLength(1);
    });

    test("two load errors for one URL count once; the re-minted URL then serves", async () => {
        const t = setup();
        const r = fileResource("/a.png");
        t.cache.retain(SESSION, r);
        await t.flush();
        await t.answer();
        const first = readyUrl(t.cache.get(SESSION, r));

        // The work-group strip and the expanded Read row both fail on the same URL.
        t.cache.reportLoadError(SESSION, r, first);
        t.cache.reportLoadError(SESSION, r, first);
        await t.flush();
        expect(t.calls).toHaveLength(1);
        await t.answer();
        const second = readyUrl(t.cache.get(SESSION, r));
        expect(second).not.toBe(first);

        // A late error for the replaced URL changes nothing.
        t.cache.reportLoadError(SESSION, r, first);
        await t.flush();
        expect(t.calls).toHaveLength(0);
        expect(t.cache.get(SESSION, r)).toMatchObject({ status: "ready", url: second });

        // A genuinely broken file: the new URL fails too.
        t.cache.reportLoadError(SESSION, r, second);
        await t.flush();
        expect(t.cache.get(SESSION, r)).toMatchObject({ status: "unavailable" });
    });

    test("mintFresh always requests and returns an absolute URL", async () => {
        const t = setup();
        const r = fileResource("/a.png");
        t.cache.retain(SESSION, r);
        await t.flush();
        await t.answer();

        const first = t.cache.mintFresh(SESSION, r);
        const second = t.cache.mintFresh(SESSION, r, { download: true });
        await t.flush();
        expect(t.calls).toHaveLength(2);
        expect(t.calls[1]?.payload).toEqual({ sessionId: SESSION, resource: r, download: true });
        await t.answer(60 * MINUTE, { revision: "rev" });
        await t.answer();
        expect(await first).toEqual({
            url: `${ORIGIN}/api/media/tok2/a.png`,
            revision: "rev",
            expiresAt: 4_600_000,
        });
        expect((await second).url).toBe(`${ORIGIN}/api/media/tok3/a.png`);
        // Never cached.
        expect(t.cache.get(SESSION, r)).toMatchObject({ url: `${ORIGIN}/api/media/tok1/a.png` });
    });

    test("whenReady on a retained resource issues no extra request", async () => {
        const t = setup();
        const r = fileResource("/a.png");
        t.cache.retain(SESSION, r);
        await t.flush();
        const pending = t.cache.whenReady(SESSION, r);
        await t.flush();
        expect(t.calls).toHaveLength(1);
        await t.answer(60 * MINUTE, { revision: "rev" });
        expect(await pending).toEqual({
            url: `${ORIGIN}/api/media/tok1/a.png`,
            revision: "rev",
            expiresAt: 4_600_000,
        });

        expect(await t.cache.whenReady(SESSION, r)).toEqual({
            url: `${ORIGIN}/api/media/tok1/a.png`,
            revision: "rev",
            expiresAt: 4_600_000,
        });
        await t.flush();
        expect(t.calls).toHaveLength(0);
    });

    test("whenReady on an unretained resource holds a temporary retain until it settles", async () => {
        const t = setup();
        const r = fileResource("/a.png");
        const pending = t.cache.whenReady(SESSION, r);
        await t.flush();
        expect(t.calls).toHaveLength(1);
        await t.answer();
        expect((await pending).url).toBe(`${ORIGIN}/api/media/tok1/a.png`);
        // Released: no refresh scheduled.
        expect(t.timers.size).toBe(0);
    });

    test("whenReady rejects when the mint fails", async () => {
        const t = setup();
        const r = fileResource("/a.png");
        const outcome = rejection(t.cache.whenReady(SESSION, r));
        await t.flush();
        await t.fail("Media not-found");
        expect(await outcome).toEqual(new Error("Media not-found"));
    });

    test("dispose cancels timers and ignores late answers", async () => {
        const t = setup();
        const r = fileResource("/a.png");
        t.cache.retain(SESSION, r);
        t.cache.retain(SESSION, fileResource("/b.png"));
        await t.flush();
        await t.answer();
        t.cache.dispose();
        expect(t.timers.size).toBe(0);
        await t.answer();
        await t.advance(120 * MINUTE);
        expect(t.calls).toHaveLength(0);
    });
    test("mintFresh pending on dispose rejects and ignores the late answer", async () => {
        const t = setup({ maxInFlight: 1 });
        const inFlight = rejection(t.cache.mintFresh(SESSION, fileResource("/a.png")));
        const queued = rejection(t.cache.mintFresh(SESSION, fileResource("/b.png")));
        await t.flush();
        expect(t.calls).toHaveLength(1);
        t.cache.dispose();
        await t.answer();
        expect(await inFlight).toEqual(new Error("Media cache disposed"));
        expect(await queued).toEqual(new Error("Media cache disposed"));
        expect(t.calls).toHaveLength(0);
    });

    test("mintFresh in flight rejects once the backend turns out unsupported", async () => {
        const t = setup();
        t.cache.retain(SESSION, fileResource("/a.png"));
        const fresh = rejection(t.cache.mintFresh(SESSION, fileResource("/b.png")));
        await t.flush();
        expect(t.calls).toHaveLength(2);
        await t.fail("No handler for message type: media:url-create");
        await t.answer();
        expect(await fresh).toEqual(new Error("Media unsupported"));
    });

    test("a repeated load error while the recovery mint is pending waits for the new URL", async () => {
        const t = setup();
        const r = fileResource("/a.png");
        t.cache.retain(SESSION, r);
        await t.flush();
        await t.answer();
        const first = readyUrl(t.cache.get(SESSION, r));
        // The refresh is due and in flight; a waiter joins it.
        await t.advance(30 * MINUTE);
        expect(t.calls).toHaveLength(1);
        const waited = t.cache.whenReady(SESSION, r);
        t.cache.reportLoadError(SESSION, r, first);
        await t.advance(5_000);
        t.cache.reportLoadError(SESSION, r, first);
        await t.flush();
        expect(t.cache.get(SESSION, r)).toMatchObject({ status: "ready", url: first });

        await t.answer();
        const second = readyUrl(t.cache.get(SESSION, r));
        expect((await waited).url).toBe(second);
        t.cache.reportLoadError(SESSION, r, second);
        await t.flush();
        expect(t.cache.get(SESSION, r)).toMatchObject({
            status: "unavailable",
            reason: "not-media",
        });
        await t.reconnect();
        expect(t.calls).toHaveLength(0);
        expect(t.cache.get(SESSION, r)).toMatchObject({
            status: "unavailable",
            reason: "not-media",
        });
    });

    test("an unsupported answer stops the queue before a slot opens", async () => {
        const t = setup();
        for (let i = 0; i < 7; i += 1) t.cache.retain(SESSION, fileResource(`/${i}.png`));
        await t.flush();
        expect(t.calls).toHaveLength(6);
        await t.fail("No handler for message type: media:url-create");
        expect(t.calls).toHaveLength(5);
        expect(t.calls.some((call) => pathOf(call) === "/6.png")).toBe(false);
    });

    test("retain after an offline refresh failure waits for reconnect", async () => {
        const t = setup();
        const r = fileResource("/a.png");
        const release = t.cache.retain(SESSION, r);
        await t.flush();
        await t.answer();
        await t.advance(30 * MINUTE);
        await t.fail("Connection lost");
        release();
        t.cache.retain(SESSION, r);
        await t.flush();
        expect(t.calls).toHaveLength(0);
        await t.reconnect();
        expect(t.calls).toHaveLength(1);
    });

    test("a released queued retain is skipped when a slot opens", async () => {
        const t = setup({ maxInFlight: 1 });
        t.cache.retain(SESSION, fileResource("/a.png"));
        const releaseB = t.cache.retain(SESSION, fileResource("/b.png"));
        releaseB();
        t.cache.retain(SESSION, fileResource("/c.png"));
        await t.flush();
        expect(t.calls).toHaveLength(1);
        await t.answer();
        expect(t.calls.map(pathOf)).toEqual(["/c.png"]);
        await t.answer();
        // Retained again later, it mints.
        t.cache.retain(SESSION, fileResource("/b.png"));
        await t.flush();
        expect(t.calls.map(pathOf)).toEqual(["/b.png"]);
    });
});
