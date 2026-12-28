import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MSG, type MediaUrlCreatePayload } from "@taskflow/shared";
import type { SdkSessionMedia, SdkTransport } from "../types";
import { useSessionMedia } from "./media-context";
import { mediaItemFromDestination, mediaItemFromFilePath, type MediaItem } from "./media-items";
import { ChatImage } from "./ChatImage";
import { SdkMediaProvider } from "./MediaContext";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
});

/** Answers mints at once, or (`held`) when `release` is called. */
function fakeTransport(held = false) {
    const mints: MediaUrlCreatePayload[] = [];
    const pending: (() => void)[] = [];
    const transport: SdkTransport = {
        sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
            if (type !== MSG.MEDIA_URL_CREATE) return Promise.reject(new Error(type));
            const request = payload as MediaUrlCreatePayload;
            mints.push(request);
            const response = {
                url: `/api/media/t${mints.length}/a.png`,
                expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            };
            if (!held) return Promise.resolve(response as TRes);
            return new Promise<TRes>((resolve) => pending.push(() => resolve(response as TRes)));
        },
        subscribeEvents: () => () => {},
    };
    return { transport, mints, release: (i: number) => pending[i]?.() };
}

const MEDIA: SdkSessionMedia = {
    origin: "http://127.0.0.1:4000",
    readSupported: true,
    attachmentsSupported: false,
    htmlRenderSupported: false,
};

function fileItem(path: string): MediaItem {
    const item = mediaItemFromFilePath(path);
    if (!item) throw new Error(`not media: ${path}`);
    return item;
}

function Opener({
    items,
    index,
    fragment,
}: {
    items: MediaItem[];
    index: number;
    fragment?: string;
}) {
    const media = useSessionMedia();
    return (
        <button
            type="button"
            data-testid="opener"
            onClick={() => media?.openViewer(items, index, fragment ? { fragment } : undefined)}>
            open
        </button>
    );
}

async function openLightbox(items: MediaItem[], index: number, fragment?: string, held = false) {
    const { transport, mints, release } = fakeTransport(held);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => act(() => root.unmount()));
    /** Renders the chat with `media`: a new origin is a reattach, with a new URL cache. */
    const show = async (media: SdkSessionMedia) => {
        await act(async () => {
            root.render(
                <SdkMediaProvider sessionId="s1" transport={transport} media={media}>
                    <Opener items={items} index={index} fragment={fragment} />
                </SdkMediaProvider>,
            );
        });
    };
    await show(MEDIA);
    const opener = container.querySelector<HTMLButtonElement>("[data-testid=opener]");
    if (!opener) throw new Error("no opener");
    opener.focus();
    await act(async () => {
        opener.click();
    });
    return { opener, mints, release, show };
}

function dialog(): HTMLElement | null {
    return document.querySelector<HTMLElement>('[role="dialog"]');
}

function title(): string {
    return dialog()?.querySelector("[data-lightbox-title]")?.textContent ?? "";
}

