// Ported from t3code (MIT): apps/server/src/htmlRender/headlessChrome.ts at 6e8a3394 (CDP pipe, capture and measurement).
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import {
    HTML_RENDER_PAGE_CSP,
    HTML_RENDER_MEASURE_WIDTHS,
    htmlRenderThemeFragment,
    type HtmlRenderTheme,
} from "@taskflow/shared";
import { startPublicProxy } from "./public-proxy";
import { HtmlRenderError, htmlRenderFailure } from "./errors";
type ConsoleMessage = { level: "log" | "info" | "warning" | "error"; text: string };
type Json = Record<string, unknown>;
const PAGE_ORIGIN = "http://taskflow-page.localhost",
    PAGE_URL = `${PAGE_ORIGIN}/page.html`;
const SETTLE =
    "document.fonts.ready.then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))";
const MEASURE =
    "(() => { const root = document.documentElement; return root.scrollHeight > root.clientHeight ? root.scrollHeight : root.getBoundingClientRect().height; })()";
const object = (v: unknown): Json => (typeof v === "object" && v !== null ? (v as Json) : {});
function text(value: unknown): string {
    const v = object(value);
    return typeof v.value === "string" ? v.value : String(v.description ?? v.value ?? v.type);
}
function clip(value: string): string {
    if (value.length <= 500) return value;
    const end = value.charCodeAt(498);
    return value.slice(0, end >= 0xd800 && end <= 0xdbff ? 498 : 499) + "…";
}

