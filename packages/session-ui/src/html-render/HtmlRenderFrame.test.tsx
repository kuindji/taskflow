import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import {
    MSG,
    SIZE_CHANGED_METHOD,
    type MediaUrlCreatePayload,
    type SdkHtmlRender,
    type SdkMediaResource,
} from "@taskflow/shared";
import type { SdkSessionMedia, SdkTransport } from "../types";
import { useSessionMedia } from "../media/media-context";
import type { MediaUrlCache } from "../media/media-url-cache";
import { SdkMediaProvider } from "../media/MediaContext";
import { HtmlRenderFrame } from "./HtmlRenderFrame";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

interface HappyDomWindow {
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

function setIframeFetchStub(enabled: boolean) {
    const fetchSettings = (window as unknown as HappyDomWindow).happyDOM?.settings?.fetch;
    if (!fetchSettings) return;
    fetchSettings.interceptor = enabled
        ? {
              beforeAsyncRequest: async ({ window: win }) =>
                  new win.Response("<!doctype html>", {
                      status: 200,
                      headers: { "Content-Type": "text/html" },
                  }),
          }
        : null;
}

const cleanups: (() => void)[] = [];

beforeEach(() => {
    setIframeFetchStub(true);
});

afterEach(() => {
    setSystemTime();
    cleanups.splice(0).forEach((fn) => fn());
    setIframeFetchStub(false);
    document.body.innerHTML = "";
});

const RENDER: SdkHtmlRender = {
    renderId: "render-abc",
    title: "Sales Dashboard",
    height: 320,
};

const SUPPORTED_MEDIA: SdkSessionMedia = {
    origin: "http://127.0.0.1:4000",
    readSupported: true,
    attachmentsSupported: false,
    htmlRenderSupported: true,
};

type MintAnswer =
    | { ok: true; url: string; expiresAtMs?: number }
    | { ok: false; error: string }
    | { pending: true };

function makeTransport(answers: MintAnswer[] | (() => MintAnswer)) {
    const mints: MediaUrlCreatePayload[] = [];
    const resolvers: ((value: { url: string; expiresAt: string }) => void)[] = [];
    let callIndex = 0;
    const transport: SdkTransport = {
        sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
            if (type !== MSG.MEDIA_URL_CREATE) return Promise.reject(new Error(type));
            const request = payload as MediaUrlCreatePayload;
            mints.push(request);
            const answer =
                typeof answers === "function"
                    ? answers()
                    : (answers[callIndex] ?? answers[answers.length - 1]);
            callIndex += 1;
            if (!answer) return Promise.reject(new Error("No mock answer"));
            if ("pending" in answer) {
                return new Promise<TRes>((resolve) => {
                    resolvers.push((value) => resolve(value as TRes));
                });
            }
            if (!answer.ok) {
                return Promise.reject(new Error(answer.error));
            }
            const expiresAt = new Date(
                answer.expiresAtMs ?? Date.now() + 60 * 60_000,
            ).toISOString();
            return Promise.resolve({ url: answer.url, expiresAt } as TRes);
        },
        subscribeEvents: () => () => {},
    };
    return { transport, mints, resolvers };
}

async function mountFrame(opts: {
    media?: SdkSessionMedia;
    answers: MintAnswer[] | (() => MintAnswer);
    render?: SdkHtmlRender;
}) {
    const { transport, mints, resolvers } = makeTransport(opts.answers);
    const held: { cache: MediaUrlCache | null } = { cache: null };
    function CacheProbe() {
        const cache = useSessionMedia()?.cache ?? null;
        useLayoutEffect(() => {
            held.cache = cache;
        });
        return null;
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => act(() => root.unmount()));

    await act(async () => {
        root.render(
            <SdkMediaProvider
                sessionId="s1"
                transport={transport}
                media={opts.media ?? SUPPORTED_MEDIA}>
                <CacheProbe />
                <HtmlRenderFrame itemId="item-1" render={opts.render ?? RENDER} />
            </SdkMediaProvider>,
        );
    });
    await act(async () => {
        await Promise.resolve();
    });
    return { container, mints, resolvers, held };
}

