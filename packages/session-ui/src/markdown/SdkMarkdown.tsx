import {
    createContext,
    isValidElement,
    memo,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import type { ComponentPropsWithoutRef, CSSProperties, MouseEvent, ReactNode } from "react";
import Markdown from "react-markdown";
import type { Components, Options, UrlTransform } from "react-markdown";
import {
    INLINE_CODE_WEB_URL,
    classifyMarkdownMediaSource,
    isMediaLinkTarget,
    mediaKindFromPath,
} from "@taskflow/shared";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { SyntaxHighlighter } from "./prism-highlighter";
import { handleMarkdownFragmentClick, rehypeHeadingIds } from "./markdownFragments";
import { splitMarkdownBlocks } from "./markdownStreamBlocks";
import { namedFile, namedFolders, useFoundFile } from "./named-file";
import { cn } from "../utils/cn";
import { useSeen } from "../utils/use-seen";
import { ChatAudio } from "../media/ChatAudio";
import { ChatImage, MediaUnavailable } from "../media/ChatImage";
import { ChatVideo } from "../media/ChatVideo";
import { useSessionMedia, type MediaHostCallbacks } from "../media/media-context";
import {
    galleryAt,
    mediaItemFromDestination,
    mediaItemFromFilePath,
    messageMediaItems,
    type MediaItem,
} from "../media/media-items";

const remarkPlugins: NonNullable<Options["remarkPlugins"]> = [remarkGfm, remarkMath];
const rehypePlugins: NonNullable<Options["rehypePlugins"]> = [rehypeHeadingIds, rehypeKatex];

const SAFE_EXTERNAL_SCHEME = /^(?:https?|mailto):/i;
// The markdown pipeline percent-encodes `\` before the transform sees it.
const WINDOWS_DRIVE_PATH = /^[a-z]:(?:[\\/]|%5c)/i;
const FILE_LINE_COL_LINK = /^(.*?):(\d+)(?::\d+)?$/;
const UNSAFE_SCHEME = /^(?:javascript|vbscript|data|blob|file):/i;
const FILE_URL = /^file:/i;
const WHOLE_WEB_URL = new RegExp(`^(?:${INLINE_CODE_WEB_URL.source})$`, "i");

function sdkMarkdownLinkUrlTransform(rawUrl: string): string {
    const url = rawUrl.trim();
    if (!url) return "";
    if (url.startsWith("#")) return url;
    // Raw, so the link renderer classifies it once (percent escapes decoded after the split).
    if (FILE_URL.test(url)) return url;
    // A scheme-relative link is followed only to media, as the https URL images get.
    if (url.startsWith("//")) {
        const source = classifyMarkdownMediaSource(url);
        return source.kind === "direct" && isMediaLinkTarget(source.uri) ? source.uri : "";
    }
    if (SAFE_EXTERNAL_SCHEME.test(url)) return url;
    if (UNSAFE_SCHEME.test(url)) return "";
    if (WINDOWS_DRIVE_PATH.test(url)) return url;
    // Allow relative file paths including path:line and path:line:col.
    const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url);
    if (schemeMatch) {
        if (FILE_LINE_COL_LINK.test(url)) {
            return url;
        }
        return "";
    }
    return url;
}

/**
 * Image sources reach the renderer raw (`data:`, `blob:`, `//`, `file:` and paths undecoded) unless
 * blocked; links keep the link rules.
 */
const sdkMarkdownUrlTransform: UrlTransform = (url, key, node) => {
    if (key === "src" && node.tagName === "img") {
        return classifyMarkdownMediaSource(url).kind === "blocked" ? "" : url;
    }
    return sdkMarkdownLinkUrlTransform(url);
};

function splitLineSuffix(path: string): { path: string; line?: number } {
    const match = FILE_LINE_COL_LINK.exec(path);
    if (!match) return { path };
    return { path: match[1], line: Number.parseInt(match[2], 10) };
}

