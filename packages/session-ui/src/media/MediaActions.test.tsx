import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MSG, type MediaUrlCreatePayload } from "@taskflow/shared";
import type { SdkSessionHostCallbacks, SdkSessionMedia, SdkTransport } from "../types";
import { ChatImage } from "./ChatImage";
import { useSessionMedia } from "./media-context";
import { mediaItemFromDestination, mediaItemFromFilePath, type MediaItem } from "./media-items";
import { SdkMediaProvider } from "./MediaContext";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

interface ClipboardStub {
    writes: ClipboardItem[];
    texts: string[];
}

let clipboard: ClipboardStub;

beforeEach(() => {
    clipboard = { writes: [], texts: [] };
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
            write: (items: ClipboardItem[]) => {
                clipboard.writes.push(...items);
                return Promise.resolve();
            },
            writeText: (text: string) => {
                clipboard.texts.push(text);
                return Promise.resolve();
            },
        },
    });
    cleanups.push(() => {
        if (original) Object.defineProperty(navigator, "clipboard", original);
        else Reflect.deleteProperty(navigator, "clipboard");
    });
    if (typeof globalThis.ClipboardItem === "undefined") {
        class FakeClipboardItem {
            readonly types: string[];
            constructor(readonly data: Record<string, Promise<Blob>>) {
                this.types = Object.keys(data);
            }
        }
        Object.assign(globalThis, { ClipboardItem: FakeClipboardItem });
        cleanups.push(() => Reflect.deleteProperty(globalThis, "ClipboardItem"));
    }
});

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
});

function fakeTransport() {
    const mints: MediaUrlCreatePayload[] = [];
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
    };
    return { transport, mints };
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

function directItem(uri: string): MediaItem {
    const item = mediaItemFromDestination(uri, { kind: "image" });
    if (!item) throw new Error(`not media: ${uri}`);
    return item;
}

function Opener({ items }: { items: MediaItem[] }) {
    const media = useSessionMedia();
    return (
        <button type="button" data-testid="opener" onClick={() => media?.openViewer(items, 0)}>
            open
        </button>
    );
}

async function render(item: MediaItem, host: SdkSessionHostCallbacks = {}, lightbox = false) {
    const { transport, mints } = fakeTransport();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => act(() => root.unmount()));
    await act(async () => {
        root.render(
            <SdkMediaProvider sessionId="s1" transport={transport} media={MEDIA} host={host}>
                {lightbox ? (
                    <Opener items={[item]} />
                ) : (
                    <ChatImage item={item} gallery={[item]} alt="shot" />
                )}
            </SdkMediaProvider>,
        );
    });
    await settle();
    return { mints };
}

async function settle() {
    await act(async () => {
        await Bun.sleep(5);
    });
}

function image(): HTMLImageElement {
    const img = document.querySelector<HTMLImageElement>("img");
    if (!img) throw new Error("no image");
    return img;
}

async function openMenu(target: Element = image()) {
    await act(async () => {
        target.dispatchEvent(
            new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: 5,
                clientY: 5,
            }),
        );
    });
    await settle();
}

function menuItems(): HTMLElement[] {
    return Array.from(document.querySelectorAll<HTMLElement>("[role=menuitem]"));
}

function labels(): string[] {
    return menuItems().map((el) => el.firstElementChild?.textContent ?? "");
}

function entry(action: string): HTMLElement {
    const el = document.querySelector<HTMLElement>(`[data-media-action="${action}"]`);
    if (!el) throw new Error(`no ${action}`);
    return el;
}

async function choose(action: string) {
    await act(async () => {
        entry(action).click();
    });
    await settle();
}

