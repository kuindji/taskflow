import {
    Children,
    useEffect,
    useLayoutEffect,
    useMemo,
    useState,
    useCallback,
    useRef,
} from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkFrontmatter from "remark-frontmatter";
import remarkMath from "remark-math";
import rehypeSlug from "rehype-slug";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import GithubSlugger from "github-slugger";
import type { Components, Options } from "react-markdown";
import { useFileStore } from "@/stores/file-store";
import { useSessionStore } from "@/stores/session-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useThemeStore } from "@/stores/theme-store";
import { useUIStore } from "@/stores/ui-store";
import { cn } from "@/lib/utils";
import { onEvent } from "@/lib/connection-registry";
import { fileChangeCovers } from "@/lib/file-change";
import { markdownUrlTransform, resolveLinkTarget } from "@/lib/markdown/link-target";
import { FrontmatterHeader } from "@/components/panes/markdown/FrontmatterHeader";
import { CodeBlock } from "@/components/panes/markdown/CodeBlock";
import { MermaidBlock } from "@/components/panes/markdown/MermaidBlock";
import { toggleTaskListItemAtLine, relocateTaskLine } from "@/lib/markdown/task-list";
import { rehypeTaskListLine } from "@/lib/markdown/rehype-task-list-line";
import { remarkWikiLink } from "@/lib/markdown/remark-wiki-link";
import { WikiRail } from "@/components/panes/markdown/WikiRail";
import { resolveWikiPageHref } from "@/lib/wiki/page-path";
import { persistWikiRail } from "@/components/panes/markdown/wiki-rail-settings";
import { ResizeHandle } from "@/components/ResizeHandle";
import { useWikiRoot } from "@/hooks/useWikiRoot";
import { useWikiStore } from "@/stores/wiki-store";
import { useWorkspaceBackend } from "@/hooks/useWorkspaceBackend";
import { useWorkspaceFileWatch } from "@/hooks/useWorkspaceFileWatch";
import { rawFileUrl } from "@/lib/backend-url";
import { openFileInApp } from "@/lib/open-file";
import { useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import {
    MSG,
    DEFAULT_EDITOR_FONT_SIZE,
    DEFAULT_EDITOR_FONT_FAMILY,
    DEFAULT_EDITOR_MARKDOWN_WIDTH,
    markdownWidthCss,
    extractOutline,
    dirnameOf,
    isLightColor,
    joinRelative,
    parseFrontmatter,
} from "@taskflow/shared";
import type { FileChangeEvent } from "@taskflow/shared";

interface MarkdownPaneImplProps {
    filePath: string;
    tabId: string;
    workspaceKey: string;
}

const rehypePlugins = [rehypeSlug, rehypeTaskListLine, rehypeKatex];

type RemarkPlugins = NonNullable<Options["remarkPlugins"]>;

/**
 * Pending "#heading" for a page about to be navigated to. Keyed per pane as
 * well as per path: the same file can be open in two panes navigating to two
 * different fragments at once, and a path-only key would let whichever pane
 * loaded first consume — and delete — the other pane's target.
 */
const pendingHashes = new Map<string, string>();

function pendingHashKey(workspaceKey: string, tabId: string, filePath: string): string {
    return `${workspaceKey}\u0000${tabId}\u0000${filePath}`;
}

/**
 * Checkbox writes in flight, keyed by file path. A checkbox click is a
 * read-check-write over the whole file, and two panes can show the same file
 * (a split, or the same doc in two workspaces), so the queue has to be per
 * *file* rather than per pane: a per-pane queue still lets both panes read the
 * same pre-click bytes and lets the second write bury the first.
 */
const toggleChains = new Map<string, Promise<void>>();

function queueToggle(filePath: string, run: () => Promise<void>): void {
    const previous = toggleChains.get(filePath) ?? Promise.resolve();
    // `then(run, run)` — a rejected predecessor must not wedge the queue.
    const chain = previous.then(run, run).finally(() => {
        if (toggleChains.get(filePath) === chain) toggleChains.delete(filePath);
    });
    toggleChains.set(filePath, chain);
}

/**
 * Scroll to a heading. Tries the fragment verbatim first, then its slugged
 * form, because a hand-written `#Exchange Rates` (and, in Stage 2, a
 * `[[page#Exchange Rates]]`) must reach the id `rehype-slug` actually emitted.
 */
function scrollToHash(container: HTMLElement | null, hash: string): void {
    if (!container || hash === "") return;
    const slugged = new GithubSlugger().slug(hash);
    for (const candidate of [hash, slugged]) {
        const target = container.querySelector(`#${CSS.escape(candidate)}`);
        if (target) {
            target.scrollIntoView({ block: "start" });
            return;
        }
    }
}

function MarkdownPaneImpl({ filePath, tabId, workspaceKey }: MarkdownPaneImplProps) {
    const [content, setContent] = useState("");
    // The path `content` actually holds. `filePath` changes the moment the tab
    // navigates, well before the new file has been read, so effects that must
    // act on rendered content gate on this rather than on `filePath`/`loading`.
    const [loadedPath, setLoadedPath] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    /** A checkbox click that could not be saved, shown while its file is; the next click clears it. */
    const [toggleError, setToggleError] = useState<{ path: string; message: string } | null>(null);
    const workspace = useActiveWorkspace();
    const readFile = useFileStore((s) => s.readFile);
    const writeFile = useFileStore((s) => s.writeFile);
    const editorFontSize = useSettingsStore(
        (s) => s.settings?.editor?.fontSize ?? DEFAULT_EDITOR_FONT_SIZE,
    );
    const editorFontFamily = useSettingsStore(
        (s) => s.settings?.editor?.fontFamily ?? DEFAULT_EDITOR_FONT_FAMILY,
    );
    const markdownWidth = useSettingsStore(
        (s) => s.settings?.editor?.markdownWidth ?? DEFAULT_EDITOR_MARKDOWN_WIDTH,
    );
    const isLightTheme = useThemeStore((s) => isLightColor(s.resolved.css["--background"]));
    const wikiRoot = useWikiRoot();
    const backendId = useWorkspaceBackend();
    useWorkspaceFileWatch(backendId, filePath);
    const wikiIndex = useWikiStore((s) =>
        backendId && wikiRoot ? s.indexByBackend[backendId]?.[wikiRoot] : undefined,
    );
    const fetchWikiIndex = useWikiStore((s) => s.fetchIndex);

    useEffect(() => {
        if (backendId && wikiRoot) void fetchWikiIndex(backendId, wikiRoot);
    }, [backendId, fetchWikiIndex, wikiRoot]);

    /** Page id → path relative to the wiki root, for every indexed page. */
    const wikiPathById = useMemo(
        () => new Map((wikiIndex?.pages ?? []).map((page) => [page.id, page.path])),
        [wikiIndex],
    );

    const remarkPlugins = useMemo<RemarkPlugins>(() => {
        const base = [remarkGfm, remarkFrontmatter, remarkMath];
        // Wiki-links are only meaningful with a root to resolve against.
        if (wikiRoot === null) return base;
        return [
            ...base,
            [
                remarkWikiLink,
                {
                    resolve: (target: string) =>
                        resolveWikiPageHref(wikiRoot, wikiPathById, target),
                },
            ],
        ];
    }, [wikiPathById, wikiRoot]);

    const wikiRailOpen = useUIStore((s) => s.wikiRailOpen);
    const wikiRailWidth = useUIStore((s) => s.wikiRailWidth);
    const outline = useMemo(() => extractOutline(content), [content]);
    const wikiPageId = useMemo(() => {
        if (wikiRoot === null || !filePath.startsWith(`${wikiRoot}/`)) return null;
        return filePath.slice(wikiRoot.length + 1).replace(/\.(md|markdown)$/i, "");
    }, [filePath, wikiRoot]);

    const loadIdRef = useRef(0);
    // The path this pane is actually showing. A queued checkbox write closes
    // over the path it was clicked in, which the tab may have navigated away
    // from by the time the write runs; the write itself still belongs to the
    // old file, but nothing it learns may be pushed into this pane's state.
    const shownPathRef = useRef(filePath);
    const scrollRef = useRef<HTMLDivElement | null>(null);
    // The rail needs the scroll container as *state* (to re-run its observer
    // effect once it exists), while the rest of the pane reads it from a ref.
    // The callback must be stable: an inline one is a new identity every
    // render, so React detaches and reattaches it, and the resulting
    // null → node state churn re-renders forever.
    const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
    const setScrollContainer = useCallback((node: HTMLDivElement | null) => {
        scrollRef.current = node;
        setScrollEl(node);
    }, []);
    const scrollWriteRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    // Read imperatively, never subscribed: subscribing to the store would
    // re-render the pane on every scroll tick. `filePath` changes in place when
    // the tab navigates, so this is re-seeded for each page.
    const initialScrollTopRef = useRef(0);
    // Mirrors the container's scrollTop synchronously. React detaches DOM refs
    // in the mutation phase, before passive effect cleanup runs, so the unmount
    // flush below cannot read `scrollRef.current` — it reads this instead.
    const lastScrollTopRef = useRef(0);

    // Layout, not passive: layout effects run inside the commit, with no
    // microtask checkpoint between the DOM update and this line, so a queued
    // write's continuation can never observe the ref one navigation behind.
    useLayoutEffect(() => {
        shownPathRef.current = filePath;
    }, [filePath]);

    useEffect(() => {
        // Drop any throttled write still holding the previous page's offset;
        // navigation has already reset the tab's stored offset to 0.
        if (scrollWriteRef.current) {
            clearTimeout(scrollWriteRef.current);
            scrollWriteRef.current = null;
        }
        const stored =
            useSessionStore.getState().tabsByWorkspace[workspaceKey]?.find((t) => t.id === tabId)
                ?.previewScrollTop ?? 0;
        initialScrollTopRef.current = stored;
        // Seed the mirror too, so an unmount before the content finishes loading
        // re-writes the stored offset rather than clobbering it with 0.
        lastScrollTopRef.current = stored;
    }, [filePath, tabId, workspaceKey]);

    const handleScroll = useCallback(() => {
        const top = scrollRef.current?.scrollTop;
        if (top !== undefined) lastScrollTopRef.current = top;
        if (scrollWriteRef.current) return;
        scrollWriteRef.current = setTimeout(() => {
            scrollWriteRef.current = null;
            useSessionStore
                .getState()
                .setTabScrollTop(workspaceKey, tabId, lastScrollTopRef.current);
        }, 150);
    }, [tabId, workspaceKey]);

    // Flush the pending offset on unmount (the preview→edit swap unmounts this pane).
    useEffect(() => {
        return () => {
            if (scrollWriteRef.current) clearTimeout(scrollWriteRef.current);
            useSessionStore
                .getState()
                .setTabScrollTop(workspaceKey, tabId, lastScrollTopRef.current);
        };
    }, [tabId, workspaceKey]);

    const loadContent = useCallback(async () => {
        const loadId = ++loadIdRef.current;
        // No machine yet, nothing to read from; the pane keeps loading.
        if (backendId === null) return;
        try {
            const { content: text } = await readFile(backendId, filePath);
            if (loadId !== loadIdRef.current) return;
            setContent(text);
            setLoadedPath(filePath);
            setError(null);
        } catch (err: unknown) {
            if (loadId !== loadIdRef.current) return;
            const message = err instanceof Error ? err.message : "Failed to read file";
            setContent("");
            setLoadedPath(null);
            setError(message);
        } finally {
            if (loadId === loadIdRef.current) {
                setLoading(false);
            }
        }
    }, [backendId, filePath, readFile]);

    // Initial load
    useEffect(() => {
        setLoading(true);
        void loadContent();
    }, [loadContent]);

    // Track file changes
    useEffect(() => {
        return onEvent(MSG.FILE_CHANGED, (payload, fromBackendId) => {
            // The same path on another machine is another file.
            if (fromBackendId !== backendId) return;
            if (fileChangeCovers(payload as FileChangeEvent, filePath)) void loadContent();
        });
    }, [backendId, filePath, loadContent]);

    // FILE_CHANGED covers files under the workspace root this pane watches. A
    // wiki page also reloads when its indexed mtime moves (the wiki index is
    // watched on its own), which covers a wiki outside the workspace. Keyed by path: a navigation is loaded by the effect above.
    const wikiPageMtime = useMemo(
        () =>
            wikiPageId === null
                ? undefined
                : wikiIndex?.pages.find((page) => page.id === wikiPageId)?.mtimeMs,
        [wikiIndex, wikiPageId],
    );
    const seenWikiPageRef = useRef({ filePath, mtimeMs: wikiPageMtime });
    useEffect(() => {
        const seen = seenWikiPageRef.current;
        seenWikiPageRef.current = { filePath, mtimeMs: wikiPageMtime };
        if (seen.filePath !== filePath || seen.mtimeMs === undefined) return;
        if (wikiPageMtime === undefined || wikiPageMtime === seen.mtimeMs) return;
        void loadContent();
    }, [filePath, loadContent, wikiPageMtime]);

    // Restore once *this file's* content has rendered. Gating on `loadedPath`
    // rather than `loading` matters: on an in-tab navigation `filePath` changes
    // in the same commit that `loading` is still false from the previous file,
    // so a `loading`-gated effect would run against the outgoing document and
    // consume the pending fragment before the destination ever rendered.
    useEffect(() => {
        if (loadedPath !== filePath) return;
        const el = scrollRef.current;
        if (!el) return;
        const key = pendingHashKey(workspaceKey, tabId, filePath);
        const hash = pendingHashes.get(key);
        if (hash !== undefined) {
            pendingHashes.delete(key);
            scrollToHash(el, hash);
            return;
        }
        el.scrollTop = initialScrollTopRef.current;
        lastScrollTopRef.current = initialScrollTopRef.current;
    }, [filePath, loadedPath, tabId, workspaceKey]);

    const frontmatter = useMemo(() => parseFrontmatter(content), [content]);

    // The rail sits on the right, so dragging right must shrink it.
    const handleRailResize = useCallback((delta: number) => {
        const { wikiRailWidth, setWikiRailWidth } = useUIStore.getState();
        setWikiRailWidth(wikiRailWidth - delta);
    }, []);

    /** Open another wiki page in this tab, from the rail's children/backlinks. */
    const handleOpenPage = useCallback(
        (targetId: string) => {
            if (wikiRoot === null) return;
            const { href } = resolveWikiPageHref(wikiRoot, wikiPathById, targetId);
            useSessionStore.getState().navigateTab(workspaceKey, tabId, href);
        },
        [tabId, wikiPathById, wikiRoot, workspaceKey],
    );

    // Frontmatter targets are wiki-style page paths without an extension
    // ("business/money"), which are relative to the *wiki root*, not to the
    // current file. Without a wiki root there is nothing to resolve against, so
    // they fall back to being relative to the current file — correct for
    // same-folder siblings and harmless otherwise, since a missing file simply
    // fails to open.
    const handleFrontmatterNavigate = useCallback(
        (target: string) => {
            const path =
                wikiRoot === null
                    ? joinRelative(
                          dirnameOf(filePath),
                          /\.mdx?$|\.markdown$/i.test(target) ? target : `${target}.md`,
                      )
                    : resolveWikiPageHref(wikiRoot, wikiPathById, target).href;
            useSessionStore.getState().navigateTab(workspaceKey, tabId, path);
        },
        [filePath, tabId, wikiPathById, wikiRoot, workspaceKey],
    );

    /**
     * Toggle a checkbox against the file on disk rather than against the
     * pane's `content` snapshot. Two panes hold independent snapshots and only
     * converge once the watcher's FILE_CHANGED event lands, so a
     * snapshot-based write silently reverts whatever the other pane changed
     * inside that window.
     *
     * A click made while the file was being rewritten under the pane is
     * dropped rather than re-applied, so a fast second click on the *same* box
     * can be swallowed — checked once instead of checked-then-unchecked. That
     * is the deliberate trade: a lost click is recoverable, a click applied to
     * the wrong item is not.
     *
     * The write names the text it was computed from, so an edit landing between
     * the read and the write (an agent's, say) is refused rather than buried.
     * The click is then re-applied to the fresh text once; a second refusal
     * gives up and says so.
     */
    const toggleTaskLine = useCallback(
        (path: string, snapshot: string, line: number) => {
            // The file lives on the machine the pane showed it from.
            if (backendId === null) return;
            queueToggle(path, async () => {
                const loadId = loadIdRef.current;
                // The write belongs to `path` — the document the clicked
                // checkbox was rendered from — which the tab may have
                // navigated away from since. That still makes it the right
                // file to write; it just makes this pane the wrong place to
                // put anything the write learns.
                const stillShown = () =>
                    shownPathRef.current === path && loadId === loadIdRef.current;
                if (stillShown()) setToggleError(null);
                for (let attempt = 0; attempt < 2; attempt++) {
                    let current: string;
                    let hash: string;
                    try {
                        ({ content: current, hash } = await readFile(backendId, path));
                    } catch {
                        if (stillShown()) void loadContent();
                        return;
                    }
                    const target =
                        current === snapshot ? line : relocateTaskLine(snapshot, current, line);
                    if (target === null) {
                        // The item moved or was already toggled by someone else.
                        // Show what is on disk and drop the click.
                        if (stillShown()) setContent(current);
                        return;
                    }
                    const next = toggleTaskListItemAtLine(current, target);
                    if (next === current) return;
                    if (stillShown()) setContent(next);
                    try {
                        const result = await writeFile(backendId, path, next, hash);
                        if (result.success) return;
                    } catch {
                        if (stillShown()) void loadContent();
                        return;
                    }
                }
                if (!stillShown()) return;
                setToggleError({
                    path,
                    message: "The file kept changing on disk; the checkbox was not saved.",
                });
                void loadContent();
            });
        },
        [backendId, loadContent, readFile, writeFile],
    );

    const handleClick = useCallback(
        (event: React.MouseEvent<HTMLDivElement>) => {
            const target = event.target;
            if (!(target instanceof HTMLElement)) return;

            if (target instanceof HTMLInputElement && target.type === "checkbox") {
                const item = target.closest<HTMLElement>("li[data-source-line]");
                const line = Number(item?.dataset.sourceLine);
                if (!Number.isFinite(line)) return;
                // `loadedPath`, not `filePath`: what was clicked is what
                // `content` was rendered from, and for the moment between a
                // navigation commit and the new file's load those differ.
                if (loadedPath === null) return;
                toggleTaskLine(loadedPath, content, line);
                return;
            }

            const anchor = target.closest("a");
            if (!anchor) return;
            const href = anchor.getAttribute("href");
            if (href === null) return;

            // Nothing in a markdown preview should ever navigate the webview itself.
            event.preventDefault();
            const action = resolveLinkTarget(href, filePath);

            switch (action.kind) {
                case "anchor":
                    scrollToHash(scrollRef.current, action.hash);
                    break;
                case "markdown":
                    // An explicit self-link ("./doc.md#target" from doc.md) is
                    // just an anchor: `navigateTab` is a no-op for the path
                    // already shown, so nothing would re-run to consume a
                    // pending hash. Scroll here instead.
                    if (action.path === filePath) {
                        if (action.hash !== undefined) {
                            scrollToHash(scrollRef.current, action.hash);
                        }
                        break;
                    }
                    // Record before navigating: `navigateTab` synchronously
                    // re-renders this pane with the new path.
                    if (action.hash !== undefined) {
                        pendingHashes.set(
                            pendingHashKey(workspaceKey, tabId, action.path),
                            action.hash,
                        );
                    }
                    useSessionStore.getState().navigateTab(workspaceKey, tabId, action.path);
                    break;
                case "file": {
                    const owner =
                        workspace.scope === "task"
                            ? { taskId: workspace.task.id }
                            : workspace.scope === "project"
                              ? { projectId: workspace.project.id }
                              : undefined;
                    void openFileInApp(action.path, workspaceKey, owner);
                    break;
                }
                case "external":
                    void window.taskflow?.openExternalUrl(action.url);
                    break;
                case "ignore":
                    break;
            }
        },
        [content, filePath, loadedPath, tabId, toggleTaskLine, workspace, workspaceKey],
    );

    // Closes over `filePath`, which changes in place when the tab navigates.
    const components: Components = useMemo(
        () => ({
            code({ className, children, ...rest }) {
                const match = /language-(\w+)/.exec(className ?? "");
                const codeString = Children.toArray(children)
                    .map((child) => {
                        if (typeof child === "string" || typeof child === "number") {
                            return String(child);
                        }

                        return "";
                    })
                    .join("")
                    .replace(/\n$/, "");

                if (match?.[1] === "mermaid") {
                    return <MermaidBlock code={codeString} />;
                }

                if (match) {
                    return (
                        <CodeBlock
                            code={codeString}
                            language={match[1]}
                            fontSize={editorFontSize}
                        />
                    );
                }

                return (
                    <code className={className} {...rest}>
                        {children}
                    </code>
                );
            },
            input({ ...rest }) {
                if (rest.type === "checkbox") {
                    return <input {...rest} disabled={false} readOnly />;
                }
                return <input {...rest} />;
            },
            img({ src, alt, ...rest }) {
                const source = typeof src === "string" ? src : "";
                if (source === "" || /^(https?:|data:)/i.test(source)) {
                    return <img src={source} alt={alt ?? ""} {...rest} />;
                }
                const absolute = joinRelative(dirnameOf(filePath), source);
                const url = backendId === null ? null : rawFileUrl(backendId, absolute);
                if (url === null) return <img alt={alt ?? ""} {...rest} />;
                return <img src={url} alt={alt ?? ""} {...rest} />;
            },
        }),
        [backendId, editorFontSize, filePath],
    );

    // react-markdown parses and transforms the whole document on every render
    // of its element, with no memoization of its own. The pane re-renders on
    // unrelated store updates (a session starting, a title being generated),
    // and markdown tabs stay mounted while hidden, so without this every open
    // document was re-parsed and re-highlighted on each such update.
    const rendered = useMemo(
        () => (
            <Markdown
                remarkPlugins={remarkPlugins}
                rehypePlugins={rehypePlugins}
                urlTransform={markdownUrlTransform}
                components={components}>
                {content}
            </Markdown>
        ),
        [components, content, remarkPlugins],
    );

    if (loading) {
        return (
            <div className="text-muted-foreground flex flex-1 items-center justify-center">
                Loading...
            </div>
        );
    }

    if (error) {
        return (
            <div className="text-destructive flex flex-1 items-center justify-center">{error}</div>
        );
    }

    return (
        <div className="flex min-h-0 min-w-0 flex-1">
            <div
                ref={setScrollContainer}
                onScroll={handleScroll}
                onClick={handleClick}
                className="min-h-0 min-w-0 flex-1 overflow-auto p-6">
                {toggleError?.path === loadedPath && (
                    <div role="alert" className="text-destructive mb-4 text-sm">
                        {toggleError.message}
                    </div>
                )}
                <div
                    className={cn(
                        "markdown-preview prose min-w-0",
                        !isLightTheme && "prose-invert",
                    )}
                    style={{
                        fontSize: editorFontSize,
                        fontFamily: editorFontFamily,
                        ["--markdown-measure" as string]: markdownWidthCss(markdownWidth),
                    }}>
                    {frontmatter && (
                        <FrontmatterHeader
                            frontmatter={frontmatter}
                            onNavigate={handleFrontmatterNavigate}
                        />
                    )}
                    {rendered}
                </div>
            </div>
            {wikiPageId !== null && wikiIndex && wikiRailOpen && (
                <ResizeHandle
                    onResize={handleRailResize}
                    onResizeEnd={persistWikiRail}
                    panelGap={0}
                />
            )}
            {wikiPageId !== null && wikiIndex && wikiRailOpen && (
                <div style={{ width: wikiRailWidth }} className="min-h-0 shrink-0">
                    <WikiRail
                        outline={outline}
                        index={wikiIndex}
                        pageId={wikiPageId}
                        scrollContainer={scrollEl}
                        onOpenPage={handleOpenPage}
                    />
                </div>
            )}
        </div>
    );
}

export default MarkdownPaneImpl;