function parseFileLinkTarget(href: string): { path: string; line?: number } {
    if (FILE_URL.test(href)) {
        const source = classifyMarkdownMediaSource(href);
        return source.kind === "file" ? splitLineSuffix(source.path) : { path: "" };
    }
    const match = FILE_LINE_COL_LINK.exec(href);
    const rawPath = match ? match[1] : href;
    const line = match ? Number.parseInt(match[2], 10) : undefined;
    let decodedPath = rawPath;
    try {
        decodedPath = decodeURIComponent(rawPath);
    } catch {
        decodedPath = rawPath;
    }
    return { path: decodedPath, line };
}

const CODE_BLOCK_CUSTOM_STYLE: CSSProperties = {
    margin: 0,
    borderRadius: 0,
    background: "transparent",
    fontSize: "0.8125rem",
    lineHeight: "1.5",
    padding: "0.75rem",
};

/** Theme-derived Prism style map using the active Taskflow theme's contrast-checked ANSI vars. */
const SDK_PRISM_THEME: Record<string, CSSProperties> = {
    'code[class*="language-"]': {
        color: "var(--foreground)",
        background: "transparent",
        fontFamily: "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)",
        textAlign: "left",
        whiteSpace: "pre",
        wordSpacing: "normal",
        wordBreak: "normal",
        lineHeight: 1.5,
        tabSize: 2,
    },
    'pre[class*="language-"]': {
        color: "var(--foreground)",
        background: "transparent",
        margin: 0,
        overflow: "auto",
    },
    comment: { color: "var(--ansi-comment, var(--muted-foreground))", fontStyle: "italic" },
    prolog: { color: "var(--ansi-comment, var(--muted-foreground))" },
    cdata: { color: "var(--ansi-comment, var(--muted-foreground))" },
    doctype: { color: "var(--foreground)" },
    punctuation: { color: "var(--foreground)" },
    entity: { color: "var(--foreground)" },
    keyword: { color: "var(--ansi-magenta, var(--accent))" },
    atrule: { color: "var(--ansi-magenta, var(--accent))" },
    "class-name": { color: "var(--ansi-yellow, var(--warning))" },
    "attr-name": { color: "var(--ansi-yellow, var(--warning))" },
    boolean: { color: "var(--ansi-yellow, var(--warning))" },
    constant: { color: "var(--ansi-yellow, var(--warning))" },
    number: { color: "var(--ansi-yellow, var(--warning))" },
    string: { color: "var(--ansi-green, var(--success))" },
    char: { color: "var(--ansi-green, var(--success))" },
    selector: { color: "var(--ansi-green, var(--success))" },
    builtin: { color: "var(--ansi-green, var(--success))" },
    inserted: { color: "var(--ansi-green, var(--success))" },
    "attr-value": { color: "var(--ansi-green, var(--success))" },
    function: { color: "var(--ansi-blue, var(--accent))" },
    variable: { color: "var(--ansi-blue, var(--accent))" },
    operator: { color: "var(--ansi-cyan, var(--accent))" },
    url: { color: "var(--ansi-cyan, var(--accent))" },
    regex: { color: "var(--ansi-cyan, var(--accent))" },
    property: { color: "var(--ansi-red, var(--destructive))" },
    tag: { color: "var(--ansi-red, var(--destructive))" },
    symbol: { color: "var(--ansi-red, var(--destructive))" },
    deleted: { color: "var(--ansi-red, var(--destructive))" },
    important: { color: "var(--ansi-red, var(--destructive))", fontWeight: "bold" },
    bold: { fontWeight: "bold" },
    italic: { fontStyle: "italic" },
};

function extractPlainText(node: ReactNode): string {
    if (typeof node === "string" || typeof node === "number") {
        return String(node);
    }
    if (Array.isArray(node)) {
        return node.map(extractPlainText).join("");
    }
    if (isValidElement<{ children?: ReactNode }>(node)) {
        return extractPlainText(node.props.children);
    }
    return "";
}

const MAX_HIGHLIGHT_CHARS = 25_000;
const MAX_HIGHLIGHT_LINES = 500;

