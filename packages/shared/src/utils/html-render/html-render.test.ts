import { describe, expect, test } from "bun:test";
import { mediaResourceKey } from "../../index";
import {
    clampHtmlRenderHeight,
    readHtmlRenderReference,
    htmlRenderFrameHeight,
    createHtmlRenderHeightFollower,
    isHtmlRenderToolName,
    isHtmlPreviewToolName,
} from "./reference";

const render = { renderId: "abc-1", title: "Chart", height: 400 };
describe("html render references", () => {
    test("clamps and rounds heights", () => {
        expect([10, 5000, 333.6].map(clampHtmlRenderHeight)).toEqual([80, 2000, 334]);
    });
    test("validates references and measured heights", () => {
        expect(readHtmlRenderReference({ ...render, title: "  Chart " })).toEqual(render);
        for (const renderId of ["../x", "A", "", "a".repeat(65)])
            expect(readHtmlRenderReference({ ...render, renderId })).toBeNull();
        expect(readHtmlRenderReference({ ...render, title: "" })?.title).toBe("HTML");
        for (const heights of [
            [],
            Array.from({ length: 25 }, () => [320, 300]),
            [[0, 300]],
            [[320, NaN]],
            [
                [320, 300],
                [0, 500],
            ],
            [
                [320, 300],
                [640, NaN],
            ],
        ])
            expect(readHtmlRenderReference({ ...render, heights })?.heights).toBeUndefined();
        expect(
            readHtmlRenderReference({
                ...render,
                heights: [
                    [640, 300],
                    [320, 500],
                ],
            })?.heights,
        ).toEqual([
            [320, 500],
            [640, 300],
        ]);
        expect(readHtmlRenderReference({ ...render, heights: [[320, 5000]] })?.heights).toEqual([
            [320, 2000],
        ]);
    });
    test("fits responsive pages using neighboring measurements and the agent cap", () => {
        expect(htmlRenderFrameHeight(render, 500)).toBe(400);
        const responsive = {
            ...render,
            heights: [
                [320, 900],
                [640, 300],
            ] as [number, number][],
        };
        expect([500, 300].map((w) => htmlRenderFrameHeight(responsive, w))).toEqual([900, 900]);
        expect(
            htmlRenderFrameHeight(
                {
                    ...render,
                    heights: [
                        [320, 900],
                        [728, 500],
                    ],
                },
                320,
            ),
        ).toBe(400);
        expect(htmlRenderFrameHeight(render, 500, 50000)).toBe(20000);
        expect(
            [1143, 1144, 1145, 1300].map((w) =>
                htmlRenderFrameHeight(
                    {
                        ...render,
                        height: 600,
                        heights: [
                            [728, 350],
                            [1000, 700],
                            [1144, 250],
                        ],
                    },
                    w,
                ),
            ),
        ).toEqual([700, 250, 250, 250]);
    });
    test("holds a rapid feedback loop but permits slow changes", () => {
        for (const interval of [100, 400]) {
            const follow = createHtmlRenderHeightFollower();
            expect([100, 200, 100, 200, 100, 200].map((h, i) => follow(h, i * interval))).toEqual([
                100, 200, 100, 200, 100, 200,
            ]);
            expect(follow(150, 6 * interval)).toBe(interval === 100 ? 200 : 150);
        }
    });
    test("recognizes only Taskflow tool names", () => {
        for (const [name, read] of [
            ["html_render", isHtmlRenderToolName],
            ["html_preview", isHtmlPreviewToolName],
        ] as const) {
            for (const prefix of ["", "mcp__taskflow__", "taskflow/", "taskflow_", "taskflow."])
                expect(read(prefix + name)).toBe(true);
            expect(read("mcp__other__" + name)).toBe(false);
            expect(read(name + "_x")).toBe(false);
        }
        expect(mediaResourceKey("s1", { kind: "html-render", renderId: "r1" })).toBe(
            '["s1","html-render","r1"]',
        );
    });
});

