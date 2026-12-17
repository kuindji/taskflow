import { describe, expect, test } from "bun:test";

import { webLinkUrl } from "./web-link";

describe("webLinkUrl", () => {
    test("http and https links open", () => {
        expect(webLinkUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
        expect(webLinkUrl("HTTP://example.com")).toBe("HTTP://example.com");
        expect(webLinkUrl("  https://example.com  ")).toBe("https://example.com");
    });
    test("other schemes, relative paths and junk don't", () => {
        expect(webLinkUrl("javascript:alert(1)")).toBeNull();
        expect(webLinkUrl("file:///etc/passwd")).toBeNull();
        expect(webLinkUrl("taskflow://pair?host=x&code=y")).toBeNull();
        expect(webLinkUrl("#heading")).toBeNull();
        expect(webLinkUrl("src/app.ts")).toBeNull();
        expect(webLinkUrl("https://")).toBeNull();
    });
});
