import { describe, expect, test } from "bun:test";
import { aggregateDisplayStatus, displaySessionStatus } from "./display-status";

describe("displaySessionStatus", () => {
    test("an SDK session with pending requests shows input", () => {
        expect(displaySessionStatus("attention", "sdk", 1)).toBe("input");
        expect(displaySessionStatus(undefined, "sdk", 2)).toBe("input");
    });

    test("a CLI session keeps its status whatever the count", () => {
        expect(displaySessionStatus("attention", "cli", 1)).toBe("attention");
    });

    test("an SDK session with nothing pending keeps its status", () => {
        expect(displaySessionStatus("attention", "sdk", 0)).toBe("attention");
        expect(displaySessionStatus(undefined, "sdk", 0)).toBeUndefined();
    });
});

describe("aggregateDisplayStatus", () => {
    test("input outranks everything", () => {
        expect(aggregateDisplayStatus(["working", "input", "attention"])).toBe("input");
    });

    test("attention outranks working and initializing", () => {
        expect(aggregateDisplayStatus(["working", "attention", "initializing"])).toBe("attention");
    });

    test("working outranks initializing", () => {
        expect(aggregateDisplayStatus(["initializing", undefined, "working"])).toBe("working");
    });

    test("nothing yields undefined", () => {
        expect(aggregateDisplayStatus([])).toBeUndefined();
        expect(aggregateDisplayStatus([undefined])).toBeUndefined();
    });
});