function click(el: Element) {
    act(() => {
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
}

describe("HtmlRenderFrame", () => {
    test("renders nothing and does not mint when htmlRenderSupported is false", async () => {
        const { container, mints } = await mountFrame({
            media: { ...SUPPORTED_MEDIA, htmlRenderSupported: false },
            answers: [{ ok: true, url: "/api/media/t1/page.html" }],
        });
        expect(container.innerHTML).toBe("");
        expect(mints).toHaveLength(0);
    });

    test("shows Loading page… before URL is ready, then mounts sandboxed iframe with #theme=", async () => {
        const { container, resolvers } = await mountFrame({
            answers: [{ pending: true }],
        });
        expect(container.textContent).toContain("Loading page…");
        expect(container.querySelector("iframe")).toBeNull();

        await act(async () => {
            resolvers[0]?.({
                url: "/api/media/t1/sales.html",
                expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
            });
            await Promise.resolve();
        });

        const iframe = container.querySelector("iframe");
        expect(iframe).not.toBeNull();
        const src = iframe?.getAttribute("src") ?? "";
        expect(src.startsWith("http://127.0.0.1:4000/api/media/t1/sales.html")).toBe(true);
        expect(src).toContain("#theme=");
        expect(src).toContain("contain-scroll");
        expect(iframe?.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    });

    test("a background cache refresh to a new URL leaves inline src unchanged", async () => {
        const baseNow = Date.now();
        setSystemTime(baseNow);
        const { container, mints, held } = await mountFrame({
            answers: [
                { ok: true, url: "/api/media/t1/sales.html", expiresAtMs: baseNow + 60 * 60_000 },
                { ok: true, url: "/api/media/t2/sales.html", expiresAtMs: baseNow + 120 * 60_000 },
            ],
        });

        const iframe = container.querySelector("iframe");
        const initialSrc = iframe?.getAttribute("src") ?? "";
        expect(initialSrc.startsWith("http://127.0.0.1:4000/api/media/t1/sales.html")).toBe(true);

        setSystemTime(baseNow + 40 * 60_000);
        const resource: SdkMediaResource = { kind: "html-render", renderId: RENDER.renderId };
        await act(async () => {
            await held.cache?.whenReady("s1", resource);
        });
        expect(mints).toHaveLength(2);
        expect(container.querySelector("iframe")?.getAttribute("src")).toBe(initialSrc);
    });

    test("Full screen opens the dialog with ?fullscreen on the iframe URL", async () => {
        const { container, mints } = await mountFrame({
            answers: [{ ok: true, url: "/api/media/t1/sales.html" }],
        });
        const button = container.querySelector<HTMLButtonElement>(
            'button[aria-label="Full screen"]',
        );
        if (!button) throw new Error("no Full screen button");

        await act(async () => {
            click(button);
            await Promise.resolve();
        });

        const dialog = document.querySelector('[role="dialog"]');
        expect(dialog).not.toBeNull();
        const dialogIframe = dialog?.querySelector("iframe");
        expect(dialogIframe).not.toBeNull();
        const dialogSrc = dialogIframe?.getAttribute("src") ?? "";
        expect(dialogSrc).toContain("?fullscreen");
        expect(dialogSrc).not.toContain("contain-scroll");
        // Frozen URL has > 5 minutes remaining, so no extra mint is needed.
        expect(mints).toHaveLength(1);
    });

    test("opening full screen with a frozen URL 4 minutes from expiry mints fresh for the dialog without changing inline iframe", async () => {
        const baseNow = Date.now();
        setSystemTime(baseNow);
        const { container, mints } = await mountFrame({
            answers: [
                { ok: true, url: "/api/media/t1/sales.html", expiresAtMs: baseNow + 4 * 60_000 },
                { ok: true, url: "/api/media/t2/sales.html", expiresAtMs: baseNow + 64 * 60_000 },
            ],
        });

        const inlineBefore = container.querySelector("iframe");
        const inlineSrcBefore = inlineBefore?.getAttribute("src") ?? "";
        expect(inlineSrcBefore.startsWith("http://127.0.0.1:4000/api/media/t1/sales.html")).toBe(
            true,
        );

        const button = container.querySelector<HTMLButtonElement>(
            'button[aria-label="Full screen"]',
        );
        if (!button) throw new Error("no Full screen button");

        await act(async () => {
            click(button);
            await Promise.resolve();
        });

        expect(mints).toHaveLength(2);
        const dialog = document.querySelector('[role="dialog"]');
        const dialogSrc = dialog?.querySelector("iframe")?.getAttribute("src") ?? "";
        expect(
            dialogSrc.startsWith("http://127.0.0.1:4000/api/media/t2/sales.html?fullscreen"),
        ).toBe(true);

        // Inline iframe node and src are completely untouched.
        const inlineAfter = container.querySelector("iframe");
        expect(inlineAfter).toBe(inlineBefore);
        expect(inlineAfter?.getAttribute("src")).toBe(inlineSrcBefore);
    });

    test("Retry after an error with a same-URL answer remounts the iframe", async () => {
        const { container, mints } = await mountFrame({
            answers: [
                { ok: true, url: "/api/media/same/sales.html" },
                { ok: true, url: "/api/media/same/sales.html" },
            ],
        });

        const firstFrame = container.querySelector("iframe");
        if (!firstFrame) throw new Error("expected iframe");

        await act(async () => {
            firstFrame.dispatchEvent(new Event("error"));
        });

        expect(container.textContent).toContain("Page unavailable");
        expect(container.querySelector("iframe")).toBeNull();

        const retry = Array.from(container.querySelectorAll("button")).find((btn) =>
            btn.textContent?.includes("Retry"),
        );
        if (!retry) throw new Error("expected Retry button");

        await act(async () => {
            click(retry);
            await Promise.resolve();
        });

        expect(mints).toHaveLength(2);
        const remounted = container.querySelector("iframe");
        expect(remounted).not.toBeNull();
        expect(remounted).not.toBe(firstFrame);
        expect(
            container.querySelector("[data-html-render-frame]")?.getAttribute("data-render-key"),
        ).toBe("http://127.0.0.1:4000/api/media/same/sales.html:1");
    });

    test("Retry after initial mint failure recovers and renders the iframe", async () => {
        const { container, mints } = await mountFrame({
            answers: [
                { ok: false, error: "offline" },
                { ok: true, url: "/api/media/recovered/sales.html" },
            ],
        });

        expect(container.textContent).toContain("Page unavailable");
        const retry = Array.from(container.querySelectorAll("button")).find((btn) =>
            btn.textContent?.includes("Retry"),
        );
        if (!retry) throw new Error("expected Retry button");

        await act(async () => {
            click(retry);
            await Promise.resolve();
        });

        expect(mints).toHaveLength(2);
        const iframe = container.querySelector("iframe");
        expect(iframe?.getAttribute("src")).toStartWith(
            "http://127.0.0.1:4000/api/media/recovered/sales.html#theme=",
        );
    });

    test("an iframe load without bootstrap size-changed marks Page unavailable, while a bootstrapped load stays healthy", async () => {
        const { container } = await mountFrame({
            answers: [{ ok: true, url: "/api/media/t1/sales.html" }],
        });
        const iframe = container.querySelector("iframe");
        if (!iframe) throw new Error("expected iframe");

        // Wait past the load verification window after happy-dom's script-less load event.
        await act(async () => {
            await Bun.sleep(320);
        });
        expect(container.textContent).toContain("Page unavailable");
        expect(container.querySelector("iframe")).toBeNull();

        // Now verify that delivering a bootstrap size-changed message keeps a loaded frame healthy.
        const second = await mountFrame({
            answers: [{ ok: true, url: "/api/media/t2/sales.html" }],
        });
        const secondFrame = second.container.querySelector("iframe");
        if (!secondFrame) throw new Error("expected second iframe");
        const fakeWindow = { postMessage: () => {}, focus: () => {} };
        Object.defineProperty(secondFrame, "contentWindow", {
            value: fakeWindow,
            configurable: true,
        });
        await act(async () => {
            window.dispatchEvent(
                new MessageEvent("message", {
                    data: {
                        jsonrpc: "2.0",
                        method: SIZE_CHANGED_METHOD,
                        params: { height: 240 },
                    },
                    source: fakeWindow as unknown as MessageEventSource,
                }),
            );
            await Bun.sleep(320);
        });
        expect(second.container.textContent).not.toContain("Page unavailable");
        expect(second.container.querySelector("iframe")).toBe(secondFrame);

        // A subsequent reload without a new bootstrap message marks Page unavailable.
        await act(async () => {
            secondFrame.dispatchEvent(new Event("load"));
            await Bun.sleep(320);
        });
        expect(second.container.textContent).toContain("Page unavailable");
        expect(second.container.querySelector("iframe")).toBeNull();
    });
});
