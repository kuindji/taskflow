import { afterEach, describe, expect, test } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MSG, type MediaUrlCreatePayload } from "@taskflow/shared";
import type { SdkSessionMedia, SdkTransport } from "../types";
import type { MediaHostCallbacks, MediaViewerOptions } from "../media/media-context";
import type { MediaItem } from "../media/media-items";
import { SdkMediaProvider } from "../media/MediaContext";
import { SdkMarkdown } from "./SdkMarkdown";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
});

const MEDIA: SdkSessionMedia = {
    origin: "http://127.0.0.1:4000",
    readSupported: true,
    attachmentsSupported: false,
    htmlRenderSupported: false,
};

function fakeTransport() {
    const mints: MediaUrlCreatePayload[] = [];
    const transport: SdkTransport = {
        sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
            if (type !== MSG.MEDIA_URL_CREATE) return Promise.reject(new Error(type));
            const request = payload as MediaUrlCreatePayload;
            mints.push(request);
            const response = {
                url: `/api/media/t${mints.length}/file`,
                expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            };
            return Promise.resolve(response as TRes);
        },
        subscribeEvents: () => () => {},
    };
    return { transport, mints };
}

interface Harness {
    container: HTMLElement;
    mints: MediaUrlCreatePayload[];
    viewer: { items: MediaItem[]; index: number; fragment?: string }[];
    opened: { path: string; line?: number }[];
    render(text: string, opts?: { isStreaming?: boolean }): Promise<void>;
}

async function mount(
    text: string,
    opts?: { media?: SdkSessionMedia; isStreaming?: boolean; host?: MediaHostCallbacks },
): Promise<Harness> {
    const { transport, mints } = fakeTransport();
    const viewer: Harness["viewer"] = [];
    const opened: Harness["opened"] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    cleanups.push(() => act(() => root.unmount()));
    const openViewer = (items: MediaItem[], index: number, viewerOpts?: MediaViewerOptions) =>
        viewer.push({ items, index, ...viewerOpts });
    const onOpenFile = (path: string, line?: number) => opened.push({ path, line });
    const media = opts && "media" in opts ? opts.media : MEDIA;
    const tree = (markdown: string, isStreaming?: boolean): ReactNode => (
        <SdkMediaProvider
            sessionId="s1"
            transport={transport}
            media={media}
            host={opts?.host}
            openViewer={openViewer}>
            <SdkMarkdown text={markdown} isStreaming={isStreaming} onOpenFile={onOpenFile} />
        </SdkMediaProvider>
    );
    const render = async (markdown: string, renderOpts?: { isStreaming?: boolean }) => {
        await act(async () => {
            root.render(tree(markdown, renderOpts?.isStreaming));
        });
        await act(async () => {
            await Promise.resolve();
        });
    };
    await render(text, { isStreaming: opts?.isStreaming });
    return { container, mints, viewer, opened, render };
}

function img(container: HTMLElement): HTMLImageElement {
    const el = container.querySelector("img");
    if (!el) throw new Error("no img");
    return el;
}

function link(container: HTMLElement, label: string): HTMLAnchorElement {
    const el = Array.from(container.querySelectorAll("a")).find((a) => a.textContent === label);
    if (!el) throw new Error(`no link ${label}`);
    return el;
}

/** Returns the event: `defaultPrevented` is false when the link's own behaviour is left to run. */
function click(el: Element, init?: MouseEventInit): MouseEvent {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, ...init });
    act(() => {
        el.dispatchEvent(event);
    });
    return event;
}

function linkHost() {
    const inApp: string[] = [];
    const external: string[] = [];
    const host: MediaHostCallbacks = {
        onOpenUrl: (url) => inApp.push(url),
        onOpenExternalUrl: (url) => external.push(url),
    };
    return { host, inApp, external };
}