function exceedsHighlightLimit(code: string): boolean {
    if (code.length > MAX_HIGHLIGHT_CHARS) return true;
    let lines = 1;
    for (let i = 0; i < code.length; i++) {
        if (code.charCodeAt(i) === 10) {
            lines++;
            if (lines > MAX_HIGHLIGHT_LINES) return true;
        }
    }
    return false;
}

const PLAIN_CODE_PRE_STYLE: CSSProperties = {
    ...CODE_BLOCK_CUSTOM_STYLE,
    color: "var(--foreground)",
    fontFamily: "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)",
    textAlign: "left",
    whiteSpace: "pre",
    wordSpacing: "normal",
    wordBreak: "normal",
    tabSize: 2,
};

const HighlightedCode = memo(function HighlightedCode({
    code,
    language,
    plain = false,
}: {
    code: string;
    language?: string;
    plain?: boolean;
}) {
    if (plain || exceedsHighlightLimit(code)) {
        return (
            <pre style={PLAIN_CODE_PRE_STYLE}>
                <code className={language ? `language-${language.toLowerCase()}` : undefined}>
                    {code}
                </code>
            </pre>
        );
    }
    return (
        <SyntaxHighlighter
            language={language?.toLowerCase()}
            style={SDK_PRISM_THEME}
            PreTag="div"
            customStyle={CODE_BLOCK_CUSTOM_STYLE}>
            {code}
        </SyntaxHighlighter>
    );
});

const FencedCodeBlock = memo(function FencedCodeBlock({
    code,
    language,
}: {
    code: string;
    language?: string;
}) {
    const { muted } = useContext(MarkdownMessageContext);
    const streamingTail = useContext(StreamingTailContext);
    const [copied, setCopied] = useState(false);
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        return () => {
            if (timerRef.current !== null) {
                clearTimeout(timerRef.current);
            }
        };
    }, []);

    const handleCopy = useCallback(() => {
        if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
            return;
        }
        void navigator.clipboard.writeText(code).then(
            () => {
                setCopied(true);
                if (timerRef.current !== null) clearTimeout(timerRef.current);
                timerRef.current = setTimeout(() => {
                    timerRef.current = null;
                    setCopied(false);
                }, 1500);
            },
            () => {},
        );
    }, [code]);

    return (
        <div
            className={cn(
                "border-border/70 relative my-2 overflow-hidden rounded-lg border bg-[color-mix(in_srgb,var(--card)_96%,var(--foreground))]",
                muted && "my-1.5 opacity-80",
            )}>
            <div className="border-border/60 flex items-center justify-between border-b bg-[color-mix(in_srgb,var(--card)_91%,var(--foreground))] px-3 py-1 text-xs">
                <span className="text-muted-foreground font-mono">{language || "code"}</span>
                <button
                    type="button"
                    onClick={handleCopy}
                    aria-label={copied ? "Copied code" : "Copy code"}
                    className="text-muted-foreground hover:text-foreground focus-visible:ring-ring rounded px-1.5 py-0.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none">
                    {copied ? "Copied" : "Copy"}
                </button>
            </div>
            <div className="overflow-x-auto">
                <HighlightedCode code={code} language={language} plain={streamingTail} />
            </div>
        </div>
    );
});

const LINK_CLASS =
    "text-accent decoration-accent/50 hover:decoration-accent underline underline-offset-2";
const MUTED_LINK_CLASS =
    "text-muted-foreground decoration-muted-foreground/50 hover:decoration-muted-foreground underline underline-offset-2";

/** Around inline code, in the code's own colour. */
const CODE_LINK_CLASS =
    "text-[var(--ansi-cyan,var(--accent))] underline decoration-current/40 underline-offset-2 hover:decoration-current";

interface MarkdownMessageContextValue {
    /** The message's media, in order: the gallery its images and media links open in. */
    mediaItems: MediaItem[];
    /** Where a bare file name in the message may be, besides the session's folder. */
    folders: readonly string[];
    onOpenFile?: (path: string, line?: number) => void;
    muted?: boolean;
}

