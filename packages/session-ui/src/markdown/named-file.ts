import { useEffect, useState } from "react";
import type { FoundFile } from "../types";
import { useSessionMedia, type MediaHostCallbacks } from "../media/media-context";

interface NamedFile {
    path: string;
    line?: number;
}

const INLINE_CODE = /(?<!`)`([^`\n]+)`(?!`)/g;
const LINE_SUFFIX = /:(\d+)(?:[-:]\d+)?$/;
/**
 * What no path in a message has: spaces, shell and glob characters, a URL's scheme. Nor a network
 * share (`\\host\x`): looking it up would already sign in to that host.
 */
const NOT_A_PATH = /[\s*?"'<>|$;,={}`]|:\/\/|^[\\/]{2}/;
/** `a.ts`, `.env.local`. A name without an extension (`src`) is as likely not a file. */
const FILE_NAME = /^(?:\.[\w@+-][\w.@+-]*|[^\\/]*[^\\/.]\.[\w-]{1,15})$/;
const MAX_PATH_LENGTH = 512;
const MAX_FOLDERS = 8;

/** The path that inline code spells, with its `:line`; null when it doesn't look like one. */
export function namedFile(code: string): NamedFile | null {
    const text = code.trim();
    const suffix = LINE_SUFFIX.exec(text);
    const path = suffix ? text.slice(0, suffix.index) : text;
    if (path.length > MAX_PATH_LENGTH || NOT_A_PATH.test(path)) return null;
    if (!FILE_NAME.test(path) && !/[^\\/][\\/]|[\\/][^\\/]/.test(path)) return null;
    return suffix ? { path, line: Number.parseInt(suffix[1], 10) } : { path };
}

/**
 * The folders a message names in code: the ones it spells out (`shots/`) first, then those of its
 * files. A bare file name beside them is often in one of them.
 */
export function namedFolders(markdown: string): string[] {
    const spelledOut: string[] = [];
    const ofFiles: string[] = [];
    for (const [, code] of markdown.matchAll(INLINE_CODE)) {
        const path = namedFile(code)?.path;
        const folder = path ? /^.*[\\/]/.exec(path)?.[0] : undefined;
        if (folder) (folder === path ? spelledOut : ofFiles).push(folder);
    }
    return [...new Set([...spelledOut, ...ofFiles])].slice(0, MAX_FOLDERS);
}

interface Lookup {
    findFile: MediaHostCallbacks["findFile"];
    path: string;
    file: FoundFile | null;
}

/**
 * Where the file that `path` names is, once the host has found it. Looked up when `seen`: a long
 * chat names hundreds of files.
 */
export function useFoundFile(
    path: string | null,
    folders: readonly string[],
    seen: boolean,
): FoundFile | null {
    const findFile = useSessionMedia()?.host.findFile;
    const [found, setFound] = useState<Lookup | null>(null);
    useEffect(() => {
        if (path === null || !findFile || !seen) return undefined;
        let current = true;
        const settle = (file: FoundFile | null) => {
            if (current) setFound({ findFile, path, file });
        };
        findFile(path, folders).then(settle, () => settle(null));
        return () => {
            current = false;
        };
    }, [findFile, path, folders, seen]);
    return found?.path === path && found.findFile === findFile ? found.file : null;
}
