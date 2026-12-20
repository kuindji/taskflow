import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    HTML_RENDER_ESCAPE_SCRIPT,
    HTML_RENDER_PAGE_CSP,
    htmlRenderThemeFromCssVariables,
    injectHtmlRenderBootstrap,
} from "@taskflow/shared";

const executable = process.env.TASKFLOW_TEST_CHROME ?? "";
if (!executable) {
    console.info("Skipping html-render-escape.browser.test.ts: TASKFLOW_TEST_CHROME is unset");
}
const browserTest = executable ? test : test.skip;

const BASELINE = {
    dark: htmlRenderThemeFromCssVariables({}, "dark"),
    light: htmlRenderThemeFromCssVariables({}, "light"),
};

const ESCAPE_PAGE =
    injectHtmlRenderBootstrap(
        `<!doctype html><html><body><script>
      parent.postMessage("Preview loaded", "*");
      document.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || document.body.dataset.escaped) return;
        event.preventDefault();
        document.body.dataset.escaped = "true";
        parent.postMessage("Preview handled Escape", "*");
      });
    </script></body></html>`,
        BASELINE,
    ) + HTML_RENDER_ESCAPE_SCRIPT;

const SCROLL_PAGE = injectHtmlRenderBootstrap(
    `<!doctype html><html><head><style>
  .fill { height: 1400px; }
  .panel { height: 200px; overflow: auto; }
  .card { height: 100px; overflow: hidden; }
  .gap { height: 600px; }
  .card .gap { height: 300px; }
</style></head><body>
  <nav id="top">Index</nav>
  <div class="fill"></div>
  <div class="panel" id="panel"><div class="gap"></div>
    <div class="card" id="card"><div class="gap"></div><p id="deep">Deep</p></div>
  </div>
<script>
  addEventListener("message", function(event) {
    if (event.data?.type !== "scroll-into-view") return;
    document.getElementById(event.data.id).scrollIntoView({ block: "nearest" });
    parent.postMessage({
      type: "scrolled",
      id: event.data.id,
      card: document.getElementById("card").scrollTop,
      panel: document.getElementById("panel").scrollTop,
      page: document.scrollingElement.scrollTop,
    }, "*");
  });
</script></body></html>`,
    BASELINE,
);

interface CdpResponse {
    id?: number;
    result?: Record<string, unknown>;
    error?: { message?: string };
}

class CdpClient {
    private nextId = 1;
    private readonly pending = new Map<
        number,
        { resolve: (value: Record<string, unknown>) => void; reject: (err: Error) => void }
    >();

    constructor(private readonly ws: WebSocket) {
        ws.addEventListener("message", (event) => {
            const payload = JSON.parse(String(event.data)) as CdpResponse;
            if (payload.id === undefined) return;
            const waiter = this.pending.get(payload.id);
            if (!waiter) return;
            this.pending.delete(payload.id);
            if (payload.error) {
                waiter.reject(new Error(payload.error.message ?? "CDP error"));
            } else {
                waiter.resolve(payload.result ?? {});
            }
        });
    }

    send(
        method: string,
        params: Record<string, unknown> = {},
        sessionId?: string,
    ): Promise<Record<string, unknown>> {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.ws.send(
                JSON.stringify({
                    id,
                    method,
                    params,
                    ...(sessionId ? { sessionId } : {}),
                }),
            );
        });
    }

    close() {
        this.ws.close();
    }
}

async function waitFor<T>(
    fn: () => Promise<T>,
    predicate: (value: T) => boolean,
    timeoutMs = 8000,
): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    let last: T;
    for (;;) {
        last = await fn();
        if (predicate(last)) return last;
        if (Date.now() >= deadline) {
            throw new Error(`Timed out waiting for condition; last value: ${JSON.stringify(last)}`);
        }
        await Bun.sleep(50);
    }
}

async function waitForDevToolsPort(userDataDir: string, timeoutMs = 8000): Promise<string> {
    const portFile = join(userDataDir, "DevToolsActivePort");
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const raw = (await readFile(portFile, "utf8")).trim();
            const lines = raw.split(/\r?\n/).filter(Boolean);
            if (lines.length >= 2) {
                return `ws://127.0.0.1:${lines[0]}${lines[1]}`;
            }
        } catch {
            // File not written yet.
        }
        await Bun.sleep(50);
    }
    throw new Error("Timed out waiting for Chrome DevToolsActivePort");
}

