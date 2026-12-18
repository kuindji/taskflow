import { describe, expect, test } from "bun:test";
import { MEDIA_LIMITS } from "@taskflow/shared";

import { prepareComposerImage, type ComposerImageDeps } from "./composer-images";

const LIMIT = MEDIA_LIMITS.maxAttachmentBytes;

interface RenderCall {
    uri: string;
    size: { width: number; height: number } | null;
    format: "jpeg" | "png";
}

/** Renders report sizes from `sizes` in order; the picked files' sizes come from `files`. */
function fakeDeps(sizes: number[], files: Record<string, number> = {}) {
    const renders: RenderCall[] = [];
    const known = new Map(Object.entries(files));
    const deps: ComposerImageDeps = {
        render: async (uri, size, format) => {
            renders.push({ uri, size, format });
            const out = `file:///renders/${renders.length}.${format === "png" ? "png" : "jpg"}`;
            known.set(out, sizes[renders.length - 1] ?? 0);
            return { uri: out, width: size?.width ?? 4032, height: size?.height ?? 3024 };
        },
        fileSize: (uri) => known.get(uri) ?? 0,
    };
    return { deps, renders };
}

const picked = {
    uri: "file:///picker/IMG_1.JPG",
    width: 4032,
    height: 3024,
    fileName: "IMG_1.JPG",
    mimeType: "image/jpeg",
    fileSize: 1000,
};

