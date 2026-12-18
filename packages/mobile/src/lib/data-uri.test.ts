import { describe, expect, test } from "bun:test";

import { decodeDataUri } from "./data-uri";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe("decodeDataUri", () => {
    test("percent-encoded image bytes decode to the bytes themselves", () => {
        const decoded = decodeDataUri("data:image/png,%89PNG%0D%0A%1A%0A", 1024);
        if (decoded === null || decoded === "too-large") throw new Error("expected bytes");
        expect(decoded.mimeType).toBe("image/png");
        expect([...decoded.bytes]).toEqual(PNG_SIGNATURE);
    });

    test("plain text keeps its UTF-8 bytes", () => {
        const decoded = decodeDataUri("data:image/svg+xml,<svg>é😀%20</svg>", 1024);
        if (decoded === null || decoded === "too-large") throw new Error("expected bytes");
        expect(new TextDecoder().decode(decoded.bytes)).toBe("<svg>é😀 </svg>");
    });

    test("base64 decodes", () => {
        const decoded = decodeDataUri("data:image/png;base64,iVBORw0KGgo=", 1024);
        if (decoded === null || decoded === "too-large") throw new Error("expected bytes");
        expect(decoded.mimeType).toBe("image/png");
        expect([...decoded.bytes]).toEqual(PNG_SIGNATURE);
    });

    test("a percent-encoded body over the cap stops while decoding", () => {
        expect(decodeDataUri(`data:image/png,${"%00".repeat(11)}`, 10)).toBe("too-large");
        const atCap = decodeDataUri(`data:image/png,${"%00".repeat(10)}`, 10);
        expect(atCap === null || atCap === "too-large" ? atCap : atCap.bytes.length).toBe(10);
    });

    test("a base64 body over the cap is refused", () => {
        expect(decodeDataUri(`data:image/png;base64,${"AAAA".repeat(4)}`, 10)).toBe("too-large");
    });

    test("malformed input is rejected", () => {
        expect(decodeDataUri("data:image/png,%8", 1024)).toBeNull();
        expect(decodeDataUri("data:image/png,%zz", 1024)).toBeNull();
        expect(decodeDataUri("data:image/png;base64,***", 1024)).toBeNull();
        expect(decodeDataUri("https://example.com/x.png", 1024)).toBeNull();
    });
});
