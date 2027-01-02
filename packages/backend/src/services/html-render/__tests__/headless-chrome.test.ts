import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import {
    captureHtmlScreenshot,
    createNulFrameDecoder,
    measureHtmlHeights,
} from "../headless-chrome";
import { htmlRenderBaselineTheme } from "../baseline-theme";
async function expectNoChrome(profileRoot: string) {
    const ps = Bun.spawn(["ps", "-axo", "pid=,command="], { stdout: "pipe" });
    const output = await new Response(ps.stdout).text();
    await ps.exited;
    expect(
        output
            .split("\n")
            .filter((line) => line.includes("chrome-headless-shell") && line.includes(profileRoot)),
    ).toEqual([]);
}
const executable = process.env.TASKFLOW_TEST_CHROME ?? "";
const browserTest = executable ? test : test.skip;
browserTest(
    "real rendering, console, inline DOM script, data images, WebRTC removal and clipping",
    async () => {
        const profileRoot = await mkdtemp(join(tmpdir(), "chrome-test-"));
        try {
            const result = await captureHtmlScreenshot(
                executable,
                `<!doctype html><div style="height:900px"></div><img onload="console.info('image loaded')" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="><script>console.error('x');document.querySelector('div').style.height='4200px';console.log(typeof RTCPeerConnection)</script>`,
                {
                    width: 728,
                    theme: htmlRenderBaselineTheme().dark,
                    signal: new AbortController().signal,
                    profileRoot,
                },
            );
            expect(result.contentHeight).toBeGreaterThanOrEqual(4200);
            expect(result.capturedHeight).toBe(4000);
            expect([...result.png.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
            expect(result.consoleMessages).toContainEqual({ level: "error", text: "x" });
            expect(result.consoleMessages).toContainEqual({ level: "info", text: "image loaded" });
            expect(result.consoleMessages).toContainEqual({ level: "log", text: "undefined" });
            expect(await readdir(profileRoot)).toEqual([]);
            await expectNoChrome(profileRoot);
        } finally {
            await rm(profileRoot, { recursive: true, force: true });
        }
    },
    30000,
);
browserTest(
    "CSP, proxy and navigation refusal layers with controlled fixtures",
    async () => {
        const profileRoot = await mkdtemp(join(tmpdir(), "chrome-security-test-"));
        let requests = 0,
            connections = 0;
        const refused: string[] = [];
        const http = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch() {
                requests++;
                return new Response("SECRET-HTTP");
            },
        });
        const tcp = createServer((s) => {
            connections++;
            s.destroy();
        });
        await new Promise<void>((r) => tcp.listen(0, "127.0.0.1", r));
        const address = tcp.address();
        if (!address || typeof address === "string") throw Error("TCP address");
        await writeFile(join(profileRoot, "secret.txt"), "SECRET-FILE");
        const local = `http://127.0.0.1:${http.port}`;
        const file = `file://${profileRoot}/secret.txt`;
        try {
            const result = await captureHtmlScreenshot(
                executable,
                `<!doctype html><div style="height:900px">original</div><img src="${local}/image"><iframe src="${local}/frame"></iframe><img src="${file}"><iframe src="${file}"></iframe><script>
 fetch('${local}/x').catch(()=>{});fetch('https://127.0.0.1:${address.port}/').catch(()=>{});fetch('${file}').then(r=>r.text()).then(console.log).catch(()=>{});fetch('http://taskflow-page.localhost/other').catch(()=>{});
 </script>`,
                {
                    width: 728,
                    theme: htmlRenderBaselineTheme().dark,
                    signal: new AbortController().signal,
                    profileRoot,
                    onProxyRefused: (h) => refused.push(h),
                },
            );
            expect(requests).toBe(0);
            expect(connections).toBe(0);
            expect(refused).toEqual(["127.0.0.1"]);
            const logs = result.consoleMessages.map((m) => m.text).join("\n");
            expect(logs).toMatch(/Content Security Policy/i);
            for (const path of ["/x", "/image"])
                expect(
                    result.consoleMessages.some(
                        (m) =>
                            m.text.includes(local + path) &&
                            /Content Security Policy/i.test(m.text),
                    ),
                ).toBe(true);
            expect(
                result.consoleMessages.some(
                    (m) =>
                        m.text.includes(file) &&
                        /not allowed|Content Security Policy/i.test(m.text),
                ),
            ).toBe(true);
            expect(logs).not.toContain("SECRET-FILE");
            expect(logs).toContain(`Framing '${local}/' violates`);
            expect(result.contentHeight).toBeGreaterThanOrEqual(900);
            expect(
                (await readdir(profileRoot)).filter((n) => n.startsWith("taskflow-html-preview-")),
            ).toEqual([]);
            await expectNoChrome(profileRoot);
            const pinned = await captureHtmlScreenshot(
                executable,
                `<!doctype html><div style="height:900px">original</div><script>
              location.href='http://taskflow-page.localhost/other';
              setTimeout(()=>console.log('still original '+document.body.textContent.includes('original')),100);
            </script>`,
                {
                    width: 728,
                    theme: htmlRenderBaselineTheme().dark,
                    signal: new AbortController().signal,
                    profileRoot,
                },
            );
            expect(pinned.contentHeight).toBeGreaterThanOrEqual(900);
            await expectNoChrome(profileRoot);
        } finally {
            await http.stop(true);
            await new Promise<void>((r) => tcp.close(() => r()));
            await rm(profileRoot, { recursive: true, force: true });
        }
    },
    30000,
);
browserTest(
    "cleanup on launch error and abort mid load; fluid measurement returns nine sorted pairs",
    async () => {
        const profileRoot = await mkdtemp(join(tmpdir(), "chrome-cleanup-test-"));
        const theme = htmlRenderBaselineTheme().dark;
        try {
            expect(
                await captureHtmlScreenshot("/no/such/chrome", "<html>", {
                    width: 728,
                    theme,
                    signal: new AbortController().signal,
                    profileRoot,
                }).catch((error: unknown) => error),
            ).toBeInstanceOf(Error);
            expect(await readdir(profileRoot)).toEqual([]);
            await expectNoChrome(profileRoot);
            const abort = new AbortController();
            const capture = captureHtmlScreenshot(
                executable,
                `<!doctype html><script>while(true){}</script>`,
                { width: 728, theme, signal: abort.signal, profileRoot },
            );
            setTimeout(() => abort.abort(), 500);
            expect(await capture.catch((error: unknown) => error)).toBeInstanceOf(Error);
            expect(await readdir(profileRoot)).toEqual([]);
            await expectNoChrome(profileRoot);
            const pairs = await measureHtmlHeights(
                executable,
                `<!doctype html><html><body style="margin:0"><p>${"words ".repeat(1000)}</p></body></html>`,
                { theme, signal: new AbortController().signal, profileRoot },
            );
            expect(pairs).toHaveLength(9);
            for (let i = 1; i < pairs.length; i++) {
                expect(pairs[i][0]).toBeGreaterThan(pairs[i - 1][0]);
                expect(pairs[i][1]).toBeLessThanOrEqual(pairs[i - 1][1]);
            }
            expect(await readdir(profileRoot)).toEqual([]);
            await expectNoChrome(profileRoot);
        } finally {
            await rm(profileRoot, { recursive: true, force: true });
        }
    },
    30000,
);

