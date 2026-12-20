import { expect, test } from "bun:test";
import type { MediaUrlCache } from "../media/media-url-cache";
import { recoverHtmlRenderUrl } from "./recover-url";
const resource = { kind: "html-render", renderId: "r1" } as const;
function fake(next: Promise<{ url: string; expiresAt: number }>): MediaUrlCache {
    return {
        get: () => ({ status: "loading", url: null }),
        retain: () => () => {},
        subscribe: () => () => {},
        whenReady: () => next,
        mintFresh: (sessionId, actual) => {
            expect(sessionId).toBe("s1");
            expect(actual).toEqual(resource);
            return next;
        },
        reportLoadError: () => {},
        dispose: () => {},
    };
}
test("first successful recovery starts at attempt zero", async () => {
    expect(
        await recoverHtmlRenderUrl(
            fake(Promise.resolve({ url: "new", expiresAt: 200 })),
            "s1",
            resource,
            null,
        ),
    ).toEqual({ url: "new", expiresAt: 200, attempt: 0 });
});
test("a fresh URL replaces the frozen URL without changing attempt", async () => {
    expect(
        await recoverHtmlRenderUrl(
            fake(Promise.resolve({ url: "new", expiresAt: 200 })),
            "s1",
            resource,
            { url: "old", expiresAt: 100, attempt: 2 },
        ),
    ).toEqual({ url: "new", expiresAt: 200, attempt: 2 });
});
test("a same-bucket URL refresh updates expiry and increments attempt", async () => {
    expect(
        await recoverHtmlRenderUrl(
            fake(Promise.resolve({ url: "same", expiresAt: 200 })),
            "s1",
            resource,
            { url: "same", expiresAt: 100, attempt: 2 },
        ),
    ).toEqual({ url: "same", expiresAt: 200, attempt: 3 });
});
test("mint failures propagate", async () => {
    const failure = new Error("offline");
    let caught: unknown;
    try {
        await recoverHtmlRenderUrl(fake(Promise.reject(failure)), "s1", resource, null);
    } catch (error) {
        caught = error;
    }
    expect(caught).toBe(failure);
});
