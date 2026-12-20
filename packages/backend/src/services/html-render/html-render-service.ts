// Ported from t3code (MIT): apps/server/src/htmlRender/HtmlRender.ts at 6e8a3394 (prepare and publish).
import { mkdirSync, writeFileSync, renameSync, unlinkSync } from "fs";
import { createHash } from "crypto";
import { dirname } from "path";
import {
    HTML_RENDER_MAX_INLINE_CHARS,
    HTML_RENDER_MAX_TITLE_LENGTH,
    HTML_RENDER_MAX_PAGE_BYTES,
    clampHtmlRenderHeight,
    injectHtmlRenderBootstrap,
    type SdkHtmlRender,
    type HtmlRenderFonts,
    type HtmlRenderTheme,
} from "@taskflow/shared";
import type { MediaStore } from "../media/media-store";
import { createHtmlRenderLedger, type HtmlRenderLedger } from "./render-ledger";
import { HtmlRenderError } from "./errors";
import { readPageFile } from "./page-source";
import { rejectViewportHeight } from "./viewport-units";
import { inlineLocalImages } from "./inline-images";
export interface HtmlRenderPublishInput {
    html?: string;
    path?: string;
    title: string;
    height: number;
}
export interface HtmlRenderService {
    publish(sessionId: string, input: HtmlRenderPublishInput): Promise<SdkHtmlRender>;
    readonly ledger: HtmlRenderLedger;
}
function remove(path: string): void {
    try {
        unlinkSync(path);
    } catch {
        /* Already absent. */
    }
}
export function createHtmlRenderService(deps: {
    store: MediaStore;
    forbiddenRoots: readonly string[];
    baselineTheme: (fonts?: HtmlRenderFonts) => { dark: HtmlRenderTheme; light: HtmlRenderTheme };
}): HtmlRenderService {
    const ledger = createHtmlRenderLedger();
    return {
        ledger,
        async publish(sessionId, input) {
            const title = input.title.trim();
            if (
                (input.html === undefined) === (input.path === undefined) ||
                (input.html !== undefined &&
                    (input.html.length < 1 || input.html.length > HTML_RENDER_MAX_INLINE_CHARS)) ||
                title.length < 1 ||
                title.length > HTML_RENDER_MAX_TITLE_LENGTH
            )
                throw new HtmlRenderError(
                    "invalid_request",
                    "Provide exactly one page source and a title of 1–200 characters",
                );
            const html = input.html ?? (await readPageFile(input.path ?? "", deps.forbiddenRoots));
            rejectViewportHeight(html);
            const prepared = await inlineLocalImages(
                injectHtmlRenderBootstrap(html, deps.baselineTheme()),
                {
                    forbiddenRoots: deps.forbiddenRoots,
                    pageBytesBudget: HTML_RENDER_MAX_PAGE_BYTES,
                },
            );
            if (prepared.missing.length)
                throw new HtmlRenderError(
                    "images_missing",
                    "Local images could not be read",
                    prepared.missing,
                );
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
            try {
                mkdirSync(dirname(final), { recursive: true, mode: 0o700 });
                writeFileSync(part, bytes, { mode: 0o600 });
                renameSync(part, final);
                if (!reservation.commit()) {
                    remove(final);
                    throw new HtmlRenderError("unavailable", "Media storage is unavailable");
                }
            } catch (error) {
                remove(part);
                reservation.release();
                throw error;
            } finally {
                endWriter();
            }
            const render = { renderId, title, height: clampHtmlRenderHeight(input.height) };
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
