import { describe, expect, test } from "bun:test";
import { lightenPage } from "../light-page";

const DATA = "QUJD".repeat(4000);
const urlFor = ({ offset, length }: { offset: number; length: number }, mimeType: string) =>
    `/m/${offset}/${length}/${mimeType}`;

describe("lightenPage", () => {
    test("replaces media in attributes and CSS, with the place of each in the file", () => {
        const html =
            `<img src="data:image/png;base64,${DATA}">` +
            `<div data-walk='data:image/jpeg;base64,${DATA}' style="background:url(&quot;data:image/webp;base64,${DATA}&quot;)">` +
            `<style>a{background:url( data:image/gif;base64,${DATA})}</style>`;
        const places: string[] = [];
        const light = lightenPage(html, (part, mimeType) => {
            places.push(html.slice(part.offset, part.offset + part.length));
            return urlFor(part, mimeType);
        });
        expect(places).toEqual([DATA, DATA, DATA, DATA]);
        expect(light).not.toContain("data:image");
        expect(light).toMatch(
            /^<img src="\/m\/\d+\/16000\/image\/png"><div data-walk='\/m\/\d+\/16000\/image\/jpeg'/,
        );
    });

    test.each([
        ["small media", `<img src="data:image/png;base64,QUJD">`],
        ["an SVG", `<img src="data:image/svg+xml;base64,${DATA}">`],
        ["a download link", `<a download href="data:image/png;base64,${DATA}">Save</a>`],
        ["text about it", `<p>data:image/png;base64,${DATA}</p>`],
        ["a font", `<style>@font-face{src:url(data:font/woff2;base64,${DATA})}</style>`],
        [
            "a page that reads pixels",
            `<img src="data:image/png;base64,${DATA}"><script>c.getImageData(0,0,1,1)</script>`,
        ],
        ["percent-encoded data", `<img src="data:image/png;base64,${DATA}%2BQUJD">`],
        ["data a script adds to", `<script>const a="data:image/png;base64,${DATA}" + b</script>`],
        [
            "a page that names a pixel read in brackets",
            `<img src="data:image/png;base64,${DATA}"><script>c["getImageData"](0,0,1,1)</script>`,
        ],
        [
            "a page with a script from elsewhere",
            `<img src="data:image/png;base64,${DATA}"><script async src="https://cdn.example/x.js"></script>`,
        ],
        [
            "a page that imports a module from elsewhere",
            `<img src="data:image/png;base64,${DATA}"><script type="module">import * as cv from "https://cdn.example/x.js"</script>`,
        ],
        [
            "a page with a base address",
            `<base href="https://other.example/"><img src="data:image/png;base64,${DATA}">`,
        ],
        [
            "a page with a script behind a quoted bracket",
            `<img src="data:image/png;base64,${DATA}"><script data-a="b > c" src="https://cdn.example/x.js"></script>`,
        ],
        [
            "a page with an import map",
            `<img src="data:image/png;base64,${DATA}"><script type="importmap">{"imports":{"cv":"https://x.example/cv.mjs"}}</script>`,
        ],
        [
            "broken lines that look like a srcset",
            `<img src="data:image/png;base64,${DATA}\n1w+${DATA}">`,
        ],
        ["data broken into lines", `<img src="data:image/png;base64,${DATA}\n${DATA}">`],
        [
            "a page that draws with WebGL",
            `<img src="data:image/png;base64,${DATA}"><script>c.getContext("webgl2")</script>`,
        ],
    ])("leaves %s alone", (_name, html) => {
        expect(lightenPage(html, urlFor)).toBe(html);
    });
});
