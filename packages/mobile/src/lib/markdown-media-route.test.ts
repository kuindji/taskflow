import { describe, expect, test } from "bun:test";
import { messageMediaItems, type MediaUrlState } from "@taskflow/session-ui/core";
import type { SdkMediaResource } from "@taskflow/shared";

import {
    markdownBlockMedia,
    nextRendererKey,
    readyRevisions,
    rendererOwnsImage,
    routeImagePress,
    routeLinkPress,
} from "./markdown-media-route";

describe("markdownBlockMedia", () => {
    test("a video embed renders as video", () => {
        expect(markdownBlockMedia("clip.mp4")?.kind).toBe("video");
        expect(markdownBlockMedia("https://example.com/v/clip.mov")?.kind).toBe("video");
    });

    test("an audio embed renders as audio", () => {
        expect(markdownBlockMedia("tone.m4a")?.kind).toBe("audio");
        expect(markdownBlockMedia("/tmp/voice.mp3")?.kind).toBe("audio");
    });

    test("an extensionless https URL renders as an image", () => {
        const media = markdownBlockMedia("https://example.com/render");
        expect(media?.kind).toBe("image");
        expect(media?.item.source).toEqual({ kind: "direct", uri: "https://example.com/render" });
    });

    test("an image file renders as an image", () => {
        expect(markdownBlockMedia("shot.png")?.kind).toBe("image");
    });

    test("a blocked source has no media", () => {
        expect(markdownBlockMedia("javascript:alert(1)")).toBeNull();
        expect(markdownBlockMedia("blob:https://example.com/1")).toBeNull();
    });

    test("a file embed without a media extension has no media", () => {
        expect(markdownBlockMedia("notes.txt")).toBeNull();
    });
});

describe("routeImagePress", () => {
    test("two messages sharing a thumbnail page through their own galleries", () => {
        const first = messageMediaItems({ markdown: "![](thumb.png)\n\n![](a2.png)" });
        const second = messageMediaItems({ markdown: "![](b1.png)\n\n![](thumb.png)" });

        const inFirst = routeImagePress(first, "thumb.png");
        const inSecond = routeImagePress(second, "thumb.png");

        expect(inFirst).toEqual({ kind: "viewer", items: first, index: 0 });
        expect(inSecond).toEqual({ kind: "viewer", items: second, index: 1 });
        if (inSecond?.kind !== "viewer") throw new Error("expected the viewer");
        expect(inSecond.items.map((item) => item.name)).toEqual(["b1.png", "thumb.png"]);
    });

    test("an extensionless URL opens as an image", () => {
        const items = messageMediaItems({ markdown: "![](https://example.com/render)" });
        const route = routeImagePress(items, "https://example.com/render");
        expect(route).toEqual({ kind: "viewer", items, index: 0 });
    });

    test("a blocked image does nothing", () => {
        expect(routeImagePress([], "javascript:alert(1)")).toBeNull();
    });
});

describe("routeLinkPress", () => {
    test("a linked thumbnail opens its link target, not the thumbnail", () => {
        const items = messageMediaItems({ markdown: "[![](thumb.png)](full.png)" });
        const route = routeLinkPress(items, "full.png");
        if (route?.kind !== "viewer") throw new Error("expected the viewer");
        expect(route.index).toBe(0);
        expect(route.items[route.index]?.name).toBe("full.png");
        expect(route.items.map((item) => item.name)).toEqual(["full.png", "thumb.png"]);
    });

    test("a link to an image in the message opens it in place", () => {
        const items = messageMediaItems({ markdown: "![](a.png) and [b](b.png)\n\n![](b.png)" });
        const route = routeLinkPress(items, "b.png");
        expect(route).toEqual({ kind: "viewer", items, index: 1 });
    });

    test("a video link keeps its file fragment", () => {
        const route = routeLinkPress([], "/tmp/clip.mp4#t=12");
        if (route?.kind !== "viewer") throw new Error("expected the viewer");
        expect(route.items[0]?.kind).toBe("video");
        expect(route.fragment).toBe("#t=12");
        const timed = routeLinkPress([], "/tmp/clip.mp4#t=1:30");
        expect(timed).toMatchObject({ kind: "viewer", fragment: "#t=1:30" });
    });

    test("an audio link opens the audio sheet", () => {
        const route = routeLinkPress([], "https://example.com/tone.m4a");
        expect(route?.kind).toBe("audio");
        if (route?.kind !== "audio") return;
        expect(route.item.kind).toBe("audio");
    });

    test("a web page link opens in the browser", () => {
        expect(routeLinkPress([], "https://example.com/docs")).toEqual({
            kind: "web",
            url: "https://example.com/docs",
        });
    });

    test("file links open the source sheet at the requested line", () => {
        expect(routeLinkPress([], "src/index.ts")).toEqual({ kind: "file", path: "src/index.ts" });
        expect(routeLinkPress([], "app.ts:15:6")).toEqual({
            kind: "file",
            path: "app.ts",
            line: 15,
        });
        expect(routeLinkPress([], "file:///project/a%20b.swift#L23-L31")).toEqual({
            kind: "file",
            path: "/project/a b.swift",
            line: 23,
        });
        expect(routeLinkPress([], "C:\\repo\\src\\main.rs:42")).toEqual({
            kind: "file",
            path: "C:\\repo\\src\\main.rs",
            line: 42,
        });
        expect(routeLinkPress([], "images/pic%20one.PNG:1")?.kind).toBe("viewer");
        expect(routeLinkPress([], "http://localhost:3000")).toEqual({
            kind: "web",
            url: "http://localhost:3000",
        });
    });

    test("unsupported schemes and fragment links do nothing", () => {
        expect(routeLinkPress([], "taskflow://open")).toBeNull();
        expect(routeLinkPress([], "#heading")).toBeNull();
        expect(routeLinkPress([], "javascript:alert(1)")).toBeNull();
        expect(routeLinkPress([], "file://server/project/main.ts")).toBeNull();
    });
});

