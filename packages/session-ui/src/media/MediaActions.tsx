// Ported from t3code (MIT): apps/web/src/components/media/MediaActions.tsx at 9fee7d719e (the media context menu: copy path or URL, open the file, save, copy image with the clipboard write started inside the gesture; ContextMenu / Shift+F10 open it at the element's bottom-left).
import { useState, type KeyboardEvent, type ReactElement } from "react";
import { ContextMenu } from "radix-ui";
import { useSessionMedia, type SessionMedia } from "./media-context";
import { openExternalUrl } from "./open-external-url";
import { imageCopyFormatSupported, MediaFetchBlockedError, readImageAsPng } from "./media-download";
import type { MediaItem } from "./media-items";

/** How long Copy image stays disabled for a URL whose fetch failed: a network blip passes. */
const COPY_BLOCK_MS = 60_000;

/**
 * Direct URLs whose copy fetch failed outright (CORS, in practice, but a dropped connection looks
 * the same), with when the mark expires.
 */
const blockedCopyUrls = new Map<string, number>();

/** Marks `uri` blocked; returns the time it did so. */
function markCopyBlocked(uri: string): number {
    const now = Date.now();
    blockedCopyUrls.set(uri, now + COPY_BLOCK_MS);
    return now;
}

function copyBlocked(uri: string, now: number): boolean {
    const until = blockedCopyUrls.get(uri);
    return until !== undefined && now < until;
}

/** The time the menu opened; expired marks are dropped. */
function openedAt(): number {
    const now = Date.now();
    for (const [uri, until] of blockedCopyUrls) if (until <= now) blockedCopyUrls.delete(uri);
    return now;
}

const SAVE_LABEL: Record<MediaItem["kind"], string> = {
    image: "Save image",
    video: "Save video",
    audio: "Save audio",
};

// The look of the menus in `ui` (`components/ui/overlay-styles.ts`), which can't be imported here.
const MENU_CLASS =
    "bg-card text-card-foreground border-foreground/11 overlay-shadow rounded-lg border p-1 z-[60] min-w-[180px] data-[state=open]:animate-in fade-in-0 duration-130 ease-quiet motion-safe:data-[side=bottom]:slide-in-from-top-[3px] motion-safe:data-[side=left]:slide-in-from-right-[3px] motion-safe:data-[side=right]:slide-in-from-left-[3px] motion-safe:data-[side=top]:slide-in-from-bottom-[3px]";
const ITEM_CLASS =
    "focus:bg-foreground/8 data-[highlighted]:bg-foreground/8 flex cursor-pointer flex-col items-start rounded-[5px] px-2 py-[5px] text-xs outline-none select-none data-[disabled]:cursor-default data-[disabled]:opacity-60";

interface MenuEntry {
    id: string;
    label: string;
    /** Why the entry is disabled; shown under it and as its tooltip. */
    unavailable?: string;
    run: () => void;
}

function clipboardAvailable(): boolean {
    return typeof navigator !== "undefined" && typeof navigator.clipboard?.write === "function";
}

function imageClipboardAvailable(): boolean {
    return clipboardAvailable() && typeof ClipboardItem !== "undefined";
}

function writeText(text: string): void {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(text).catch(() => {});
}

function isWebUrl(uri: string): boolean {
    return /^https?:\/\//i.test(uri);
}

/** Opens the menu as a right-click at the focused element's bottom-left would. */
function openFromKeyboard(event: KeyboardEvent): void {
    if (event.defaultPrevented) return;
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.target instanceof Element ? event.target : event.currentTarget;
    const bounds = target.getBoundingClientRect();
    target.dispatchEvent(
        new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: bounds.left,
            clientY: bounds.bottom,
        }),
    );
}