const NO_FOLDERS: readonly string[] = [];
const MarkdownMessageContext = createContext<MarkdownMessageContextValue>({
    mediaItems: [],
    folders: NO_FOLDERS,
});
/** True inside the actively streaming tail block so fenced code defers Prism highlighting. */
const StreamingTailContext = createContext(false);
/** True under a link: an image there is part of the link, which decides what a click opens. */
const InsideLinkContext = createContext(false);

function hasModifier(event: MouseEvent): boolean {
    return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

/**
 * A web link opens in the app; with a modifier, outside it. Mail links, and hosts that open
 * neither, keep the link's own behaviour.
 */
function openWebLink(
    event: MouseEvent<HTMLAnchorElement>,
    host: MediaHostCallbacks | undefined,
    url: string,
) {
    const open = hasModifier(event)
        ? host?.onOpenExternalUrl
        : (host?.onOpenUrl ?? host?.onOpenExternalUrl);
    if (!open || !/^https?:/i.test(url)) return;
    event.preventDefault();
    open(url);
}

function FileLink({ href, children, ...props }: ComponentPropsWithoutRef<"a"> & { href: string }) {
    const { onOpenFile, muted } = useContext(MarkdownMessageContext);
    const { path: filePath, line } = parseFileLinkTarget(href);
    if (onOpenFile && filePath) {
        return (
            <a
                {...props}
                href={href}
                onClick={(event) => {
                    event.preventDefault();
                    onOpenFile(filePath, line);
                }}
                className={muted ? MUTED_LINK_CLASS : LINK_CLASS}>
                {children}
            </a>
        );
    }
    return (
        <span className={cn(muted ? "text-muted-foreground" : "text-foreground/90", "font-mono")}>
            {children}
        </span>
    );
}

/** A link to an image, video or audio file opens the viewer; with a modifier, the file or tab. */
function MediaLink({
    href,
    item,
    children,
    ...props
}: ComponentPropsWithoutRef<"a"> & { href: string; item: MediaItem }) {
    const media = useSessionMedia();
    const { mediaItems, onOpenFile, muted } = useContext(MarkdownMessageContext);
    const external = SAFE_EXTERNAL_SCHEME.test(href);
    const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
        if (hasModifier(event)) {
            if (external) {
                openWebLink(event, media?.host, href);
                return;
            }
            event.preventDefault();
            // The classified path: decoded once, without the `#t=…` or `?…` of the destination.
            const source = classifyMarkdownMediaSource(href);
            if (onOpenFile && source.kind === "file") onOpenFile(source.path);
            return;
        }
        event.preventDefault();
        const { items, index } = galleryAt(mediaItems, item);
        // A file link's `#t=…` starts its video or audio there.
        const source = classifyMarkdownMediaSource(href);
        media?.openViewer(
            items,
            index,
            source.kind === "file" ? { fragment: source.fragment } : undefined,
        );
    };
    return (
        <a
            {...props}
            href={href}
            {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
            onClick={onClick}
            className={muted ? MUTED_LINK_CLASS : LINK_CLASS}>
            <InsideLinkContext.Provider value>{children}</InsideLinkContext.Provider>
        </a>
    );
}

function MarkdownLink({ href, children, ...props }: ComponentPropsWithoutRef<"a">) {
    const media = useSessionMedia();
    const { muted } = useContext(MarkdownMessageContext);
    const linkClass = muted ? MUTED_LINK_CLASS : LINK_CLASS;
    const plainClass = muted ? "text-muted-foreground" : "text-foreground";
    if (!href) {
        return <span className={plainClass}>{children}</span>;
    }
    if (href.startsWith("#")) {
        return (
            <a
                {...props}
                href={href}
                onClick={(event) => handleMarkdownFragmentClick(event, href)}
                className={linkClass}>
                <InsideLinkContext.Provider value>{children}</InsideLinkContext.Provider>
            </a>
        );
    }
    const mediaItem = isMediaLinkTarget(href) ? mediaItemFromDestination(href) : null;
    if (mediaItem) {
        return (
            <MediaLink {...props} href={href} item={mediaItem}>
                {children}
            </MediaLink>
        );
    }
    if (SAFE_EXTERNAL_SCHEME.test(href)) {
        return (
            <a
                {...props}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => openWebLink(event, media?.host, href)}
                className={linkClass}>
                <InsideLinkContext.Provider value>{children}</InsideLinkContext.Provider>
            </a>
        );
    }
    if (href.startsWith("//")) {
        return <span className={plainClass}>{children}</span>;
    }
    return (
        <FileLink {...props} href={href}>
            <InsideLinkContext.Provider value>{children}</InsideLinkContext.Provider>
        </FileLink>
    );
}