async function press(key: string) {
    const target = document.activeElement ?? document.body;
    await act(async () => {
        target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
}

const THREE = [fileItem("/tmp/one.png"), fileItem("/tmp/two.png"), fileItem("/tmp/three.png")];

describe("MediaLightbox", () => {
    test("opening the second of three items shows (2/3)", async () => {
        await openLightbox(THREE, 1);
        expect(dialog()).not.toBeNull();
        expect(title()).toBe("two.png (2/3)");
    });

    test("ArrowRight on the last item wraps to the first; ArrowLeft wraps back", async () => {
        await openLightbox(THREE, 2);
        expect(title()).toBe("three.png (3/3)");
        await press("ArrowRight");
        expect(title()).toBe("one.png (1/3)");
        await press("ArrowLeft");
        expect(title()).toBe("three.png (3/3)");
    });

    test("the preview opts out of Electron toolbar dragging across the entire close button", async () => {
        const { opener } = await openLightbox(THREE, 0);
        const close = dialog()?.querySelector<HTMLButtonElement>('[aria-label="Close preview"]');
        if (!close) throw new Error("no close button");
        expect(dialog()?.classList).toContain("[-webkit-app-region:no-drag]");
        await act(async () => close.click());
        expect(dialog()).toBeNull();
        expect(document.activeElement).toBe(opener);
    });

    test("Escape closes and focus returns to the opener", async () => {
        const { opener } = await openLightbox(THREE, 0);
        expect(document.activeElement).not.toBe(opener);
        await press("Escape");
        expect(dialog()).toBeNull();
        expect(document.activeElement).toBe(opener);
    });

    test("each resource item is minted with mintFresh once when shown", async () => {
        const { mints } = await openLightbox(THREE, 0);
        expect(mints.map((mint) => mint.resource)).toEqual([
            { kind: "file", path: "/tmp/one.png" },
        ]);
        const img = dialog()?.querySelector("img");
        expect(img?.getAttribute("src")).toBe("http://127.0.0.1:4000/api/media/t1/a.png");

        await press("ArrowRight");
        expect(mints.map((mint) => mint.resource)).toEqual([
            { kind: "file", path: "/tmp/one.png" },
            { kind: "file", path: "/tmp/two.png" },
        ]);
        expect(dialog()?.querySelector("img")?.getAttribute("src")).toBe(
            "http://127.0.0.1:4000/api/media/t2/a.png",
        );
    });

    test("a mint answered after the user moved on is ignored", async () => {
        const { release } = await openLightbox(THREE, 0, undefined, true);
        expect(dialog()?.querySelector("[aria-busy=true]")).not.toBeNull();
        await press("ArrowRight");
        await act(async () => {
            release(0);
        });
        expect(title()).toBe("two.png (2/3)");
        expect(dialog()?.querySelector("img")).toBeNull();
        await act(async () => {
            release(1);
        });
        expect(dialog()?.querySelector("img")?.getAttribute("src")).toBe(
            "http://127.0.0.1:4000/api/media/t2/a.png",
        );
    });

    test("a link's fragment reaches the start video's src", async () => {
        const items = [fileItem("/tmp/clip.mp4"), fileItem("/tmp/other.mp4")];
        await openLightbox(items, 0, "#t=10");
        const video = dialog()?.querySelector("video");
        expect(video?.getAttribute("src")).toBe("http://127.0.0.1:4000/api/media/t1/a.png#t=10");
        expect(video?.hasAttribute("controls")).toBe(true);
        expect(video?.autoplay).toBe(true);

        await press("ArrowRight");
        expect(dialog()?.querySelector("video")?.getAttribute("src")).toBe(
            "http://127.0.0.1:4000/api/media/t2/a.png",
        );
    });

    test("an audio item gets an audio player", async () => {
        await openLightbox([fileItem("/tmp/talk.mp3")], 0);
        const audio = dialog()?.querySelector("audio");
        expect(audio?.hasAttribute("controls")).toBe(true);
        expect(title()).toBe("talk.mp3");
    });

    test("a failed direct http image shows Image unavailable and Open original", async () => {
        const item = mediaItemFromDestination("https://example.com/pics/cat.png");
        if (!item) throw new Error("not media");
        const { mints } = await openLightbox([item], 0);
        expect(mints).toHaveLength(0);
        const img = dialog()?.querySelector("img");
        expect(img?.getAttribute("src")).toBe("https://example.com/pics/cat.png");
        await act(async () => {
            img?.dispatchEvent(new Event("error"));
        });
        expect(dialog()?.textContent).toContain("Image unavailable");
        const link = dialog()?.querySelector<HTMLAnchorElement>("a");
        expect(link?.textContent).toContain("Open original");
        expect(link?.getAttribute("href")).toBe("https://example.com/pics/cat.png");
        expect(link?.getAttribute("target")).toBe("_blank");
        expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    });
    test("a video whose URL fails mints once more, resumes its position, then gives up", async () => {
        const { mints } = await openLightbox([fileItem("/tmp/clip.mp4")], 0);
        const video = () => dialog()?.querySelector("video") ?? null;
        expect(video()?.getAttribute("src")).toBe("http://127.0.0.1:4000/api/media/t1/a.png");
        const first = video();
        if (!first) throw new Error("no video");
        first.currentTime = 42;
        await act(async () => {
            first.dispatchEvent(new Event("error"));
        });
        expect(mints).toHaveLength(2);
        expect(video()?.getAttribute("src")).toBe("http://127.0.0.1:4000/api/media/t2/a.png");
        const second = video();
        if (!second) throw new Error("no video");
        second.currentTime = 0;
        await act(async () => {
            second.dispatchEvent(new Event("loadedmetadata"));
        });
        expect(second.currentTime).toBe(42);

        await act(async () => {
            second.dispatchEvent(new Event("error"));
        });
        expect(mints).toHaveLength(2);
        expect(video()).toBeNull();
        expect(dialog()?.querySelector("[role=alert]")).not.toBeNull();
    });

    test("a failed video's saved position doesn't carry over to the next video", async () => {
        const items = [fileItem("/tmp/a.mp4"), fileItem("/tmp/b.mp4")];
        const { release } = await openLightbox(items, 0, undefined, true);
        await act(async () => {
            release(0);
        });
        const first = dialog()?.querySelector("video");
        if (!first) throw new Error("no video");
        first.currentTime = 42;
        await act(async () => {
            first.dispatchEvent(new Event("error"));
        });
        await press("ArrowRight");
        await act(async () => {
            release(2);
        });
        const second = dialog()?.querySelector("video");
        if (!second) throw new Error("no video");
        expect(second.getAttribute("src")).toBe("http://127.0.0.1:4000/api/media/t3/a.png");
        second.currentTime = 0;
        await act(async () => {
            second.dispatchEvent(new Event("loadedmetadata"));
        });
        expect(second.currentTime).toBe(0);
    });

    test("a reattach while open mints the current item again from the new cache", async () => {
        const { mints, show } = await openLightbox(THREE, 0);
        expect(dialog()?.querySelector("img")?.getAttribute("src")).toBe(
            "http://127.0.0.1:4000/api/media/t1/a.png",
        );
        await show({ ...MEDIA, origin: "http://127.0.0.1:4001" });
        expect(mints).toHaveLength(2);
        expect(dialog()?.querySelector("img")?.getAttribute("src")).toBe(
            "http://127.0.0.1:4001/api/media/t2/a.png",
        );
    });

    test("a pending mint rejected by a disposed cache does not mark the item unavailable", async () => {
        const { release, show } = await openLightbox(THREE, 0, undefined, true);
        await show({ ...MEDIA, origin: "http://127.0.0.1:4001" });
        await act(async () => {
            await Bun.sleep(5);
        });
        expect(dialog()?.textContent).not.toContain("Image unavailable");
        expect(dialog()?.querySelector("[aria-busy=true]")).not.toBeNull();
        await act(async () => {
            release(1);
        });
        expect(dialog()?.querySelector("img")?.getAttribute("src")).toBe(
            "http://127.0.0.1:4001/api/media/t2/a.png",
        );
    });
    // happy-dom does no hit-testing: this checks the classes that make the browser's press on
    // the wrapper's empty space land on the dialog content (which closes) instead.
    test("the layout wrapper lets presses through; only the item and the controls take them", async () => {
        await openLightbox(THREE, 0);
        const img = dialog()?.querySelector("img");
        const wrapper = img?.closest("[data-lightbox-frame]");
        if (!wrapper) throw new Error("no layout wrapper");
        expect(wrapper.classList.contains("pointer-events-none")).toBe(true);
        expect(wrapper.querySelector("[data-lightbox-header]")?.classList).toContain(
            "pointer-events-none",
        );
        for (const el of [
            img?.closest("[data-lightbox-item]"),
            wrapper.querySelector("[data-lightbox-title]"),
            wrapper.querySelector('[aria-label="Close preview"]'),
        ]) {
            expect(el?.classList).toContain("pointer-events-auto");
        }
    });
    test("a local SVG's fragment reaches the lightbox from the chat image", async () => {
        const { transport } = fakeTransport();
        const item = fileItem("/tmp/icons.svg");
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));
        await act(async () => {
            root.render(
                <SdkMediaProvider sessionId="s1" transport={transport} media={MEDIA}>
                    <ChatImage item={item} gallery={[item]} fragment="#detail" />
                </SdkMediaProvider>,
            );
        });
        await act(async () => {
            await Bun.sleep(5);
        });
        const thumb = container.querySelector("img");
        expect(thumb?.getAttribute("src")).toEndWith("#detail");
        await act(async () => {
            thumb?.click();
        });
        await act(async () => {
            await Bun.sleep(5);
        });
        expect(dialog()?.querySelector("img")?.getAttribute("src")).toEndWith("#detail");
    });
});
