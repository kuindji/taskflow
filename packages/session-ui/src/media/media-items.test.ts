import { describe, expect, test } from "bun:test";
import type { SdkImageAttachment } from "@taskflow/shared";
import {
    galleryAt,
    localMediaItem,
    markdownImageSources,
    mediaItemFromDestination,
    mediaItemFromFilePath,
    messageMediaItems,
    type MediaItem,
} from "./media-items";

const attachment: SdkImageAttachment = {
    id: "att-1",
    name: "photo.png",
    mimeType: "image/png",
    sizeBytes: 100,
};

function itemOrThrow(item: MediaItem | null): MediaItem {
    if (item === null) throw new Error("expected an item");
    return item;
}

describe("markdownImageSources", () => {
    test("returns inline and reference-style images in document order", () => {
        const markdown = "![one](a.png) text ![two][ref] ![three](c.png)\n\n[ref]: <b b.png>\n";
        expect(markdownImageSources(markdown)).toEqual(["a.png", "b b.png", "c.png"]);
    });

    test("ignores images in fenced code blocks", () => {
        const markdown = "```\n![x](hidden.png)\n```\n\n![y](shown.png)\n";
        expect(markdownImageSources(markdown)).toEqual(["shown.png"]);
    });

    test("ignores links and undefined references", () => {
        expect(markdownImageSources("[link](a.png) ![missing][nope]")).toEqual([]);
    });

    test("preserves ordering, fence safety, and reference definitions across large multi-block markdown", () => {
        const filler = "Lorem ipsum dolor sit amet. ".repeat(50);
        const markdown = [
            "![first](a.png)",
            filler,
            "```md\n![hidden](nope.png)\n\nstill fenced ![hidden2](nope2.png)\n```",
            filler,
            "![second](b.png) and ![dup](a.png)",
            "![third](c.png)",
        ].join("\n\n");
        const first = markdownImageSources(markdown);
        expect(first).toEqual(["a.png", "b.png", "c.png"]);
        // Mutating the returned array must not corrupt the cached result.
        first.push("mutated.png");
        expect(markdownImageSources(markdown)).toEqual(["a.png", "b.png", "c.png"]);

        // Large document with reference definition falls back to whole-doc parse.
        const withRef = `${markdown}\n\n![fourth][ref]\n\n[ref]: d.png\n`;
        expect(markdownImageSources(withRef)).toEqual(["a.png", "b.png", "c.png", "d.png"]);
    });
});

describe("mediaItemFromDestination", () => {
    test("an embed of an extension-less URL is an image when the caller says so", () => {
        const item = itemOrThrow(
            mediaItemFromDestination("https://host/render?id=42", { kind: "image" }),
        );
        expect(item.kind).toBe("image");
        expect(item.source).toEqual({ kind: "direct", uri: "https://host/render?id=42" });
    });

    test("a plain link to the same URL yields nothing", () => {
        expect(mediaItemFromDestination("https://host/render?id=42")).toBeNull();
    });

    test("an audio link yields an audio item", () => {
        const item = itemOrThrow(mediaItemFromDestination("clips/song.mp3"));
        expect(item.kind).toBe("audio");
        expect(item.name).toBe("song.mp3");
        expect(item.source).toEqual({
            kind: "resource",
            resource: { kind: "file", path: "clips/song.mp3" },
        });
        expect(item.path).toBe("clips/song.mp3");
    });

    test("the extension wins over the embed default", () => {
        expect(mediaItemFromDestination("clip.mp4", { kind: "image" })?.kind).toBe("video");
    });

    test("blocked sources yield nothing", () => {
        expect(mediaItemFromDestination("javascript:alert(1)", { kind: "image" })).toBeNull();
        expect(mediaItemFromDestination("\\\\host\\share\\x.png")).toBeNull();
        expect(mediaItemFromDestination("#frag", { kind: "image" })).toBeNull();
    });

    test("a scheme-relative URL is https", () => {
        const item = itemOrThrow(mediaItemFromDestination("//host/x.png"));
        expect(item.source).toEqual({ kind: "direct", uri: "https://host/x.png" });
        expect(item.name).toBe("x.png");
    });

    test("svg is flagged", () => {
        expect(mediaItemFromDestination("/tmp/logo.svg")?.isSvg).toBe(true);
        expect(mediaItemFromDestination("data:image/svg+xml;base64,AAAA")?.isSvg).toBe(true);
        expect(mediaItemFromDestination("/tmp/logo.png")?.isSvg).toBe(false);
    });

    test("an explicit name wins", () => {
        expect(mediaItemFromDestination("/tmp/a.png", { name: "Shot" })?.name).toBe("Shot");
    });

    test("an encoded markdown path and the literal viewed path share a key", () => {
        const fromMarkdown = itemOrThrow(mediaItemFromDestination("</tmp/shot%231.png>"));
        const fromViewed = itemOrThrow(mediaItemFromFilePath("/tmp/shot#1.png"));
        expect(fromMarkdown.key).toBe(fromViewed.key);
        expect(fromMarkdown.source).toEqual(fromViewed.source);
        expect(fromMarkdown.name).toBe("shot#1.png");
    });

    test("a fragment is not part of the resource", () => {
        expect(mediaItemFromDestination("/tmp/a.png#top")?.source).toEqual({
            kind: "resource",
            resource: { kind: "file", path: "/tmp/a.png" },
        });
    });
});

