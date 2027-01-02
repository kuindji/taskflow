// Ported from t3code (MIT): packages/client-runtime/src/state/assets.ts and assetUrlMinter.ts at 9fee7d719e (re-mint while shown, keep the shown URL until the new one is ready, 6 mints in flight), rewritten without Effect.
import {
    MEDIA_LIMITS,
    MSG,
    isUnsupportedRequest,
    mediaResourceKey,
    type MediaUrlCreatePayload,
    type MediaUrlCreateResponse,
    type SdkMediaResource,
} from "@taskflow/shared";
import type { SdkTransport } from "../types";

type MediaUrlUnavailableReason =
    "not-found" | "forbidden" | "not-media" | "unsupported" | "offline";

export type MediaUrlState =
    | { status: "loading"; url: null }
    | {
          status: "ready";
          url: string;
          revision?: string;
          width?: number;
          height?: number;
          expiresAt: number;
      }
    | { status: "unavailable"; url: null; reason: MediaUrlUnavailableReason };

type ReadyMediaUrlState = Extract<MediaUrlState, { status: "ready" }>;

interface MintedMediaUrl {
    url: string;
    expiresAt: number;
    revision?: string;
    width?: number;
    height?: number;
}

interface MediaUrlCacheOptions {
    transport: SdkTransport;
    /** Backend HTTP origin the relative media URLs resolve against. Hosts rebuild the cache when it changes. */
    origin: string;
    /** The backend advertises `SystemInfo.media`. Hosts rebuild the cache when it changes. */
    supported: boolean;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => () => void;
    maxInFlight?: number;
}

export interface MediaUrlCache {
    /** Pure read, never requests. */
    get(sessionId: string, resource: SdkMediaResource): MediaUrlState;
    /** Mints if needed and keeps the URL fresh while retained; call the result on unmount. */
    retain(sessionId: string, resource: SdkMediaResource): () => void;
    /** For `useSyncExternalStore`. */
    subscribe(listener: () => void): () => void;
    /** Resolves with the retained entry's URL and revision once ready (sharing its in-flight request); used by the phone's file cache. */
    whenReady(sessionId: string, resource: SdkMediaResource): Promise<MintedMediaUrl>;
    /** Absolute URL, never cached (viewer, Save, local file cache). */
    mintFresh(
        sessionId: string,
        resource: SdkMediaResource,
        opts?: { download?: boolean },
    ): Promise<MintedMediaUrl>;
    /**
     * An element failed to load `failedUrl`: re-mint once. Errors for a URL that is no longer the
     * current one, or that was already reported, are ignored; a second failure needs a new URL.
     */
    reportLoadError(sessionId: string, resource: SdkMediaResource, failedUrl: string): void;
    dispose(): void;
}

const DEFAULT_MAX_IN_FLIGHT = 6;
const MIN_REFRESH_MS = 60_000;
const REFRESH_MARGIN_MS = 5 * 60_000;
const LOAD_ERROR_WINDOW_MS = 10_000;
const PERMANENT_REASONS = ["not-found", "forbidden", "not-media"] as const;

const LOADING: MediaUrlState = { status: "loading", url: null };

function unavailable(reason: MediaUrlUnavailableReason): MediaUrlState {
    return { status: "unavailable", url: null, reason };
}

const UNSUPPORTED = unavailable("unsupported");

/** Rejects a queued mint nobody wants any more; it never took a slot. */
const SKIPPED = new Error("Media mint skipped");

function classifyError(error: unknown): MediaUrlUnavailableReason {
    if (isUnsupportedRequest(error, MSG.MEDIA_URL_CREATE)) return "unsupported";
    const message = error instanceof Error ? error.message : String(error);
    for (const reason of PERMANENT_REASONS) {
        if (message === `Media ${reason}`) return reason;
    }
    return "offline";
}

function isPermanent(state: MediaUrlState): boolean {
    return state.status === "unavailable" && state.reason !== "offline";
}

/** `issued + max(60 s, min(ttl / 2, ttl − 5 min))`. */
function refreshTime(issued: number, expiresAt: number): number {
    const ttl = expiresAt - issued;
    return issued + Math.max(MIN_REFRESH_MS, Math.min(ttl / 2, ttl - REFRESH_MARGIN_MS));
}

