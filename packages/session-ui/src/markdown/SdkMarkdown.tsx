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
import type { ComponentPropsWithoutRef, MouseEvent, ReactNode } from "react";
import Markdown from "react-markdown";
import type { Components, Options, UrlTransform } from "react-markdown";
import {
    classifyMarkdownMediaSource,
    isMediaLinkTarget,
    mediaKindFromPath,
} from "@taskflow/shared";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import oneDark from "react-syntax-highlighter/dist/esm/styles/prism/one-dark";
import { SyntaxHighlighter } from "./prism-highlighter";
import { handleMarkdownFragmentClick, rehypeHeadingIds } from "./markdownFragments";
import { splitMarkdownBlocks } from "./markdownStreamBlocks";
import { cn } from "../utils/cn";
import { ChatAudio } from "../media/ChatAudio";
import { ChatImage, MediaUnavailable } from "../media/ChatImage";
import { ChatVideo } from "../media/ChatVideo";
import { useSessionMedia } from "../media/media-context";
import {
    galleryAt,
    mediaItemFromDestination,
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

const CODE_BLOCK_CUSTOM_STYLE = {
    margin: 0,
    borderRadius: "0.5rem",
    fontSize: "0.8125rem",
    lineHeight: "1.5",
    padding: "0.75rem",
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

function FencedCodeBlock({ code, language }: { code: string; language?: string }) {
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
        <div className="border-border/70 bg-card relative my-2 overflow-hidden rounded-lg border">
            <div className="border-border/60 bg-secondary/40 flex items-center justify-between border-b px-3 py-1 text-xs">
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
                <SyntaxHighlighter
                    language={language}
                    style={oneDark}
                    PreTag="div"
                    customStyle={CODE_BLOCK_CUSTOM_STYLE}>
                    {code}
                </SyntaxHighlighter>
            </div>
        </div>
    );
}

const LINK_CLASS =
    "text-accent decoration-accent/50 hover:decoration-accent underline underline-offset-2";

interface MarkdownMessageContextValue {
    /** The message's media, in order: the gallery its images and media links open in. */
    mediaItems: MediaItem[];
    onOpenFile?: (path: string, line?: number) => void;
}

const MarkdownMessageContext = createContext<MarkdownMessageContextValue>({ mediaItems: [] });
/** True under a link: an image there is part of the link, which decides what a click opens. */
const InsideLinkContext = createContext(false);

function hasModifier(event: MouseEvent): boolean {
    return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

function FileLink({ href, children, ...props }: ComponentPropsWithoutRef<"a"> & { href: string }) {
    const { onOpenFile } = useContext(MarkdownMessageContext);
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
                className={LINK_CLASS}>
                {children}
            </a>
        );
    }
    return <span className="text-foreground/90 font-mono">{children}</span>;
}

/** A link to an image, video or audio file opens the viewer; with a modifier, the file or tab. */
function MediaLink({
    href,
    item,
    children,
    ...props
}: ComponentPropsWithoutRef<"a"> & { href: string; item: MediaItem }) {
    const media = useSessionMedia();
    const { mediaItems, onOpenFile } = useContext(MarkdownMessageContext);
    const external = SAFE_EXTERNAL_SCHEME.test(href);
    const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
        if (hasModifier(event)) {
            if (external) return;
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
            className={LINK_CLASS}>
            <InsideLinkContext.Provider value>{children}</InsideLinkContext.Provider>
        </a>
    );
}

function MarkdownLink({ href, children, ...props }: ComponentPropsWithoutRef<"a">) {
    if (!href) {
        return <span className="text-foreground">{children}</span>;
    }
    if (href.startsWith("#")) {
        return (
            <a
                {...props}
                href={href}
                onClick={(event) => handleMarkdownFragmentClick(event, href)}
                className={LINK_CLASS}>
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
                className={LINK_CLASS}>
                <InsideLinkContext.Provider value>{children}</InsideLinkContext.Provider>
            </a>
        );
    }
    if (href.startsWith("//")) {
        return <span className="text-foreground">{children}</span>;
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
            <pre className="bg-card border-border/70 my-2 overflow-x-auto rounded-lg border p-3 font-mono text-xs">
                {children}
            </pre>
        );
    },
    code({ className, children, ...props }: ComponentPropsWithoutRef<"code">) {
        return (
            <code
                {...props}
                className={cn(
                    "bg-secondary/80 text-foreground rounded px-1 py-0.5 font-mono text-[0.85em] break-words",
                    className,
                )}>
                {children}
            </code>
        );
    },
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
    blockquote({ children, ...props }: ComponentPropsWithoutRef<"blockquote">) {
        return (
            <blockquote
                {...props}
                className="border-accent/60 text-muted-foreground my-2 border-l-2 pl-3 italic">
                {children}
            </blockquote>
        );
    },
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
    h1({ children, ...props }: ComponentPropsWithoutRef<"h1">) {
        return (
            <h1 {...props} className="mt-3 mb-1.5 text-base font-semibold first:mt-0">
                {children}
            </h1>
        );
    },
    h2({ children, ...props }: ComponentPropsWithoutRef<"h2">) {
        return (
            <h2 {...props} className="mt-3 mb-1.5 text-sm font-semibold first:mt-0">
                {children}
            </h2>
        );
    },
    h3({ children, ...props }: ComponentPropsWithoutRef<"h3">) {
        return (
            <h3 {...props} className="mt-2.5 mb-1 text-sm font-medium first:mt-0">
                {children}
            </h3>
        );
    },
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
    className?: string;
    onOpenFile?: (path: string, line?: number) => void;
    /**
     * The message's media gallery (attachments, images, generated files) when the caller knows
     * more than the text; otherwise the text's own images.
     */
    mediaItems?: MediaItem[];
}

export const SdkMarkdown = memo(function SdkMarkdown({
    text,
    isStreaming = false,
    className,
    onOpenFile,
    mediaItems,
}: SdkMarkdownProps) {
    const textMediaItems = useMemo(
        () => (mediaItems ? null : messageMediaItems({ markdown: text })),
        [mediaItems, text],
    );
    const gallery = mediaItems ?? textMediaItems;
    const context = useMemo<MarkdownMessageContextValue>(
        () => ({ mediaItems: gallery ?? [], onOpenFile }),
        [gallery, onOpenFile],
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
                    "sdk-markdown text-foreground min-w-0 text-sm break-words select-text",
                    className,
                )}>
                {blocks && blocks.length > 1 ? (
                    <>
                        {blocks.slice(0, -1).map((block, index) => (
                            <MemoizedMarkdownBlock key={`completed-${index}`} text={block} />
                        ))}
                        <MemoizedMarkdownBlock
                            key="streaming-tail"
                            text={blocks[blocks.length - 1] ?? ""}
                        />
                    </>
                ) : (
                    <MemoizedMarkdownBlock text={text} />
                )}
            </div>
        </MarkdownMessageContext.Provider>
    );
});
