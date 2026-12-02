import { describe, expect, test } from "bun:test";
import { icoFile, icoFrames } from "./ico";

const png = (tag: number, length: number): Uint8Array =>
    Uint8Array.from({ length }, (_, index) => (index === 0 ? tag : index % 251));

describe("icoFile", () => {
    test("writes a header, one directory entry per frame and the PNG data in order", () => {
        const frames = [
            { size: 16, png: png(1, 10) },
            { size: 256, png: png(2, 7) },
        ];
        const file = icoFile(frames);
        const view = new DataView(file.buffer, file.byteOffset, file.byteLength);

        expect(view.getUint16(0, true)).toBe(0);
        expect(view.getUint16(2, true)).toBe(1);
        expect(view.getUint16(4, true)).toBe(2);
        // 256 is written as 0 in the one-byte width and height fields.
        expect([file[6], file[7], file[6 + 16], file[7 + 16]]).toEqual([16, 16, 0, 0]);
        expect(view.getUint16(6 + 4, true)).toBe(1);
        expect(view.getUint16(6 + 6, true)).toBe(32);
        expect(view.getUint32(6 + 8, true)).toBe(10);
        expect(view.getUint32(6 + 12, true)).toBe(6 + 2 * 16);
        expect(view.getUint32(6 + 16 + 12, true)).toBe(6 + 2 * 16 + 10);
        expect(file.byteLength).toBe(6 + 2 * 16 + 17);
    });

    test("rejects sizes an ICO entry cannot hold", () => {
        expect(() => icoFile([{ size: 512, png: png(1, 4) }])).toThrow();
        expect(() => icoFile([{ size: 0, png: png(1, 4) }])).toThrow();
    });
});

describe("icoFrames", () => {
    test("reads back the sizes and the PNG bytes icoFile wrote", () => {
        const frames = [
            { size: 16, png: png(1, 10) },
            { size: 48, png: png(3, 5) },
            { size: 256, png: png(2, 7) },
        ];
        expect(icoFrames(icoFile(frames))).toEqual(frames);
    });

    test("rejects a file that is not an icon or whose frames run past its end", () => {
        expect(() => icoFrames(new Uint8Array([0, 0, 2, 0, 1, 0]))).toThrow();
        const file = icoFile([{ size: 16, png: png(1, 10) }]);
        expect(() => icoFrames(file.subarray(0, file.byteLength - 1))).toThrow();
    });
});