/**
 * The t3 decision order: blocked → unavailable; video; audio; a direct or file image; a file
 * whose extension is not media → the file link.
 */
function MarkdownImage({ src, alt = "" }: ComponentPropsWithoutRef<"img">) {
    const { mediaItems } = useContext(MarkdownMessageContext);
    const insideLink = useContext(InsideLinkContext);
    const raw = typeof src === "string" ? src : "";
    const source = classifyMarkdownMediaSource(raw);
    if (source.kind === "file" && mediaKindFromPath(source.path) === null) {
        // Inside a link the enclosing link decides the click; no nested anchor.
        if (insideLink)
            return <span className="text-foreground/90 font-mono">{alt || source.path}</span>;
        return <FileLink href={raw}>{alt || source.path}</FileLink>;
    }
    const item =
        source.kind === "blocked" ? null : mediaItemFromDestination(raw, { kind: "image" });
    if (!item) return <MediaUnavailable alt={alt} />;
    const fragment = source.kind === "file" ? source.fragment : undefined;
    switch (item.kind) {
        case "video":
            return <ChatVideo item={item} alt={alt} fragment={fragment} />;
        case "audio":
            return <ChatAudio item={item} alt={alt} fragment={fragment} />;
        case "image":
            return (
                <ChatImage
                    item={item}
                    gallery={mediaItems}
                    alt={alt}
                    fragment={fragment}
                    interactive={!insideLink}
                />
            );
    }
}

/** Inline code; one that is a web URL, or names a file or folder of the chat's machine, opens it. */
function InlineCode({ className, children, ...props }: ComponentPropsWithoutRef<"code">) {
    const media = useSessionMedia();
    const { mediaItems, folders, onOpenFile, muted } = useContext(MarkdownMessageContext);
    const insideLink = useContext(InsideLinkContext);
    const text = extractPlainText(children).trim();
    const named = insideLink ? null : namedFile(text);
    const [seen, seenRef] = useSeen();
    const found = useFoundFile(named?.path ?? null, folders, seen);
    const code = (
        <code
            ref={named ? seenRef : undefined}
            {...props}
            className={cn(
                muted
                    ? "border-border/60 bg-muted/50 text-muted-foreground rounded border px-1 py-0.5 font-mono text-[0.85em] break-words"
                    : "rounded border border-[color-mix(in_srgb,var(--ansi-cyan,var(--accent))_22%,transparent)] bg-[color-mix(in_srgb,var(--ansi-cyan,var(--accent))_12%,var(--card))] px-1 py-0.5 font-mono text-[0.85em] text-[var(--ansi-cyan,var(--accent))] break-words",
                className,
            )}>
            {children}
        </code>
    );
    if (!insideLink && WHOLE_WEB_URL.test(text)) {
        return <MarkdownLink href={text}>{code}</MarkdownLink>;
    }
    if (!found) return code;
    const { path, isDirectory } = found;
    const item = isDirectory ? null : mediaItemFromFilePath(path);
    const openFolder = media?.host.onOpenFolder;
    const open = isDirectory
        ? openFolder && (() => openFolder(path))
        : onOpenFile && (() => onOpenFile(path, named?.line));
    if (!item && !open) return code;
    const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
        event.preventDefault();
        if (item && !(open && hasModifier(event))) {
            const { items, index } = galleryAt(mediaItems, item);
            media?.openViewer(items, index);
        } else {
            open?.();
        }
    };
    return (
        <a
            href={path}
            title={path}
            onClick={onClick}
            className={muted ? MUTED_LINK_CLASS : CODE_LINK_CLASS}>
            {code}
        </a>
    );
}

