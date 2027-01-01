import { HTML_RENDER_ESCAPE_SCRIPT, HTML_RENDER_PAGE_CSP, readImageSize } from "@taskflow/shared";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, realpathSync, statSync } from "fs";
import { mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { deflateSync } from "zlib";
import { ApiRouter, type ApiRequestContext } from "../../src/api/router";
import { registerMediaRoutes } from "../../src/api/routes/media-routes";
import {
    createMediaAccess,
    type MediaAccess,
    type ResolvedMedia,
} from "../../src/services/media/media-access";
import { createMediaStore } from "../../src/services/media/media-store";
import { createPayloadSigner } from "../../src/services/media/payload-signer";

const BASE = "http://127.0.0.1";
const SID = "session-1";
const MSID = "pairing-1";
const MEDIA_CTX: ApiRequestContext = { principal: "media-token" };
const MAX_STREAMS = 32;

function openFdCount(): number {
    return readdirSync("/dev/fd").length;
}

/** 200 KiB of a repeating byte pattern, so it spans several 64 KiB stream chunks. */
function patternBytes(size: number): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i++) bytes[i] = i % 251;
    return bytes;
}

describe("media routes", () => {
    let dir: string;
    let work: string;
    let access: MediaAccess;
    let renderStore: ReturnType<typeof createMediaStore>;
    let apiRouter: ApiRouter;
    let fdsBefore: number;
    let paired: boolean;

    beforeEach(async () => {
        paired = true;
        dir = realpathSync(mkdtempSync(join(tmpdir(), "taskflow-media-routes-")));
        work = join(dir, "work");
        const dataDir = join(dir, "data");
        await mkdir(work, { recursive: true });
        renderStore = createMediaStore(dataDir, "main");
        access = createMediaAccess({
            signer: createPayloadSigner("media-route-test-key"),
            store: renderStore,
            now: () => Date.now(),
            forbiddenRoots: [dataDir],
            sessionContext: async (sessionId) => (sessionId === SID ? { cwd: work } : null),
            mobileEligible: async (sessionId) => sessionId === SID,
            mobilePairingActive: (mobileSessionId) => mobileSessionId === MSID && paired,
            toolOutputImage: async () => null,
            attachment: async () => null,
        });
        apiRouter = new ApiRouter();
        registerMediaRoutes({ apiRouter, mediaAccess: access });
        fdsBefore = openFdCount();
    });

    afterEach(async () => {
        expect(openFdCount()).toBe(fdsBefore);
        await rm(dir, { recursive: true, force: true });
    });

    async function mint(
        name: string,
        body: Uint8Array | string,
        opts: { download?: boolean; mobile?: boolean } = {},
    ): Promise<{ url: string; path: string }> {
        const path = join(work, name);
        await writeFile(path, body);
        const principal = opts.mobile
            ? ({ kind: "mobile", mobileSessionId: MSID } as const)
            : ({ kind: "local" } as const);
        const minted = await access.mint(
            principal,
            SID,
            { kind: "file", path },
            { download: opts.download },
        );
        return { url: minted.url, path };
    }

    async function send(
        path: string,
        init: RequestInit = {},
        ctx: ApiRequestContext = MEDIA_CTX,
    ): Promise<Response> {
        const response = await apiRouter.handle(new Request(`${BASE}${path}`, init), ctx);
        if (!response) throw new Error(`No route matched ${path}`);
        return response;
    }

    test("HTML normal/fullscreen/download/HEAD headers and stream cleanup", async () => {
        const text = "<html>" + "x".repeat(200000) + "</html>";
        await mkdir(join(renderStore.sessionDir(SID), "html"), { recursive: true });
        await writeFile(renderStore.path(SID, "html", "abc.html"), text);
        const resource = { kind: "html-render" as const, renderId: "abc" };
        const { url } = await access.mint({ kind: "local" }, SID, resource);
        const plain = await send(url);
        expect(plain.status).toBe(200);
        expect(plain.headers.get("content-type")).toBe("text/html; charset=utf-8");
        expect(plain.headers.get("content-security-policy")).toBe(HTML_RENDER_PAGE_CSP);
        expect(plain.headers.get("x-content-type-options")).toBe("nosniff");
        expect(await plain.text()).toBe(text);
        for (const headers of [
            new Headers(),
            new Headers({ Range: "bytes=0-9" }),
            new Headers({ "If-None-Match": plain.headers.get("etag") ?? "" }),
        ]) {
            const response = await send(url + "?fullscreen", { headers });
            expect(response.status).toBe(200);
            expect(response.headers.has("etag")).toBe(false);
            expect(response.headers.has("last-modified")).toBe(false);
            expect(response.headers.get("content-length")).toBe(
                String(Buffer.byteLength(text + HTML_RENDER_ESCAPE_SCRIPT)),
            );
            expect(await response.text()).toBe(text + HTML_RENDER_ESCAPE_SCRIPT);
        }
        const head = await send(url + "?fullscreen", { method: "HEAD" });
        expect(head.status).toBe(200);
        expect(head.headers.get("content-length")).toBe(
            String(Buffer.byteLength(text + HTML_RENDER_ESCAPE_SCRIPT)),
        );
        expect(await head.text()).toBe("");
        const pending: Response[] = [];
        for (let i = 0; i < MAX_STREAMS; i++) pending.push(await send(url + "?fullscreen"));
        expect((await send(url + "?fullscreen")).status).toBe(503);
        for (const r of pending) await r.body?.cancel();
        const after = await send(url + "?fullscreen");
        expect(after.status).toBe(200);
        await after.body?.cancel();
        const download = await access.mint({ kind: "local" }, SID, resource, { download: true });
        const response = await send(download.url + "?fullscreen");
        expect(response.headers.get("content-type")).toBe("application/octet-stream");
        expect(response.headers.get("content-disposition")).toContain("attachment;");
        expect(await response.text()).toBe(text);
    });

    test("GET streams the file with the media headers", async () => {
        const bytes = patternBytes(200 * 1024);
        const { url, path } = await mint("shot.png", bytes);
        const info = statSync(path);
        const response = await send(url);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("image/png");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(response.headers.get("cache-control")).toBe("private, max-age=300");
        expect(response.headers.get("accept-ranges")).toBe("bytes");
        expect(response.headers.get("access-control-allow-origin")).toBe("*");
        expect(response.headers.get("content-length")).toBe(String(bytes.byteLength));
        expect(response.headers.get("etag")).toBe(
            `W/"${info.size.toString(16)}-${Math.trunc(info.mtimeMs).toString(16)}"`,
        );
        expect(response.headers.get("last-modified")).toBe(info.mtime.toUTCString());
        expect(response.headers.get("content-security-policy")).toBeNull();
        expect(response.headers.get("content-disposition")).toBeNull();
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    });

    test("HEAD answers the headers with no body", async () => {
        const { url } = await mint("head.png", patternBytes(1000));
        const response = await send(url, { method: "HEAD" });
        expect(response.status).toBe(200);
        expect(response.headers.get("content-length")).toBe("1000");
        expect(response.headers.get("content-type")).toBe("image/png");
        expect((await response.arrayBuffer()).byteLength).toBe(0);
    });

    test("Range bytes=0-9 answers 206 with those bytes", async () => {
        const bytes = patternBytes(1000);
        const { url } = await mint("range.png", bytes);
        const response = await send(url, { headers: { Range: "bytes=0-9" } });
        expect(response.status).toBe(206);
        expect(response.headers.get("content-range")).toBe("bytes 0-9/1000");
        expect(response.headers.get("content-length")).toBe("10");
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes.subarray(0, 10));
    });

    test("a suffix Range answers the last bytes", async () => {
        const bytes = patternBytes(1000);
        const { url } = await mint("suffix.png", bytes);
        const response = await send(url, { headers: { Range: "bytes=-100" } });
        expect(response.status).toBe(206);
        expect(response.headers.get("content-range")).toBe("bytes 900-999/1000");
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes.subarray(900));
    });

    test("Range bytes=999999- answers 416", async () => {
        const { url } = await mint("far.png", patternBytes(1000));
        const response = await send(url, { headers: { Range: "bytes=999999-" } });
        expect(response.status).toBe(416);
        expect(response.headers.get("content-range")).toBe("bytes */1000");
        expect((await response.arrayBuffer()).byteLength).toBe(0);
    });

    test("If-None-Match with the current ETag answers 304", async () => {
        const { url } = await mint("cached.png", patternBytes(1000));
        const first = await send(url, { method: "HEAD" });
        const etag = first.headers.get("etag");
        expect(etag).not.toBeNull();
        const response = await send(url, { headers: { "If-None-Match": etag ?? "" } });
        expect(response.status).toBe(304);
        expect(response.headers.get("etag")).toBe(etag);
        expect((await response.arrayBuffer()).byteLength).toBe(0);
    });

    test("an SVG carries the sandboxing CSP", async () => {
        const { url } = await mint("icon.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>");
        const response = await send(url);
        expect(response.headers.get("content-type")).toBe("image/svg+xml");
        expect(response.headers.get("content-security-policy")).toBe(
            "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        );
        await response.arrayBuffer();
    });

    test("video is never cached but carries a validator", async () => {
        const { url } = await mint("clip.mp4", patternBytes(1000));
        const response = await send(url);
        expect(response.headers.get("content-type")).toBe("video/mp4");
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect(response.headers.get("etag")).not.toBeNull();
        expect(response.headers.get("accept-ranges")).toBe("bytes");
        await response.arrayBuffer();
    });

    test("a conditional GET on an unchanged video answers 304 and closes the fd", async () => {
        const { url } = await mint("same.mp4", patternBytes(1000));
        const first = await send(url, { method: "HEAD" });
        const etag = first.headers.get("etag");
        expect(etag).not.toBeNull();
        const response = await send(url, { headers: { "If-None-Match": etag ?? "" } });
        expect(response.status).toBe(304);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect((await response.arrayBuffer()).byteLength).toBe(0);
        expect(openFdCount()).toBe(fdsBefore);
    });

    test("a stream slot is held until its fd close settles", async () => {
        const gate = Promise.withResolvers<undefined>();
        let closes = 0;
        const allPending = Promise.withResolvers<undefined>();
        const media = (): ResolvedMedia => ({
            media: {
                fd: -1,
                size: 0,
                mtimeMs: 0,
                dev: 0,
                ino: 0,
                nlink: 1,
                close: async () => {
                    closes += 1;
                    if (closes > MAX_STREAMS) return;
                    if (closes === MAX_STREAMS) allPending.resolve(undefined);
                    await gate.promise;
                },
            },
            mimeType: "image/png",
            download: false,
            cache: "desktop",
            expiresAt: Date.now() + 60_000,
        });
        const slow = new ApiRouter();
        registerMediaRoutes({
            apiRouter: slow,
            mediaAccess: {
                mint: async () => {
                    throw new Error("unused");
                },
                resolve: async () => media(),
            },
        });
        const request = () => slow.handle(new Request(`${BASE}/api/media/a.b/a.png`), MEDIA_CTX);
        const pending = Array.from({ length: MAX_STREAMS }, request);
        await allPending.promise;
        const extra = await request();
        expect(extra?.status).toBe(503);
        gate.resolve(undefined);
        for (const response of await Promise.all(pending)) expect(response?.status).toBe(200);
        expect((await request())?.status).toBe(200);
    });

    test("a mobile-bound URL is never cached", async () => {
        const { url } = await mint("phone.png", patternBytes(100), { mobile: true });
        const response = await send(url);
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        await response.arrayBuffer();
    });

    describe("smaller media for a phone", () => {
        /** A noisy picture (so that it stays large as PNG), `side` pixels square. */
        async function photo(side: number): Promise<Buffer> {
            const rows = Buffer.alloc(side * (side * 3 + 1));
            for (let y = 0; y < side; y++) {
                for (let x = 0; x < side * 3; x++) {
                    rows[y * (side * 3 + 1) + 1 + x] = (x * y * 7919 + x * 31 + y * 17) % 251;
                }
            }
            const chunk = (type: string, data: Buffer): Buffer => {
                const body = Buffer.concat([Buffer.from(type), data]);
                const out = Buffer.alloc(body.length + 8);
                out.writeUInt32BE(data.length, 0);
                body.copy(out, 4);
                out.writeUInt32BE(Bun.hash.crc32(body), body.length + 4);
                return out;
            };
            const header = Buffer.alloc(13);
            header.writeUInt32BE(side, 0);
            header.writeUInt32BE(side, 4);
            header.set([8, 2, 0, 0, 0], 8);
            return Buffer.concat([
                Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
                chunk("IHDR", header),
                chunk("IDAT", deflateSync(rows)),
                chunk("IEND", Buffer.alloc(0)),
            ]);
        }

        async function mintPage(html: string, mobile = true): Promise<string> {
            await mkdir(join(renderStore.sessionDir(SID), "html"), { recursive: true });
            await writeFile(renderStore.path(SID, "html", "page.html"), html);
            const principal = mobile
                ? ({ kind: "mobile", mobileSessionId: MSID } as const)
                : ({ kind: "local" } as const);
            const resource = { kind: "html-render", renderId: "page" } as const;
            return `${(await access.mint(principal, SID, resource)).url}?light`;
        }

        const partUrls = (html: string): string[] =>
            [...html.matchAll(/\/api\/media\/[^"')\s]+/g)].map(([url]) => url);

        test("an image with ?preview comes as a small WebP; without it, untouched", async () => {
            const original = await photo(900);
            const { url } = await mint("shot.png", original, { mobile: true });
            const small = await send(`${url}?preview=480`);
            expect(small.status).toBe(200);
            expect(small.headers.get("content-type")).toBe("image/webp");
            expect(small.headers.get("cache-control")).toBe("private, no-store");
            const bytes = new Uint8Array(await small.arrayBuffer());
            expect(small.headers.get("content-length")).toBe(String(bytes.length));
            expect(readImageSize(bytes)).toEqual({ width: 480, height: 480 });
            expect(bytes.length).toBeLessThan(original.length / 2);
            const full = Buffer.from(await (await send(url)).arrayBuffer());
            expect(full.equals(original)).toBe(true);
        });

        test("an unknown preview size, an unreadable image and a video come untouched", async () => {
            const original = await photo(64);
            const odd = await mint("odd.png", original, { mobile: true });
            const sent = Buffer.from(await (await send(`${odd.url}?preview=7`)).arrayBuffer());
            expect(sent.equals(original)).toBe(true);
            for (const name of ["broken.png", "clip.mp4"]) {
                const bytes = patternBytes(5000);
                const { url } = await mint(name, bytes, { mobile: true });
                const response = await send(`${url}?preview=480`);
                expect(response.status).toBe(200);
                expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
            }
        });

        test("a page for a phone names its media instead of carrying it", async () => {
            const image = await photo(300);
            const video = Buffer.from(patternBytes(40_000));
            const html =
                `<html><body>Grüße<img src="data:image/png;base64,${image.toString("base64")}">` +
                `<video src='data:video/mp4;base64,${video.toString("base64")}'></video></body></html>`;
            const page = await send(await mintPage(html), { headers: { Host: "mac.ts.net" } });
            expect(page.headers.get("content-security-policy")).toContain(
                "default-src https: mac.ts.net data:",
            );
            const text = await page.text();
            expect(text).toStartWith('<html><body>Grüße<img src="/api/media/');
            expect(text).not.toContain("data:");
            const [imageUrl, videoUrl] = partUrls(text);

            const shown = await send(imageUrl);
            expect(shown.headers.get("content-type")).toBe("image/webp");
            expect(shown.headers.get("cache-control")).toBe("private, max-age=300");
            const again = await send(imageUrl, {
                headers: { "If-None-Match": shown.headers.get("etag") ?? "" },
            });
            expect(again.status).toBe(304);
            const shownBytes = new Uint8Array(await shown.arrayBuffer());
            expect(readImageSize(shownBytes)).toEqual({ width: 300, height: 300 });

            const range = await send(videoUrl, { headers: { Range: "bytes=10-19" } });
            expect(range.status).toBe(206);
            expect(range.headers.get("content-type")).toBe("video/mp4");
            expect(range.headers.get("content-range")).toBe("bytes 10-19/40000");
            const rangeBytes = Buffer.from(await range.arrayBuffer());
            expect(rangeBytes.equals(video.subarray(10, 20))).toBe(true);
        });

        test("the page is compressed for a client that accepts it", async () => {
            const html = `<html><body>${"<p>text</p>".repeat(5000)}</body></html>`;
            const url = await mintPage(html);
            const page = await send(url, { headers: { "Accept-Encoding": "gzip, br" } });
            expect(page.headers.get("content-encoding")).toBe("gzip");
            const packed = new Uint8Array(await page.arrayBuffer());
            expect(packed.length).toBeLessThan(html.length / 10);
            expect(Buffer.from(Bun.gunzipSync(packed)).toString()).toBe(html);
        });

        test("a page for the desktop or an older phone app is sent as it is stored", async () => {
            const data = (await photo(200)).toString("base64");
            const html = `<html><img src="data:image/png;base64,${data}"></html>`;
            expect(await (await send(await mintPage(html, false))).text()).toBe(html);
            const [withoutQuery] = (await mintPage(html)).split("?");
            expect(await (await send(withoutQuery)).text()).toBe(html);
        });

        test("the desktop's URLs ignore ?preview", async () => {
            const original = await photo(600);
            const { url } = await mint("shot.png", original);
            const response = await send(`${url}?preview=480`);
            expect(response.headers.has("etag")).toBe(true);
            expect(Buffer.from(await response.arrayBuffer()).equals(original)).toBe(true);
        });

        test("more images than there are stream slots all arrive", async () => {
            const data = (await photo(120)).toString("base64");
            const count = MAX_STREAMS * 3;
            const html = `<img src="data:image/png;base64,${data}">`.repeat(count);
            const urls = partUrls(await (await send(await mintPage(html))).text());
            expect(urls).toHaveLength(count);
            const responses = await Promise.all(urls.map((url) => send(url)));
            expect(responses.every(({ status }) => status === 200)).toBe(true);
            for (const response of responses) await response.body?.cancel();
        });

        test("once the phone is unpaired its page's media answer 404", async () => {
            const data = (await photo(120)).toString("base64");
            const url = await mintPage(`<img src="data:image/png;base64,${data}">`);
            const [part] = partUrls(await (await send(url)).text());
            paired = false;
            expect((await send(part)).status).toBe(404);
        });
    });

    test("unpairing between two chunks stops the stream, closes the fd and refuses the URL", async () => {
        const bytes = patternBytes(200 * 1024);
        const { url } = await mint("phone.bin.png", bytes, { mobile: true });
        const reader = (await send(url)).body?.getReader();
        const first = await reader?.read();
        expect(first?.value?.byteLength).toBe(64 * 1024);
        expect(openFdCount()).toBe(fdsBefore + 1);

        paired = false;
        const error = await reader?.read().then(
            () => null,
            (caught: unknown) => caught,
        );
        expect(error).toBeInstanceOf(Error);
        expect(openFdCount()).toBe(fdsBefore);
        expect((await send(url)).status).toBe(404);
    });

    test("unpairing during a read keeps its chunk back", async () => {
        const { url } = await mint("phone.png", patternBytes(200 * 1024), { mobile: true });
        const reader = (await send(url)).body?.getReader();
        const pending = reader?.read().then(
            () => null,
            (caught: unknown) => caught,
        );
        // The read is under way, not yet answered.
        paired = false;
        expect(await pending).toBeInstanceOf(Error);
        expect(openFdCount()).toBe(fdsBefore);
    });

    test("unpairing closes the fd of a phone that has stopped reading", async () => {
        const { url } = await mint("stalled.png", patternBytes(200 * 1024), { mobile: true });
        const reader = (await send(url)).body?.getReader();
        await reader?.read();
        expect(openFdCount()).toBe(fdsBefore + 1);

        paired = false;
        await Bun.sleep(1200);
        expect(openFdCount()).toBe(fdsBefore);
        const error = await reader?.read().then(
            () => null,
            (caught: unknown) => caught,
        );
        expect(error).toBeInstanceOf(Error);
    });

    test("unpairing a phone doesn't stop a desktop download", async () => {
        const bytes = patternBytes(200 * 1024);
        const { url } = await mint("desktop.png", bytes, { download: true });
        const response = await send(url);
        paired = false;
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    });

    test("a download URL is an octet-stream attachment", async () => {
        const { url } = await mint("é shot.png", patternBytes(100), { download: true });
        const response = await send(url);
        expect(response.headers.get("content-type")).toBe("application/octet-stream");
        expect(response.headers.get("content-disposition")).toBe(
            `attachment; filename="_ shot.png"; filename*=UTF-8''%C3%A9%20shot.png`,
        );
        await response.arrayBuffer();
    });

    test("a bad token, a wrong name and a missing MediaAccess answer 404", async () => {
        const { url } = await mint("ok.png", patternBytes(100));
        const token = url.split("/")[3];
        expect((await send(`/api/media/${token}x/ok.png`)).status).toBe(404);
        expect((await send(`/api/media/${token}/other.png`)).status).toBe(404);
        expect((await send(`/api/media/eyJ2IjoxfQ.c2ln/ok.png`)).status).toBe(404);

        const bare = new ApiRouter();
        registerMediaRoutes({ apiRouter: bare });
        const response = await bare.handle(new Request(`${BASE}${url}`), MEDIA_CTX);
        expect(response?.status).toBe(404);
        expect(response?.headers.get("access-control-allow-origin")).toBe("*");
    });

    test("OPTIONS on the upload path answers 204 with the CORS headers", async () => {
        const response = await send("/api/media/upload/eyJ2IjoxfQ.c2ln", { method: "OPTIONS" });
        expect(response.status).toBe(204);
        expect(response.headers.get("access-control-allow-origin")).toBe("*");
        expect(response.headers.get("access-control-allow-methods")).toBe("POST");
        expect(response.headers.get("access-control-allow-headers")).toBe("Content-Type");
    });

    test("POST on the upload path answers 404 until uploads exist", async () => {
        const response = await send("/api/media/upload/eyJ2IjoxfQ.c2ln", {
            method: "POST",
            body: "x",
        });
        expect(response.status).toBe(404);
        expect(response.headers.get("access-control-allow-origin")).toBe("*");
    });

    test("cancelling the body mid-stream closes the fd", async () => {
        const { url } = await mint("big.png", patternBytes(512 * 1024));
        const response = await send(url);
        const reader = response.body?.getReader();
        expect(reader).toBeDefined();
        const first = await reader?.read();
        expect(first?.done).toBe(false);
        await reader?.cancel();
    });

    test("an empty file answers 200 with no body", async () => {
        const { url } = await mint("empty.png", new Uint8Array(0));
        const response = await send(url);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-length")).toBe("0");
        expect((await response.arrayBuffer()).byteLength).toBe(0);
    });

    test("the media-token principal reaches only the media routes", async () => {
        apiRouter.register("GET", "/api/settings", async () => Response.json({ ok: true }));
        expect((await send("/api/settings")).status).toBe(403);
        expect((await send("/api/settings", {}, { principal: "local" })).status).toBe(200);
    });
});
