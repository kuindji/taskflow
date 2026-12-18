import { describe, expect, test } from "bun:test";
import { MEDIA_LIMITS } from "@taskflow/shared";
import { attachmentFileName, downscaledSize } from "./downscale-size";
import { prepareAttachmentImage, type DecodeImage } from "./image-downscale";

const LARGE = MEDIA_LIMITS.maxAttachmentBytes + 1;

function bytes(size: number): ArrayBuffer {
    return new ArrayBuffer(size);
}

interface Encoded {
    width: number;
    height: number;
    mimeType: string;
    quality: number | undefined;
}

function fakeDecoder(opts: {
    width: number;
    height: number;
    hasAlpha?: boolean;
    encodedSize?: number;
    fail?: "decode" | "encode";
}) {
    const encoded: Encoded[] = [];
    let decodes = 0;
    let closes = 0;
    const decode: DecodeImage = async () => {
        decodes += 1;
        if (opts.fail === "decode") return null;
        return {
            width: opts.width,
            height: opts.height,
            render(width, height) {
                return {
                    hasAlpha: () => opts.hasAlpha === true,
                    async encode(mimeType, quality) {
                        encoded.push({ width, height, mimeType, quality });
                        if (opts.fail === "encode") return null;
                        return new Blob([bytes(opts.encodedSize ?? 1000)], { type: mimeType });
                    },
                };
            },
            close() {
                closes += 1;
            },
        };
    };
    return { decode, encoded, decodes: () => decodes, closes: () => closes };
}

describe("downscaledSize", () => {
    test("scales the long side to 2048 and keeps the shape", () => {
        expect(downscaledSize(4000, 3000)).toEqual({ width: 2048, height: 1536 });
        expect(downscaledSize(1000, 5000)).toEqual({ width: 410, height: 2048 });
    });

    test("never upscales", () => {
        expect(downscaledSize(1200, 800)).toEqual({ width: 1200, height: 800 });
    });
});

describe("attachmentFileName", () => {
    test("swaps the extension for the output type", () => {
        expect(attachmentFileName("IMG_1.HEIC", "image/jpeg")).toBe("IMG_1.jpg");
        expect(attachmentFileName("shot.tiff", "image/png")).toBe("shot.png");
        expect(attachmentFileName("noext", "image/jpeg")).toBe("noext.jpg");
        expect(attachmentFileName("", "image/jpeg")).toBe("image.jpg");
    });
});

describe("prepareAttachmentImage", () => {
    test("an image within the limit is sent as is", async () => {
        const file = new File([bytes(10)], "a.png", { type: "image/png" });
        const fake = fakeDecoder({ width: 4000, height: 3000 });
        expect(await prepareAttachmentImage(file, fake.decode)).toBe(file);
        expect(fake.decodes()).toBe(0);
    });

    test("a file that isn't a sendable image is left for validation", async () => {
        const file = new File([bytes(LARGE)], "a.svg", { type: "image/svg+xml" });
        const fake = fakeDecoder({ width: 4000, height: 3000 });
        expect(await prepareAttachmentImage(file, fake.decode)).toBe(file);
        expect(fake.decodes()).toBe(0);
    });

    test("a large opaque PNG becomes a 2048 px JPEG at 0.9", async () => {
        const file = new File([bytes(LARGE)], "shot.png", { type: "image/png" });
        const fake = fakeDecoder({ width: 4000, height: 3000, hasAlpha: false });
        const out = await prepareAttachmentImage(file, fake.decode);
        expect(fake.encoded).toEqual([
            { width: 2048, height: 1536, mimeType: "image/jpeg", quality: 0.9 },
        ]);
        expect(out.type).toBe("image/jpeg");
        expect(out.name).toBe("shot.jpg");
        expect(out.size).toBe(1000);
        expect(fake.closes()).toBe(1);
    });

    test("a large PNG with alpha stays PNG", async () => {
        const file = new File([bytes(LARGE)], "logo.png", { type: "image/png" });
        const fake = fakeDecoder({ width: 3000, height: 3000, hasAlpha: true });
        const out = await prepareAttachmentImage(file, fake.decode);
        expect(fake.encoded).toEqual([
            { width: 2048, height: 2048, mimeType: "image/png", quality: undefined },
        ]);
        expect(out.type).toBe("image/png");
        expect(out.name).toBe("logo.png");
    });

    test("a large WebP with alpha becomes JPEG (only PNG keeps alpha)", async () => {
        const file = new File([bytes(LARGE)], "pic", { type: "image/webp" });
        const fake = fakeDecoder({ width: 1500, height: 1000, hasAlpha: true });
        const out = await prepareAttachmentImage(file, fake.decode);
        expect(fake.encoded).toEqual([
            { width: 1500, height: 1000, mimeType: "image/jpeg", quality: 0.9 },
        ]);
        expect(out.name).toBe("pic.jpg");
    });

    test("an undecodable or unencodable image is returned unchanged", async () => {
        const file = new File([bytes(LARGE)], "a.jpg", { type: "image/jpeg" });
        const undecodable = fakeDecoder({ width: 4000, height: 3000, fail: "decode" });
        expect(await prepareAttachmentImage(file, undecodable.decode)).toBe(file);
        const unencodable = fakeDecoder({ width: 4000, height: 3000, fail: "encode" });
        expect(await prepareAttachmentImage(file, unencodable.decode)).toBe(file);
        expect(unencodable.closes()).toBe(1);
    });
});
