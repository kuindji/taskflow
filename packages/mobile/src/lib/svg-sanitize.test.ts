import { describe, expect, test } from "bun:test";

import { sanitizeSvg, svgViewport } from "./svg-sanitize";

function svg(body: string): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${body}</svg>`;
}

describe("sanitizeSvg", () => {
    test("keeps a plain drawing", () => {
        const out = sanitizeSvg(svg('<rect x="1" y="1" width="8" height="8" fill="red"/>'));
        expect(out).toContain("<rect");
        expect(out).toContain('fill="red"');
        expect(out).toContain("</svg>");
    });

    test("drops script elements with their content, in any case and with whitespace", () => {
        const out = sanitizeSvg(
            svg('<script>fetch("https://x")</script><SCRIPT type="a" >alert(1)</ SCRIPT ><rect/>'),
        );
        expect(out).not.toMatch(/script/i);
        expect(out).not.toContain("fetch");
        expect(out).not.toContain("alert");
        expect(out).toContain("<rect");
    });

    test("drops image elements, self-closing or not, and foreignObject with nested content", () => {
        const out = sanitizeSvg(
            svg(
                '<image href="https://evil.example/x.png"/>' +
                    "<image xlink:href='https://evil.example/y.png' ></image>" +
                    "<foreignObject><div><foreignObject>x</foreignObject><img src='https://a'/></div></foreignObject>" +
                    "<circle r='2'/>",
            ),
        );
        expect(out).not.toContain("evil.example");
        expect(out).not.toMatch(/image/i);
        expect(out).not.toMatch(/foreignObject/i);
        expect(out).not.toContain("https://a");
        expect(out).toContain("<circle");
    });

    test("never emits markup characters from a malformed tag", () => {
        const out = sanitizeSvg(svg('<scr<script>alert(1)</script>ipt "x"=1 a<b="c"/>'));
        expect(out).not.toMatch(/<\/?script/i);
        expect(out).not.toMatch(/<[^>]*</);
        expect(out?.endsWith("</svg>")).toBe(true);
    });

    test("drops on* attributes", () => {
        const out = sanitizeSvg(
            '<svg onload="alert(1)" ONCLICK = \'x()\' viewBox="0 0 1 1"><rect onmouseover=go() /></svg>',
        );
        expect(out).not.toMatch(/on(load|click|mouseover)/i);
        expect(out).not.toContain("alert");
        expect(out).toContain('viewBox="0 0 1 1"');
    });

    test("drops external href and xlink:href, keeps # refs", () => {
        const out = sanitizeSvg(
            svg(
                '<defs><g id="a"/></defs>' +
                    '<use href="#a"/>' +
                    "<use xlink:href = '#a'/>" +
                    '<use href="https://evil.example/s.svg#a"/>' +
                    '<a XLINK:HREF="javascript:alert(1)"><text>t</text></a>' +
                    '<use href="&#104;ttps://evil.example/e.svg#a"/>',
            ),
        );
        expect(out).not.toContain("evil.example");
        expect(out).not.toContain("javascript");
        expect(out).toContain('href="#a"');
        expect(out).toContain('xlink:href="#a"');
    });

    test("an entity-encoded # still counts as a local ref", () => {
        const out = sanitizeSvg(svg('<use href="&#35;a"/>'));
        expect(out).toContain('href="#a"');
    });

    test("replaces external url(...) in attributes, keeps url(#...)", () => {
        const out = sanitizeSvg(
            svg(
                '<rect fill="url(https://evil.example/p.svg#g)" stroke="url( \'#grad\' )"/>' +
                    "<rect style=\"fill: URL('//evil.example/x'); stroke: url(#ok)\"/>" +
                    '<rect filter="url(http://evil.example/f' +
                    '"/>',
            ),
        );
        expect(out).not.toContain("evil.example");
        expect(out).toContain("url( '#grad' )");
        expect(out).toContain("url(#ok)");
    });

    test("sanitises <style> text: external url(...) and @import", () => {
        const out = sanitizeSvg(
            svg(
                '<style>@import url(https://evil.example/a.css); .a{fill:url(#g)} .b{background:url("https://evil.example/b.png")}</style>' +
                    "<style><![CDATA[ .c{fill:url(https://evil.example/c)} ]]></style>",
            ),
        );
        expect(out).not.toContain("evil.example");
        expect(out).not.toContain("@import");
        expect(out).toContain("url(#g)");
    });

    test("drops CSS that hides a reference behind escapes", () => {
        const out = sanitizeSvg(
            svg(
                "<style>.a{fill:u\\72l(https://evil.example/x)}</style><rect style='fill:\\75rl(https://evil.example/y)'/>",
            ),
        );
        expect(out).not.toContain("evil.example");
    });

    test("drops animations that would set an href", () => {
        const out = sanitizeSvg(
            svg(
                '<use href="#a"><set attributeName="xlink:href" to="https://evil.example/x"/></use>',
            ),
        );
        expect(out).not.toContain("evil.example");
        expect(out).toContain('href="#a"');
    });

    test("drops a DOCTYPE with its internal subset, comments and processing instructions", () => {
        const out = sanitizeSvg(
            '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "https://evil.example/e">]>' +
                "<!-- <script>x</script> -->" +
                svg("<text>&amp;</text>"),
        );
        expect(out).not.toContain("evil.example");
        expect(out).not.toContain("DOCTYPE");
        expect(out?.startsWith("<svg")).toBe(true);
        expect(out).toContain("&amp;");
    });

    test("closes a truncated document and ignores content after the root", () => {
        expect(sanitizeSvg('<svg viewBox="0 0 1 1"><g><rect/>')).toBe(
            '<svg viewBox="0 0 1 1"><g><rect/></g></svg>',
        );
        expect(sanitizeSvg("<svg></svg><script>x</script>")).toBe("<svg></svg>");
    });

    test("null without an <svg> root", () => {
        expect(sanitizeSvg("<html><body>hi</body></html>")).toBeNull();
        expect(sanitizeSvg("not xml at all")).toBeNull();
        expect(sanitizeSvg("<svgfoo></svgfoo>")).toBeNull();
    });

    test("accepts a namespaced svg root", () => {
        expect(
            sanitizeSvg('<svg:svg xmlns:svg="http://www.w3.org/2000/svg"></svg:svg>'),
        ).not.toBeNull();
    });

    test("over 1 MiB of UTF-8 is null", () => {
        const pad = "é".repeat(524_288); // 2 bytes each: exactly 1 MiB of padding
        expect(sanitizeSvg(svg(`<text>${pad}</text>`))).toBeNull();
        expect(sanitizeSvg(svg(`<text>${"a".repeat(1000)}</text>`))).not.toBeNull();
    });
});

describe("svgViewport", () => {
    test("width and height without a viewBox: that size, and a viewBox added so it scales", () => {
        const result = svgViewport(
            '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect/></svg>',
        );
        expect(result?.width).toBe(120);
        expect(result?.height).toBe(80);
        expect(result?.xml).toContain('viewBox="0 0 120 80"');
    });

    test("a viewBox alone gives the size; an existing viewBox is kept", () => {
        const result = svgViewport('<svg viewBox="0 0 40 10"><rect/></svg>');
        expect(result).toMatchObject({ width: 40, height: 10 });
        expect(result?.xml.match(/viewBox/g)?.length).toBe(1);
    });

    test("px units count; percentages and missing sizes fall back to 300×150", () => {
        expect(svgViewport('<svg width="64px" height="32px"></svg>')).toMatchObject({
            width: 64,
            height: 32,
        });
        expect(svgViewport('<svg width="100%"></svg>')).toMatchObject({ width: 300, height: 150 });
    });

    test("no svg root → null", () => {
        expect(svgViewport("<div></div>")).toBeNull();
    });
});

describe("svgViewport replacement", () => {
    test("$ patterns in the root tag stay literal", () => {
        const xml = '<svg width="10" height="10" data-x="$\'$&"><rect/></svg>';
        expect(svgViewport(xml)?.xml).toBe(
            '<svg viewBox="0 0 10 10" width="10" height="10" data-x="$\'$&"><rect/></svg>',
        );
    });
});