async function buildHostBundle(): Promise<string> {
    const virtualEntry = join(import.meta.dir, "__html-render-escape-host-entry__.tsx");
    const source = `import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { HtmlRenderDocument } from "./HtmlRenderDocument";

declare global {
    interface Window {
        __escapeState?: { loaded: boolean; handledEscape: boolean; closed: boolean; activeTag: string };
        __scrollState?: {
            contentHeight: number | null;
            frameHeight: number;
            scrolled: Record<string, { id: string; card: number; panel: number; page: number }>;
            scrollerTop: () => number;
            scrollToBottom: () => number;
            trigger: (id: string) => void;
        };
    }
}

function EscapeHarness() {
    const [open, setOpen] = useState(true);
    const frameRef = useRef<HTMLIFrameElement>(null);

    useEffect(() => {
        window.__escapeState = {
            loaded: false,
            handledEscape: false,
            closed: false,
            activeTag: "",
        };
        const onMessage = (event: MessageEvent) => {
            if (event.data === "Preview loaded" && window.__escapeState) {
                window.__escapeState.loaded = true;
            }
            if (event.data === "Preview handled Escape" && window.__escapeState) {
                window.__escapeState.handledEscape = true;
            }
        };
        window.addEventListener("message", onMessage);
        frameRef.current?.focus();
        return () => window.removeEventListener("message", onMessage);
    }, []);

    useEffect(() => {
        if (!open && window.__escapeState) {
            window.__escapeState.closed = true;
        }
    }, [open]);

    if (!open) return <div id="closed">closed</div>;
    return (
        <div role="dialog" style={{ width: 600, height: 400 }}>
            <HtmlRenderDocument
                frameRef={frameRef}
                src="/page/escape.html?fullscreen="
                title="Report"
                className="block size-full"
                onUnhandledEscape={() => setOpen(false)}
            />
        </div>
    );
}

function ScrollHarness() {
    const frameRef = useRef<HTMLIFrameElement>(null);
    const scrollerRef = useRef<HTMLDivElement>(null);
    const [height, setHeight] = useState<number>(300);

    useEffect(() => {
        const scrolled: Record<string, { id: string; card: number; panel: number; page: number }> = {};
        window.__scrollState = {
            contentHeight: null,
            frameHeight: 300,
            scrolled,
            scrollerTop: () => scrollerRef.current?.scrollTop ?? -1,
            scrollToBottom: () => {
                const el = scrollerRef.current;
                if (!el) return -1;
                el.scrollTop = el.scrollHeight;
                return el.scrollTop;
            },
            trigger: (id: string) => {
                frameRef.current?.contentWindow?.postMessage({ type: "scroll-into-view", id }, "*");
            },
        };
        const onMessage = (event: MessageEvent) => {
            if (event.data?.type === "scrolled") {
                scrolled[event.data.id] = event.data;
            }
        };
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, []);

    useEffect(() => {
        if (window.__scrollState) {
            window.__scrollState.frameHeight = frameRef.current?.getBoundingClientRect().height ?? 0;
        }
    }, [height]);

    return (
        <div
            ref={scrollerRef}
            id="host-scroller"
            style={{ height: 400, overflow: "auto", width: 728 }}>
            <div style={{ height: 600 }} />
            <div style={{ height }}>
                <HtmlRenderDocument
                    frameRef={frameRef}
                    src="/page/scroll.html"
                    title="Index"
                    containScroll
                    className="block size-full"
                    onContentHeight={(next) => {
                        setHeight(next);
                        if (window.__scrollState) window.__scrollState.contentHeight = next;
                    }}
                />
            </div>
            <div style={{ height: 100 }} />
        </div>
    );
}

const mode = new URLSearchParams(location.search).get("mode");
const root = createRoot(document.getElementById("root")!);
root.render(mode === "contain-scroll" ? <ScrollHarness /> : <EscapeHarness />);
`;

    const build = await Bun.build({
        entrypoints: [virtualEntry],
        files: {
            [virtualEntry]: source,
        },
        target: "browser",
        format: "esm",
        minify: false,
    });
    if (!build.success) {
        throw new Error(`Failed to build host bundle: ${build.logs.map(String).join("\n")}`);
    }
    const output = build.outputs[0];
    if (!output) throw new Error("Bun.build produced no output");
    return output.text();
}