function MarkdownBlockquote({ children, ...props }: ComponentPropsWithoutRef<"blockquote">) {
    const { muted } = useContext(MarkdownMessageContext);
    return (
        <blockquote
            {...props}
            className={
                muted
                    ? "border-border/70 bg-muted/40 text-muted-foreground my-1.5 rounded-r-md border-l-2 py-1 pr-2.5 pl-2.5"
                    : "text-foreground/85 my-2 rounded-r-md border-l-2 border-[var(--ansi-magenta,var(--accent))] bg-[color-mix(in_srgb,var(--ansi-magenta,var(--accent))_7%,transparent)] py-1.5 pr-3 pl-3"
            }>
            {children}
        </blockquote>
    );
}

function MarkdownH1({ children, ...props }: ComponentPropsWithoutRef<"h1">) {
    const { muted } = useContext(MarkdownMessageContext);
    return (
        <h1
            {...props}
            className={
                muted
                    ? "text-muted-foreground mt-2 mb-1 text-xs font-semibold first:mt-0"
                    : "mt-3 mb-1.5 text-base font-semibold text-[var(--ansi-accent,var(--accent))] first:mt-0"
            }>
            {children}
        </h1>
    );
}

function MarkdownH2({ children, ...props }: ComponentPropsWithoutRef<"h2">) {
    const { muted } = useContext(MarkdownMessageContext);
    return (
        <h2
            {...props}
            className={
                muted
                    ? "text-muted-foreground mt-2 mb-1 text-xs font-semibold first:mt-0"
                    : "mt-3 mb-1.5 text-sm font-semibold text-[var(--ansi-accent,var(--accent))] first:mt-0"
            }>
            {children}
        </h2>
    );
}

function MarkdownH3({ children, ...props }: ComponentPropsWithoutRef<"h3">) {
    const { muted } = useContext(MarkdownMessageContext);
    return (
        <h3
            {...props}
            className={
                muted
                    ? "text-muted-foreground mt-1.5 mb-0.5 text-xs font-medium first:mt-0"
                    : "mt-2.5 mb-1 text-sm font-medium first:mt-0"
            }>
            {children}
        </h3>
    );
}

const markdownComponents: Components = {
    pre({ children }) {
        if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
            const className = children.props.className ?? "";
            const langMatch = /language-([^\s]+)/.exec(className);
            const language = langMatch ? langMatch[1] : undefined;
            const rawCode = extractPlainText(children.props.children).replace(/\n$/, "");
            return <FencedCodeBlock code={rawCode} language={language} />;
        }
        return (
            <pre className="border-border/70 my-2 overflow-x-auto rounded-lg border bg-[color-mix(in_srgb,var(--card)_96%,var(--foreground))] p-3 font-mono text-xs">
                {children}
            </pre>
        );
    },
    code: InlineCode,
    a: MarkdownLink,
    img: MarkdownImage,
    table({ children, ...props }: ComponentPropsWithoutRef<"table">) {
        return (
            <div className="my-2 overflow-x-auto">
                <table
                    {...props}
                    className="border-border w-full border-collapse border text-left text-xs">
                    {children}
                </table>
            </div>
        );
    },
    th({ children, ...props }: ComponentPropsWithoutRef<"th">) {
        return (
            <th
                {...props}
                className="border-border bg-secondary/60 border px-2.5 py-1.5 font-semibold">
                {children}
            </th>
        );
    },
    td({ children, ...props }: ComponentPropsWithoutRef<"td">) {
        return (
            <td {...props} className="border-border border px-2.5 py-1.5 align-top">
                {children}
            </td>
        );
    },
    blockquote: MarkdownBlockquote,
    ul({ children, ...props }: ComponentPropsWithoutRef<"ul">) {
        return (
            <ul {...props} className="my-1.5 list-disc space-y-1 pl-5">
                {children}
            </ul>
        );
    },
    ol({ children, ...props }: ComponentPropsWithoutRef<"ol">) {
        return (
            <ol {...props} className="my-1.5 list-decimal space-y-1 pl-5">
                {children}
            </ol>
        );
    },
    p({ children, ...props }: ComponentPropsWithoutRef<"p">) {
        return (
            <p {...props} className="my-1.5 leading-relaxed first:mt-0 last:mb-0">
                {children}
            </p>
        );
    },
    h1: MarkdownH1,
    h2: MarkdownH2,
    h3: MarkdownH3,
    hr(props: ComponentPropsWithoutRef<"hr">) {
        return <hr {...props} className="border-border my-3" />;
    },
};

