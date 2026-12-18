import { describe, expect, test } from "bun:test";
import {
    localMediaItem,
    mediaItemFromDestination,
    mediaItemFromFilePath,
    type MediaItem,
} from "@taskflow/session-ui/core";

import {
    isPresentationSourceMounted,
    mountPresentationSource,
    pagerCall,
    viewerSourceId,
    viewerTarget,
} from "./viewer-items";

function item(dest: string, kind?: "image"): MediaItem {
    const made = mediaItemFromDestination(dest, kind ? { kind } : undefined);
    if (made === null) throw new Error(`not media: ${dest}`);
    return made;
}

describe("viewerTarget", () => {
    test("a tapped image opens a pager of the gallery's images only, index recomputed", () => {
        const video = item("/w/clip.mp4");
        const image = item("/w/a.png");
        const audio = item("/w/song.mp3");
        const second = item("/w/b.png");
        expect(viewerTarget([video, image, audio, second], 1)).toEqual({
            kind: "pager",
            items: [image, second],
            index: 0,
        });
        expect(viewerTarget([video, image, audio, second], 3)).toEqual({
            kind: "pager",
            items: [image, second],
            index: 1,
        });
    });

    test("image + video + audio: the image opens a one-image pager", () => {
        const image = item("/w/a.png");
        const video = item("/w/clip.mp4");
        const audio = item("/w/song.mp3");
        expect(viewerTarget([image, video, audio], 0)).toEqual({
            kind: "pager",
            items: [image],
            index: 0,
        });
    });

    test("a tapped video or audio item is reported as such", () => {
        const image = item("/w/a.png");
        const video = item("/w/clip.mp4");
        const audio = item("/w/song.mp3");
        expect(viewerTarget([image, video, audio], 1)).toEqual({ kind: "video", item: video });
        expect(viewerTarget([image, video, audio], 2)).toEqual({ kind: "audio", item: audio });
    });

    test("an index outside the gallery opens nothing", () => {
        expect(viewerTarget([item("/w/a.png")], 3)).toBeNull();
        expect(viewerTarget([], 0)).toBeNull();
    });
});

describe("pagerCall", () => {
    test("three items map to three slots in order with stable source ids", () => {
        const items = [item("/w/a.png"), item("https://x/b.jpg"), item("/w/c.gif")];
        const call = pagerCall(items);
        expect(call.uris).toEqual([null, null, null]);
        expect(call.names).toEqual(["a.png", "b.jpg", "c.gif"]);
        expect(call.sourceIds).toEqual(items.map(viewerSourceId));
        expect(pagerCall([item("/w/a.png"), item("https://x/b.jpg"), item("/w/c.gif")])).toEqual(
            call,
        );
        expect(new Set(call.sourceIds).size).toBe(3);
    });

    test("resource and direct items start null; local bitmaps pass their file URI", () => {
        const local = localMediaItem("file:///tmp/draft.png", "draft.png", "image/png");
        const svg = localMediaItem("file:///tmp/d.svg", "d.svg", "image/svg+xml");
        const call = pagerCall([item("/w/a.png"), item("//x/a.png"), local, svg]);
        expect(call.uris).toEqual([null, null, "file:///tmp/draft.png", null]);
    });

    test("names cannot carry path separators or control characters", () => {
        const odd: MediaItem = { ...item("/w/a.png"), name: "a/b:c\\d\ne.png" };
        expect(pagerCall([odd]).names).toEqual(["a_b_c_d_e.png"]);
        expect(pagerCall([{ ...odd, name: "" }]).names).toEqual(["Image"]);
    });
});

describe("source items", () => {
    test("`//x/a.png` is an https item", () => {
        expect(item("//x/a.png").source).toEqual({ kind: "direct", uri: "https://x/a.png" });
    });

    test("one item has one source id however it was made", () => {
        const fromLink = item("/tmp/a.png");
        const fromPath = mediaItemFromFilePath("/tmp/a.png");
        if (fromPath === null) throw new Error("not media");
        expect(viewerSourceId(fromLink)).toBe(viewerSourceId(fromPath));
        expect(viewerSourceId(fromLink)).not.toBe(viewerSourceId(item("/tmp/b.png")));
    });
});

describe("presentation sources", () => {
    test("a source is mounted while any of its views is", () => {
        const id = viewerSourceId(item("/w/mounted.png"));
        expect(isPresentationSourceMounted(id)).toBe(false);
        const first = mountPresentationSource(id);
        const second = mountPresentationSource(id);
        first();
        first();
        expect(isPresentationSourceMounted(id)).toBe(true);
        second();
        expect(isPresentationSourceMounted(id)).toBe(false);
    });
});
