import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { act, useLayoutEffect, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
    KEY_DOWN_METHOD,
    MSG,
    type MediaUrlCreatePayload,
    type SdkMediaResource,
} from "@taskflow/shared";
import type { SdkSessionMedia, SdkTransport } from "../types";
import { HtmlRenderDialog } from "../html-render/HtmlRenderDialog";
import { ChatAudio } from "./ChatAudio";
import { ChatVideo } from "./ChatVideo";
import { useMediaUrl, useSessionMedia, type SessionMedia } from "./media-context";
import { localMediaItem, mediaItemFromFilePath } from "./media-items";
import type { MediaUrlCache } from "./media-url-cache";
import { SdkMediaProvider } from "./MediaContext";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
});

function fakeTransport() {
    const mints: MediaUrlCreatePayload[] = [];
    let reconnectHandlers = 0;
    const transport: SdkTransport = {
        sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
            if (type !== MSG.MEDIA_URL_CREATE) return Promise.reject(new Error(type));
            const request = payload as MediaUrlCreatePayload;
            mints.push(request);
            const response = {
                url: `/api/media/t${mints.length}/a.png`,
                expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            };
            return Promise.resolve(response as TRes);
        },
        subscribeEvents: () => () => {},
        onReconnect() {
            reconnectHandlers += 1;
            return () => {
                reconnectHandlers -= 1;
            };
        },
    };
    return { transport, mints, reconnectHandlers: () => reconnectHandlers };
}

/** A transport whose mints never answer: counts what is in flight. */
function stalledTransport() {
    let inFlight = 0;
    const transport: SdkTransport = {
        sendRequest<TRes>(type: string): Promise<TRes> {
            if (type === MSG.MEDIA_URL_CREATE) inFlight += 1;
            return new Promise<TRes>(() => {});
        },
        subscribeEvents: () => () => {},
    };
    return { transport, inFlight: () => inFlight };
}

const FILE: SdkMediaResource = { kind: "file", path: "/tmp/a.png" };

function Probe({ resource }: { resource: SdkMediaResource | null }) {
    const state = useMediaUrl(resource);
    return (
        <span data-testid="probe" data-status={state?.status ?? "none"}>
            {state?.url ?? ""}
        </span>
    );
}

function mount(): { root: Root; render: (node: ReactNode) => Promise<void> } {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => act(() => root.unmount()));
    return {
        root,
        async render(node) {
            await act(async () => {
                root.render(node);
            });
        },
    };
}

function probe(): HTMLElement {
    const el = document.querySelector<HTMLElement>("[data-testid=probe]");
    if (!el) throw new Error("no probe");
    return el;
}

const MEDIA: SdkSessionMedia = {
    origin: "http://127.0.0.1:4000",
    readSupported: true,
    attachmentsSupported: false,
    htmlRenderSupported: false,
};