async function withBrowserHarness(
    run: (ctx: {
        baseUrl: string;
        openTab: (path: string) => Promise<{
            sessionId: string;
            evaluate: <T>(expression: string) => Promise<T>;
            pressEscape: () => Promise<void>;
        }>;
    }) => Promise<void>,
) {
    const workDir = await mkdtemp(join(tmpdir(), "hr-escape-test-"));
    const userDataDir = join(workDir, "profile");
    const hostJs = await buildHostBundle();
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
            const url = new URL(req.url);
            if (url.pathname === "/") {
                return new Response(
                    `<!doctype html><html><head><meta charset="utf-8"><style>
                      .block { display: block; }
                      .size-full { width: 100%; height: 100%; }
                      .border-0 { border: 0; }
                    </style></head><body><div id="root"></div><script type="module" src="/host.js"></script></body></html>`,
                    { headers: { "Content-Type": "text/html; charset=utf-8" } },
                );
            }
            if (url.pathname === "/host.js") {
                return new Response(hostJs, {
                    headers: { "Content-Type": "application/javascript; charset=utf-8" },
                });
            }
            if (url.pathname === "/page/escape.html") {
                return new Response(ESCAPE_PAGE, {
                    headers: {
                        "Content-Type": "text/html; charset=utf-8",
                        "Content-Security-Policy": HTML_RENDER_PAGE_CSP,
                    },
                });
            }
            if (url.pathname === "/page/scroll.html") {
                return new Response(SCROLL_PAGE, {
                    headers: {
                        "Content-Type": "text/html; charset=utf-8",
                        "Content-Security-Policy": HTML_RENDER_PAGE_CSP,
                    },
                });
            }
            return new Response("Not found", { status: 404 });
        },
    });

    const proc = Bun.spawn(
        [
            executable,
            "--headless",
            "--no-sandbox",
            "--disable-gpu",
            "--disable-extensions",
            "--no-first-run",
            "--no-default-browser-check",
            "--remote-debugging-port=0",
            `--user-data-dir=${userDataDir}`,
            "about:blank",
        ],
        { stdout: "ignore", stderr: "pipe" },
    );

    let cdp: CdpClient | null = null;
    try {
        const wsUrl = await waitForDevToolsPort(userDataDir);
        const ws = await new Promise<WebSocket>((resolve, reject) => {
            const socket = new WebSocket(wsUrl);
            socket.addEventListener("open", () => resolve(socket), { once: true });
            socket.addEventListener("error", () => reject(new Error("CDP WebSocket failed")), {
                once: true,
            });
        });
        const client = new CdpClient(ws);
        cdp = client;
        const baseUrl = `http://127.0.0.1:${server.port}`;

        await run({
            baseUrl,
            async openTab(path: string) {
                const { targetId } = (await client.send("Target.createTarget", {
                    url: `${baseUrl}${path}`,
                })) as { targetId: string };
                const { sessionId } = (await client.send("Target.attachToTarget", {
                    targetId,
                    flatten: true,
                })) as { sessionId: string };
                await client.send("Page.enable", {}, sessionId);
                await client.send("Runtime.enable", {}, sessionId);
                const evaluate = async <T>(expression: string): Promise<T> => {
                    const res = (await client.send(
                        "Runtime.evaluate",
                        { expression, returnByValue: true, awaitPromise: true },
                        sessionId,
                    )) as {
                        result?: { value?: T };
                        exceptionDetails?: { text?: string };
                    };
                    if (res.exceptionDetails) {
                        throw new Error(res.exceptionDetails.text ?? "Evaluation error");
                    }
                    return res.result?.value as T;
                };
                const pressEscape = async () => {
                    await client.send(
                        "Input.dispatchKeyEvent",
                        {
                            type: "rawKeyDown",
                            key: "Escape",
                            code: "Escape",
                            windowsVirtualKeyCode: 27,
                            nativeVirtualKeyCode: 27,
                        },
                        sessionId,
                    );
                    await client.send(
                        "Input.dispatchKeyEvent",
                        {
                            type: "keyUp",
                            key: "Escape",
                            code: "Escape",
                            windowsVirtualKeyCode: 27,
                            nativeVirtualKeyCode: 27,
                        },
                        sessionId,
                    );
                };
                return { sessionId, evaluate, pressEscape };
            },
        });
    } finally {
        cdp?.close();
        proc.kill();
        await proc.exited;
        await server.stop(true);
        await rm(workDir, { recursive: true, force: true });
    }
}

