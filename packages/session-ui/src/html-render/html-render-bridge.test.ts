import { describe, expect, test } from "bun:test";
import {
    KEY_DOWN_METHOD,
    OPEN_IMAGE_METHOD,
    OPEN_LINK_METHOD,
    SIZE_CHANGED_METHOD,
    htmlRenderResult,
} from "@taskflow/shared";
import { htmlRenderBridgeAction } from "./html-render-bridge";

const SIZE_MSG = {
    jsonrpc: "2.0",
    method: SIZE_CHANGED_METHOD,
    params: { height: 420 },
};

const LINK_MSG = {
    jsonrpc: "2.0",
    id: "link-1",
    method: OPEN_LINK_METHOD,
    params: { url: "https://example.com/docs" },
};

const JS_LINK_MSG = {
    jsonrpc: "2.0",
    id: "link-2",
    method: OPEN_LINK_METHOD,
    params: { url: "javascript:alert(1)" },
};

const IMAGE_MSG = {
    jsonrpc: "2.0",
    method: OPEN_IMAGE_METHOD,
    params: {
        src: "data:image/png;base64,iVBORw0KGgo=",
        name: "Chart",
    },
};

const ESCAPE_MSG = {
    jsonrpc: "2.0",
    method: KEY_DOWN_METHOD,
    params: { key: "Escape", code: "Escape" },
};

const KEY_K_MSG = {
    jsonrpc: "2.0",
    method: KEY_DOWN_METHOD,
    params: { key: "k", code: "KeyK" },
};

const KEY_ENTER_MSG = {
    jsonrpc: "2.0",
    method: KEY_DOWN_METHOD,
    params: { key: "Enter", code: "Enter" },
};

describe("htmlRenderBridgeAction", () => {
    test("returns height for a size message from the frame even when unfocused", () => {
        expect(
            htmlRenderBridgeAction(SIZE_MSG, {
                fromFrame: true,
                frameFocused: false,
                userActivated: false,
                imageOpen: false,
            }),
        ).toEqual({ kind: "height", height: 420 });
    });

    test("ignores size messages from another window", () => {
        expect(
            htmlRenderBridgeAction(SIZE_MSG, {
                fromFrame: false,
                frameFocused: true,
                userActivated: true,
                imageOpen: false,
            }),
        ).toEqual({ kind: "ignore" });
    });

    test("open-link requires frame focus and user activation", () => {
        expect(
            htmlRenderBridgeAction(LINK_MSG, {
                fromFrame: true,
                frameFocused: false,
                userActivated: true,
                imageOpen: false,
            }),
        ).toEqual({ kind: "ignore" });

        expect(
            htmlRenderBridgeAction(LINK_MSG, {
                fromFrame: true,
                frameFocused: true,
                userActivated: false,
                imageOpen: false,
            }),
        ).toEqual({ kind: "ignore" });

        expect(
            htmlRenderBridgeAction(LINK_MSG, {
                fromFrame: true,
                frameFocused: true,
                userActivated: true,
                imageOpen: false,
            }),
        ).toEqual({
            kind: "open-link",
            url: "https://example.com/docs",
            reply: htmlRenderResult("link-1"),
        });
    });

    test("ignores javascript: links even when focused and activated", () => {
        expect(
            htmlRenderBridgeAction(JS_LINK_MSG, {
                fromFrame: true,
                frameFocused: true,
                userActivated: true,
                imageOpen: false,
            }),
        ).toEqual({ kind: "ignore" });
    });

    test("open-image follows the same focus and activation rules", () => {
        expect(
            htmlRenderBridgeAction(IMAGE_MSG, {
                fromFrame: true,
                frameFocused: false,
                userActivated: true,
                imageOpen: false,
            }),
        ).toEqual({ kind: "ignore" });

        expect(
            htmlRenderBridgeAction(IMAGE_MSG, {
                fromFrame: true,
                frameFocused: true,
                userActivated: false,
                imageOpen: false,
            }),
        ).toEqual({ kind: "ignore" });

        expect(
            htmlRenderBridgeAction(IMAGE_MSG, {
                fromFrame: true,
                frameFocused: true,
                userActivated: true,
                imageOpen: false,
            }),
        ).toEqual({
            kind: "open-image",
            src: "data:image/png;base64,iVBORw0KGgo=",
            name: "Chart",
        });
    });

    test("Escape from focused frame without user activation returns escape", () => {
        expect(
            htmlRenderBridgeAction(ESCAPE_MSG, {
                fromFrame: true,
                frameFocused: true,
                userActivated: false,
                imageOpen: false,
            }),
        ).toEqual({ kind: "escape" });
    });

    test("ignores Escape from unfocused frame or while image viewer is open", () => {
        expect(
            htmlRenderBridgeAction(ESCAPE_MSG, {
                fromFrame: true,
                frameFocused: false,
                userActivated: true,
                imageOpen: false,
            }),
        ).toEqual({ kind: "ignore" });

        expect(
            htmlRenderBridgeAction(ESCAPE_MSG, {
                fromFrame: true,
                frameFocused: true,
                userActivated: false,
                imageOpen: true,
            }),
        ).toEqual({ kind: "ignore" });
    });

    test("ignores keydown for k or Enter", () => {
        for (const msg of [KEY_K_MSG, KEY_ENTER_MSG]) {
            expect(
                htmlRenderBridgeAction(msg, {
                    fromFrame: true,
                    frameFocused: true,
                    userActivated: true,
                    imageOpen: false,
                }),
            ).toEqual({ kind: "ignore" });
        }
    });
});
