import { describe, expect, test } from "bun:test";
import { savedModeLaunch } from "./saved-session-mode";

describe("savedModeLaunch", () => {
    test("an item saved before modes existed stays CLI", () => {
        expect(savedModeLaunch(undefined, "claude")).toEqual({ mode: "cli" });
    });

    test("a chosen mode is launched, and SDK gives way when the options rule it out", () => {
        expect(savedModeLaunch("cli", "claude")).toEqual({ mode: "cli" });
        expect(savedModeLaunch("sdk", "claude")).toEqual({ mode: "sdk", cliFallback: true });
    });

    test("Default leaves the choice to the machine", () => {
        expect(savedModeLaunch("default", "claude")).toEqual({ useDefaultSessionMode: true });
    });

    test.each(["sdk", "default"] as const)("%s is CLI for Pi and shells", (saved) => {
        expect(savedModeLaunch(saved, "pi")).toEqual({ mode: "cli" });
        expect(savedModeLaunch(saved, "shell")).toEqual({ mode: "cli" });
    });
});