import { HTML_RENDER_THEME_GUIDE, HTML_RENDER_LAYOUT_GUIDE } from "./constants";
import {
    htmlRenderThemeFromCssVariables,
    htmlRenderThemeFragment,
    htmlRenderThemeMessage,
} from "./theme";
import { injectHtmlRenderBootstrap } from "./bootstrap";
import {
    readHtmlRenderContentHeight,
    readHtmlRenderLinkRequest,
    readHtmlRenderImageRequest,
    readHtmlRenderEscape,
    htmlRenderResult,
} from "./protocol";
import { bootstrap } from "./assets.generated";
import {
    bundledThemes,
    DEFAULT_THEME_ID,
    deriveTheme,
    mixColors,
    contrastRatio,
    parseCssColor,
} from "../../index";
const defaultRecord = bundledThemes.find((t) => t.id === DEFAULT_THEME_ID);
if (!defaultRecord) throw new Error("Default theme missing");
const defaults = deriveTheme(defaultRecord.source).css;
const vars = {
    ...defaults,
    "--background": "#000000",
    "--foreground": "#ffffff",
    "--accent": "#111111",
};
const baseline = {
    dark: htmlRenderThemeFromCssVariables(vars, "dark"),
    light: htmlRenderThemeFromCssVariables(vars, "light"),
};
const notification = (method: string, params: unknown) => ({ jsonrpc: "2.0", method, params });