function menuEntries(
    item: MediaItem,
    media: SessionMedia,
    previewFailed: boolean,
    /** When the menu was last opened (or a copy blocked): blocks expire against it. */
    checkedAt: number,
    onCopyBlocked: (uri: string) => void,
): MenuEntry[] {
    const { sessionId, cache, host } = media;
    const source = item.source;
    const entries: MenuEntry[] = [];

    if (item.kind === "image") {
        let unavailable: string | undefined;
        if (!imageCopyFormatSupported(item)) unavailable = "Copy isn't available for this format";
        else if (source.kind !== "resource" && copyBlocked(source.uri, checkedAt))
            unavailable = "This site doesn't allow copying";
        else if (previewFailed) unavailable = `The ${item.kind} didn't load`;
        else if (!imageClipboardAvailable()) unavailable = "Copying images isn't available here";
        else if (source.kind === "resource" && !cache) unavailable = "The image isn't loaded yet";
        entries.push({
            id: "copy-image",
            label: "Copy image",
            unavailable,
            run: () => {
                // Started inside the gesture: the clipboard takes a promise of the PNG.
                const png = (async () => {
                    if (source.kind !== "resource") return readImageAsPng(source.uri);
                    if (!cache) throw new Error("The image isn't loaded yet");
                    return readImageAsPng((await cache.mintFresh(sessionId, source.resource)).url);
                })();
                png.catch((error: unknown) => {
                    if (source.kind === "direct" && error instanceof MediaFetchBlockedError)
                        onCopyBlocked(source.uri);
                });
                void navigator.clipboard
                    .write([new ClipboardItem({ "image/png": png })])
                    .catch(() => {});
            },
        });
    }

    if (source.kind === "resource") {
        const download = host.onDownloadMedia;
        if (download) {
            entries.push({
                id: "save",
                label: SAVE_LABEL[item.kind],
                unavailable: cache ? undefined : `The ${item.kind} isn't loaded yet`,
                run: () => {
                    if (!cache) return;
                    cache.mintFresh(sessionId, source.resource, { download: true }).then(
                        ({ url }) => download(url),
                        () => {},
                    );
                },
            });
        }
    } else if (source.kind === "direct" && isWebUrl(source.uri)) {
        const uri = source.uri;
        entries.push({
            id: "open-in-browser",
            label: "Open in browser",
            run: () => openExternalUrl(host, uri),
        });
    }

    const path = source.kind === "resource" && source.resource.kind === "file" ? item.path : null;
    if (path) {
        entries.push({ id: "copy-path", label: "Copy path", run: () => writeText(path) });
        const openFile = host.onOpenFile;
        if (openFile) {
            entries.push({ id: "open-file", label: "Open in editor", run: () => openFile(path) });
        }
    } else if (source.kind === "direct" && !/^data:/i.test(source.uri)) {
        const uri = source.uri;
        entries.push({ id: "copy-url", label: "Copy URL", run: () => writeText(uri) });
    }
    return entries;
}

interface MediaActionsProps {
    item: MediaItem;
    /** One element that takes a ref and event props (an `img`, a wrapper `div`). */
    children: ReactElement;
    /** The item could not be shown: actions that read its pixels are disabled. */
    previewFailed?: boolean;
}

/**
 * The context menu of a chat image or of the lightbox's current item, opened by right-click,
 * the ContextMenu key or Shift+F10. Client-side files (composer drafts) get none.
 */
export function MediaActions({ item, children, previewFailed = false }: MediaActionsProps) {
    const media = useSessionMedia();
    // Set when the menu opens and when a copy is blocked: the entries are built against it. A new
    // object each time, so the same clock reading still re-renders.
    const [check, setCheck] = useState({ at: 0 });
    if (!media || item.source.kind === "local") return children;

    const entries = menuEntries(item, media, previewFailed, check.at, (uri) =>
        setCheck({ at: markCopyBlocked(uri) }),
    );
    if (entries.length === 0) return children;

    return (
        <ContextMenu.Root
            onOpenChange={(open) => {
                if (open) setCheck({ at: openedAt() });
            }}>
            <ContextMenu.Trigger asChild onKeyDown={openFromKeyboard}>
                {children}
            </ContextMenu.Trigger>
            <ContextMenu.Portal>
                <ContextMenu.Content
                    aria-label={`${item.name} actions`}
                    // Keys stay in the menu: the lightbox's arrows would change the item.
                    onKeyDown={(event) => event.stopPropagation()}
                    className={MENU_CLASS}>
                    {entries.map((entry) => (
                        <ContextMenu.Item
                            key={entry.id}
                            data-media-action={entry.id}
                            disabled={entry.unavailable !== undefined}
                            title={entry.unavailable}
                            onSelect={entry.run}
                            className={ITEM_CLASS}>
                            <span>{entry.label}</span>
                            {entry.unavailable ? (
                                <span className="text-ansi-comment text-[11px]">
                                    {entry.unavailable}
                                </span>
                            ) : null}
                        </ContextMenu.Item>
                    ))}
                </ContextMenu.Content>
            </ContextMenu.Portal>
        </ContextMenu.Root>
    );
}
