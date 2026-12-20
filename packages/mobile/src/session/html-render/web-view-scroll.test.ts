import { describe, expect, test } from "bun:test";

import { webViewScrollProps } from "./web-view-scroll";

describe("webViewScrollProps", () => {
    test("nested with no overflow disables WebView scrolling so vertical drags scroll the chat", () => {
        expect(webViewScrollProps(true, { x: false, y: false })).toEqual({
            scrollEnabled: false,
            nestedScrollEnabled: false,
            bounces: false,
            showsVerticalScrollIndicator: false,
            showsHorizontalScrollIndicator: false,
        });
    });

    test("nested with vertical overflow enables scrolling and nested scroll", () => {
        expect(webViewScrollProps(true, { x: false, y: true })).toEqual({
            scrollEnabled: true,
            nestedScrollEnabled: true,
            bounces: false,
            showsVerticalScrollIndicator: false,
            showsHorizontalScrollIndicator: false,
        });
    });

    test("nested with only horizontal overflow enables scroll without nested vertical scroll", () => {
        expect(webViewScrollProps(true, { x: true, y: false })).toEqual({
            scrollEnabled: true,
            nestedScrollEnabled: false,
            bounces: false,
            showsVerticalScrollIndicator: false,
            showsHorizontalScrollIndicator: false,
        });
    });

    test("full screen (not nested) enables scroll, bounces, and scroll indicators", () => {
        expect(webViewScrollProps(false, { x: false, y: false })).toEqual({
            scrollEnabled: true,
            nestedScrollEnabled: false,
            bounces: true,
            showsVerticalScrollIndicator: true,
            showsHorizontalScrollIndicator: true,
        });
    });
});
