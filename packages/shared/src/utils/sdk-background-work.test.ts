import { expect, test } from "bun:test";
import { formatBackgroundWork, withoutDevServers } from "./sdk-background-work";

test("names what a chat waits for", () => {
    expect(formatBackgroundWork(undefined)).toBeNull();
    expect(formatBackgroundWork({ commands: 0, other: 0 })).toBeNull();
    expect(formatBackgroundWork({ commands: 1, other: 0 })).toBe(
        "Waiting for 1 background command",
    );
    expect(formatBackgroundWork({ commands: 0, other: 2 })).toBe("Waiting for 2 background tasks");
    expect(formatBackgroundWork({ commands: 1, other: 1 })).toBe("Waiting for 2 background tasks");
});

test("a dev server takes one command off, never more than there are", () => {
    expect(withoutDevServers({ commands: 2, other: 1 }, 1)).toEqual({ commands: 1, other: 1 });
    expect(withoutDevServers({ commands: 1, other: 1 }, 3)).toEqual({ commands: 0, other: 1 });
});
