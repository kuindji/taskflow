import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { HTML_RENDER_CONTAIN_SCROLL_FRAGMENT } from "@taskflow/shared";
import { HtmlRenderDocument } from "./HtmlRenderDocument";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

interface HappyDomWindow {
    happyDOM?: {
        settings?: {
            fetch?: {
                interceptor: {
                    beforeAsyncRequest?: (opts: {
                        window: { Response: typeof Response };
                    }) => Promise<Response>;
                } | null;
            };
        };
    };
}

function setIframeFetchStub(enabled: boolean) {
    const fetchSettings = (window as unknown as HappyDomWindow).happyDOM?.settings?.fetch;
    if (!fetchSettings) return;
    fetchSettings.interceptor = enabled
        ? {
              beforeAsyncRequest: async ({ window: win }) =>
                  new win.Response("<!doctype html>", {
                      status: 200,
                      headers: { "Content-Type": "text/html" },
                  }),
          }
        : null;
}

beforeEach(() => {
    setIframeFetchStub(true);
});

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    setIframeFetchStub(false);
    document.body.innerHTML = "";
});

describe("HtmlRenderDocument", () => {
    test("inline frame src includes contain-scroll and dialog frame src omits it", async () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        await act(async () => {
            root.render(
                <>
                    <HtmlRenderDocument
                        src="http://127.0.0.1:4000/api/media/tok/inline.html"
                        title="Inline page"
                        containScroll
                    />
                    <HtmlRenderDocument
                        src="http://127.0.0.1:4000/api/media/tok/dialog.html?fullscreen="
                        title="Dialog page"
                        onUnhandledEscape={() => {}}
                    />
                </>,
            );
        });

        const inlineFrame = container.querySelector<HTMLIFrameElement>(
            'iframe[title="Inline page"]',
        );
        const dialogFrame = container.querySelector<HTMLIFrameElement>(
            'iframe[title="Dialog page"]',
        );
        expect(inlineFrame).not.toBeNull();
        expect(dialogFrame).not.toBeNull();

        expect(inlineFrame?.getAttribute("src")).toContain(HTML_RENDER_CONTAIN_SCROLL_FRAGMENT);
        expect(inlineFrame?.getAttribute("loading")).toBe("lazy");
        expect(inlineFrame?.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
        expect(inlineFrame?.getAttribute("allow")).toBe("fullscreen");

        expect(dialogFrame?.getAttribute("src")).not.toContain("contain-scroll");
        expect(dialogFrame?.getAttribute("loading")).toBe("eager");
        expect(dialogFrame?.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
        expect(dialogFrame?.getAttribute("allow")).toBe("fullscreen");
    });
});