describe("SdkMarkdown media", () => {
    test("a file image mints through the transport and loads from the backend origin", async () => {
        const { container, mints } = await mount("![](/tmp/a.png)");
        expect(mints).toEqual([
            { sessionId: "s1", resource: { kind: "file", path: "/tmp/a.png" } },
        ]);
        expect(img(container).getAttribute("src")).toBe("http://127.0.0.1:4000/api/media/t1/file");
        expect(img(container).getAttribute("loading")).toBe("lazy");
    });

    test("a direct image renders as is with no request", async () => {
        const { container, mints } = await mount("![](https://x.test/a.png)");
        expect(mints).toHaveLength(0);
        expect(img(container).getAttribute("src")).toBe("https://x.test/a.png");
    });

    test("a file: URL mints its decoded path", async () => {
        const { mints } = await mount("![](file:///tmp/%C3%A9.png)");
        expect(mints.map((m) => m.resource)).toEqual([{ kind: "file", path: "/tmp/é.png" }]);
    });

    test("an encoded # stays part of the file name", async () => {
        const { mints } = await mount("![](</tmp/a%23b.png>)");
        expect(mints.map((m) => m.resource)).toEqual([{ kind: "file", path: "/tmp/a#b.png" }]);
    });

    test("a data: image renders directly", async () => {
        const { container, mints } = await mount("![](data:image/png;base64,iVBO)");
        expect(mints).toHaveLength(0);
        expect(img(container).getAttribute("src")).toBe("data:image/png;base64,iVBO");
    });

    test("a non-media image destination is the file link", async () => {
        const { container, mints, opened } = await mount("![](notes.txt)");
        expect(mints).toHaveLength(0);
        expect(container.querySelector("img")).toBeNull();
        const anchor = container.querySelector("a");
        if (!anchor) throw new Error("no link");
        click(anchor);
        expect(opened).toEqual([{ path: "notes.txt", line: undefined }]);
    });

    test("a link to an image opens the viewer; with a modifier it opens the file", async () => {
        const { container, viewer, opened } = await mount("See [shot](/tmp/a.png)");
        click(link(container, "shot"));
        expect(viewer).toHaveLength(1);
        expect(opened).toHaveLength(0);
        click(link(container, "shot"), { metaKey: true });
        expect(viewer).toHaveLength(1);
        expect(opened).toEqual([{ path: "/tmp/a.png", line: undefined }]);
    });

    test("a path:line link still opens the editor at that line", async () => {
        const { container, viewer, opened } = await mount("[src](src/x.ts:12)");
        click(link(container, "src"));
        expect(opened).toEqual([{ path: "src/x.ts", line: 12 }]);
        expect(viewer).toHaveLength(0);
    });

    test("a backend without media shows the image as unavailable", async () => {
        const { container, mints } = await mount("![](/tmp/a.png)", {
            media: { ...MEDIA, readSupported: false },
        });
        expect(mints).toHaveLength(0);
        expect(container.querySelector("img")).toBeNull();
        expect(container.textContent).toContain("Image unavailable");
    });

    test("a message holding only a media link opens a one-item viewer", async () => {
        const { container, viewer } = await mount("[shot](/tmp/a.png)");
        click(link(container, "shot"));
        expect(viewer).toHaveLength(1);
        expect(viewer[0]?.index).toBe(0);
        expect(viewer[0]?.items.map((i) => i.path)).toEqual(["/tmp/a.png"]);
    });

    test("a link to audio opens the viewer with an audio item", async () => {
        const { container, viewer } = await mount("[song](/tmp/a.m4a)");
        click(link(container, "song"));
        expect(viewer[0]?.items[viewer[0].index]?.kind).toBe("audio");
    });

    test("a file link's #t= fragment is handed to the viewer", async () => {
        const { container, viewer } = await mount("[clip](/tmp/a.mp4#t=10)");
        click(link(container, "clip"));
        expect(viewer[0]?.items[viewer[0].index]?.path).toBe("/tmp/a.mp4");
        expect(viewer[0]?.fragment).toBe("#t=10");
    });

    test("clicking a direct image opens the viewer at it", async () => {
        const { container, viewer } = await mount("![](/tmp/a.png)\n\n![](https://x.test/a.png)");
        const direct = Array.from(container.querySelectorAll("img")).find(
            (el) => el.getAttribute("src") === "https://x.test/a.png",
        );
        if (!direct) throw new Error("no direct img");
        click(direct);
        expect(viewer).toHaveLength(1);
        expect(viewer[0]?.index).toBe(1);
        expect(viewer[0]?.items).toHaveLength(2);
    });

    test("Enter on an image opens the viewer", async () => {
        const { container, viewer } = await mount("![](/tmp/a.png)");
        act(() => {
            img(container).dispatchEvent(
                new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
            );
        });
        expect(viewer).toHaveLength(1);
    });

    test("a linked thumbnail follows the link destination", async () => {
        const { container, viewer } = await mount("[![](/tmp/a.png)](/tmp/b.png)");
        click(img(container));
        expect(viewer).toHaveLength(1);
        const { items, index } = viewer[0] ?? { items: [], index: -1 };
        expect(items[index]?.path).toBe("/tmp/b.png");
    });

    test("video and audio embeds render players that mint their files", async () => {
        const { container, mints } = await mount("![](/tmp/a.mp4)\n\n![](/tmp/b.mp3)");
        expect(mints.map((m) => m.resource)).toEqual([
            { kind: "file", path: "/tmp/a.mp4" },
            { kind: "file", path: "/tmp/b.mp3" },
        ]);
        const video = container.querySelector("video");
        const audio = container.querySelector("audio");
        expect(video?.getAttribute("src")).toBe("http://127.0.0.1:4000/api/media/t1/file");
        expect(video?.hasAttribute("controls")).toBe(true);
        expect(audio?.getAttribute("preload")).toBe("none");
        expect(audio?.getAttribute("src")).toBe("http://127.0.0.1:4000/api/media/t2/file");
    });

    test("a streaming message mints each image once across chunks", async () => {
        const h = await mount("Here ![](/tmp/a.png)", { isStreaming: true });
        await h.render("Here ![](/tmp/a.png) and more", { isStreaming: true });
        await h.render("Here ![](/tmp/a.png) and more\n\nNext block", { isStreaming: true });
        await h.render("Here ![](/tmp/a.png) and more\n\nNext block");
        expect(h.mints).toHaveLength(1);
        expect(img(h.container).getAttribute("src")).toBe(
            "http://127.0.0.1:4000/api/media/t1/file",
        );
    });

    test("a Windows drive path links to media and to a file line", async () => {
        const { container, viewer, opened } = await mount(
            "[shot](C:\\Users\\me\\a.png) [src](C:\\src\\a.ts:12)",
        );
        click(link(container, "shot"));
        expect(viewer[0]?.items.map((i) => i.path)).toEqual(["C:\\Users\\me\\a.png"]);
        click(link(container, "src"));
        expect(opened).toEqual([{ path: "C:\\src\\a.ts", line: 12 }]);
    });

    test("a fragment link owns its thumbnail", async () => {
        const { container, viewer } = await mount("[![](/tmp/a.png)](#details)");
        click(img(container));
        expect(viewer).toHaveLength(0);
    });

    test("a non-media embed inside a link is a plain label, not a nested link", async () => {
        const { container, opened } = await mount("[![notes](notes.txt)](https://example.test)");
        const anchors = container.querySelectorAll("a");
        expect(anchors).toHaveLength(1);
        expect(anchors[0]?.querySelector("a")).toBeNull();
        expect(anchors[0]?.textContent).toBe("notes");
        expect(opened).toHaveLength(0);
    });

    test("a modifier click on a media link opens the file without its fragment", async () => {
        const { container, opened } = await mount(
            "[seek](/tmp/movie.mp4#t=30) [odd](/tmp/100%25%23a.mp4)",
        );
        click(link(container, "seek"), { metaKey: true });
        click(link(container, "odd"), { metaKey: true });
        expect(opened.map((o) => o.path)).toEqual(["/tmp/movie.mp4", "/tmp/100%#a.mp4"]);
    });

    test("the gallery holds only what renders as media", async () => {
        const { container, viewer } = await mount("![](/tmp/a.png)\n\n![](notes.txt)");
        click(img(container));
        expect(viewer[0]?.items.map((i) => i.path)).toEqual(["/tmp/a.png"]);
    });

    test("a scheme-relative media link opens the viewer as https; other // links stay inert", async () => {
        const { container, viewer } = await mount(
            "[Screenshot](//example.test/shot.png) [page](//example.test/page)",
        );
        expect(Array.from(container.querySelectorAll("a")).map((a) => a.textContent)).toEqual([
            "Screenshot",
        ]);
        click(link(container, "Screenshot"));
        expect(viewer).toHaveLength(1);
        expect(viewer[0]?.items[viewer[0].index]?.source).toEqual({
            kind: "direct",
            uri: "https://example.test/shot.png",
        });
    });

    test("a web link opens in the app; with a modifier, in the system browser", async () => {
        const { host, inApp, external } = linkHost();
        const { container } = await mount("[docs](https://example.test/docs)", { host });
        expect(click(link(container, "docs")).defaultPrevented).toBe(true);
        expect(inApp).toEqual(["https://example.test/docs"]);
        expect(external).toEqual([]);
        expect(click(link(container, "docs"), { metaKey: true }).defaultPrevented).toBe(true);
        expect(inApp).toHaveLength(1);
        expect(external).toEqual(["https://example.test/docs"]);
    });

    test("a web URL written as inline code is a link", async () => {
        const { host, inApp, external } = linkHost();
        const url = "https://example.test/docs?a=1#b";
        const { container, viewer } = await mount(
            `See \`${url}\` and \`https://example.test/a.png\``,
            { host },
        );
        expect(link(container, url).querySelector("code")).toBeTruthy();
        expect(click(link(container, url)).defaultPrevented).toBe(true);
        expect(inApp).toEqual([url]);
        click(link(container, url), { metaKey: true });
        expect(external).toEqual([url]);
        click(link(container, "https://example.test/a.png"));
        expect(viewer).toHaveLength(1);
    });

    test("a command, placeholder or other scheme in inline code stays code", async () => {
        const { container } = await mount(
            "`curl https://example.test`, `https://<host>/api`, `https://*.example.test`, `taskflow://pair`",
        );
        expect(container.querySelectorAll("code")).toHaveLength(4);
        expect(container.querySelectorAll("a")).toHaveLength(0);
    });

    test("a web URL as code inside a link leaves the click to that link", async () => {
        const { host, inApp } = linkHost();
        const { container } = await mount("[`https://example.test/a`](https://example.test/b)", {
            host,
        });
        expect(container.querySelectorAll("a")).toHaveLength(1);
        click(link(container, "https://example.test/a"));
        expect(inApp).toEqual(["https://example.test/b"]);
    });

    test("a modifier click on a web media link opens it in the system browser", async () => {
        const { host, inApp, external } = linkHost();
        const { container, viewer } = await mount("[shot](https://example.test/a.png)", { host });
        click(link(container, "shot"));
        expect(viewer).toHaveLength(1);
        expect(click(link(container, "shot"), { metaKey: true }).defaultPrevented).toBe(true);
        expect(external).toEqual(["https://example.test/a.png"]);
        expect(viewer).toHaveLength(1);
        expect(inApp).toEqual([]);
    });

    test("mail links, and web links without a host, keep the link's own behaviour", async () => {
        const { host, inApp, external } = linkHost();
        const mail = await mount("[mail](mailto:a@example.test)", { host });
        expect(click(link(mail.container, "mail")).defaultPrevented).toBe(false);
        expect([...inApp, ...external]).toEqual([]);
        const bare = await mount("[docs](https://example.test/docs)");
        expect(click(link(bare.container, "docs")).defaultPrevented).toBe(false);
    });

    test("unsafe links stay inert", async () => {
        const { container } = await mount(
            "[bad](javascript:alert(1)) [proto](//evil.example/x) [ext](https://example.com)",
        );
        expect(Array.from(container.querySelectorAll("a")).map((a) => a.textContent)).toEqual([
            "ext",
        ]);
    });
});