describe("SdkMediaProvider", () => {
    test("a file resource mints once through the transport and resolves against the origin", async () => {
        const { transport, mints } = fakeTransport();
        const { render } = mount();
        const tree = (
            <SdkMediaProvider sessionId="s1" transport={transport} media={MEDIA}>
                <Probe resource={{ kind: "file", path: "/tmp/a.png" }} />
            </SdkMediaProvider>
        );
        await render(tree);
        // A re-render hands a new resource object for the same file: no second mint.
        await render(tree);
        expect(mints).toEqual([{ sessionId: "s1", resource: FILE }]);
        expect(probe().dataset.status).toBe("ready");
        expect(probe().textContent).toBe("http://127.0.0.1:4000/api/media/t1/a.png");
    });

    test("a new origin or a change of support rebuilds the cache", async () => {
        const { transport, mints, reconnectHandlers } = fakeTransport();
        const { render } = mount();
        const at = (media: SdkSessionMedia) => (
            <SdkMediaProvider sessionId="s1" transport={transport} media={media}>
                <Probe resource={FILE} />
            </SdkMediaProvider>
        );
        await render(at({ ...MEDIA, readSupported: false }));
        expect(probe().dataset.status).toBe("unavailable");
        expect(mints).toHaveLength(0);

        await render(at(MEDIA));
        expect(mints).toHaveLength(1);
        expect(probe().textContent).toBe("http://127.0.0.1:4000/api/media/t1/a.png");

        await render(at({ ...MEDIA, origin: "http://127.0.0.1:5000" }));
        expect(mints).toHaveLength(2);
        expect(probe().textContent).toBe("http://127.0.0.1:5000/api/media/t2/a.png");
        // The old caches were disposed: one reconnect listener is left.
        expect(reconnectHandlers()).toBe(1);

        // The attach flag alone keeps the cache.
        await render(at({ ...MEDIA, origin: "http://127.0.0.1:5000", attachmentsSupported: true }));
        expect(mints).toHaveLength(2);
    });

    test("two chats on one backend share the six-mint limit", async () => {
        const { transport, inFlight } = stalledTransport();
        const { render } = mount();
        const pane = (sessionId: string) => (
            <SdkMediaProvider sessionId={sessionId} transport={transport} media={MEDIA}>
                {Array.from({ length: 8 }, (_, i) => (
                    <Probe
                        key={i}
                        resource={{ kind: "file", path: `/tmp/${sessionId}-${i}.png` }}
                    />
                ))}
            </SdkMediaProvider>
        );
        await render(
            <>
                {pane("s1")}
                {pane("s2")}
            </>,
        );
        expect(inFlight()).toBe(6);
    });

    test("after a reattach no commit shows the old origin's URL", async () => {
        const { transport } = fakeTransport();
        const { render } = mount();
        const commits: { origin: string; url: string | null }[] = [];
        function OriginProbe({ origin }: { origin: string }) {
            const state = useMediaUrl(FILE);
            const url = state?.url ?? null;
            useLayoutEffect(() => {
                commits.push({ origin, url });
            });
            return null;
        }
        const at = (origin: string) => (
            <SdkMediaProvider sessionId="s1" transport={transport} media={{ ...MEDIA, origin }}>
                <OriginProbe origin={origin} />
            </SdkMediaProvider>
        );
        await render(at("http://127.0.0.1:4000"));
        await render(at("http://127.0.0.1:5000"));
        expect(commits.at(-1)?.url).toStartWith("http://127.0.0.1:5000/");
        for (const commit of commits) {
            if (commit.url !== null) expect(commit.url).toStartWith(`${commit.origin}/`);
        }
    });

    test("no media record shows minted media as unavailable; outside a provider too", async () => {
        const { transport, mints } = fakeTransport();
        const { render } = mount();
        await render(
            <SdkMediaProvider sessionId="s1" transport={transport} media={undefined}>
                <Probe resource={FILE} />
            </SdkMediaProvider>,
        );
        expect(probe().dataset.status).toBe("unavailable");
        await render(<Probe resource={FILE} />);
        expect(probe().dataset.status).toBe("unavailable");
        await render(<Probe resource={null} />);
        expect(probe().dataset.status).toBe("none");
        expect(mints).toHaveLength(0);
    });

    test("closeViewer closes the lightbox only while it shows those items", async () => {
        const { transport } = fakeTransport();
        const { render } = mount();
        const captured: { media: SessionMedia | null } = { media: null };
        function Capture() {
            const media = useSessionMedia();
            useLayoutEffect(() => {
                captured.media = media;
            });
            return null;
        }
        await render(
            <SdkMediaProvider sessionId="s1" transport={transport} media={MEDIA}>
                <Capture />
            </SdkMediaProvider>,
        );
        const shown = [localMediaItem("blob:a", "a.png", "image/png")];
        const other = [localMediaItem("blob:a", "a.png", "image/png")];
        const dialog = () => document.querySelector('[role="dialog"]');
        await act(async () => captured.media?.openViewer(shown, 0));
        expect(dialog()).not.toBeNull();
        await act(async () => captured.media?.closeViewer(other));
        expect(dialog()).not.toBeNull();
        await act(async () => captured.media?.closeViewer(shown));
        expect(dialog()).toBeNull();
    });

    test("isViewerOpen tracks the built-in lightbox, keeps context referentially stable, and stays false with openViewerOverride", async () => {
        const { transport } = fakeTransport();
        const { render } = mount();
        const captured: { media: SessionMedia | null; renders: number } = {
            media: null,
            renders: 0,
        };
        function Capture() {
            const media = useSessionMedia();
            useLayoutEffect(() => {
                captured.media = media;
                captured.renders += 1;
            });
            return null;
        }
        await render(
            <SdkMediaProvider sessionId="s1" transport={transport} media={MEDIA}>
                <Capture />
            </SdkMediaProvider>,
        );
        const stableMedia = captured.media;
        const rendersBeforeOpen = captured.renders;
        expect(captured.media?.isViewerOpen?.()).toBe(false);

        const shown = [localMediaItem("blob:a", "a.png", "image/png")];
        await act(async () => captured.media?.openViewer(shown, 0));
        expect(captured.media?.isViewerOpen?.()).toBe(true);
        expect(captured.media).toBe(stableMedia);
        expect(captured.renders).toBe(rendersBeforeOpen);

        await act(async () => captured.media?.closeViewer(shown));
        expect(captured.media?.isViewerOpen?.()).toBe(false);
        expect(captured.media).toBe(stableMedia);
        expect(captured.renders).toBe(rendersBeforeOpen);

        // With an openViewerOverride, isViewerOpen stays false.
        let overrideCalls = 0;
        await render(
            <SdkMediaProvider
                sessionId="s1"
                transport={transport}
                media={MEDIA}
                openViewer={() => {
                    overrideCalls += 1;
                }}>
                <Capture />
            </SdkMediaProvider>,
        );
        await act(async () => captured.media?.openViewer(shown, 0));
        expect(overrideCalls).toBe(1);
        expect(captured.media?.isViewerOpen?.()).toBe(false);
    });

    test("HtmlRenderDialog ignores Escape from its iframe while the image lightbox is open", async () => {
        const fetchSettings = (
            window as unknown as {
                happyDOM?: {
                    settings?: {
                        fetch?: {
                            interceptor: {
                                beforeAsyncRequest?: (opts: {
                                    window: { Response: typeof Response };
                                }) => Promise<Response>;
                            } | null;
                        };
                    };
                };
            }
        ).happyDOM?.settings?.fetch;
        if (fetchSettings) {
            fetchSettings.interceptor = {
                beforeAsyncRequest: async ({ window: win }) =>
                    new win.Response("<!doctype html>", {
                        status: 200,
                        headers: { "Content-Type": "text/html" },
                    }),
            };
        }
        cleanups.push(() => {
            if (fetchSettings) fetchSettings.interceptor = null;
        });

        const { transport } = fakeTransport();
        const { render } = mount();
        const captured: { media: SessionMedia | null } = { media: null };
        let dialogOpen = true;

        function Harness() {
            const media = useSessionMedia();
            const [open, setOpen] = useState(true);
            useLayoutEffect(() => {
                captured.media = media;
                dialogOpen = open;
            });
            return open ? (
                <HtmlRenderDialog
                    src="http://127.0.0.1:4000/api/media/t1/report.html?fullscreen="
                    render={{ renderId: "r1", title: "Report", height: 300 }}
                    onClose={() => setOpen(false)}
                />
            ) : null;
        }

        await render(
            <SdkMediaProvider sessionId="s1" transport={transport} media={MEDIA}>
                <Harness />
            </SdkMediaProvider>,
        );

        const iframe = document.querySelector<HTMLIFrameElement>('iframe[title="Report"]');
        if (!iframe) throw new Error("expected dialog iframe");
        const fakeContentWindow = { postMessage: () => {}, focus: () => {} };
        Object.defineProperty(iframe, "contentWindow", {
            value: fakeContentWindow,
            configurable: true,
        });

        // Open lightbox over the dialog -> isViewerOpen becomes true.
        const imgItem = [localMediaItem("data:image/png;base64,AAAA", "chart.png", "image/png")];
        await act(async () => captured.media?.openViewer(imgItem, 0));
        expect(captured.media?.isViewerOpen?.()).toBe(true);

        // Focus iframe and send Escape message from iframe while lightbox is open.
        iframe.focus();
        await act(async () => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        jsonrpc: "2.0",
                        method: KEY_DOWN_METHOD,
                        params: { key: "Escape", code: "Escape" },
                    },
                    source: fakeContentWindow as unknown as MessageEventSource,
                }),
            );
        });
        expect(dialogOpen).toBe(true);

        // Close lightbox -> isViewerOpen becomes false, then Escape closes the dialog.
        await act(async () => captured.media?.closeViewer(imgItem));
        expect(captured.media?.isViewerOpen?.()).toBe(false);
        iframe.focus();
        await act(async () => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        jsonrpc: "2.0",
                        method: KEY_DOWN_METHOD,
                        params: { key: "Escape", code: "Escape" },
                    },
                    source: fakeContentWindow as unknown as MessageEventSource,
                }),
            );
        });
        expect(dialogOpen).toBe(false);
    });
});

