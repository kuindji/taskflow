import { describe, expect, test } from "bun:test";
import { domCodeToUsbHidUsage } from "../../../src/services/sim/hid-keymap";

describe("domCodeToUsbHidUsage", () => {
    test("maps letters, digits, control keys, arrows, and modifiers", () => {
        expect(domCodeToUsbHidUsage("KeyA")).toBe(0x04);
        expect(domCodeToUsbHidUsage("KeyZ")).toBe(0x1d);
        expect(domCodeToUsbHidUsage("Digit1")).toBe(0x1e);
        expect(domCodeToUsbHidUsage("Digit0")).toBe(0x27);
        expect(domCodeToUsbHidUsage("Enter")).toBe(0x28);
        expect(domCodeToUsbHidUsage("Escape")).toBe(0x29);
        expect(domCodeToUsbHidUsage("Backspace")).toBe(0x2a);
        expect(domCodeToUsbHidUsage("Space")).toBe(0x2c);
        expect(domCodeToUsbHidUsage("ArrowUp")).toBe(0x52);
        expect(domCodeToUsbHidUsage("ShiftLeft")).toBe(0xe1);
        expect(domCodeToUsbHidUsage("MetaLeft")).toBe(0xe3);
    });

    test("returns null for unknown codes", () => {
        expect(domCodeToUsbHidUsage("Unidentified")).toBeNull();
        expect(domCodeToUsbHidUsage("")).toBeNull();
    });
});
