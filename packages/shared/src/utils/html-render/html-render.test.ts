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