describe("MediaActions", () => {
    test("a file image lists Copy image, Save image, Copy path and Open in editor", async () => {
        await render(fileItem("/tmp/shot.png"), {
            onOpenFile: () => {},
            onDownloadMedia: () => {},
        });
        await openMenu();
        expect(labels()).toEqual(["Copy image", "Save image", "Copy path", "Open in editor"]);
        expect(menuItems().some((el) => el.hasAttribute("data-disabled"))).toBe(false);
    });

    test("a direct URL lists Copy URL and no Open in editor", async () => {
        await render(directItem("https://example.test/a.png"), {
            onOpenFile: () => {},
            onDownloadMedia: () => {},
        });
        await openMenu();
        expect(labels()).toContain("Copy URL");
        expect(labels()).not.toContain("Open in editor");
        expect(labels()).not.toContain("Copy path");
        await choose("copy-url");
        expect(clipboard.texts).toEqual(["https://example.test/a.png"]);
    });

    test("Save mints a download URL and hands it to the host", async () => {
        const downloads: string[] = [];
        const { mints } = await render(fileItem("/tmp/shot.png"), {
            onDownloadMedia: (url) => downloads.push(url),
        });
        await openMenu();
        await choose("save");
        expect(mints.at(-1)).toEqual({
            sessionId: "s1",
            resource: { kind: "file", path: "/tmp/shot.png" },
            download: true,
        });
        expect(downloads).toEqual([`http://127.0.0.1:4000/api/media/t${mints.length}/a.png`]);
    });

    test("Copy path and Open in editor use the file path", async () => {
        const opened: string[] = [];
        await render(fileItem("/tmp/a b/shot.png"), { onOpenFile: (path) => opened.push(path) });
        await openMenu();
        await choose("copy-path");
        expect(clipboard.texts).toEqual(["/tmp/a b/shot.png"]);
        await openMenu();
        await choose("open-file");
        expect(opened).toEqual(["/tmp/a b/shot.png"]);
    });

    test("Copy image writes a PNG promise inside the gesture, from a plain mint", async () => {
        const { mints } = await render(fileItem("/tmp/shot.png"));
        const before = mints.length;
        await openMenu();
        await act(async () => {
            entry("copy-image").click();
            // Synchronously, before any mint or fetch answers.
            expect(clipboard.writes).toHaveLength(1);
        });
        expect(clipboard.writes[0]?.types).toEqual(["image/png"]);
        expect(mints.slice(before)).toEqual([
            { sessionId: "s1", resource: { kind: "file", path: "/tmp/shot.png" } },
        ]);
    });

    test("an AVIF shows Copy image as unavailable", async () => {
        await render(fileItem("/tmp/shot.avif"));
        await openMenu();
        const copy = entry("copy-image");
        expect(copy.hasAttribute("data-disabled")).toBe(true);
        expect(copy.textContent).toContain("Copy isn't available for this format");
    });

    test("a CORS failure disables Copy image for that URL", async () => {
        const originalFetch = globalThis.fetch;
        const blocked = () => Promise.reject(new TypeError("Failed to fetch"));
        globalThis.fetch = Object.assign(blocked, { preconnect: originalFetch.preconnect });
        cleanups.push(() => {
            globalThis.fetch = originalFetch;
        });
        await render(directItem("https://cors.test/blocked.png"));
        await openMenu();
        expect(entry("copy-image").hasAttribute("data-disabled")).toBe(false);
        await choose("copy-image");
        await openMenu();
        const copy = entry("copy-image");
        expect(copy.hasAttribute("data-disabled")).toBe(true);
        expect(copy.getAttribute("title")).toBe("This site doesn't allow copying");
    });

    test("Shift+F10 and the ContextMenu key open the menu", async () => {
        await render(fileItem("/tmp/shot.png"));
        for (const init of [{ key: "F10", shiftKey: true }, { key: "ContextMenu" }]) {
            await act(async () => {
                image().dispatchEvent(
                    new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
                );
            });
            await settle();
            expect(labels()).toContain("Copy image");
            await act(async () => {
                document.dispatchEvent(
                    new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }),
                );
            });
            await settle();
            expect(menuItems()).toHaveLength(0);
        }
    });

    test("the lightbox's current item has the menu", async () => {
        const downloads: string[] = [];
        const { mints } = await render(
            fileItem("/tmp/shot.png"),
            { onDownloadMedia: (url) => downloads.push(url) },
            true,
        );
        await act(async () => {
            document.querySelector<HTMLElement>("[data-testid=opener]")?.click();
        });
        await settle();
        const viewport = document.querySelector("[role=dialog] [role=region]");
        if (!viewport) throw new Error("no zoomable image");
        await openMenu(viewport);
        expect(labels()).toEqual(["Copy image", "Save image", "Copy path"]);
        await choose("save");
        expect(mints.at(-1)?.download).toBe(true);
        expect(downloads).toHaveLength(1);
        // The menu's click did not close the viewer.
        expect(document.querySelector("[role=dialog]")).not.toBeNull();
    });
    for (const [path, reason] of [
        ["/tmp/scan.tiff", "Copy isn't available for this format"],
        ["/tmp/broken.png", "The image didn't load"],
    ]) {
        test(`${path} that the lightbox can't decode keeps its menu, without Copy image`, async () => {
            await render(fileItem(path), { onOpenFile: () => {}, onDownloadMedia: () => {} }, true);
            await act(async () => {
                document.querySelector<HTMLElement>("[data-testid=opener]")?.click();
            });
            await settle();
            await act(async () => {
                document.querySelector("[role=dialog] img")?.dispatchEvent(new Event("error"));
            });
            const alert = document.querySelector("[role=dialog] [role=alert]");
            if (!alert) throw new Error("no unavailable state");
            await openMenu(alert);
            expect(labels()).toEqual(["Copy image", "Save image", "Copy path", "Open in editor"]);
            expect(entry("copy-image").getAttribute("title")).toBe(reason);
            for (const action of ["save", "copy-path", "open-file"]) {
                expect(entry(action).hasAttribute("data-disabled")).toBe(false);
            }
        });
    }
    test("Open in browser goes through the host's onOpenExternalUrl", async () => {
        const opened: string[] = [];
        await render(directItem("https://example.test/a.png"), {
            onOpenExternalUrl: (url) => opened.push(url),
        });
        await openMenu();
        await choose("open-in-browser");
        expect(opened).toEqual(["https://example.test/a.png"]);
    });

    test("without a host callback Open in browser opens a new tab without an opener", async () => {
        const calls: unknown[][] = [];
        const originalOpen = window.open;
        window.open = (...args: unknown[]) => {
            calls.push(args);
            return null;
        };
        cleanups.push(() => {
            window.open = originalOpen;
        });
        await render(directItem("https://example.test/a.png"));
        await openMenu();
        await choose("open-in-browser");
        expect(calls).toEqual([["https://example.test/a.png", "_blank", "noopener,noreferrer"]]);
    });

    test("the lightbox's Open original goes through the host's onOpenExternalUrl", async () => {
        const opened: string[] = [];
        await render(
            directItem("https://example.test/a.png"),
            { onOpenExternalUrl: (url) => opened.push(url) },
            true,
        );
        await act(async () => {
            document.querySelector<HTMLElement>("[data-testid=opener]")?.click();
        });
        await act(async () => {
            document.querySelector("[role=dialog] img")?.dispatchEvent(new Event("error"));
        });
        const link = document.querySelector<HTMLAnchorElement>("[role=dialog] a");
        if (!link) throw new Error("no Open original");
        const click = new MouseEvent("click", { bubbles: true, cancelable: true });
        await act(async () => {
            link.dispatchEvent(click);
        });
        expect(click.defaultPrevented).toBe(true);
        expect(opened).toEqual(["https://example.test/a.png"]);
    });
    test("a blocked Copy image is offered again after a minute", async () => {
        const originalFetch = globalThis.fetch;
        const blocked = () => Promise.reject(new TypeError("Failed to fetch"));
        globalThis.fetch = Object.assign(blocked, { preconnect: originalFetch.preconnect });
        const start = Date.now();
        cleanups.push(() => {
            globalThis.fetch = originalFetch;
            setSystemTime();
        });
        setSystemTime(start);
        await render(directItem("https://cors.test/retry.png"));
        await openMenu();
        await choose("copy-image");
        await openMenu();
        expect(entry("copy-image").hasAttribute("data-disabled")).toBe(true);
        await act(async () => {
            document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
        });
        await settle();
        setSystemTime(start + 61_000);
        await openMenu();
        expect(entry("copy-image").hasAttribute("data-disabled")).toBe(false);
    });
});
