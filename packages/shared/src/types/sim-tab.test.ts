import { describe, expect, test } from "bun:test";
import {
    decodeSimFrame,
    encodeSimFrame,
    SIM_FRAME_FORMAT_JPEG,
    SIM_FRAME_FORMAT_PNG,
    SIM_FRAME_HEADER_BYTES,
} from "./sim-tab";

describe("sim frame wire codec", () => {
    test("encodes and decodes JPEG and PNG frames with rotation and geometryEpoch", () => {
        const payload = new Uint8Array([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]);
        const encoded = encodeSimFrame(
            {
                format: SIM_FRAME_FORMAT_JPEG,
                rotation: 3,
                geometryEpoch: 42,
                width: 480,
                height: 960,
            },
            payload,
        );
        expect(encoded.byteLength).toBe(SIM_FRAME_HEADER_BYTES + payload.byteLength);

        const decoded = decodeSimFrame(encoded);
        expect(decoded).not.toBeNull();
        expect(decoded?.format).toBe(SIM_FRAME_FORMAT_JPEG);
        expect(decoded?.rotation).toBe(3);
        expect(decoded?.geometryEpoch).toBe(42);
        expect(decoded?.width).toBe(480);
        expect(decoded?.height).toBe(960);
        expect(Array.from(decoded?.payload ?? [])).toEqual(Array.from(payload));

        const pngEncoded = encodeSimFrame(
            {
                format: SIM_FRAME_FORMAT_PNG,
                rotation: 1,
                geometryEpoch: 0,
                width: 1080,
                height: 2400,
            },
            new Uint8Array([137, 80, 78, 71]),
        );
        const pngDecoded = decodeSimFrame(pngEncoded);
        expect(pngDecoded?.format).toBe(SIM_FRAME_FORMAT_PNG);
        expect(pngDecoded?.rotation).toBe(1);
    });

    test("handles subarrays with non-zero byteOffset", () => {
        const raw = encodeSimFrame(
            { format: SIM_FRAME_FORMAT_PNG, rotation: 2, geometryEpoch: 9, width: 320, height: 640 },
            new Uint8Array([1, 2, 3]),
        );
        const padded = new Uint8Array(raw.byteLength + 5);
        padded.set(raw, 5);
        const decoded = decodeSimFrame(padded.subarray(5));
        expect(decoded?.geometryEpoch).toBe(9);
        expect(decoded?.width).toBe(320);
        expect(decoded?.height).toBe(640);
        expect(Array.from(decoded?.payload ?? [])).toEqual([1, 2, 3]);
    });

    test("rejects short buffers, invalid format, and invalid rotation", () => {
        expect(decodeSimFrame(new Uint8Array(SIM_FRAME_HEADER_BYTES - 1))).toBeNull();

        const badFormat = encodeSimFrame(
            { format: SIM_FRAME_FORMAT_JPEG, rotation: 0, geometryEpoch: 1, width: 10, height: 10 },
            new Uint8Array(),
        );
        badFormat[0] = 9;
        expect(decodeSimFrame(badFormat)).toBeNull();

        const badRotation = encodeSimFrame(
            { format: SIM_FRAME_FORMAT_JPEG, rotation: 0, geometryEpoch: 1, width: 10, height: 10 },
            new Uint8Array(),
        );
        badRotation[1] = 4;
        expect(decodeSimFrame(badRotation)).toBeNull();
    });
});