const MemoizedMarkdownBlock = memo(function MemoizedMarkdownBlock({ text }: { text: string }) {
    return (
        <Markdown
            remarkPlugins={remarkPlugins}
            rehypePlugins={rehypePlugins}
            urlTransform={sdkMarkdownUrlTransform}
            components={markdownComponents}>
            {text}
        </Markdown>
    );
});

export interface SdkMarkdownProps {
    text: string;
    isStreaming?: boolean;
    /** Subdued typography for intermediate thought process / narration between work steps. */
    muted?: boolean;
    className?: string;
    onOpenFile?: (path: string, line?: number) => void;
    /**
     * The message's media gallery (attachments, images, generated files) when the caller knows
     * more than the text; otherwise the text's own images.
     */
    mediaItems?: MediaItem[];
}

const NO_MEDIA_ITEMS: MediaItem[] = [];

export const SdkMarkdown = memo(function SdkMarkdown({
    text,
    isStreaming = false,
    muted = false,
    className,
    onOpenFile,
    mediaItems,
}: SdkMarkdownProps) {
    // Serialize inferred gallery to a string key so streaming text deltas without
    // media changes keep the same array reference and do not invalidate context.
    const textGalleryJson = useMemo(() => {
        if (mediaItems) return "";
        const items = messageMediaItems({ markdown: text });
        return items.length === 0 ? "" : JSON.stringify(items);
    }, [mediaItems, text]);
    const textGallery = useMemo<MediaItem[]>(
        () => (textGalleryJson ? (JSON.parse(textGalleryJson) as MediaItem[]) : NO_MEDIA_ITEMS),
        [textGalleryJson],
    );
    const gallery = mediaItems ?? textGallery;
    // The same array until a folder is added: a streaming text changes with every word.
    const foldersKey = useMemo(() => namedFolders(text).join("\n"), [text]);
    const folders = useMemo(() => (foldersKey ? foldersKey.split("\n") : NO_FOLDERS), [foldersKey]);
    const context = useMemo<MarkdownMessageContextValue>(
        () => ({ mediaItems: gallery, folders, onOpenFile, muted }),
        [gallery, folders, onOpenFile, muted],
    );
    const blocks = useMemo(
        () => (isStreaming ? splitMarkdownBlocks(text) : null),
        [isStreaming, text],
    );

    if (!text) return null;

    return (
        <MarkdownMessageContext.Provider value={context}>
            <div
                className={cn(
                    "sdk-markdown min-w-0 break-words select-text",
                    muted ? "text-muted-foreground text-xs" : "text-foreground text-sm",
                    className,
                )}>
                {blocks && blocks.length > 1 ? (
                    <>
                        {blocks.slice(0, -1).map((block, index) => (
                            <MemoizedMarkdownBlock key={`completed-${index}`} text={block} />
                        ))}
                        <StreamingTailContext.Provider value={true}>
                            <MemoizedMarkdownBlock
                                key="streaming-tail"
                                text={blocks[blocks.length - 1] ?? ""}
                            />
                        </StreamingTailContext.Provider>
                    </>
                ) : (
                    <StreamingTailContext.Provider value={isStreaming}>
                        <MemoizedMarkdownBlock text={text} />
                    </StreamingTailContext.Provider>
                )}
            </div>
        </MarkdownMessageContext.Provider>
    );
});