/** A host whose machine has `files` (a folder ends in "/"), with /repo as the session's folder. */
function fileHost(files: string[]) {
    const folders: string[] = [];
    const host: MediaHostCallbacks = {
        findFile(path, named) {
            for (const folder of ["", ...named]) {
                const full = `/repo/${folder}${path}`;
                if (files.includes(full)) {
                    return Promise.resolve({ path: full, isDirectory: full.endsWith("/") });
                }
            }
            return Promise.resolve(null);
        },
        onOpenFolder: (path) => folders.push(path),
    };
    return { host, folders };
}

/** What an element has to do to be on screen; the test DOM's own observer never tells. */
function fakeScreen(allShown: boolean) {
    const original = globalThis.IntersectionObserver;
    const show: (() => void)[] = [];
    class FakeObserver {
        constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
        observe() {
            const enter = () => this.callback([{ isIntersecting: true }]);
            if (allShown) enter();
            else show.push(enter);
        }
        disconnect() {}
    }
    Object.assign(globalThis, { IntersectionObserver: FakeObserver });
    cleanups.push(() => Object.assign(globalThis, { IntersectionObserver: original }));
    return () => show.forEach((enter) => enter());
}

describe("files named in inline code", () => {
    test("open: a file with its line, a folder, and media in the viewer", async () => {
        fakeScreen(true);
        const { host, folders } = fileHost(["/repo/src/a.ts", "/repo/shots/", "/repo/shots/b.jpg"]);
        const { container, opened, viewer } = await mount(
            "See `src/a.ts:12-20`, `shots/` and `shots/b.jpg`.",
            { host },
        );
        click(link(container, "src/a.ts:12-20"));
        expect(opened).toEqual([{ path: "/repo/src/a.ts", line: 12 }]);
        click(link(container, "shots/"));
        expect(folders).toEqual(["/repo/shots/"]);
        click(link(container, "shots/b.jpg"));
        expect(viewer[0]?.items[viewer[0].index]?.path).toBe("/repo/shots/b.jpg");
        click(link(container, "shots/b.jpg"), { metaKey: true });
        expect(opened.at(-1)).toEqual({ path: "/repo/shots/b.jpg", line: undefined });
    });

    test("a bare name is found in a folder the message names", async () => {
        fakeScreen(true);
        const { host } = fileHost(["/repo/shots/t03/gate.jpg", "/repo/shots/t03/clip/a.mp4"]);
        const { container, viewer } = await mount(
            "To look at, in `shots/t03/`:\n\n- `gate.jpg`: now\n- `clip/a.mp4`: the walk",
            { host },
        );
        click(link(container, "gate.jpg"));
        click(link(container, "clip/a.mp4"));
        expect(viewer.map(({ items, index }) => items[index]?.path)).toEqual([
            "/repo/shots/t03/gate.jpg",
            "/repo/shots/t03/clip/a.mp4",
        ]);
    });

    test("code that names no file stays code, and isn't asked about when it can't be a path", async () => {
        fakeScreen(true);
        const asked: string[] = [];
        const host: MediaHostCallbacks = {
            findFile(path) {
                asked.push(path);
                return Promise.resolve(null);
            },
        };
        const { container } = await mount(
            "`missing.ts`, `bun test src/a.ts`, `foo()`, `src`, `*.png`, `\\\\host\\share\\a.ts`, `//host/a.ts`",
            { host },
        );
        expect(container.querySelectorAll("code")).toHaveLength(7);
        expect(Array.from(container.querySelectorAll("a code"))).toHaveLength(0);
        expect(asked).toEqual(["missing.ts"]);
    });

    test("a web URL is not looked up as a file", async () => {
        fakeScreen(true);
        const asked: string[] = [];
        const host: MediaHostCallbacks = {
            findFile(path) {
                asked.push(path);
                return Promise.resolve(null);
            },
        };
        await mount("`https://x.test/a.ts`", { host });
        expect(asked).toEqual([]);
    });

    test("code in a link opens the link", async () => {
        fakeScreen(true);
        const { host } = fileHost(["/repo/src/a.ts"]);
        const { container } = await mount("[`src/a.ts`](docs/b.md)", { host });
        expect(container.querySelectorAll("a")).toHaveLength(1);
    });

    test("is looked up once it is on screen", async () => {
        const showAll = fakeScreen(false);
        const { host } = fileHost(["/repo/src/a.ts"]);
        const { container } = await mount("See `src/a.ts`", { host });
        expect(container.querySelector("a")).toBeNull();
        await act(async () => {
            showAll();
            await Promise.resolve();
        });
        expect(link(container, "src/a.ts")).toBeTruthy();
    });

    test("a streaming text asks once for a name while more words arrive", async () => {
        fakeScreen(true);
        const asked: string[] = [];
        const host: MediaHostCallbacks = {
            findFile(path) {
                asked.push(path);
                return Promise.resolve(null);
            },
        };
        const { render } = await mount("See `src/a.ts` and", { host, isStreaming: true });
        await render("See `src/a.ts` and then", { isStreaming: true });
        await render("See `src/a.ts` and then more", { isStreaming: true });
        expect(asked).toEqual(["src/a.ts"]);
    });
});

