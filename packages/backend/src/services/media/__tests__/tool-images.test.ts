import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "fs";
import { readdir, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { MEDIA_LIMITS } from "@taskflow/shared";
import { createMediaStore, type MediaStore } from "../media-store";
import {
    createToolImageSink,
    extractToolOutputImageBlocks,
    toolOutputImageLookup,
} from "../tool-images";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Bytes that sniff as PNG, padded to `size`. */
function pngBytes(size = 64): Buffer<ArrayBuffer> {
    const bytes = Buffer.alloc(size, 7);
    bytes.set(PNG_SIGNATURE);
    return bytes;
}

function jpegBytes(size = 64): Buffer<ArrayBuffer> {
    const bytes = Buffer.alloc(size, 9);
    bytes.set([0xff, 0xd8, 0xff, 0xe0]);
    return bytes;
}

const b64 = (bytes: Buffer) => bytes.toString("base64");

describe("extractToolOutputImageBlocks", () => {
    test("finds the Claude and MCP block shapes, in an array or under content", () => {
        const claude = {
            type: "image",
            source: { type: "base64", media_type: "image/PNG", data: "AAAA" },
        };
        const mcp = { type: "image", mimeType: "image/jpeg", data: "BBBB" };
        const text = { type: "text", text: "hi" };
        expect(extractToolOutputImageBlocks([text, claude, mcp])).toEqual([
            { base64: "AAAA", mimeType: "image/png" },
            { base64: "BBBB", mimeType: "image/jpeg" },
        ]);
        expect(extractToolOutputImageBlocks({ content: [mcp] })).toEqual([
            { base64: "BBBB", mimeType: "image/jpeg" },
        ]);
        expect(extractToolOutputImageBlocks(mcp)).toHaveLength(1);
        expect(extractToolOutputImageBlocks("plain text")).toEqual([]);
    });

    test("ignores SVG, HTML, URL sources and missing data", () => {
        expect(
            extractToolOutputImageBlocks([
                { type: "image", mimeType: "image/svg+xml", data: "AAAA" },
                { type: "image", mimeType: "text/html", data: "AAAA" },
                { type: "image", source: { type: "url", url: "https://x/a.png" } },
                { type: "image", mimeType: "image/png" },
            ]),
        ).toEqual([]);
    });

    test("keeps the first eight; a ninth image is ignored", () => {
        const blocks = Array.from({ length: 9 }, (_, i) => ({
            type: "image",
            mimeType: "image/png",
            data: `D${i}`,
        }));
        const found = extractToolOutputImageBlocks(blocks);
        expect(found).toHaveLength(MEDIA_LIMITS.maxOutputImages);
        expect(found.at(-1)?.base64).toBe("D7");
    });
});

describe("createToolImageSink", () => {
    let dataDir: string;
    let store: MediaStore;

    beforeEach(async () => {
        dataDir = realpathSync(mkdtempSync(join(tmpdir(), "taskflow-tool-images-")));
        store = createMediaStore(dataDir, "main");
        await store.init();
    });

    afterEach(async () => {
        await rm(dataDir, { recursive: true, force: true });
    });

    const toolFiles = async () =>
        (await readdir(join(store.sessionDir("s-1"), "tool")).catch(() => [])).sort();

    test("stores a PNG and resolves it through the lookup", async () => {
        const sink = createToolImageSink(store, "s-1");
        const bytes = pngBytes();
        expect(sink.saveToolImage("item-1", 0, b64(bytes), "image/png")).toEqual({
            index: 0,
            mimeType: "image/png",
            sizeBytes: bytes.length,
        });
        const files = await toolFiles();
        expect(files).toHaveLength(1);
        expect(files[0]).toMatch(/^[0-9a-f]{16}-0\.png$/);
        expect(await readFile(store.path("s-1", "tool", files[0]))).toEqual(bytes);

        const lookup = toolOutputImageLookup(store);
        expect(await lookup("s-1", "item-1", 0)).toEqual({
            name: files[0],
            mimeType: "image/png",
        });
        expect(await lookup("s-1", "item-1", 1)).toBeNull();
        expect(await lookup("s-1", "item-2", 0)).toBeNull();
        expect(await lookup("s-1", "item-1", 8)).toBeNull();
        expect(await lookup("../x", "item-1", 0)).toBeNull();
    });

    test("the type comes from the bytes: claimed PNG with JPEG bytes stores .jpg", async () => {
        const sink = createToolImageSink(store, "s-1");
        const saved = sink.saveToolImage("item-1", 0, b64(jpegBytes()), "image/png");
        expect(saved?.mimeType).toBe("image/jpeg");
        expect((await toolFiles())[0]).toEndWith("-0.jpg");
    });

    test("SVG claims, unknown bytes, empty bodies and bad indices store nothing", async () => {
        const sink = createToolImageSink(store, "s-1");
        const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>");
        expect(sink.saveToolImage("i", 0, b64(pngBytes()), "image/svg+xml")).toBeNull();
        expect(sink.saveToolImage("i", 0, b64(svg), undefined)).toBeNull();
        expect(sink.saveToolImage("i", 0, b64(Buffer.from("<html></html>")), "image/png")).toBe(
            null,
        );
        expect(sink.saveToolImage("i", 0, "", "image/png")).toBeNull();
        expect(sink.saveToolImage("i", -1, b64(pngBytes()), "image/png")).toBeNull();
        expect(sink.saveToolImage("i", 8, b64(pngBytes()), "image/png")).toBeNull();
        expect(sink.saveToolImage("i", 0.5, b64(pngBytes()), "image/png")).toBeNull();
        expect(await toolFiles()).toEqual([]);
    });

    test("a body over 10 MiB is skipped", async () => {
        const sink = createToolImageSink(store, "s-1");
        const big = pngBytes(MEDIA_LIMITS.maxImageBytes + 1);
        expect(sink.saveToolImage("i", 0, b64(big), "image/png")).toBeNull();
        const atLimit = pngBytes(MEDIA_LIMITS.maxImageBytes);
        expect(sink.saveToolImage("i", 0, b64(atLimit), "image/png")?.sizeBytes).toBe(
            MEDIA_LIMITS.maxImageBytes,
        );
    });

    test("images past 32 MiB in one item are skipped; another item still stores", async () => {
        const sink = createToolImageSink(store, "s-1");
        const tenMiB = b64(pngBytes(MEDIA_LIMITS.maxImageBytes));
        for (let index = 0; index < 3; index += 1) {
            expect(sink.saveToolImage("item-1", index, tenMiB, "image/png")).not.toBeNull();
        }
        // 30 MiB stored; another 10 MiB would pass 32 MiB.
        expect(sink.saveToolImage("item-1", 3, tenMiB, "image/png")).toBeNull();
        expect(sink.saveToolImage("item-1", 3, b64(pngBytes(1024)), "image/png")).not.toBeNull();
        expect(sink.saveToolImage("item-2", 0, tenMiB, "image/png")).not.toBeNull();
    });

    test("the 32 MiB cap counts files a previous sink stored for the item", () => {
        const tenMiB = b64(pngBytes(MEDIA_LIMITS.maxImageBytes));
        const first = createToolImageSink(store, "s-1");
        for (let index = 0; index < 3; index += 1) {
            expect(first.saveToolImage("item-1", index, tenMiB, "image/png")).not.toBeNull();
        }
        // A resumed session gets a new sink; the 30 MiB already stored still counts.
        const resumed = createToolImageSink(store, "s-1");
        expect(resumed.saveToolImage("item-1", 3, tenMiB, "image/png")).toBeNull();
        expect(resumed.saveToolImage("item-1", 3, b64(pngBytes(1024)), "image/png")).not.toBe(null);
        expect(resumed.saveToolImage("item-2", 0, tenMiB, "image/png")).not.toBeNull();
    });

    test("saving an index already stored returns it without writing again", async () => {
        const sink = createToolImageSink(store, "s-1");
        const first = sink.saveToolImage("item-1", 0, b64(pngBytes(64)), "image/png");
        const again = sink.saveToolImage("item-1", 0, b64(jpegBytes(128)), "image/jpeg");
        expect(again).toEqual(first);
        expect(await toolFiles()).toHaveLength(1);
    });

    test("over the session budget, or once fenced, saves return null", async () => {
        const sink = createToolImageSink(store, "s-1");
        const filler = store.reserve("s-1", MEDIA_LIMITS.storeBudgetBytes - 10);
        expect(filler).not.toBeNull();
        expect(sink.saveToolImage("item-1", 0, b64(pngBytes(64)), "image/png")).toBeNull();
        filler?.release();
        store.fence("s-1");
        expect(sink.saveToolImage("item-1", 0, b64(pngBytes(64)), "image/png")).toBeNull();
        expect(await toolFiles()).toEqual([]);
    });

    test("stored bytes count against the session budget after the save", () => {
        const sink = createToolImageSink(store, "s-1");
        const bytes = pngBytes(4096);
        expect(sink.saveToolImage("item-1", 0, b64(bytes), "image/png")).not.toBeNull();
        expect(store.reserve("s-1", MEDIA_LIMITS.storeBudgetBytes - bytes.length + 1)).toBeNull();
        expect(store.reserve("s-1", MEDIA_LIMITS.storeBudgetBytes - bytes.length)).not.toBeNull();
    });
});