describe("HtmlRenderDocument real browser bridge", () => {
    browserTest(
        "handled Escape keeps dialog open, unhandled Escape closes it, and contain-scroll keeps host scrollTop",
        async () => {
            await withBrowserHarness(async ({ openTab }) => {
                // 1. Escape handling in dialog mode
                const escapeTab = await openTab("/?mode=escape");
                await waitFor(
                    () =>
                        escapeTab.evaluate<{
                            loaded: boolean;
                            handledEscape: boolean;
                            closed: boolean;
                        } | null>("window.__escapeState ?? null"),
                    (state) => state?.loaded === true,
                );
                const isFocused = await escapeTab.evaluate<boolean>(
                    "document.activeElement === document.querySelector('iframe[title=\"Report\"]')",
                );
                expect(isFocused).toBe(true);

                // First Escape is handled by the page itself -> dialog stays open.
                await escapeTab.pressEscape();
                const afterFirst = await waitFor(
                    () =>
                        escapeTab.evaluate<{
                            loaded: boolean;
                            handledEscape: boolean;
                            closed: boolean;
                        }>("window.__escapeState"),
                    (state) => state.handledEscape,
                );
                expect(afterFirst.closed).toBe(false);

                // Second Escape is unhandled -> reaches bridge and closes dialog.
                await escapeTab.pressEscape();
                const afterSecond = await waitFor(
                    () =>
                        escapeTab.evaluate<{
                            loaded: boolean;
                            handledEscape: boolean;
                            closed: boolean;
                        }>("window.__escapeState"),
                    (state) => state.closed,
                );
                expect(afterSecond.closed).toBe(true);

                // 2. Inline contain-scroll handling
                const scrollTab = await openTab("/?mode=contain-scroll");
                await waitFor(
                    () =>
                        scrollTab.evaluate<{
                            contentHeight: number | null;
                            frameHeight: number;
                        } | null>(
                            "window.__scrollState ? { contentHeight: window.__scrollState.contentHeight, frameHeight: window.__scrollState.frameHeight } : null",
                        ),
                    (state) => (state?.frameHeight ?? 0) > 1400,
                );

                const initialScrollTop = await scrollTab.evaluate<number>(
                    "window.__scrollState.scrollToBottom()",
                );
                expect(initialScrollTop).toBeGreaterThan(0);

                await scrollTab.evaluate('window.__scrollState.trigger("deep")');
                const deep = await waitFor(
                    () =>
                        scrollTab.evaluate<{
                            id: string;
                            card: number;
                            panel: number;
                            page: number;
                        } | null>('window.__scrollState.scrolled["deep"] ?? null'),
                    (val) => val !== null,
                );
                expect(deep?.card).toBeGreaterThan(0);
                expect(deep?.panel).toBeGreaterThan(0);
                expect(await scrollTab.evaluate<number>("window.__scrollState.scrollerTop()")).toBe(
                    initialScrollTop,
                );

                await scrollTab.evaluate('window.__scrollState.trigger("top")');
                await waitFor(
                    () =>
                        scrollTab.evaluate<unknown>('window.__scrollState.scrolled["top"] ?? null'),
                    (val) => val !== null,
                );
                expect(await scrollTab.evaluate<number>("window.__scrollState.scrollerTop()")).toBe(
                    initialScrollTop,
                );
            });
        },
        30_000,
    );
});