browserTest(
    "main-frame navigation is refused while preserving the original page",
    async () => {
        let requests = 0;
        const server = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch() {
                requests++;
                return new Response("unexpected");
            },
        });
        const profileRoot = await mkdtemp(join(tmpdir(), "chrome-navigation-test-"));
        try {
            const result = await captureHtmlScreenshot(
                executable,
                `<!doctype html><div style="height:900px">original</div><script>location.href='http://127.0.0.1:${server.port}/';</script>`,
                {
                    width: 728,
                    theme: htmlRenderBaselineTheme().dark,
                    signal: new AbortController().signal,
                    profileRoot,
                },
            );
            expect(requests).toBe(0);
            expect(await readdir(profileRoot)).toEqual([]);
            await expectNoChrome(profileRoot);
            expect(result.contentHeight).toBeGreaterThanOrEqual(900);
        } finally {
            await server.stop(true);
            await rm(profileRoot, { recursive: true, force: true });
        }
    },
    30000,
);

browserTest(
    "bounded parallel measurement finishes delayed layouts within the publish deadline",
    async () => {
        const profileRoot = await mkdtemp(join(tmpdir(), "chrome-delayed-layout-"));
        try {
            const pairs = await measureHtmlHeights(
                executable,
                `<!doctype html><div style="height:900px"></div><script>Object.defineProperty(document.fonts,'ready',{value:new Promise(resolve=>setTimeout(resolve,700))});</script>`,
                {
                    theme: htmlRenderBaselineTheme().dark,
                    signal: AbortSignal.timeout(6000),
                    profileRoot,
                },
            );
            expect(pairs.map(([width]) => width)).toEqual([
                320, 375, 430, 520, 640, 728, 860, 1000, 1144,
            ]);
            expect(pairs.every(([, height]) => height >= 900)).toBe(true);
            expect(await readdir(profileRoot)).toEqual([]);
            await expectNoChrome(profileRoot);
        } finally {
            await rm(profileRoot, { recursive: true, force: true });
        }
    },
    10000,
);

test("createNulFrameDecoder reassembles split frames and multiple frames per chunk", () => {
    const messages: string[] = [];
    const push = createNulFrameDecoder((raw) => messages.push(raw));
    push('{"id":1');
    push(',"ok":true}\0{"id":2}\0{"id":');
    push("");
    push("3}\0");
    expect(messages).toEqual(['{"id":1,"ok":true}', '{"id":2}', '{"id":3}']);
});
