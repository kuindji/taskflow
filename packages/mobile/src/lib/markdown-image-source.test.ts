import { describe, expect, test } from "bun:test";

import { markdownImageItem } from "./markdown-image-source";

describe("markdownImageItem", () => {
    test("a direct https image", () => {
        const item = markdownImageItem("https://example.com/a/shot.png?x=1");
        expect(item?.kind).toBe("image");
        expect(item?.source).toEqual({ kind: "direct", uri: "https://example.com/a/shot.png?x=1" });
        expect(item?.name).toBe("shot.png");
    });

    test("an extensionless https URL is still an image", () => {
        const item = markdownImageItem("https://example.com/render");
        expect(item?.kind).toBe("image");
        expect(item?.source).toEqual({ kind: "direct", uri: "https://example.com/render" });
    });

    test("a scheme-relative URL becomes https", () => {
        expect(markdownImageItem("//cdn.example.com/x.png")?.source).toEqual({
            kind: "direct",
            uri: "https://cdn.example.com/x.png",
        });
    });

    test("an absolute file path is a file resource, decoded", () => {
        const item = markdownImageItem("</tmp/a b/shot%231.png>");
        expect(item?.source).toEqual({
            kind: "resource",
            resource: { kind: "file", path: "/tmp/a b/shot#1.png" },
        });
        expect(item?.path).toBe("/tmp/a b/shot#1.png");
        expect(item?.isSvg).toBe(false);
    });

    test("a relative path stays relative for the backend to resolve", () => {
        expect(markdownImageItem("docs/diagram.svg")).toMatchObject({
            source: { kind: "resource", resource: { kind: "file", path: "docs/diagram.svg" } },
            isSvg: true,
        });
    });

    test("blocked destinations are null", () => {
        expect(markdownImageItem("javascript:alert(1)")).toBeNull();
        expect(markdownImageItem("~/secret.png")).toBeNull();
        expect(markdownImageItem("#frag")).toBeNull();
        expect(markdownImageItem("")).toBeNull();
    });

    test("blob: URLs mean nothing on the phone", () => {
        expect(markdownImageItem("blob:https://example.com/0c4f")).toBeNull();
    });

    test("data: only renders as the image type it declares", () => {
        expect(markdownImageItem("data:image/png;base64,iVBORw0KGgo=")).toMatchObject({
            kind: "image",
            source: { kind: "direct", uri: "data:image/png;base64,iVBORw0KGgo=" },
        });
        expect(markdownImageItem("data:text/html;base64,PHNjcmlwdD4=")).toBeNull();
        expect(markdownImageItem("data:,hello")).toBeNull();
    });
});