export function createNulFrameDecoder(onMessage: (raw: string) => void): (chunk: string) => void {
    const parts: string[] = [];
    return (chunk: string) => {
        let start = 0;
        let end = chunk.indexOf("\0", start);
        if (end === -1) {
            if (chunk.length > 0) parts.push(chunk);
            return;
        }
        while (end !== -1) {
            const slice = chunk.slice(start, end);
            let raw: string;
            if (parts.length > 0) {
                if (slice.length > 0) parts.push(slice);
                raw = parts.join("");
                parts.length = 0;
            } else {
                raw = slice;
            }
            onMessage(raw);
            start = end + 1;
            end = chunk.indexOf("\0", start);
        }
        if (start < chunk.length) {
            parts.push(chunk.slice(start));
        }
    };
}
interface Options {
    theme: HtmlRenderTheme;
    signal: AbortSignal;
    profileRoot?: string;
    onProxyRefused?: (host: string) => void;
}
async function withBrowser<T>(
    executable: string,
    opts: Options,
    work: (
        open: (width: number) => Promise<{
            load: (html: string) => Promise<number>;
            screenshot: (height: number) => Promise<Uint8Array>;
            messages: ConsoleMessage[];
            close: () => Promise<void>;
        }>,
    ) => Promise<T>,
): Promise<T> {
    opts.signal.throwIfAborted();
    const directory = await mkdtemp(join(opts.profileRoot ?? tmpdir(), "taskflow-html-preview-"));
    let proxy: Awaited<ReturnType<typeof startPublicProxy>> | undefined,
        child: ChildProcess | undefined;
    let exited: Promise<void> | undefined;
    const pending = new Map<number, { resolve: (v: Json) => void; reject: (e: unknown) => void }>();
    const pages = new Map<
        string,
        { frameId: string; body?: string; loaded?: () => void; messages: ConsoleMessage[] }
    >();
    let disconnected: Error | undefined,
        nextId = 0,
        stderr = "";
    const fail = (error: unknown) => {
        disconnected = htmlRenderFailure(error);
        for (const p of pending.values()) p.reject(disconnected);
        pending.clear();
    };
    const abort = () => {
        fail(opts.signal.reason);
    };
    try {
        proxy = await startPublicProxy({ onRefused: opts.onProxyRefused });
        opts.signal.throwIfAborted();
        child = spawn(
            executable,
            [
                "--headless=new",
                "--remote-debugging-pipe",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-gpu",
                "--hide-scrollbars",
                "--mute-audio",
                "--block-new-web-contents",
                `--proxy-server=socks5://127.0.0.1:${proxy.port}`,
                "--proxy-bypass-list=<-loopback>",
                "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
                ...(process.env.TASKFLOW_HTML_PREVIEW_SANDBOX === "0" ? ["--no-sandbox"] : []),
                `--user-data-dir=${join(directory, "profile")}`,
                "about:blank",
            ],
            { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] },
        );
        const browserProcess = child;
        exited = new Promise<void>((resolve) => {
            browserProcess.once("exit", () => {
                fail(
                    new HtmlRenderError(
                        "unavailable",
                        `Headless Chrome exited unexpectedly. ${stderr}`,
                    ),
                );
                resolve();
            });
            browserProcess.once("error", (error) => {
                fail(error);
                resolve();
            });
        });
        child.stderr?.on("data", (chunk) => {
            stderr = (stderr + String(chunk)).slice(-2048);
        });
        const input = child.stdio[3] as Writable,
            output = child.stdio[4] as Readable;
        input.on("error", fail);
        const post = (method: string, params: Json, sessionId?: string) => {
            if (disconnected) throw disconnected;
            const id = ++nextId;
            input.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
            return id;
        };
        const send = (method: string, params: Json, sessionId?: string): Promise<Json> =>
            new Promise((resolve, reject) => {
                if (disconnected) {
                    reject(disconnected);
                    return;
                }
                const id = nextId + 1;
                pending.set(id, { resolve, reject });
                try {
                    post(method, params, sessionId);
                } catch (e) {
                    pending.delete(id);
                    reject(htmlRenderFailure(e));
                }
            });
        output.setEncoding("utf8");
        output.on(
            "data",
            createNulFrameDecoder((raw) => {
                let msg: Json;
                try {
                    msg = object(JSON.parse(raw));
                } catch {
                    return;
                }
                if (typeof msg.id === "number") {
                    const p = pending.get(msg.id);
                    pending.delete(msg.id);
                    if (msg.error)
                        p?.reject(
                            new HtmlRenderError("unavailable", String(object(msg.error).message)),
                        );
                    else p?.resolve(object(msg.result));
                    return;
                }
                const sid = String(msg.sessionId),
                    page = pages.get(sid);
                if (!page) return;
                const params = object(msg.params);
                if (msg.method === "Page.loadEventFired") page.loaded?.();
                if (msg.method === "Fetch.requestPaused") {
                    const url = String(object(params.request).url).split("#", 1)[0],
                        requestId = params.requestId;
                    try {
                        if (url === PAGE_URL && page.body !== undefined)
                            post(
                                "Fetch.fulfillRequest",
                                {
                                    requestId,
                                    responseCode: 200,
                                    responseHeaders: [
                                        { name: "Content-Type", value: "text/html; charset=utf-8" },
                                        {
                                            name: "Content-Security-Policy",
                                            value: HTML_RENDER_PAGE_CSP,
                                        },
                                    ],
                                    body: page.body,
                                },
                                sid,
                            );
                        else if (
                            params.resourceType === "Document" &&
                            params.frameId === page.frameId
                        )
                            // A no-content response cancels navigation without replacing the
                            // already rendered document with Chrome's network-error page.
                            void send(
                                "Fetch.fulfillRequest",
                                { requestId, responseCode: 204 },
                                sid,
                            ).then(() => page.loaded?.(), fail);
                        else if (
                            params.resourceType === "Document" &&
                            params.frameId !== page.frameId &&
                            !url.startsWith(`${PAGE_ORIGIN}/`)
                        )
                            post("Fetch.continueRequest", { requestId }, sid);
                        else
                            post(
                                "Fetch.failRequest",
                                { requestId, errorReason: "AccessDenied" },
                                sid,
                            );
                    } catch (e) {
                        fail(e);
                    }
                }
                let message: ConsoleMessage | undefined;
                if (msg.method === "Runtime.consoleAPICalled") {
                    const levels: Record<string, ConsoleMessage["level"]> = {
                        log: "log",
                        debug: "log",
                        dir: "log",
                        dirxml: "log",
                        table: "log",
                        trace: "log",
                        info: "info",
                        warning: "warning",
                        error: "error",
                        assert: "error",
                    };
                    const level = levels[String(params.type)];
                    if (level && Array.isArray(params.args))
                        message = { level, text: params.args.map(text).join(" ") };
                }
                if (msg.method === "Runtime.exceptionThrown") {
                    const d = object(params.exceptionDetails);
                    message = {
                        level: "error",
                        text: String(object(d.exception).description ?? d.text),
                    };
                }
                if (msg.method === "Log.entryAdded") {
                    const e = object(params.entry);
                    if (e.level === "error" || e.level === "warning")
                        message = {
                            level: e.level,
                            text: String(e.text) + (typeof e.url === "string" ? ` ${e.url}` : ""),
                        };
                }
                if (message && page.messages.length < 20)
                    page.messages.push({
                        ...message,
                        text: clip(message.text.replaceAll(PAGE_URL, "page.html")),
                    });
            }),
        );
        output.on("end", () => fail(new HtmlRenderError("unavailable", "Chrome pipe closed")));
        opts.signal.addEventListener("abort", abort, { once: true });
        opts.signal.throwIfAborted();
        const context = await send("Target.createBrowserContext", {});
        const open = async (width: number) => {
            const target = await send("Target.createTarget", {
                url: "about:blank",
                browserContextId: context.browserContextId,
            });
            const attached = await send("Target.attachToTarget", {
                targetId: target.targetId,
                flatten: true,
            });
            const sid = String(attached.sessionId);
            const page: {
                frameId: string;
                body?: string;
                loaded?: () => void;
                messages: ConsoleMessage[];
            } = { frameId: String(target.targetId), messages: [] };
            pages.set(sid, page);
            for (const method of ["Page.enable", "Runtime.enable", "Log.enable"])
                await send(method, {}, sid);
            await send(
                "Emulation.setEmulatedMedia",
                { features: [{ name: "prefers-color-scheme", value: opts.theme.appearance }] },
                sid,
            );
            await send(
                "Page.addScriptToEvaluateOnNewDocument",
                {
                    source: "delete window.RTCPeerConnection; delete window.webkitRTCPeerConnection;",
                    runImmediately: true,
                },
                sid,
            );
            await send(
                "Fetch.enable",
                {
                    patterns: [
                        { urlPattern: `${PAGE_ORIGIN}/*` },
                        { urlPattern: "*", resourceType: "Document" },
                    ],
                },
                sid,
            );
            await send(
                "Emulation.setDeviceMetricsOverride",
                { width, height: 800, deviceScaleFactor: 1, mobile: false },
                sid,
            );
            return {
                messages: page.messages,
                async load(html: string) {
                    page.body = Buffer.from(html).toString("base64");
                    // Track the load as a pending operation too, so abort/disconnect rejects it.
                    const loadId = --loadSequence;
                    const loaded = new Promise<Json>((resolve, reject) => {
                        pending.set(loadId, { resolve, reject });
                        page.loaded = () => {
                            pending.delete(loadId);
                            resolve({});
                        };
                    });
                    void loaded.catch(() => {});
                    const navigation = await send(
                        "Page.navigate",
                        { url: PAGE_URL + htmlRenderThemeFragment(opts.theme) },
                        sid,
                    );
                    if (navigation.errorText)
                        throw new HtmlRenderError("unavailable", "The page could not be opened");
                    await loaded;
                    await send("Runtime.evaluate", { expression: SETTLE, awaitPromise: true }, sid);
                    const measured = await send(
                        "Runtime.evaluate",
                        { expression: MEASURE, returnByValue: true },
                        sid,
                    );
                    const height = object(measured.result).value;
                    if (typeof height !== "number" || !Number.isFinite(height))
                        throw new HtmlRenderError("unavailable", "Invalid page height");
                    return Math.max(0, Math.ceil(height));
                },
                async screenshot(height: number) {
                    const result = await send(
                        "Page.captureScreenshot",
                        {
                            format: "png",
                            captureBeyondViewport: true,
                            clip: { x: 0, y: 0, width, height, scale: 1 },
                        },
                        sid,
                    );
                    return new Uint8Array(Buffer.from(String(result.data), "base64"));
                },
                async close() {
                    await send("Target.closeTarget", { targetId: target.targetId });
                    pages.delete(sid);
                },
            };
        };
        return await work(open);
    } finally {
        opts.signal.removeEventListener("abort", abort);
        if (child && child.exitCode === null && child.signalCode === null) {
            // Ask Chrome to reap its renderers before resorting to a signal.
            const pipe = child.stdio[3] as Writable | null;
            if (pipe && !pipe.destroyed)
                pipe.write(
                    JSON.stringify({ id: ++nextId, method: "Browser.close", params: {} }) + "\0",
                );
            let timer: ReturnType<typeof setTimeout> | undefined;
            await Promise.race([
                exited,
                new Promise<void>((resolve) => {
                    timer = setTimeout(resolve, 2000);
                }),
            ]);
            clearTimeout(timer);
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        }
        await exited;
        try {
            await proxy?.close();
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }
}
let loadSequence = 0;
export async function captureHtmlScreenshot(
    executable: string,
    html: string,
    opts: Options & { width: number },
) {
    const controller = new AbortController();
    const abort = () => controller.abort(opts.signal.reason);
    opts.signal.addEventListener("abort", abort, { once: true });
    if (opts.signal.aborted) abort();
    const timer = setTimeout(
        () =>
            controller.abort(
                new HtmlRenderError(
                    "unavailable",
                    "The page did not finish loading within 20 seconds",
                ),
            ),
        20000,
    );
    try {
        return await withBrowser(
            executable,
            { ...opts, signal: controller.signal },
            async (open) => {
                const page = await open(opts.width);
                const contentHeight = await page.load(html),
                    capturedHeight = Math.max(1, Math.min(contentHeight, 4000));
                const png = await page.screenshot(capturedHeight);
                return {
                    png,
                    width: opts.width,
                    height: capturedHeight,
                    contentHeight,
                    capturedHeight,
                    consoleMessages: page.messages,
                };
            },
        );
    } finally {
        clearTimeout(timer);
        opts.signal.removeEventListener("abort", abort);
    }
}
export function measureHtmlHeights(
    executable: string,
    html: string,
    opts: Options,
): Promise<[number, number][]> {
    return withBrowser(executable, opts, async (open) => {
        const result: [number, number][] = [];
        let next = 0;
        // Match the pinned port's three concurrent tabs in this one browser process.
        const workers = Array.from({ length: 3 }, async () => {
            while (next < HTML_RENDER_MEASURE_WIDTHS.length) {
                const index = next++;
                const width = HTML_RENDER_MEASURE_WIDTHS[index];
                const page = await open(width);
                try {
                    result[index] = [width, await page.load(html)];
                } finally {
                    if (!opts.signal.aborted) await page.close();
                }
            }
        });
        const settled = await Promise.allSettled(workers);
        for (const worker of settled) {
            if (worker.status === "rejected") throw worker.reason;
        }
        return result;
    });
}
