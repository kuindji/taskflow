import { describe, expect, test } from "bun:test";
import {
    fileMediaMimeType,
    isSendableImageMime,
    mediaKindFromPath,
    mediaKindFromUrl,
    mediaMimeType,
    readImageSize,
    sniffImageMime,
} from "./media-kind";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function png(width: number, height: number): Uint8Array {
    const bytes = new Uint8Array(33);
    bytes.set(PNG_SIGNATURE, 0);
    const data = new DataView(bytes.buffer);
    data.setUint32(8, 13);
    bytes.set([0x49, 0x48, 0x44, 0x52], 12);
    data.setUint32(16, width);
    data.setUint32(20, height);
    return bytes;
}

function jpeg(width: number, height: number): Uint8Array {
    // SOI, then an SOF0 segment: length 17, precision 8, height, width, 3 components.
    const bytes = new Uint8Array(2 + 2 + 17);
    bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08], 0);
    const data = new DataView(bytes.buffer);
    data.setUint16(7, height);
    data.setUint16(9, width);
    return bytes;
}

describe("media kind", () => {
    test("extensions are case-insensitive", () => {
        expect(mediaKindFromPath("/tmp/A.PNG")).toBe("image");
        expect(mediaKindFromUrl("https://x.test/A.PNG")).toBe("image");
    });

    test("URLs use the pathname", () => {
        expect(mediaKindFromUrl("https://x.test/a.mp4?x=1")).toBe("video");
        expect(mediaKindFromUrl("/a/b.mp3#t=1")).toBe("audio");
    });

    test("data URLs read the header", () => {
        expect(mediaMimeType("data:image/webp;base64,AAAA")).toBe("image/webp");
    });

    test("non-media is null", () => {
        expect(mediaKindFromPath("/a/b.txt")).toBeNull();
        expect(mediaKindFromUrl("/a/b.txt")).toBeNull();
        expect(mediaKindFromPath("/a/noext")).toBeNull();
    });

    test("literal paths are not decoded and keep # and ?", () => {
        expect(fileMediaMimeType("/tmp/shot#1.png")).toBe("image/png");
        expect(fileMediaMimeType("/tmp/report%2Epng")).toBeNull();
        expect(fileMediaMimeType("/tmp/a.png?x")).toBeNull();
        expect(fileMediaMimeType("C:\\x\\y.jpg")).toBe("image/jpeg");
    });

    test("authored URLs are decoded", () => {
        expect(mediaMimeType("/tmp/report%2Epng")).toBe("image/png");
        expect(mediaMimeType("https://x.test/100%/shot%2Epng")).toBe("image/png");
        expect(mediaMimeType("data:text/plain,notes.png")).toBeNull();
        expect(mediaKindFromPath("/tmp/recording.webm-audio")).toBe("audio");
    });

    test("sendable image types", () => {
        expect(isSendableImageMime("image/png")).toBe(true);
        expect(isSendableImageMime("image/svg+xml")).toBe(false);
    });
});

describe("image headers", () => {
    test("sniffs the PNG signature", () => {
        expect(sniffImageMime(new Uint8Array(PNG_SIGNATURE))).toBe("image/png");
        expect(sniffImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
        expect(sniffImageMime(new TextEncoder().encode("GIF89a"))).toBe("image/gif");
        expect(sniffImageMime(new TextEncoder().encode("RIFF\0\0\0\0WEBP"))).toBe("image/webp");
        expect(sniffImageMime(new TextEncoder().encode("<svg"))).toBeNull();
    });

    test("reads a 1x1 PNG", () => {
        expect(readImageSize(png(1, 1))).toEqual({ width: 1, height: 1 });
    });

    test("reads a 2x3 JPEG", () => {
        expect(readImageSize(jpeg(2, 3))).toEqual({ width: 2, height: 3 });
    });

    test("reads a GIF", () => {
        const bytes = new Uint8Array(10);
        bytes.set(new TextEncoder().encode("GIF89a"), 0);
        new DataView(bytes.buffer).setUint16(6, 4, true);
        new DataView(bytes.buffer).setUint16(8, 5, true);
        expect(readImageSize(bytes)).toEqual({ width: 4, height: 5 });
    });

    test("garbage is null", () => {
        expect(readImageSize(new Uint8Array([1, 2, 3]))).toBeNull();
        expect(readImageSize(png(0, 1))).toBeNull();
    });
});
