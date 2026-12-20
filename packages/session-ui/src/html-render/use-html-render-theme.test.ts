import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { HOST_CONTEXT_CHANGED_METHOD, type HtmlRenderTheme } from "@taskflow/shared";
import { useHtmlRenderTheme } from "./use-html-render-theme";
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
    document.documentElement.removeAttribute("style");
    document.documentElement.removeAttribute("class");
    document.documentElement.removeAttribute("data-theme");
});

describe("useHtmlRenderTheme", () => {
    test("reads root CSS variables and data-theme and updates when root style changes", async () => {
        document.documentElement.dataset.theme = "dark";
        document.documentElement.style.setProperty("--background", "#101010");

        const seen: HtmlRenderTheme[] = [];
        function Probe() {
            const theme = useHtmlRenderTheme();
            useLayoutEffect(() => {
                seen.push(theme);
            }, [theme]);
            return null;
        }

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        await act(async () => {
            root.render(createElement(Probe));
        });

        expect(seen.at(-1)?.appearance).toBe("dark");
        expect(seen.at(-1)?.variables["--background"]).toBe("#101010");

        await act(async () => {
            document.documentElement.dataset.theme = "light";
            document.documentElement.style.setProperty("--background", "#f5f5f5");
            await Promise.resolve();
        });

        expect(seen.at(-1)?.appearance).toBe("light");
        expect(seen.at(-1)?.variables["--background"]).toBe("#f5f5f5");
    });

    test("HtmlRenderDocument posts host-context-changed on theme change without changing src", async () => {
        document.documentElement.dataset.theme = "dark";
        document.documentElement.style.setProperty("--background", "#101010");

        const posted: { message: unknown; targetOrigin: string }[] = [];

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        await act(async () => {
            root.render(
                createElement(HtmlRenderDocument, {
                    src: "http://127.0.0.1:4000/api/media/tok/page.html",
                    title: "Theme test",
                    containScroll: true,
                }),
            );
        });

        const frame = container.querySelector<HTMLIFrameElement>('iframe[title="Theme test"]');
        if (!frame) throw new Error("expected iframe");
        const initialSrc = frame.getAttribute("src");
        expect(initialSrc).toContain("http://127.0.0.1:4000/api/media/tok/page.html#theme=");
        expect(initialSrc).toContain("contain-scroll");

        const fakeWindow = {
            postMessage(message: unknown, targetOrigin: string) {
                posted.push({ message, targetOrigin });
            },
        };
        Object.defineProperty(frame, "contentWindow", {
            value: fakeWindow,
            configurable: true,
        });

        await act(async () => {
            document.documentElement.dataset.theme = "light";
            document.documentElement.style.setProperty("--background", "#ffffff");
            await Promise.resolve();
        });

        expect(frame.getAttribute("src")).toBe(initialSrc);
        expect(posted.length).toBeGreaterThanOrEqual(1);
        const last = posted.at(-1);
        expect(last?.targetOrigin).toBe("*");
        const message = last?.message as {
            jsonrpc?: string;
            method?: string;
            params?: { theme?: string; styles?: { variables?: Record<string, string> } };
        };
        expect(message.jsonrpc).toBe("2.0");
        expect(message.method).toBe(HOST_CONTEXT_CHANGED_METHOD);
        expect(message.params?.theme).toBe("light");
        expect(message.params?.styles?.variables?.["--background"]).toBe("#ffffff");
    });
});