describe("html render theme and bridge", () => {
    test("keeps pinned guides verbatim", () => {
        expect(HTML_RENDER_THEME_GUIDE).toBe(
            "Use theme CSS variables on :root, not fixed colors: --background, --foreground, --muted, --card, --popover, --secondary, --border, --ring, --primary, --accent, --destructive, --warning, --success, --info, --code-background (most have a matching -foreground; accent, destructive, and warning also have -surface), --chart-1 to --chart-6, --radius, --font-sans, --font-mono. The base sheet sets background, text, and font.",
        );
        expect(HTML_RENDER_LAYOUT_GUIDE).toBe(
            "Frame width is reply width (728px desktop, ~360px phones), on the thread background. Leave html, body, and the outer element with no background color, no outer card, border, banner title, or side padding. This wins over any rule that sets a page background. Taskflow adds an overridable 8px html gutter for selection rings and shadows. Use fluid widths; wrap wide tables in overflow-x:auto divs. A box that needs its own background gets 16px padding and var(--radius) corners. Give charts fixed pixel heights. Let content set height; vh or height:100% on html/body is rejected or loops.",
        );
    });
    test("maps every guide token, pushes contrast, derives surfaces and code colours", () => {
        const v = baseline.dark.variables;
        for (const key of [
            "--background",
            "--foreground",
            "--muted",
            "--muted-foreground",
            "--card",
            "--card-foreground",
            "--popover",
            "--popover-foreground",
            "--secondary",
            "--secondary-foreground",
            "--border",
            "--input",
            "--ring",
            "--primary",
            "--primary-foreground",
            "--accent",
            "--accent-foreground",
            "--accent-surface",
            "--accent-surface-foreground",
            "--destructive",
            "--destructive-foreground",
            "--destructive-surface",
            "--warning",
            "--warning-foreground",
            "--warning-surface",
            "--success",
            "--success-foreground",
            "--info",
            "--info-foreground",
            "--code-background",
            "--code-foreground",
            "--chart-1",
            "--chart-2",
            "--chart-3",
            "--chart-4",
            "--chart-5",
            "--chart-6",
            "--radius",
            "--font-sans",
            "--font-mono",
        ])
            expect(v[key]).toBeDefined();
        expect(v["--background"]).toBe("#000000");
        expect(v["--accent"]).not.toBe("#111111");
        expect(contrastRatio(v["--accent"], v["--background"])).toBeGreaterThanOrEqual(3);
        expect(v["--accent-surface"]).toBe(mixColors(v["--accent"], v["--background"], 0.15));
        expect(v["--accent-surface-foreground"]).toBe(v["--foreground"]);
        expect(v["--destructive-surface"]).toBe(
            mixColors(v["--destructive"], v["--background"], 0.14),
        );
        expect(v["--warning-surface"]).toBe(mixColors(v["--warning"], v["--background"], 0.14));
        expect(v["--chart-6"]).toBe("#a3e635");
        expect(baseline.light.variables["--chart-6"]).toBe("#65a30d");
        expect(v["--code-background"]).toBe(v["--card"]);
        const flat = htmlRenderThemeFromCssVariables(
            { ...vars, "--card": "#282828", "--background": "#282828", "--foreground": "#ebdbb2" },
            "dark",
        ).variables;
        expect(flat["--code-background"]).toBe("#343330");
        expect(flat["--code-foreground"]).toBe("#ebdbb2");
    });
    test("normalizes CSS Color 4, composites alpha, and falls back without changing the shared parser", () => {
        const v = htmlRenderThemeFromCssVariables(
            {
                ...vars,
                "--card": "hsl(0 100% 50%)",
                "--border": "oklch(0 0 0)",
                "--input": "rgb(255 255 255 / 50%)",
                "--warning": "not-a-colour",
            },
            "dark",
        ).variables;
        expect(v["--card"]).toBe("#ff0000");
        expect(v["--border"]).toBe("#000000");
        expect(v["--input"]).toBe("#808080");
        expect(v["--warning"]).toBe(defaults["--warning"]);
        expect(parseCssColor("oklch(0 0 0)")).toBeNull();
        const alpha = htmlRenderThemeFromCssVariables(
            { "--background": "rgb(255 255 255 / 50%)", "--card": "rgb(0 0 0 / 50%)" },
            "dark",
        ).variables;
        expect(alpha["--background"]).toBe(mixColors("#ffffff", defaults["--background"], 0.5));
        expect(alpha["--card"]).toBe(mixColors("#000000", alpha["--background"], 0.5));
        expect(
            htmlRenderThemeFromCssVariables({ "--background": "invalid" }, "dark").variables[
                "--background"
            ],
        ).toBe(defaults["--background"]);
    });
    test("serializes initial and live themes", () => {
        expect(
            JSON.parse(decodeURIComponent(htmlRenderThemeFragment(baseline.dark).slice(7))),
        ).toEqual(baseline.dark);
        expect(htmlRenderThemeMessage(baseline.dark)).toEqual({
            jsonrpc: "2.0",
            method: "ui/notifications/host-context-changed",
            params: { theme: "dark", styles: { variables: baseline.dark.variables } },
        });
        expect(bootstrap).toContain("taskflow-theme");
        expect(bootstrap).not.toContain("t3-");
    });
    test("validates bridge messages", () => {
        for (const url of ["https://x.y", "http://x.y"])
            expect(
                readHtmlRenderLinkRequest({ ...notification("ui/open-link", { url }), id: 1 }),
            ).toEqual({ id: 1, url });
        for (const url of ["javascript:alert(1)", "file:///etc/passwd"])
            expect(
                readHtmlRenderLinkRequest({ ...notification("ui/open-link", { url }), id: 1 }),
            ).toBeUndefined();
        expect(
            readHtmlRenderImageRequest(
                notification("taskflow/notifications/open-image", {
                    src: "data:image/png;base64,AA",
                    name: " Chart ",
                }),
            ),
        ).toEqual({ src: "data:image/png;base64,AA", name: "Chart" });
        for (const src of [
            "https://x.y/a.png",
            "http://192.168.1.2/a.png",
            "data:;base64,AA",
            "data:application/octet-stream;base64,AA",
            "data:text/html,<p>",
        ])
            expect(
                readHtmlRenderImageRequest(
                    notification("taskflow/notifications/open-image", { src }),
                ),
            ).toBeUndefined();
        const pageUrl = "https://mac.ts.net/api/media/a.b/page.html#theme=x";
        const open = (src: string) =>
            readHtmlRenderImageRequest(
                notification("taskflow/notifications/open-image", { src }),
                pageUrl,
            );
        const own = "https://mac.ts.net/api/media/c.d/image.png?part";
        expect(open(own)).toEqual({ src: own, name: "Image" });
        for (const src of [
            "https://x.y/api/media/c.d/image.png",
            "http://mac.ts.net/api/media/c.d/image.png",
            "https://mac.ts.net/api/settings",
            "/api/media/c.d/image.png",
        ])
            expect(open(src)).toBeUndefined();
        expect(
            readHtmlRenderEscape(
                notification("taskflow/notifications/keydown", { key: "Escape", code: "Escape" }),
            ),
        ).toBe(true);
        expect(
            readHtmlRenderEscape(notification("taskflow/notifications/keydown", { key: "Escape" })),
        ).toBe(false);
        expect(
            readHtmlRenderEscape(
                notification("taskflow/notifications/keydown", { key: "a", code: "KeyA" }),
            ),
        ).toBe(false);
        expect(
            readHtmlRenderContentHeight(
                notification("ui/notifications/size-changed", { height: 123 }),
            ),
        ).toBe(123);
        expect(
            readHtmlRenderContentHeight(
                notification("ui/notifications/size-changed", { height: NaN }),
            ),
        ).toBeUndefined();
        expect(htmlRenderResult(1)).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    });
});

