import { describe, expect, test } from "bun:test";

import {
    computeDropdownPlacement,
    DROPDOWN_DIVIDER_HEIGHT,
    DROPDOWN_OUTER_PADDING,
    DROPDOWN_ROW_GAP,
    DROPDOWN_ROW_HEIGHT,
    toHostRelativeRect,
} from "./dropdown-placement";

describe("computeDropdownPlacement", () => {
    test("opens below the trigger when there is enough space", () => {
        const result = computeDropdownPlacement({
            anchor: { x: 20, y: 120, width: 350, height: 44 },
            hostSize: { width: 390, height: 844 },
            safeInsets: { top: 44, bottom: 34, left: 0, right: 0 },
            itemCount: 4,
        });
        expect(result).not.toBeNull();
        expect(result?.flippedAbove).toBe(false);
        expect(result?.top).toBe(120 + 44 + 6);
        expect(result?.left).toBe(20);
        expect(result?.width).toBe(350);
        const expectedContent = 4 * DROPDOWN_ROW_HEIGHT + 3 * DROPDOWN_ROW_GAP;
        expect(result?.maxScrollHeight).toBe(expectedContent);
    });

    test("flips above the trigger when space below is insufficient and more space exists above", () => {
        const result = computeDropdownPlacement({
            anchor: { x: 20, y: 690, width: 350, height: 44 },
            hostSize: { width: 390, height: 844 },
            safeInsets: { top: 44, bottom: 34, left: 0, right: 0 },
            itemCount: 4,
        });
        expect(result).not.toBeNull();
        expect(result?.flippedAbove).toBe(true);
        const totalHeight =
            4 * DROPDOWN_ROW_HEIGHT + 3 * DROPDOWN_ROW_GAP + DROPDOWN_OUTER_PADDING * 2;
        expect(result?.top).toBe(690 - 6 - totalHeight);
        expect(result?.left).toBe(20);
        expect(result?.width).toBe(350);
    });

    test("caps maxScrollHeight to maxHeight and available vertical bounds", () => {
        const result = computeDropdownPlacement({
            anchor: { x: 16, y: 100, width: 320, height: 44 },
            hostSize: { width: 390, height: 320 },
            safeInsets: { top: 10, bottom: 20, left: 0, right: 0 },
            itemCount: 20,
            hasDivider: true,
            maxHeight: 280,
        });
        expect(result).not.toBeNull();
        expect(result?.flippedAbove).toBe(false);
        // bottomLimit = 320 - 20 - 10 = 290; belowTop = 100 + 44 + 6 = 150 -> availableBelow = 140
        expect(result?.top).toBe(150);
        expect(result?.maxScrollHeight).toBe(140 - DROPDOWN_OUTER_PADDING * 2);
    });

    test("accounts for divider height when computing ideal menu height", () => {
        const withoutDivider = computeDropdownPlacement({
            anchor: { x: 20, y: 100, width: 300, height: 44 },
            hostSize: { width: 390, height: 844 },
            itemCount: 3,
            hasDivider: false,
        });
        const withDivider = computeDropdownPlacement({
            anchor: { x: 20, y: 100, width: 300, height: 44 },
            hostSize: { width: 390, height: 844 },
            itemCount: 3,
            hasDivider: true,
        });
        expect(withoutDivider).not.toBeNull();
        expect(withDivider).not.toBeNull();
        expect((withDivider?.maxScrollHeight ?? 0) - (withoutDivider?.maxScrollHeight ?? 0)).toBe(
            DROPDOWN_DIVIDER_HEIGHT,
        );
    });

    test("clamps horizontally and vertically inside hostSize minus safeInsets", () => {
        const result = computeDropdownPlacement({
            anchor: { x: 260, y: 4, width: 220, height: 44 },
            hostSize: { width: 390, height: 844 },
            safeInsets: { top: 44, bottom: 34, left: 16, right: 16 },
            itemCount: 3,
            edgeInset: 10,
        });
        expect(result).not.toBeNull();
        // safeRight = 390 - 16 - 10 = 364 -> left clamped to 364 - 220 = 144
        expect(result?.left).toBe(144);
        expect((result?.left ?? 0) + (result?.width ?? 0)).toBeLessThanOrEqual(364);
        // topLimit = 44 + 10 = 54; anchor.y + height + gap = 54
        expect(result?.top).toBeGreaterThanOrEqual(54);
    });

    test("clamps over-wide anchor width to host safe width", () => {
        const result = computeDropdownPlacement({
            anchor: { x: -20, y: 120, width: 500, height: 44 },
            hostSize: { width: 320, height: 600 },
            safeInsets: { top: 0, bottom: 0, left: 10, right: 10 },
            itemCount: 2,
            edgeInset: 10,
        });
        expect(result).not.toBeNull();
        // safeLeft = 20, safeRight = 300 -> maxAllowedWidth = 280
        expect(result?.width).toBe(280);
        expect(result?.left).toBe(20);
    });

    test("computes centered iPad pageSheet coordinates relative to the sheet host", () => {
        // iPad 1366x1024 landscape, centered 540x620 pageSheet at (413, 202)
        const hostInWindow = { x: 413, y: 202, width: 540, height: 620 };
        const triggerInWindow = { x: 433, y: 362, width: 500, height: 44 };
        const relativeAnchor = toHostRelativeRect(triggerInWindow, hostInWindow);
        expect(relativeAnchor).toEqual({ x: 20, y: 160, width: 500, height: 44 });

        const placement = computeDropdownPlacement({
            anchor: relativeAnchor ?? { x: 0, y: 0, width: 0, height: 0 },
            hostSize: { width: hostInWindow.width, height: hostInWindow.height },
            safeInsets: { top: 0, bottom: 0, left: 0, right: 0 },
            itemCount: 5,
        });
        expect(placement).not.toBeNull();
        expect(placement?.flippedAbove).toBe(false);
        expect(placement?.left).toBe(20);
        expect(placement?.top).toBe(160 + 44 + 6);
        expect(placement?.width).toBe(500);
    });

    test("right-aligns end-aligned menus to compact icon triggers and clamps within safe bounds", () => {
        const result = computeDropdownPlacement({
            anchor: { x: 336, y: 54, width: 40, height: 40 },
            hostSize: { width: 390, height: 844 },
            safeInsets: { top: 44, bottom: 34, left: 0, right: 0 },
            itemCount: 3,
            minWidth: 216,
            maxWidth: 264,
            align: "end",
        });
        expect(result).not.toBeNull();
        expect(result?.width).toBe(216);
        expect(result?.left).toBe(336 + 40 - 216);
        expect(result?.top).toBe(54 + 40 + 6);
        expect(result?.flippedAbove).toBe(false);
    });

    test("returns null for zero, negative, or non-finite rects and empty menus", () => {
        expect(
            computeDropdownPlacement({
                anchor: { x: 10, y: 10, width: 0, height: 44 },
                hostSize: { width: 390, height: 844 },
                itemCount: 3,
            }),
        ).toBeNull();

        expect(
            computeDropdownPlacement({
                anchor: { x: Number.NaN, y: 10, width: 200, height: 44 },
                hostSize: { width: 390, height: 844 },
                itemCount: 3,
            }),
        ).toBeNull();

        expect(
            computeDropdownPlacement({
                anchor: { x: 10, y: 10, width: 200, height: 44 },
                hostSize: { width: 0, height: 844 },
                itemCount: 3,
            }),
        ).toBeNull();

        expect(
            computeDropdownPlacement({
                anchor: { x: 10, y: 10, width: 200, height: 44 },
                hostSize: { width: 390, height: Number.POSITIVE_INFINITY },
                itemCount: 3,
            }),
        ).toBeNull();

        expect(
            computeDropdownPlacement({
                anchor: { x: 10, y: 10, width: 200, height: 44 },
                hostSize: { width: 390, height: 844 },
                itemCount: 0,
            }),
        ).toBeNull();

        expect(
            toHostRelativeRect(
                { x: 0, y: 0, width: 0, height: 44 },
                { x: 0, y: 0, width: 390, height: 844 },
            ),
        ).toBeNull();
    });
});
