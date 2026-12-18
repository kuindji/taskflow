import { describe, expect, test } from "bun:test";
import { mediaItemFromDestination, mediaItemFromFilePath, type MediaItem } from "./media-items";
import { imageCopyFormatSupported, MediaFetchBlockedError, readImageAsPng } from "./media-download";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MIB = 1024 * 1024;

function png(width: number, height: number): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(33);
    bytes.set(PNG_SIGNATURE, 0);
    const data = new DataView(bytes.buffer);
    data.setUint32(8, 13);
    bytes.set([0x49, 0x48, 0x44, 0x52], 12);
    data.setUint32(16, width);
    data.setUint32(20, height);
    return bytes;
}

function jpeg(width: number, height: number): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(2 + 2 + 17);
    bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08], 0);
    const data = new DataView(bytes.buffer);
    data.setUint16(7, height);
    data.setUint16(9, width);
    return bytes;
}

function respondWith(bytes: Uint8Array<ArrayBuffer>, type: string) {
    const fake = () =>
        Promise.resolve(
            new Response(new Blob([bytes], { type }), { headers: { "Content-Type": type } }),
        );
    return fake;
}

/** What `promise` rejected with; fails the test when it resolves. */
async function failure(promise: Promise<unknown>): Promise<unknown> {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error("expected a rejection");
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function item(dest: string): MediaItem {
    const result = mediaItemFromDestination(dest, { kind: "image" });
    if (!result) throw new Error(`not media: ${dest}`);
    return result;
}

describe("imageCopyFormatSupported", () => {
    test("png, jpeg, gif and webp files and URLs can be copied", () => {
        for (const path of ["/tmp/a.png", "/tmp/a.jpg", "/tmp/a.gif", "/tmp/a.webp"]) {
            const file = mediaItemFromFilePath(path);
            expect(file && imageCopyFormatSupported(file)).toBe(true);
        }
        expect(imageCopyFormatSupported(item("https://example.test/a.webp"))).toBe(true);
    });

    test("an AVIF or SVG cannot", () => {
        const avif = mediaItemFromFilePath("/tmp/a.avif");
        expect(avif && imageCopyFormatSupported(avif)).toBe(false);
        expect(imageCopyFormatSupported(item("https://example.test/a.svg"))).toBe(false);
    });

    test("attachments and tool output images are always a copyable format", () => {
        const attachment: MediaItem = {
            key: "k",
            name: "pasted",
            kind: "image",
            source: { kind: "resource", resource: { kind: "attachment", attachmentId: "a1" } },
            isSvg: false,
        };
        expect(imageCopyFormatSupported(attachment)).toBe(true);
    });
});

describe("readImageAsPng", () => {
    test("a PNG is returned as it came, without decoding", async () => {
        let decoded = 0;
        const blob = await readImageAsPng("http://x.test/a.png", {
            fetch: respondWith(png(10, 10), "image/png"),
            encodePng: () => {
                decoded += 1;
                return Promise.resolve(new Blob());
            },
        });
        expect(blob.type).toBe("image/png");
        expect(new Uint8Array(await blob.arrayBuffer())).toEqual(png(10, 10));
        expect(decoded).toBe(0);
    });

    test("a JPEG is drawn and encoded as PNG", async () => {
        const encoded = new Blob([new Uint8Array([1])], { type: "image/png" });
        const calls: { width: number; height: number }[] = [];
        const blob = await readImageAsPng("http://x.test/a.jpg", {
            fetch: respondWith(jpeg(20, 10), "image/jpeg"),
            encodePng: (_source, size) => {
                calls.push(size);
                return Promise.resolve(encoded);
            },
        });
        expect(blob).toBe(encoded);
        expect(calls).toEqual([{ width: 20, height: 10 }]);
    });

    test("a 100 MP image is refused before decoding", async () => {
        for (const [bytes, type] of [
            [png(10_000, 10_000), "image/png"],
            [jpeg(10_000, 10_000), "image/jpeg"],
        ] as const) {
            let decoded = 0;
            const read = readImageAsPng("http://x.test/big", {
                fetch: respondWith(bytes, type),
                encodePng: () => {
                    decoded += 1;
                    return Promise.resolve(new Blob());
                },
            });
            expect(errorMessage(await failure(read))).toContain("too large");
            expect(decoded).toBe(0);
        }
    });

    test("bytes that are not png, jpeg, gif or webp are refused", async () => {
        const read = readImageAsPng("http://x.test/a.png", {
            fetch: respondWith(new TextEncoder().encode("<html></html>"), "text/html"),
        });
        expect(errorMessage(await failure(read))).toContain("format");
    });

    test("a stream passing 50 MiB without Content-Length is aborted", async () => {
        let pulled = 0;
        let cancelled = false;
        const chunk = new Uint8Array(MIB);
        chunk.set(PNG_SIGNATURE, 0);
        const body = new ReadableStream<Uint8Array>({
            pull(controller) {
                pulled += 1;
                controller.enqueue(chunk);
            },
            cancel() {
                cancelled = true;
            },
        });
        const fake = () => Promise.resolve(new Response(body));
        const read = readImageAsPng("http://x.test/endless.png", { fetch: fake });
        expect(errorMessage(await failure(read))).toContain("50 MiB");
        expect(cancelled).toBe(true);
        expect(pulled).toBeLessThanOrEqual(52);
    });

    test("a fetch that fails outright (CORS) is reported as blocked", async () => {
        const fake = () => Promise.reject(new TypeError("Failed to fetch"));
        const read = readImageAsPng("https://elsewhere.test/a.png", { fetch: fake });
        expect(await failure(read)).toBeInstanceOf(MediaFetchBlockedError);
    });

    test("an HTTP error is not a block", async () => {
        const fake = () => Promise.resolve(new Response("nope", { status: 404 }));
        const read = readImageAsPng("https://elsewhere.test/a.png", { fetch: fake });
        expect(errorMessage(await failure(read))).toContain("HTTP 404");
    });
});
