import { ok as assert } from "assert";
import { expect } from "bun:test";
import { MEDIA_LIMITS } from "@taskflow/shared";
import { ApiRouter } from "../../../api/router";
import { registerMediaRoutes } from "../../../api/routes/media-routes";
import { createBrowserSlots } from "../../html-render/browser-slots";
import { htmlRenderBaselineTheme } from "../../html-render/baseline-theme";
import { createHtmlRenderService } from "../../html-render/html-render-service";
import { htmlPreviewTool } from "../../mcp/html-tools";
import { createMediaAccess } from "../../media/media-access";
import type { MediaStore } from "../../media/media-store";
import { createPayloadSigner } from "../../media/payload-signer";
import { createToolImageSink, toolOutputImageLookup } from "../../media/tool-images";

/** Real preview staging and media serving with deterministic capture, at a one-copy budget. */
export async function inlinePreviewFixture(store: MediaStore, session = "sess-1") {
    const bytes = Buffer.alloc(64, 7);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const rest = store.reserve(session, MEDIA_LIMITS.storeBudgetBytes - bytes.length);
    assert(rest);
    const service = createHtmlRenderService({
        store,
        forbiddenRoots: [],
        baselineTheme: htmlRenderBaselineTheme,
        browser: { installed: () => null, executable: async () => "fake-chrome" },
        slots: createBrowserSlots(2),
        capture: async () => ({
            png: bytes,
            width: 728,
            height: 100,
            contentHeight: 100,
            capturedHeight: 100,
            consoleMessages: [],
        }),
    });
    const result = await htmlPreviewTool(service).call(
        session,
        { html: "<html>preview</html>" },
        { signal: new AbortController().signal },
    );
    expect(result.isError).not.toBe(true);
    const previewId = result.structuredContent?.previewId;
    assert(typeof previewId === "string");
    const media = createToolImageSink(store, session, service.previewImages);
    return {
        bytes,
        result,
        previewId,
        media,
        async checkGet(itemId: string) {
            const access = createMediaAccess({
                store,
                signer: createPayloadSigner("inline-preview-test"),
                now: Date.now,
                forbiddenRoots: [],
                sessionContext: async () => ({ cwd: null }),
                mobileEligible: async () => true,
                mobilePairingActive: () => true,
                attachment: async () => null,
                toolOutputImage: toolOutputImageLookup(store),
            });
            const api = new ApiRouter();
            registerMediaRoutes({ apiRouter: api, mediaAccess: access });
            const url = await access.mint({ kind: "local" }, session, {
                kind: "tool-output",
                itemId,
                index: 0,
            });
            const response = await api.handle(new Request(`http://localhost${url.url}`));
            assert(response);
            expect(response.status).toBe(200);
            expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
        },
        dispose() {
            rest.release();
            service.previewImages?.dispose();
        },
    };
}