describe("prepareComposerImage", () => {
    test("a sendable image within the limit is used as picked", async () => {
        const { deps, renders } = fakeDeps([]);
        expect(await prepareComposerImage(picked, deps)).toEqual({
            uri: picked.uri,
            name: "IMG_1.JPG",
            mimeType: "image/jpeg",
            sizeBytes: 1000,
            temporaries: [],
        });
        expect(renders).toEqual([]);
    });

    test("type, name and size fall back to the file's extension, basename and size", async () => {
        const { deps } = fakeDeps([], { "file:///picker/shot.PNG": 2000 });
        const result = await prepareComposerImage(
            { uri: "file:///picker/shot.PNG", width: 10, height: 10, fileName: null },
            deps,
        );
        expect(result).toEqual({
            uri: "file:///picker/shot.PNG",
            name: "shot.PNG",
            mimeType: "image/png",
            sizeBytes: 2000,
            temporaries: [],
        });
    });

    test("a picked type is lower-cased", async () => {
        const { deps } = fakeDeps([]);
        const result = await prepareComposerImage({ ...picked, mimeType: "IMAGE/JPEG" }, deps);
        expect(result).toMatchObject({ mimeType: "image/jpeg" });
    });

    test("HEIC is converted to JPEG at full size", async () => {
        const { deps, renders } = fakeDeps([500]);
        const result = await prepareComposerImage(
            {
                ...picked,
                uri: "file:///picker/IMG_2.HEIC",
                fileName: "IMG_2.HEIC",
                mimeType: "image/heic",
            },
            deps,
        );
        expect(renders).toEqual([{ uri: "file:///picker/IMG_2.HEIC", size: null, format: "jpeg" }]);
        expect(result).toEqual({
            uri: "file:///renders/1.jpg",
            name: "IMG_2.jpg",
            mimeType: "image/jpeg",
            sizeBytes: 500,
            temporaries: [],
        });
    });

    test("an unknown type is converted to JPEG", async () => {
        const { deps } = fakeDeps([500], { "file:///picker/blob": 10 });
        const result = await prepareComposerImage(
            { uri: "file:///picker/blob", width: 10, height: 10 },
            deps,
        );
        expect(result).toMatchObject({ name: "blob.jpg", mimeType: "image/jpeg" });
    });

    test("an oversized JPEG is shrunk to a 2048 px long side", async () => {
        const { deps, renders } = fakeDeps([LIMIT - 1]);
        const result = await prepareComposerImage({ ...picked, fileSize: LIMIT + 1 }, deps);
        expect(renders).toEqual([
            { uri: picked.uri, size: { width: 2048, height: 1536 }, format: "jpeg" },
        ]);
        expect(result).toEqual({
            uri: "file:///renders/1.jpg",
            name: "IMG_1.jpg",
            mimeType: "image/jpeg",
            sizeBytes: LIMIT - 1,
            temporaries: [],
        });
    });

    test("an oversized PNG stays PNG when that fits", async () => {
        const { deps, renders } = fakeDeps([100]);
        const result = await prepareComposerImage(
            {
                ...picked,
                uri: "file:///p/a.png",
                fileName: "a.png",
                mimeType: "image/png",
                fileSize: LIMIT + 1,
            },
            deps,
        );
        expect(renders.map((r) => r.format)).toEqual(["png"]);
        expect(result).toMatchObject({ name: "a.png", mimeType: "image/png", sizeBytes: 100 });
    });

    test("a PNG still too large is drawn as JPEG at the same size", async () => {
        const { deps, renders } = fakeDeps([LIMIT + 5, 300]);
        const result = await prepareComposerImage(
            {
                ...picked,
                uri: "file:///p/a.png",
                fileName: "a.png",
                mimeType: "image/png",
                fileSize: LIMIT + 1,
            },
            deps,
        );
        expect(renders).toEqual([
            { uri: "file:///p/a.png", size: { width: 2048, height: 1536 }, format: "png" },
            { uri: "file:///p/a.png", size: { width: 2048, height: 1536 }, format: "jpeg" },
        ]);
        expect(result).toEqual({
            uri: "file:///renders/2.jpg",
            name: "a.jpg",
            mimeType: "image/jpeg",
            sizeBytes: 300,
            temporaries: ["file:///renders/1.png"],
        });
    });

    test("an oversized GIF becomes a JPEG", async () => {
        const { deps, renders } = fakeDeps([300]);
        const result = await prepareComposerImage(
            {
                ...picked,
                uri: "file:///p/a.gif",
                fileName: "a.gif",
                mimeType: "image/gif",
                fileSize: LIMIT + 1,
            },
            deps,
        );
        expect(renders.map((r) => r.format)).toEqual(["jpeg"]);
        expect(result).toMatchObject({ name: "a.jpg", mimeType: "image/jpeg" });
    });

    test("a HEIC whose JPEG is too large is shrunk too", async () => {
        const { deps, renders } = fakeDeps([LIMIT + 1, 300]);
        const result = await prepareComposerImage(
            { ...picked, uri: "file:///p/b.heic", fileName: "b.heic", mimeType: "image/heic" },
            deps,
        );
        expect(renders.map((r) => [r.size, r.format])).toEqual([
            [null, "jpeg"],
            [{ width: 2048, height: 1536 }, "jpeg"],
        ]);
        expect(result).toMatchObject({
            uri: "file:///renders/2.jpg",
            name: "b.jpg",
            temporaries: ["file:///renders/1.jpg"],
        });
    });

    test("an oversized HEIC is converted at a 2048 px long side however small its JPEG", async () => {
        const { deps, renders } = fakeDeps([500]);
        const result = await prepareComposerImage(
            {
                uri: "file:///p/c.heic",
                width: 5000,
                height: 4000,
                fileName: "c.heic",
                mimeType: "image/heic",
                fileSize: 6 * 1024 * 1024,
            },
            deps,
        );
        expect(renders).toEqual([
            { uri: "file:///p/c.heic", size: { width: 2048, height: 1638 }, format: "jpeg" },
        ]);
        expect(result).toEqual({
            uri: "file:///renders/1.jpg",
            name: "c.jpg",
            mimeType: "image/jpeg",
            sizeBytes: 500,
            temporaries: [],
        });
    });

    test("an image that can't be made small enough is an error with its temporaries", async () => {
        const { deps } = fakeDeps([LIMIT + 1]);
        const result = await prepareComposerImage({ ...picked, fileSize: LIMIT + 1 }, deps);
        expect(result).toEqual({
            error: "Images must be 3.75 MB or smaller",
            temporaries: ["file:///renders/1.jpg"],
        });
    });

    test("a render that fails is an error with the renders made before it", async () => {
        const { deps } = fakeDeps([LIMIT + 1]);
        const render = deps.render;
        let calls = 0;
        deps.render = async (uri, size, format) => {
            calls++;
            if (calls === 2) throw new Error("decode failed");
            return render(uri, size, format);
        };
        const result = await prepareComposerImage(
            {
                ...picked,
                uri: "file:///picker/IMG_3.HEIC",
                fileName: "IMG_3.HEIC",
                mimeType: "image/heic",
            },
            deps,
        );
        expect(result).toEqual({
            error: "Couldn't read IMG_3.HEIC",
            temporaries: ["file:///renders/1.jpg"],
        });
    });
});
