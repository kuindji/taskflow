// Ported from t3code (MIT): apps/server/src/htmlRender/HtmlRender.ts at 6e8a3394 (prepare and publish).
import { mkdir, rename, unlink, writeFile } from "fs/promises";
import { createHash } from "crypto";
import { dirname } from "path";
import {
    MEDIA_LIMITS,
    HTML_RENDER_MEASURE_FONTS,
    HTML_PREVIEW_MIN_WIDTH,
    HTML_PREVIEW_MAX_WIDTH,
    HTML_RENDER_COLUMN_WIDTH,
    HTML_RENDER_MAX_INLINE_CHARS,
    HTML_RENDER_MAX_TITLE_LENGTH,
    HTML_RENDER_MAX_PAGE_BYTES,
    clampHtmlRenderHeight,
    injectHtmlRenderBootstrap,
    type SdkHtmlRender,
    type HtmlRenderFonts,
    type HtmlRenderTheme,
} from "@taskflow/shared";
import { createHtmlPreviewImages, type HtmlPreviewImages } from "../media/html-preview-images";
import type { MediaStore } from "../media/media-store";
import { createHtmlRenderLedger, type HtmlRenderLedger } from "./render-ledger";
import { HtmlRenderError, htmlRenderFailure } from "./errors";
import { readPageFile } from "./page-source";
import { rejectViewportHeight } from "./viewport-units";
import { inlineLocalImages } from "./inline-images";
import type { PreviewBrowser } from "./preview-browser";
import type { BrowserSlots } from "./browser-slots";
import { captureHtmlScreenshot, measureHtmlHeights } from "./headless-chrome";
export interface HtmlRenderPreviewInput {
    html?: string;
    path?: string;
    width?: number;
    appearance?: "dark" | "light";
}
export interface HtmlRenderPreviewResult {
    previewId?: string;
    width: number;
    contentHeight: number;
    capturedHeight: number;
    consoleMessages: { level: "log" | "info" | "warning" | "error"; text: string }[];
    missingImages?: string[];
    screenshot: { mimeType: "image/png"; data: Uint8Array; width: number; height: number };
}
export interface HtmlRenderPublishInput {
    html?: string;
    path?: string;
    title: string;
    height: number;
}
export interface HtmlRenderService {
    publish(sessionId: string, input: HtmlRenderPublishInput): Promise<SdkHtmlRender>;
    preview(sessionId: string, input: HtmlRenderPreviewInput): Promise<HtmlRenderPreviewResult>;
    readonly ledger: HtmlRenderLedger;
    readonly previewImages?: HtmlPreviewImages;
}
export function createHtmlRenderService(deps: {
    browser: PreviewBrowser;
    slots: BrowserSlots;
    capture?: typeof captureHtmlScreenshot;
    measure?: typeof measureHtmlHeights;
    measureTimeoutMs?: number;
    previewDeadlineMs?: number;
    store: MediaStore;
    forbiddenRoots: readonly string[];
    baselineTheme: (fonts?: HtmlRenderFonts) => { dark: HtmlRenderTheme; light: HtmlRenderTheme };
}): HtmlRenderService {
    const ledger = createHtmlRenderLedger();
    const previewImages = createHtmlPreviewImages(deps.store);
    async function prepare(input: HtmlRenderPreviewInput) {
        if (
            (input.html === undefined) === (input.path === undefined) ||
            (input.html !== undefined &&
                (input.html.length < 1 || input.html.length > HTML_RENDER_MAX_INLINE_CHARS))
        )
            throw new HtmlRenderError("invalid_request", "Provide exactly one page source");
        const html = input.html ?? (await readPageFile(input.path ?? "", deps.forbiddenRoots));
        rejectViewportHeight(html);
        const prepared = await inlineLocalImages(
            injectHtmlRenderBootstrap(html, deps.baselineTheme()),
            {
                forbiddenRoots: deps.forbiddenRoots,
                pageBytesBudget: HTML_RENDER_MAX_PAGE_BYTES,
            },
        );
        return { html, prepared };
    }
    return {
        ledger,
        previewImages,
        async preview(sessionId, input) {
            const controller = new AbortController();
            const timer = setTimeout(
                () =>
                    controller.abort(
                        new HtmlRenderError(
                            "unavailable",
                            "Taskflow is installing its headless browser or waiting to preview. Try again in a minute.",
                        ),
                    ),
                deps.previewDeadlineMs ?? 90_000,
            );
            try {
                const { prepared } = await prepare(input);
                const executable = await abortable(
                    deps.browser.executable(controller.signal),
                    controller.signal,
                );
                const width = Math.max(
                    HTML_PREVIEW_MIN_WIDTH,
                    Math.min(HTML_PREVIEW_MAX_WIDTH, input.width ?? HTML_RENDER_COLUMN_WIDTH),
                );
                const result = await deps.slots.run(controller.signal, (signal) =>
                    (deps.capture ?? captureHtmlScreenshot)(executable, prepared.html, {
                        width,
                        theme: deps.baselineTheme()[input.appearance ?? "dark"],
                        signal,
                    }),
                );
                if (result.png.byteLength > MEDIA_LIMITS.maxImageBytes)
                    throw new HtmlRenderError(
                        "too_large",
                        "Preview PNG exceeds the 10 MiB image limit. Use a smaller width or simplify the page.",
                    );
                const previewId = previewImages.stage(sessionId, result.png);
                if (!previewId)
                    throw new HtmlRenderError("unavailable", "Media storage is unavailable");
                return {
                    previewId,
                    width,
                    contentHeight: result.contentHeight,
                    capturedHeight: result.capturedHeight,
                    consoleMessages: result.consoleMessages,
                    ...(prepared.missing.length ? { missingImages: prepared.missing } : {}),
                    screenshot: {
                        mimeType: "image/png",
                        data: result.png,
                        width: result.width,
                        height: result.height,
                    },
                };
            } finally {
                clearTimeout(timer);
            }
        },
        async publish(sessionId, input) {
            const title = input.title.trim();
            if (title.length < 1 || title.length > HTML_RENDER_MAX_TITLE_LENGTH)
                throw new HtmlRenderError("invalid_request", "Provide a title of 1–200 characters");
            const { html, prepared } = await prepare(input);
            if (prepared.missing.length)
                throw new HtmlRenderError(
                    "images_missing",
                    "Local images could not be read",
                    prepared.missing,
                );
            let heights: [number, number][] | undefined;
            const executable = deps.browser.installed();
            if (executable) {
                const controller = new AbortController();
                const timer = setTimeout(
                    () =>
                        controller.abort(
                            new HtmlRenderError("unavailable", "Height measurement timed out"),
                        ),
                    deps.measureTimeoutMs ?? 6000,
                );
                try {
                    heights = await deps.slots.run(controller.signal, (signal) =>
                        (deps.measure ?? measureHtmlHeights)(executable, prepared.html, {
                            theme: deps.baselineTheme(HTML_RENDER_MEASURE_FONTS).dark,
                            signal,
                        }),
                    );
                } catch (error) {
                    console.warn("HTML height measurement failed", error);
                } finally {
                    clearTimeout(timer);
                }
            }
            const bytes = Buffer.from(prepared.html);
            const renderId = crypto.randomUUID().toLowerCase();
            const reservation = deps.store.reserve(sessionId, bytes.length);
            if (!reservation) throw new HtmlRenderError("unavailable", "Media storage is full");
            const endWriter = reservation.openWriter();
            if (!endWriter) {
                reservation.release();
                throw new HtmlRenderError("unavailable", "Media storage is unavailable");
            }
            const part = deps.store.path(sessionId, "html", renderId + ".part");
            const final = deps.store.path(sessionId, "html", renderId + ".html");
            const removeAsync = (p: string) => unlink(p).catch(() => undefined);
            try {
                await mkdir(dirname(final), { recursive: true, mode: 0o700 });
                await writeFile(part, bytes, { mode: 0o600 });
                await rename(part, final);
                if (!reservation.commit()) {
                    await removeAsync(final);
                    throw new HtmlRenderError("unavailable", "Media storage is unavailable");
                }
            } catch (error) {
                await removeAsync(part);
                await removeAsync(final);
                reservation.release();
                throw error;
            } finally {
                endWriter();
            }
            const render: SdkHtmlRender = {
                renderId,
                title,
                height: clampHtmlRenderHeight(input.height),
                ...(heights ? { heights } : {}),
            };
            ledger.record(
                sessionId,
                {
                    html,
                    path: input.path,
                    title: input.title,
                    height: input.height,
                    snapshotHash: createHash("sha256").update(bytes).digest("hex"),
                },
                render,
            );
            return render;
        },
    };
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
        const abort = () => reject(htmlRenderFailure(signal.reason));
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
        promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
}
