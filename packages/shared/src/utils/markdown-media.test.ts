import { describe, expect, test } from "bun:test";
import { classifyMarkdownMediaSource, isMediaLinkTarget } from "./markdown-media";

describe("classifyMarkdownMediaSource", () => {
    test("a percent-encoded # stays part of the name", () => {
        expect(classifyMarkdownMediaSource("</tmp/a b/shot%231.png>")).toEqual({
            kind: "file",
            path: "/tmp/a b/shot#1.png",
            fragment: "",
        });
    });

    test("a real fragment stays a fragment", () => {
        expect(classifyMarkdownMediaSource("</tmp/a.png#x>")).toEqual({
            kind: "file",
            path: "/tmp/a.png",
            fragment: "#x",
        });
    });

    test("a query is stripped and %3F stays literal", () => {
        expect(classifyMarkdownMediaSource("/tmp/what%3F.png?v=2")).toEqual({
            kind: "file",
            path: "/tmp/what?.png",
            fragment: "",
        });
    });

    test("a literal % does not stop the escapes beside it decoding", () => {
        expect(classifyMarkdownMediaSource("</tmp/100% done/shot%231%3F.png#view>")).toEqual({
            kind: "file",
            path: "/tmp/100% done/shot#1?.png",
            fragment: "#view",
        });
        expect(classifyMarkdownMediaSource("file:///tmp/100%25/%C3%A9.png").kind).toBe("file");
    });

    test("an escaped colon names a relative file, not a scheme", () => {
        expect(classifyMarkdownMediaSource("img%3Av2.png")).toEqual({
            kind: "file",
            path: "img:v2.png",
            fragment: "",
        });
    });

    test("file URLs are decoded", () => {
        expect(classifyMarkdownMediaSource("file:///tmp/%C3%A9.png")).toEqual({
            kind: "file",
            path: "/tmp/é.png",
            fragment: "",
        });
        expect(classifyMarkdownMediaSource("file:///C:/x/y.png#f")).toEqual({
            kind: "file",
            path: "C:/x/y.png",
            fragment: "#f",
        });
    });

    test("file URLs naming another host are blocked", () => {
        expect(classifyMarkdownMediaSource("file://server/share/a.png").kind).toBe("blocked");
        expect(classifyMarkdownMediaSource("file://localhost/tmp/a.png").kind).toBe("file");
    });

    test("Windows paths are files; UNC paths are blocked", () => {
        expect(classifyMarkdownMediaSource("C:\\x\\y.png")).toEqual({
            kind: "file",
            path: "C:\\x\\y.png",
            fragment: "",
        });
        expect(classifyMarkdownMediaSource("\\\\server\\share\\a.png").kind).toBe("blocked");
    });

    test("relative paths stay relative", () => {
        expect(classifyMarkdownMediaSource("img/a.png")).toEqual({
            kind: "file",
            path: "img/a.png",
            fragment: "",
        });
        expect(classifyMarkdownMediaSource("./a b.png")).toEqual({
            kind: "file",
            path: "./a b.png",
            fragment: "",
        });
    });

    test("direct sources", () => {
        expect(classifyMarkdownMediaSource("https://x.test/a.png")).toEqual({
            kind: "direct",
            uri: "https://x.test/a.png",
        });
        expect(classifyMarkdownMediaSource("//cdn.test/a.png")).toEqual({
            kind: "direct",
            uri: "https://cdn.test/a.png",
        });
        expect(classifyMarkdownMediaSource("data:image/png;base64,AA").kind).toBe("direct");
        expect(classifyMarkdownMediaSource("blob:https://x/1").kind).toBe("direct");
    });

    test("blocked sources", () => {
        for (const src of [
            "~/a.png",
            "~\\a.png",
            "javascript:x",
            "mailto:a@b",
            "#x",
            "?x",
            "",
            "  ",
        ]) {
            expect(classifyMarkdownMediaSource(src).kind).toBe("blocked");
        }
    });
});

describe("isMediaLinkTarget", () => {
    test("media files and URLs", () => {
        expect(isMediaLinkTarget("/tmp/a.png")).toBe(true);
        expect(isMediaLinkTarget("clip.mp4")).toBe(true);
        expect(isMediaLinkTarget("https://x.test/a.mp3?x=1")).toBe(true);
        expect(isMediaLinkTarget("/tmp/shot%231.png")).toBe(true);
    });

    test("other links", () => {
        expect(isMediaLinkTarget("data:text/plain,notes.png")).toBe(false);
        expect(isMediaLinkTarget("/tmp/a.txt")).toBe(false);
        expect(isMediaLinkTarget("https://x.test/page")).toBe(false);
        expect(isMediaLinkTarget("~/a.png")).toBe(false);
        expect(isMediaLinkTarget("/tmp/report.pdf")).toBe(false);
    });
});
