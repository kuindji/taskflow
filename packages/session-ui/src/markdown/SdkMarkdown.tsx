import { isValidElement, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import Markdown from "react-markdown";
import type { Components, Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import oneDark from "react-syntax-highlighter/dist/esm/styles/prism/one-dark";
import { SyntaxHighlighter } from "./prism-highlighter";
import { handleMarkdownFragmentClick, rehypeHeadingIds } from "./markdownFragments";
import { splitMarkdownBlocks } from "./markdownStreamBlocks";
import { cn } from "../utils/cn";

const remarkPlugins: NonNullable<Options["remarkPlugins"]> = [remarkGfm, remarkMath];
const rehypePlugins: NonNullable<Options["rehypePlugins"]> = [rehypeHeadingIds, rehypeKatex];

const SAFE_EXTERNAL_SCHEME = /^(?:https?|mailto):/i;
const WINDOWS_DRIVE_PATH = /^[a-zA-Z]:[\\/]/;
const FILE_LINE_COL_LINK = /^(.*?):(\d+)(?::\d+)?$/;
const UNSAFE_SCHEME = /^(?:javascript|vbscript|data|blob|file):/i;

function sdkMarkdownUrlTransform(rawUrl: string): string {
    const url = rawUrl.trim();
    if (!url) return "";
    if (url.startsWith("#")) return url;
    if (url.startsWith("//")) return "";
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

function parseFileLinkTarget(href: string): { path: string; line?: number } {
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

function createMarkdownComponents(onOpenFile?: (path: string, line?: number) => void): Components {
    return {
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
        a({ href, children, ...props }: ComponentPropsWithoutRef<"a">) {
            if (!href) {
                return <span className="text-foreground">{children}</span>;
            }
            if (href.startsWith("#")) {
                return (
                    <a
                        {...props}
                        href={href}
                        onClick={(event) => handleMarkdownFragmentClick(event, href)}
                        className="text-accent decoration-accent/50 hover:decoration-accent underline underline-offset-2">
                        {children}
                    </a>
                );
            }
            if (SAFE_EXTERNAL_SCHEME.test(href)) {
                return (
                    <a
                        {...props}
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-accent decoration-accent/50 hover:decoration-accent underline underline-offset-2">
                        {children}
                    </a>
                );
            }
            if (href.startsWith("//")) {
                return <span className="text-foreground">{children}</span>;
            }
            if (onOpenFile) {
                const { path: filePath, line } = parseFileLinkTarget(href);
                return (
                    <a
                        {...props}
                        href={href}
                        onClick={(event) => {
                            event.preventDefault();
                            onOpenFile(filePath, line);
                        }}
                        className="text-accent decoration-accent/50 hover:decoration-accent underline underline-offset-2">
                        {children}
                    </a>
                );
            }
            return <span className="text-foreground/90 font-mono">{children}</span>;
        },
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
}

interface MarkdownBlockProps {
    text: string;
    components: Components;
}

const MemoizedMarkdownBlock = memo(function MemoizedMarkdownBlock({
    text,
    components,
}: MarkdownBlockProps) {
    return (
        <Markdown
            remarkPlugins={remarkPlugins}
            rehypePlugins={rehypePlugins}
            urlTransform={sdkMarkdownUrlTransform}
            components={components}>
            {text}
        </Markdown>
    );
});

export interface SdkMarkdownProps {
    text: string;
    isStreaming?: boolean;
    className?: string;
    onOpenFile?: (path: string, line?: number) => void;
}

export const SdkMarkdown = memo(function SdkMarkdown({
    text,
    isStreaming = false,
    className,
    onOpenFile,
}: SdkMarkdownProps) {
    const components = useMemo(() => createMarkdownComponents(onOpenFile), [onOpenFile]);
    const blocks = useMemo(
        () => (isStreaming ? splitMarkdownBlocks(text) : null),
        [isStreaming, text],
    );

    if (!text) return null;

    return (
        <div
            className={cn(
                "sdk-markdown text-foreground min-w-0 text-sm break-words select-text",
                className,
            )}>
            {blocks && blocks.length > 1 ? (
                <>
                    {blocks.slice(0, -1).map((block, index) => (
                        <MemoizedMarkdownBlock
                            key={`completed-${index}`}
                            text={block}
                            components={components}
                        />
                    ))}
                    <MemoizedMarkdownBlock
                        key="streaming-tail"
                        text={blocks[blocks.length - 1] ?? ""}
                        components={components}
                    />
                </>
            ) : (
                <MemoizedMarkdownBlock text={text} components={components} />
            )}
        </div>
    );
});