function mintedFrom(state: ReadyMediaUrlState): MintedMediaUrl {
    return {
        url: state.url,
        expiresAt: state.expiresAt,
        ...(state.revision !== undefined ? { revision: state.revision } : {}),
        ...(state.width !== undefined ? { width: state.width } : {}),
        ...(state.height !== undefined ? { height: state.height } : {}),
    };
}

function defaultSetTimer(fn: () => void, ms: number): () => void {
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
}

interface Waiter {
    resolve: (value: MintedMediaUrl) => void;
    reject: (error: Error) => void;
}

interface Entry {
    key: string;
    sessionId: string;
    resource: SdkMediaResource;
    state: MediaUrlState;
    /** When the background re-mint is due; set while the state is ready. */
    refreshAt: number | null;
    retainCount: number;
    minting: boolean;
    cancelTimer: (() => void) | null;
    /** The last mint failed offline; mint again when the transport reconnects. */
    retryOnReconnect: boolean;
    loadErrorAt: number | null;
    /** The last URL reported as failing to load. */
    loadErrorUrl: string | null;
    waiters: Waiter[];
}

export function createMediaUrlCache(opts: MediaUrlCacheOptions): MediaUrlCache {
    const { transport } = opts;
    const origin = opts.origin.replace(/\/+$/, "");
    const now = opts.now ?? Date.now;
    const setTimer = opts.setTimer ?? defaultSetTimer;
    const maxInFlight = opts.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT;

    const entries = new Map<string, Entry>();
    const listeners = new Set<() => void>();
    const queue: Array<() => void> = [];
    let active = 0;
    let unsupported = !opts.supported;
    let disposed = false;

    const stopped = () => disposed || unsupported;
    const stoppedError = () => new Error(disposed ? "Media cache disposed" : "Media unsupported");

    const notify = () => {
        for (const listener of [...listeners]) listener();
    };

    const absolute = (url: string) => `${origin}${url.startsWith("/") ? url : `/${url}`}`;

    const pump = () => {
        while (active < maxInFlight || stopped()) {
            const job = queue.shift();
            if (!job) return;
            job();
        }
    };

    const cancelTimer = (entry: Entry) => {
        entry.cancelTimer?.();
        entry.cancelTimer = null;
    };

    const settleWaiters = (entry: Entry, settle: (waiter: Waiter) => void) => {
        const waiters = entry.waiters;
        entry.waiters = [];
        for (const waiter of waiters) settle(waiter);
    };

    /** `mintFresh` callers still waiting for an answer. */
    const freshPending = new Set<Waiter>();

    const rejectFresh = () => {
        const pending = [...freshPending];
        freshPending.clear();
        for (const waiter of pending) waiter.reject(stoppedError());
    };

    const markUnsupported = () => {
        if (stopped()) return;
        unsupported = true;
        for (const entry of entries.values()) {
            cancelTimer(entry);
            settleWaiters(entry, (waiter) => waiter.reject(stoppedError()));
        }
        rejectFresh();
        pump();
        notify();
    };

    /** Runs `run` in one of the `maxInFlight` slots; a job no longer `wanted` when its turn comes is skipped. */
    const limited = <T>(run: () => Promise<T>, wanted?: () => boolean): Promise<T> =>
        new Promise<T>((resolve, reject) => {
            queue.push(() => {
                if (stopped()) {
                    reject(stoppedError());
                    return;
                }
                if (wanted && !wanted()) {
                    reject(SKIPPED);
                    return;
                }
                active += 1;
                const release = () => {
                    active -= 1;
                    pump();
                };
                run().then(
                    (value) => {
                        release();
                        resolve(value);
                    },
                    (error: unknown) => {
                        // An old backend: stop before the freed slot starts a queued request.
                        if (classifyError(error) === "unsupported") markUnsupported();
                        release();
                        reject(error instanceof Error ? error : new Error(String(error)));
                    },
                );
            });
            pump();
        });

    const request = async (
        sessionId: string,
        resource: SdkMediaResource,
        download?: boolean,
        wanted?: () => boolean,
    ): Promise<{ state: ReadyMediaUrlState; issued: number }> => {
        const payload: MediaUrlCreatePayload = {
            sessionId,
            resource,
            ...(download ? { download: true } : {}),
        };
        const response = await limited(
            () => transport.sendRequest<MediaUrlCreateResponse>(MSG.MEDIA_URL_CREATE, payload),
            wanted,
        );
        const issued = now();
        const parsed = Date.parse(response.expiresAt);
        const state: ReadyMediaUrlState = {
            status: "ready",
            url: absolute(response.url),
            ...(response.revision !== undefined ? { revision: response.revision } : {}),
            ...(response.width !== undefined ? { width: response.width } : {}),
            ...(response.height !== undefined ? { height: response.height } : {}),
            expiresAt: Number.isFinite(parsed) ? parsed : issued + MEDIA_LIMITS.urlTtlMs,
        };
        return { state, issued };
    };

    const schedule = (entry: Entry) => {
        cancelTimer(entry);
        // After an offline failure only a reconnect mints again.
        if (stopped() || entry.retainCount === 0 || entry.minting || entry.retryOnReconnect) return;
        if (entry.state.status !== "ready" || entry.refreshAt === null) return;
        const delay = entry.refreshAt - now();
        if (delay <= 0) {
            mint(entry);
            return;
        }
        entry.cancelTimer = setTimer(() => {
            entry.cancelTimer = null;
            mint(entry);
        }, delay);
    };

    const mint = (entry: Entry) => {
        if (stopped() || entry.minting) return;
        cancelTimer(entry);
        entry.minting = true;
        entry.retryOnReconnect = false;
        const wanted = () => entry.retainCount > 0 || entry.waiters.length > 0;
        request(entry.sessionId, entry.resource, false, wanted).then(
            ({ state, issued }) => {
                if (disposed) return;
                entry.minting = false;
                if (isPermanent(entry.state)) {
                    settleWaiters(entry, (waiter) => waiter.reject(new Error("Media unavailable")));
                    return;
                }
                entry.state = state;
                entry.refreshAt = refreshTime(issued, state.expiresAt);
                settleWaiters(entry, (waiter) => waiter.resolve(mintedFrom(state)));
                schedule(entry);
                notify();
            },
            (error: unknown) => {
                if (disposed) return;
                entry.minting = false;
                if (unsupported || error === SKIPPED) return;
                // Terminal meanwhile (second load error): the failure changes nothing.
                if (isPermanent(entry.state)) return;
                const reason = classifyError(error);
                if (reason === "offline") {
                    entry.retryOnReconnect = true;
                    // Keep the shown URL (only an answer from the backend replaces it), unless it
                    // already failed to load: then the placeholder shows until a reconnect.
                    if (entry.state.status !== "ready" || entry.state.url === entry.loadErrorUrl) {
                        entry.state = unavailable("offline");
                    }
                } else {
                    entry.state = unavailable(reason);
                    entry.refreshAt = null;
                }
                const failure = error instanceof Error ? error : new Error(String(error));
                settleWaiters(entry, (waiter) => waiter.reject(failure));
                notify();
            },
        );
    };

    const MAX_IDLE_ENTRIES = 256;
    const evictIdleIfNeeded = () => {
        if (entries.size <= MAX_IDLE_ENTRIES) return;
        for (const [key, entry] of entries) {
            if (entries.size <= MAX_IDLE_ENTRIES) break;
            if (entry.retainCount > 0 || entry.minting || entry.waiters.length > 0) continue;
            cancelTimer(entry);
            entries.delete(key);
        }
    };

    const ensureEntry = (sessionId: string, resource: SdkMediaResource): Entry => {
        const key = mediaResourceKey(sessionId, resource);
        let entry = entries.get(key);
        if (!entry) {
            entry = {
                key,
                sessionId,
                resource,
                state: LOADING,
                refreshAt: null,
                retainCount: 0,
                minting: false,
                cancelTimer: null,
                retryOnReconnect: false,
                loadErrorAt: null,
                loadErrorUrl: null,
                waiters: [],
            };
            entries.set(key, entry);
            evictIdleIfNeeded();
        }
        return entry;
    };

    const retain = (sessionId: string, resource: SdkMediaResource): (() => void) => {
        if (stopped()) return () => {};
        const entry = ensureEntry(sessionId, resource);
        entry.retainCount += 1;
        if (entry.retainCount === 1) {
            if (entry.state.status === "loading") mint(entry);
            else schedule(entry);
        }
        let released = false;
        return () => {
            if (released) return;
            released = true;
            entry.retainCount -= 1;
            if (entry.retainCount === 0) cancelTimer(entry);
        };
    };

    const offReconnect = transport.onReconnect?.(() => {
        if (stopped()) return;
        let changed = false;
        for (const entry of [...entries.values()]) {
            if (!entry.retryOnReconnect) continue;
            if (entry.retainCount > 0 || entry.waiters.length > 0) {
                mint(entry);
            } else if (entry.state.status === "unavailable") {
                // Nobody shows it: forget the failure so the next retain mints.
                entries.delete(entry.key);
                changed = true;
            } else {
                entry.retryOnReconnect = false;
            }
        }
        if (changed) notify();
    });

    return {
        get(sessionId, resource) {
            if (unsupported) return UNSUPPORTED;
            return entries.get(mediaResourceKey(sessionId, resource))?.state ?? LOADING;
        },

        retain,

        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },

        whenReady(sessionId, resource) {
            if (stopped()) return Promise.reject(stoppedError());
            const entry = ensureEntry(sessionId, resource);
            const { state } = entry;
            if (state.status === "unavailable") {
                return Promise.reject(new Error(`Media ${state.reason}`));
            }
            if (state.status === "ready") {
                const t = now();
                if (entry.refreshAt !== null && t < entry.refreshAt) {
                    return Promise.resolve(mintedFrom(state));
                }
                if (!entry.minting && entry.retryOnReconnect) {
                    // The last refresh failed offline; a URL that has not expired still serves.
                    return state.expiresAt > t
                        ? Promise.resolve(mintedFrom(state))
                        : Promise.reject(new Error("Media offline"));
                }
            }
            return new Promise<MintedMediaUrl>((resolve, reject) => {
                let release: () => void = () => {};
                entry.waiters.push({
                    resolve: (value) => {
                        release();
                        resolve(value);
                    },
                    reject: (error) => {
                        release();
                        reject(error);
                    },
                });
                release = retain(sessionId, resource);
                // A ready entry that was already retained gets no fresh mint from `retain`.
                if (!entry.minting && entry.waiters.length > 0) mint(entry);
            });
        },

        mintFresh(sessionId, resource, mintOpts) {
            if (stopped()) return Promise.reject(stoppedError());
            return new Promise<MintedMediaUrl>((resolve, reject) => {
                const waiter: Waiter = { resolve, reject };
                freshPending.add(waiter);
                // Once disposed or unsupported the caller was already rejected; a late answer is ignored.
                request(sessionId, resource, mintOpts?.download).then(
                    ({ state }) => {
                        if (freshPending.delete(waiter)) resolve(mintedFrom(state));
                    },
                    (error: unknown) => {
                        if (!freshPending.delete(waiter)) return;
                        reject(error instanceof Error ? error : new Error(String(error)));
                    },
                );
            });
        },

        reportLoadError(sessionId, resource, failedUrl) {
            if (stopped()) return;
            const entry = entries.get(mediaResourceKey(sessionId, resource));
            if (!entry || entry.state.status !== "ready") return;
            if (failedUrl !== entry.state.url || failedUrl === entry.loadErrorUrl) return;
            const t = now();
            if (entry.loadErrorAt !== null && t - entry.loadErrorAt < LOAD_ERROR_WINDOW_MS) {
                cancelTimer(entry);
                entry.state = unavailable("not-media");
                entry.refreshAt = null;
                entry.retryOnReconnect = false;
                settleWaiters(entry, (waiter) => waiter.reject(new Error("Media not-media")));
                notify();
                return;
            }
            entry.loadErrorAt = t;
            entry.loadErrorUrl = failedUrl;
            mint(entry);
        },

        dispose() {
            if (disposed) return;
            disposed = true;
            offReconnect?.();
            for (const entry of entries.values()) {
                cancelTimer(entry);
                settleWaiters(entry, (waiter) => waiter.reject(stoppedError()));
            }
            entries.clear();
            rejectFresh();
            pump();
            listeners.clear();
        },
    };
}