describe("fenced code blocks", () => {
    test("highlights Swift fenced code blocks regardless of fence case", async () => {
        const { container } = await mount("```Swift\n@MainActor\nfunc run() -> Int { 1 }\n```");
        const code = container.querySelector("code.language-swift");
        expect(code).not.toBeNull();
        const tokens = Array.from(code?.querySelectorAll("span.token") ?? []);
        expect(tokens.find((el) => el.textContent === "@MainActor")?.className).toContain(
            "attribute",
        );
        expect(tokens.find((el) => el.textContent === "func")).toBeTruthy();
        expect(tokens.find((el) => el.textContent === "run")?.className).toContain(
            "function-definition",
        );
        expect(tokens.find((el) => el.textContent === "Int")).toBeTruthy();
    });

    test("defers Prism highlighting inside the active streaming tail until completed or finished", async () => {
        const h = await mount("```ts\nconst answer = 42;\n```", { isStreaming: true });
        expect(h.container.querySelector("code.language-ts")).not.toBeNull();
        expect(h.container.querySelectorAll("span.token")).toHaveLength(0);

        // Once another block starts after a blank line, the completed first block highlights
        // while a new code block in the streaming tail stays plain.
        await h.render("```ts\nconst answer = 42;\n```\n\n```ts\nconst pending = 99;\n```", {
            isStreaming: true,
        });
        const codeBlocks = Array.from(h.container.querySelectorAll("code.language-ts"));
        expect(codeBlocks).toHaveLength(2);
        expect(codeBlocks[0]?.querySelectorAll("span.token").length).toBeGreaterThan(0);
        expect(codeBlocks[1]?.querySelectorAll("span.token")).toHaveLength(0);

        // Once streaming finishes, the tail block highlights too.
        await h.render("```ts\nconst answer = 42;\n```\n\n```ts\nconst pending = 99;\n```", {
            isStreaming: false,
        });
        const finalBlocks = Array.from(h.container.querySelectorAll("code.language-ts"));
        expect(finalBlocks[1]?.querySelectorAll("span.token").length).toBeGreaterThan(0);
    });

    test("falls back to plain code when a fenced block exceeds the char or line cap", async () => {
        const manyLines = Array.from({ length: 501 }, (_, i) => `const x${i} = ${i};`).join("\n");
        const { container } = await mount(`\`\`\`ts\n${manyLines}\n\`\`\``);
        const code = container.querySelector("code.language-ts");
        expect(code).not.toBeNull();
        expect(code?.querySelectorAll("span.token")).toHaveLength(0);
    });
});