describe("inline players", () => {
    afterEach(() => {
        setSystemTime();
    });

    const players = [
        { kind: "audio", path: "/tmp/talk.mp3", Player: ChatAudio },
        { kind: "video", path: "/tmp/clip.mp4", Player: ChatVideo },
    ] as const;

    for (const { kind, path, Player } of players) {
        test(`${kind} keeps its URL across a refresh until it errors, then resumes`, async () => {
            const { transport, mints } = fakeTransport();
            const { render } = mount();
            const item = mediaItemFromFilePath(path);
            if (!item) throw new Error("not media");
            const held: { cache: MediaUrlCache | null } = { cache: null };
            function CacheProbe() {
                const cache = useSessionMedia()?.cache ?? null;
                useLayoutEffect(() => {
                    held.cache = cache;
                });
                return null;
            }
            await render(
                <SdkMediaProvider sessionId="s1" transport={transport} media={MEDIA}>
                    <CacheProbe />
                    <Player item={item} />
                </SdkMediaProvider>,
            );
            const element = () => {
                const el = document.querySelector<HTMLMediaElement>(kind);
                if (!el) throw new Error(`no ${kind}`);
                return el;
            };
            const first = element().getAttribute("src");
            expect(first).toBe("http://127.0.0.1:4000/api/media/t1/a.png");

            // The scheduled refresh: past its refresh time, a reader asks for a fresh URL.
            setSystemTime(Date.now() + 40 * 60_000);
            await act(async () => {
                await held.cache?.whenReady("s1", { kind: "file", path });
            });
            expect(mints).toHaveLength(2);
            expect(element().getAttribute("src")).toBe(first);

            // The old URL stops working mid-play: the player takes the fresh one and resumes.
            element().currentTime = 42;
            await act(async () => {
                element().dispatchEvent(new Event("error"));
            });
            expect(mints).toHaveLength(2);
            expect(element().getAttribute("src")).toBe("http://127.0.0.1:4000/api/media/t2/a.png");
            element().currentTime = 0;
            await act(async () => {
                element().dispatchEvent(new Event("loadedmetadata"));
            });
            expect(element().currentTime).toBe(42);
        });
    }
});