describe("readyRevisions", () => {
    const states = new Map<string, MediaUrlState>();
    const read = (resource: SdkMediaResource): MediaUrlState | null =>
        resource.kind === "file" ? (states.get(resource.path) ?? null) : null;
    const items = messageMediaItems({
        markdown: "![](/tmp/a.png)\n\n![](https://example.com/b.png)\n\n![](/tmp/c.png)",
    });
    const ready = (revision?: string, url = "https://backend/m/1"): MediaUrlState => ({
        status: "ready",
        url,
        expiresAt: 0,
        ...(revision === undefined ? {} : { revision }),
    });

    const key = (path: string) => items.find((item) => item.path === path)?.key ?? "";

    test("only ready resource items count, with their revision (never the URL)", () => {
        states.clear();
        expect(readyRevisions(items, read)).toEqual([]);
        states.set("/tmp/a.png", { status: "loading", url: null });
        expect(readyRevisions(items, read)).toEqual([]);
        states.set("/tmp/a.png", ready("r1"));
        states.set("/tmp/c.png", ready());
        expect(readyRevisions(items, read)).toEqual([
            [key("/tmp/a.png"), "r1"],
            [key("/tmp/c.png"), ""],
        ]);
        states.set("/tmp/a.png", ready("r1", "https://backend/m/2"));
        expect(readyRevisions(items, read)).toEqual([
            [key("/tmp/a.png"), "r1"],
            [key("/tmp/c.png"), ""],
        ]);
    });
});

describe("nextRendererKey", () => {
    const start = nextRendererKey(null, { generation: 1, hasCache: true, ready: [] });

    test("an item first becoming ready keeps the key (and the state object)", () => {
        const one = nextRendererKey(start, { generation: 1, hasCache: true, ready: [["a", "r1"]] });
        expect(one.key).toBe(start.key);
        const two = nextRendererKey(one, {
            generation: 1,
            hasCache: true,
            ready: [
                ["a", "r1"],
                ["b", "r1"],
            ],
        });
        expect(two.key).toBe(start.key);
        expect(nextRendererKey(two, { generation: 1, hasCache: true, ready: [["a", "r1"]] })).toBe(
            two,
        );
    });

    test("a seen item with a new revision changes the key", () => {
        const seen = nextRendererKey(start, {
            generation: 1,
            hasCache: true,
            ready: [["a", "r1"]],
        });
        const next = nextRendererKey(seen, { generation: 1, hasCache: true, ready: [["a", "r2"]] });
        expect(next.key).not.toBe(start.key);
        // r2 is now the seen revision: it stays.
        expect(
            nextRendererKey(next, { generation: 1, hasCache: true, ready: [["a", "r2"]] }).key,
        ).toBe(next.key);
    });

    test("a new connection generation changes the key", () => {
        const next = nextRendererKey(start, { generation: 2, hasCache: true, ready: [] });
        expect(next.key).not.toBe(start.key);
    });

    test("the cache appearing changes the key; it going away doesn't", () => {
        const none = nextRendererKey(null, { generation: 1, hasCache: false, ready: [] });
        const some = nextRendererKey(none, { generation: 1, hasCache: true, ready: [] });
        expect(some.key).not.toBe(none.key);
        const gone = nextRendererKey(some, { generation: 1, hasCache: false, ready: [] });
        expect(gone.key).toBe(some.key);
    });
});

describe("rendererOwnsImage", () => {
    test("image paragraphs (root, quote, admonition) belong to the custom block", () => {
        expect(rendererOwnsImage("root")).toBe(true);
        expect(rendererOwnsImage("blockquote")).toBe(true);
        expect(rendererOwnsImage("admonition")).toBe(true);
    });

    test("inline, list, table and linked images stay native", () => {
        for (const placement of ["inline", "list", "table", "link"] as const) {
            expect(rendererOwnsImage(placement)).toBe(false);
        }
    });
});
