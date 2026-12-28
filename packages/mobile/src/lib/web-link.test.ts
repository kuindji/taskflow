import { describe, expect, test } from "bun:test";

import { MARKDOWN_LINK_RECOGNITION, webLinkUrl } from "./web-link";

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

describe("MARKDOWN_LINK_RECOGNITION", () => {
    // The renderer takes a code span only when the pattern matches all of it.
    const { source, flags } = MARKDOWN_LINK_RECOGNITION.inlineCode;
    const isLink = (code: string) => new RegExp(`^(?:${source})$`, flags).test(code);

    test("a code span that is a web URL is a link, and the tap opens it", () => {
        for (const url of [
            "https://example.com/mail/trackers.json",
            "http://localhost:3000/?a=1#b",
            "HTTPS://example.com",
            "https://example.com/search?q=release*",
        ]) {
            expect(isLink(url)).toBe(true);
            expect(webLinkUrl(url)).toBe(url);
        }
    });
    test("file references in prose and code include the path and line, dropping punctuation", () => {
        for (const path of [
            "src/app.ts",
            "src/app.js",
            "ios/AppDelegate.m",
            "scripts/build.sh",
            "logs/error.log",
            "Main.swift:12:3",
            "app.js:42",
            "README.md",
            "package.json",
            "a/b.tsx#L20",
            "/tmp/shot.PNG",
            "C:\\repo\\app.rs",
        ]) {
            expect(isLink(path)).toBe(true);
            expect(MARKDOWN_LINK_RECOGNITION.text.exec("See " + path + ".")?.[0]).toBe(path);
        }
        expect(MARKDOWN_LINK_RECOGNITION.text.test("https://example.com/src/app.ts")).toBe(false);
    });
    test("prose does not turn times, JS calls, or product names into file links", () => {
        for (const prose of [
            "Meet at 9 a.m. or 5 p.m. tomorrow",
            "Call console.log to debug",
            "Running Node.js and Next.js on bun.sh",
        ]) {
            expect(MARKDOWN_LINK_RECOGNITION.text.test(prose)).toBe(false);
        }
        for (const code of ["index.js", "AppDelegate.m", "build.sh", "error.log"]) {
            expect(isLink(code)).toBe(true);
        }
    });
    test("commands, placeholders and other schemes stay code", () => {
        for (const code of [
            "curl https://example.com",
            "https://example.com -v",
            "bun run src/app.ts",
            "https://<host>/api",
            "https://*.example.com",
            "taskflow://pair",
        ]) {
            expect(isLink(code)).toBe(false);
        }
    });
});
