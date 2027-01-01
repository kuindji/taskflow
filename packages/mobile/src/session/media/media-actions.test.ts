import { describe, expect, test } from "bun:test";
import {
    localMediaItem,
    mediaItemFromDestination,
    type MediaItem,
} from "@taskflow/session-ui/core";

import { MediaFileError } from "../../native/media-file-cache";
import { viewerSourceId } from "../../lib/viewer-items";
import { createMediaActions, mediaActionsFor, type MediaActionDeps } from "./media-actions";

function item(dest: string): MediaItem {
    const made = mediaItemFromDestination(dest, { kind: "image" });
    if (made === null) throw new Error(`not media: ${dest}`);
    return made;
}

const context = { sessionId: "s1", cache: null };

/** What `promise` rejected with. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error("resolved");
}

function harness(
    original?: () => Promise<{ uri: string; mimeType: string | null }>,
    overrides?: Partial<MediaActionDeps>,
) {
    const log: string[] = [];
    let released = 0;
    const deps: MediaActionDeps = {
        localOriginalFor: async ({ item: requested }) => {
            log.push(`original ${requested.key}`);
            const file = original
                ? await original()
                : { uri: "file:///c/o1-a.png", mimeType: "image/png" };
            return {
                ...file,
                release: () => {
                    released++;
                    log.push("release");
                },
            };
        },
        saveToMediaLibrary: async (uri, mimeType, name) => {
            log.push(`save ${uri} ${mimeType} ${name}`);
        },
        shareFileFromSource: async (uri, name, sourceId) => {
            log.push(`share ${uri} ${name} ${sourceId}`);
        },
        copyText: async (text) => {
            log.push(`copy ${text}`);
        },
        ...overrides,
    };
    return { log, actions: createMediaActions(deps), released: () => released };
}

const ids = (list: { id: string }[]) => list.map((action) => action.id);

describe("media action lists", () => {
    test("a file image: Save to Photos, Share, Copy path", () => {
        const { actions } = harness();
        expect(actions.actionsFor(item("/w/a.png"))).toEqual([
            { id: "save-to-photos", title: "Save to Photos" },
            { id: "share", title: "Share" },
            { id: "copy-path", title: "Copy path" },
        ]);
    });

    test("Photos takes png, jpeg, gif, webp and heic images only", () => {
        const { actions } = harness();
        for (const name of ["a.png", "a.jpg", "a.jpeg", "a.gif", "a.webp", "a.heic", "a.HEIC"]) {
            expect(ids(actions.actionsFor(item(`/w/${name}`)))).toContain("save-to-photos");
        }
        for (const name of ["a.svg", "a.bmp", "a.tiff", "a.avif"]) {
            expect(ids(actions.actionsFor(item(`/w/${name}`)))).not.toContain("save-to-photos");
        }
        expect(ids(actions.actionsFor(item("/w/clip.mp4")))).not.toContain("save-to-photos");
    });

    test("a direct image: Copy link with the https URL", () => {
        const { actions } = harness();
        expect(ids(actions.actionsFor(item("//x/a.png")))).toEqual([
            "save-to-photos",
            "share",
            "copy-link",
        ]);
        for (const own of [
            "data:image/png;base64,AAAA",
            "https://mac.ts.net/api/media/a.b/image.png?part",
        ])
            expect(ids(actions.actionsFor(item(own)))).toEqual(["save-to-photos", "share"]);
    });

    test("an attachment or draft: no copy actions", () => {
        const { actions } = harness();
        const attachment: MediaItem = {
            key: "attachment-1",
            name: "photo.jpg",
            kind: "image",
            source: { kind: "resource", resource: { kind: "attachment", attachmentId: "a1" } },
            isSvg: false,
        };
        expect(ids(actions.actionsFor(attachment))).toEqual(["save-to-photos", "share"]);
        const draft = localMediaItem("file:///picker/a.jpg", "a.jpg", "image/jpeg");
        expect(ids(actions.actionsFor(draft))).toEqual(["save-to-photos", "share"]);
    });

    test("an item the cache found over 50 MiB offers only the copy actions", async () => {
        const { actions } = harness(() => Promise.reject(new MediaFileError("too-large")));
        const file = item("/w/huge.png");
        const direct = item("https://x/huge.png");
        expect(await rejection(actions.run("share", context, file))).toBeInstanceOf(MediaFileError);
        expect(await rejection(actions.run("save-to-photos", context, direct))).toBeInstanceOf(
            MediaFileError,
        );
        expect(ids(actions.actionsFor(file))).toEqual(["copy-path"]);
        expect(ids(actions.actionsFor(direct))).toEqual(["copy-link"]);
        expect(ids(actions.actionsFor(item("/w/small.png")))).toContain("share");
    });
});

describe("mediaActionsFor", () => {
    test("a too-large item (the thumbnail refused it) gets only its copy actions", () => {
        expect(ids(mediaActionsFor(item("/w/huge.png"), true))).toEqual(["copy-path"]);
        expect(ids(mediaActionsFor(item("https://x/huge.png"), true))).toEqual(["copy-link"]);
        const attachment: MediaItem = {
            key: "attachment-1",
            name: "photo.jpg",
            kind: "image",
            source: { kind: "resource", resource: { kind: "attachment", attachmentId: "a1" } },
            isSvg: false,
        };
        expect(mediaActionsFor(attachment, true)).toEqual([]);
    });

    test("an item not known to be too large gets the full list", () => {
        expect(mediaActionsFor(item("/w/a.png"), false)).toEqual(
            harness().actions.actionsFor(item("/w/a.png")),
        );
    });
});

describe("running media actions", () => {
    test("Save to Photos saves the leased original and releases it after", async () => {
        const { actions, log } = harness();
        const image = item("/w/a.png");
        await actions.run("save-to-photos", context, image);
        expect(log).toEqual([
            `original ${image.key}`,
            "save file:///c/o1-a.png image/png a.png",
            "release",
        ]);
    });

    test("Save falls back to the name's type when the file has none", async () => {
        const { actions, log } = harness(async () => ({
            uri: "file:///picker/a.heic",
            mimeType: null,
        }));
        await actions.run(
            "save-to-photos",
            context,
            localMediaItem("file:///picker/a.heic", "a.heic", "image/heic"),
        );
        expect(log[1]).toBe("save file:///picker/a.heic image/heic a.heic");
    });

    test("Share shares the leased original from its thumbnail and releases it after", async () => {
        const { actions, log } = harness();
        const image = item("/w/a.png");
        await actions.run("share", context, image);
        expect(log).toEqual([
            `original ${image.key}`,
            `share file:///c/o1-a.png a.png ${viewerSourceId(image)}`,
            "release",
        ]);
    });

    test("a failing share still releases the original", async () => {
        const { actions, released } = harness(undefined, {
            shareFileFromSource: () => Promise.reject(new Error("no")),
        });
        expect(await rejection(actions.run("share", context, item("/w/a.png")))).toEqual(
            new Error("no"),
        );
        expect(released()).toBe(1);
    });

    test("Copy path and Copy link copy without touching the file", async () => {
        const { actions, log } = harness();
        await actions.run("copy-path", context, item("/w/a b.png"));
        await actions.run("copy-link", context, item("//x/a.png"));
        expect(log).toEqual(["copy /w/a b.png", "copy https://x/a.png"]);
    });
});
