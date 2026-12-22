import { describe, expect, test } from "bun:test";

import { formatSdkContextUsage, pickSdkContextUsage } from "./sdk-context-usage";

describe("formatSdkContextUsage", () => {
    test("is null until the agent reports its context", () => {
        expect(formatSdkContextUsage(undefined)).toBeNull();
        expect(formatSdkContextUsage({ contextWindowTokens: 200_000 })).toBeNull();
        expect(formatSdkContextUsage({ contextTokens: 0 })).toBeNull();
    });

    test("shows the used size alone while the limit is unknown", () => {
        expect(formatSdkContextUsage({ contextTokens: 850 })).toBe("850");
        expect(formatSdkContextUsage({ contextTokens: 42_300 })).toBe("42k");
    });

    test("shows the limit and share once known", () => {
        expect(formatSdkContextUsage({ contextTokens: 42_300, contextWindowTokens: 200_000 })).toBe(
            "42k / 200k (21%)",
        );
        expect(
            formatSdkContextUsage({ contextTokens: 999_600, contextWindowTokens: 1_000_000 }),
        ).toBe("1M / 1M (100%)");
    });
});

test("pickSdkContextUsage keeps only the context fields", () => {
    expect(
        pickSdkContextUsage({ contextTokens: 5, contextWindowTokens: 10, inputTokens: 1 } as {
            contextTokens: number;
        }),
    ).toEqual({ contextTokens: 5, contextWindowTokens: 10 });
    expect(pickSdkContextUsage(undefined)).toEqual({});
});
