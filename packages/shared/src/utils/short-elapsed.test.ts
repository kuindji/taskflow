import { expect, test } from "bun:test";

import { shortElapsed } from "./short-elapsed";

test("shortElapsed", () => {
    const now = new Date("2026-12-23T12:00:00.000Z");
    const ago = (seconds: number) =>
        shortElapsed(new Date(now.getTime() - seconds * 1000).toISOString(), now);
    expect(ago(59)).toBe("now");
    expect(ago(60)).toBe("1m");
    expect(ago(59 * 60)).toBe("59m");
    expect(ago(60 * 60)).toBe("1h");
    expect(ago(24 * 3600 - 1)).toBe("23h");
    expect(ago(24 * 3600)).toBe("1d");
    expect(ago(-300)).toBe("now");
});