describe("bootstrap injection", () => {
    test("inserts ahead of author styles and supplies both baseline appearances", () => {
        const html =
            "<!doctype html><html><head><style>:root{--background:red}</style></head><body>x</body></html>";
        const out = injectHtmlRenderBootstrap(html, baseline);
        expect(out.indexOf('<style id="taskflow-theme">')).toBeGreaterThan(out.indexOf("<head>"));
        expect(out.indexOf('<style id="taskflow-theme">')).toBeLessThan(
            out.indexOf(":root{--background:red}"),
        );
        expect(out).toContain('<meta charset="utf-8">');
        expect(out).toContain('name="viewport"');
        expect(out).toContain(":root{color-scheme:dark;");
        expect(out).toContain("@media (prefers-color-scheme: light)");
    });
    test("preserves existing metadata and skips inert markup", () => {
        const fragment =
            '<meta charset="utf-8"><meta data-if="a<b" name="viewport" content="width=device-width"><p>hi</p>';
        const out = injectHtmlRenderBootstrap(fragment, baseline);
        expect(out.startsWith("<!doctype html><head>")).toBe(true);
        expect(out.match(/charset/g)).toHaveLength(1);
        expect(out.match(/name="viewport"/g)).toHaveLength(1);
        expect(out.endsWith("<p>hi</p>")).toBe(true);
        for (const prefix of [
            "<!-- <head> -->",
            '<script>"<head>"</script>',
            "<!-->",
            "<!--->",
            "<!-- x --!>",
            "<template><head></head></template>",
        ]) {
            const html = prefix + "<html><head></head><body>x</body></html>";
            expect(
                injectHtmlRenderBootstrap(html, baseline).indexOf('<meta charset="utf-8">'),
            ).toBe(html.indexOf("<html><head>") + "<html><head>".length);
        }
        expect(injectHtmlRenderBootstrap("<html><body>x</body></html>", baseline)).toStartWith(
            "<html><head>",
        );
        expect(
            injectHtmlRenderBootstrap(" ".repeat(4096) + '<meta charset="utf-8">', baseline).match(
                /charset/g,
            ),
        ).toHaveLength(2);
    });
});

test("non-finite parsed colours fall back to the matching default token", () => {
    for (const value of ["rgb(255 0 0 / foo)", "rgb(1e999 0 0)", "rgb(foo 0 0)"]) {
        const theme = htmlRenderThemeFromCssVariables({ ...vars, "--card": value }, "dark");
        expect(theme.variables["--card"]).toBe(defaults["--card"]);
    }
    expect(
        htmlRenderThemeFromCssVariables({ "--background": "rgb(255 0 0 / foo)" }, "dark").variables[
            "--background"
        ],
    ).toBe(defaults["--background"]);
});

test("bootstrap skips head and html text inside quoted attributes", () => {
    for (const attr of [
        "title='The <head> element'",
        'title="The <head> element"',
        "title='<html><head>'",
        "title='<script><head>'",
    ]) {
        const html = `<!doctype html><html><body><p ${attr}>Hello</p></body></html>`;
        const output = injectHtmlRenderBootstrap(html, baseline);
        expect(output).toStartWith('<!doctype html><html><head><meta charset="utf-8">');
        expect(output).toContain(`<p ${attr}>Hello</p>`);
        expect(output).toContain("</head><body>");
    }
});

test("a dangling alpha separator uses the default token", () => {
    for (const foreground of ["rgb(0 0 0 /)", "rgb(0 0 0 /   )"]) {
        const theme = htmlRenderThemeFromCssVariables(
            { ...vars, "--foreground": foreground },
            "dark",
        );
        expect(theme.variables["--foreground"]).toBe(defaults["--foreground"]);
    }
});

test("missing CSS alpha composites as zero", () => {
    for (const value of [
        "rgb(255 0 0 / none)",
        "hsl(0 100% 50% / none)",
        "oklch(0.6 0.2 30 / none)",
    ]) {
        const theme = htmlRenderThemeFromCssVariables(
            { ...vars, "--background": "#ffffff", "--card": value },
            "light",
        );
        expect(theme.variables["--card"]).toBe("#ffffff");
    }
    expect(
        htmlRenderThemeFromCssVariables({ "--background": "rgb(255 0 0 / none)" }, "dark")
            .variables["--background"],
    ).toBe(defaults["--background"]);
});
