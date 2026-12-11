import { describe, expect, test } from "bun:test";
import { mapAndroidDisplayToPhysical } from "../../../src/services/sim/android-geometry";

describe("mapAndroidDisplayToPhysical", () => {
    const physW = 1080;
    const physH = 2400;

    test("maps asymmetric point accurately across all 4 SkinRotation orientations", () => {
        // Asymmetric normalized display point (u=0.2, v=0.3)
        expect(mapAndroidDisplayToPhysical(0.2, 0.3, 0, physW, physH)).toEqual({
            x: Math.round(0.2 * 1079),
            y: Math.round(0.3 * 2399),
        });
        expect(mapAndroidDisplayToPhysical(0.2, 0.3, 1, physW, physH)).toEqual({
            x: Math.round(0.7 * 1079),
            y: Math.round(0.2 * 2399),
        });
        expect(mapAndroidDisplayToPhysical(0.2, 0.3, 2, physW, physH)).toEqual({
            x: Math.round(0.8 * 1079),
            y: Math.round(0.7 * 2399),
        });
        expect(mapAndroidDisplayToPhysical(0.2, 0.3, 3, physW, physH)).toEqual({
            x: Math.round(0.3 * 1079),
            y: Math.round(0.8 * 2399),
        });
    });

    test("clamps out-of-bounds and non-finite coordinates", () => {
        expect(mapAndroidDisplayToPhysical(-0.5, 1.8, 0, physW, physH)).toEqual({
            x: 0,
            y: 2399,
        });
        expect(mapAndroidDisplayToPhysical(Number.NaN, 0.5, 0, physW, physH)).toEqual({
            x: 0,
            y: Math.round(0.5 * 2399),
        });
    });
});