describe("mediaItemFromFilePath", () => {
    test("reads the literal name without decoding", () => {
        const item = itemOrThrow(mediaItemFromFilePath("/tmp/100%25.png"));
        expect(item.name).toBe("100%25.png");
        expect(item.path).toBe("/tmp/100%25.png");
    });

    test("non-media paths yield nothing", () => {
        expect(mediaItemFromFilePath("/tmp/notes.txt")).toBeNull();
        expect(mediaItemFromFilePath("")).toBeNull();
    });
});

describe("localMediaItem", () => {
    test("produces a local source", () => {
        const item = localMediaItem("file:///var/mobile/tmp/x.jpg", "x.jpg", "image/jpeg");
        expect(item.source).toEqual({ kind: "local", uri: "file:///var/mobile/tmp/x.jpg" });
        expect(item.kind).toBe("image");
        expect(item.name).toBe("x.jpg");
        expect(item.isSvg).toBe(false);
        expect(item.path).toBeUndefined();
    });

    test("kind follows the mime type", () => {
        expect(localMediaItem("blob:1", "v.mov", "video/quicktime").kind).toBe("video");
        expect(localMediaItem("blob:2", "s.svg", "image/svg+xml").isSvg).toBe(true);
    });
});

describe("messageMediaItems", () => {
    test("three markdown images and one attachment give four items in order", () => {
        const items = messageMediaItems({
            markdown: "![a](/tmp/a.png)\n![b](/tmp/b.png)\n![c](https://host/c.png)",
            attachments: [attachment],
        });
        expect(items.map((item) => item.name)).toEqual(["photo.png", "a.png", "b.png", "c.png"]);
        expect(items[0]?.source).toEqual({
            kind: "resource",
            resource: { kind: "attachment", attachmentId: "att-1" },
        });
    });

    test("the same path twice gives one item", () => {
        const items = messageMediaItems({
            markdown: "![a](/tmp/a.png) and ![again](</tmp/a.png>)",
            viewedPaths: ["/tmp/a.png"],
        });
        expect(items).toHaveLength(1);
    });

    test("a blocked source is skipped", () => {
        const items = messageMediaItems({
            markdown: "![a](javascript:x) ![b](/tmp/b.png)",
        });
        expect(items.map((item) => item.name)).toEqual(["b.png"]);
    });

    test("generated images follow the markdown images", () => {
        const items = messageMediaItems({
            markdown: "![a](/tmp/a.png)",
            generatedImages: [{ path: "/gen/out.png" }],
        });
        expect(items.map((item) => item.name)).toEqual(["a.png", "out.png"]);
    });

    test("an extension-less markdown image is an image item", () => {
        const items = messageMediaItems({ markdown: "![](https://host/render?id=42)" });
        expect(items).toHaveLength(1);
        expect(items[0]?.kind).toBe("image");
    });

    test("a link to an extension-less URL yields nothing", () => {
        expect(messageMediaItems({ markdown: "[see](https://host/render?id=42)" })).toEqual([]);
    });

    test("mixes inline and reference-style images", () => {
        const items = messageMediaItems({
            markdown: "![inline](/tmp/a.png) ![ref][r]\n\n[r]: /tmp/b.png\n",
        });
        expect(items.map((item) => item.name)).toEqual(["a.png", "b.png"]);
    });

    test("tool output images become tool-output resources", () => {
        const items = messageMediaItems({
            outputImages: [
                {
                    itemId: "tool-1",
                    images: [
                        { index: 0, mimeType: "image/png", sizeBytes: 1 },
                        { index: 1, mimeType: "image/jpeg", sizeBytes: 1 },
                    ],
                },
            ],
        });
        expect(items.map((item) => item.source)).toEqual([
            { kind: "resource", resource: { kind: "tool-output", itemId: "tool-1", index: 0 } },
            { kind: "resource", resource: { kind: "tool-output", itemId: "tool-1", index: 1 } },
        ]);
        expect(new Set(items.map((item) => item.key)).size).toBe(2);
    });
});

describe("galleryAt", () => {
    const a = itemOrThrow(mediaItemFromFilePath("/tmp/a.png"));
    const b = itemOrThrow(mediaItemFromFilePath("/tmp/b.png"));
    const c = itemOrThrow(mediaItemFromFilePath("/tmp/c.png"));

    test("finds the tapped item by key", () => {
        const tappedCopy = itemOrThrow(mediaItemFromDestination("/tmp/b.png"));
        expect(galleryAt([a, b, c], tappedCopy)).toEqual({ items: [a, b, c], index: 1 });
    });

    test("a link-only message opens the tapped item alone", () => {
        expect(galleryAt([], a)).toEqual({ items: [a], index: 0 });
    });

    test("an item missing from the gallery goes first", () => {
        expect(galleryAt([b, c], a)).toEqual({ items: [a, b, c], index: 0 });
    });
});
