// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): packages/provider-acp/src/server/clientPolicy.ts
import { lstat, realpath } from "fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "path";

/**
 * Every path a tool call touches, each exactly as the agent sent it, or `"unknown"` when any
 * part of the operation could not be read. An unknown path set is never auto-approved by a
 * workspace containment check.
 */
export type AcpChangedPaths = readonly string[] | "unknown";

/** A tool call that names more paths than this is treated as unknown rather than resolved one by one. */
const MAX_ACP_CHANGED_PATHS = 256;

/** The keys of a tool call's raw input that name a file it touches. */
export const ACP_RAW_INPUT_PATH_KEYS = [
    "path",
    "filePath",
    "file_path",
    "targetPath",
    "target_path",
    "oldPath",
    "old_path",
    "newPath",
    "new_path",
    "from",
    "to",
    "source",
    "sourcePath",
    "source_path",
    "destination",
    "destinationPath",
    "destination_path",
    "dest",
    "src",
] as const;

const ACP_MOVE_SOURCE_KEYS = [
    "oldPath",
    "old_path",
    "from",
    "source",
    "sourcePath",
    "source_path",
    "src",
] as const;

const ACP_MOVE_DEST_KEYS = [
    "newPath",
    "new_path",
    "to",
    "destination",
    "destinationPath",
    "destination_path",
    "dest",
    "targetPath",
    "target_path",
    "path",
    "filePath",
    "file_path",
] as const;

export const ACP_RAW_INPUT_PATCH_KEYS = ["patchText", "patch", "diff"] as const;

function stripUnifiedDiffTimestamp(raw: string): string {
    const tabIdx = raw.indexOf("\t");
    return tabIdx === -1 ? raw : raw.slice(0, tabIdx);
}

function parsePatchTargets(patchText: string): { paths: string[]; complete: boolean } {
    const trimmed = patchText.trim();
    if (trimmed.length === 0) {
        return { paths: [], complete: false };
    }
    const lines = patchText.split(/\r?\n/);
    const paths: string[] = [];
    let complete = true;

    const addTarget = (raw: string): void => {
        if (!isCheckablePath(raw)) {
            complete = false;
            return;
        }
        paths.push(raw);
    };

    const hasApplyPatchMarkers = lines.some(
        (line) =>
            line === "*** Begin Patch" ||
            /^\*\*\* (?:Add|Delete|Update) File: /.test(line) ||
            /^\*\*\* Move to: /.test(line),
    );
    if (hasApplyPatchMarkers) {
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const match = /^\*\*\* (?:Add File|Delete File|Update File|Move to): (.+)$/.exec(line);
            if (match?.[1] !== undefined) {
                addTarget(match[1]);
                continue;
            }
            if (
                line.startsWith("*** ") &&
                line !== "*** Begin Patch" &&
                line !== "*** End Patch" &&
                line !== "*** End of File"
            ) {
                complete = false;
                continue;
            }
            // Reject polyglot patches mixing apply_patch markers with git/unified diff headers.
            if (line.startsWith("diff --git ")) {
                complete = false;
                continue;
            }
            if (
                line.startsWith("--- ") &&
                lines[i + 1]?.startsWith("+++ ") &&
                /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(lines[i + 2] ?? "")
            ) {
                complete = false;
            }
        }
        return { paths, complete: complete && paths.length > 0 };
    }

    let oldRemaining = 0;
    let newRemaining = 0;
    let inGitDiffSection = false;
    let sawHeader = false;

    for (const line of lines) {
        if (oldRemaining > 0 || newRemaining > 0) {
            if (line.startsWith(" ")) {
                oldRemaining = Math.max(0, oldRemaining - 1);
                newRemaining = Math.max(0, newRemaining - 1);
                continue;
            }
            if (line.startsWith("-")) {
                oldRemaining = Math.max(0, oldRemaining - 1);
                continue;
            }
            if (line.startsWith("+")) {
                newRemaining = Math.max(0, newRemaining - 1);
                continue;
            }
            if (line.startsWith("\\")) {
                continue;
            }
            oldRemaining = 0;
            newRemaining = 0;
        }

        const hunkMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
        if (hunkMatch) {
            oldRemaining = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
            newRemaining = hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : 1;
            continue;
        }

        if (line.startsWith("diff --git ")) {
            sawHeader = true;
            inGitDiffSection = true;
            const gitMatch = /^diff --git a\/(\S+) b\/(\S+)$/.exec(line);
            if (gitMatch) {
                addTarget(gitMatch[1]);
                addTarget(gitMatch[2]);
            } else {
                complete = false;
            }
            continue;
        }

        const renameCopyMatch = /^(?:rename|copy) (?:from|to) (.+)$/.exec(line);
        if (renameCopyMatch?.[1] !== undefined) {
            sawHeader = true;
            const target = renameCopyMatch[1];
            if (target.startsWith('"')) {
                complete = false;
            } else {
                addTarget(target);
            }
            continue;
        }

        if (line.startsWith("Binary files ") || line === "GIT binary patch") {
            complete = false;
            continue;
        }

        if (line.startsWith("--- ") || line.startsWith("+++ ")) {
            sawHeader = true;
            const rawTarget = stripUnifiedDiffTimestamp(line.slice(4));
            if (rawTarget === "/dev/null") continue;
            if (rawTarget.startsWith('"')) {
                complete = false;
                continue;
            }
            if (inGitDiffSection) {
                if (line.startsWith("--- ") && rawTarget.startsWith("a/")) {
                    addTarget(rawTarget.slice(2));
                    continue;
                }
                if (line.startsWith("+++ ") && rawTarget.startsWith("b/")) {
                    addTarget(rawTarget.slice(2));
                    continue;
                }
            }
            addTarget(rawTarget);
        }
    }

    return { paths, complete: complete && sawHeader && paths.length > 0 };
}

/**
 * Extracts every file path referenced by a patch string (unified diff, git diff, or `apply_patch`)
 * without applying the workspace-verification count cap so approval prompts can display bounded
 * target previews and detect truncation.
 */
export function extractAcpPatchTextPaths(patchText: string): readonly string[] {
    return parsePatchTargets(patchText).paths;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
}

/**
 * Validates that a path string can be resolved unambiguously the same way the agent will.
 * Blank strings, non-strings, and NUL bytes name no file. A relative path starting with `~`,
 * carrying a URL scheme or drive prefix, or using backslashes on POSIX may resolve differently
 * in the agent than when joined to `workspaceRoot`.
 */
export function isCheckablePath(value: unknown): value is string {
    if (typeof value !== "string" || value.trim().length === 0 || value.includes("\0")) {
        return false;
    }
    if (isAbsolute(value)) return true;
    if (value.startsWith("~") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) {
        return false;
    }
    if (sep === "/" && value.includes("\\")) {
        return false;
    }
    return true;
}

function joinPreservingSymlinks(candidatePath: string, workspaceRoot: string): string | undefined {
    if (!isCheckablePath(candidatePath)) return undefined;
    if (isAbsolute(candidatePath)) return candidatePath;
    if (workspaceRoot.trim().length === 0 || workspaceRoot.includes("\0")) return undefined;
    const trimmedRoot =
        workspaceRoot.length > 1 && workspaceRoot.endsWith(sep)
            ? workspaceRoot.slice(0, -1)
            : workspaceRoot;
    return `${trimmedRoot}${trimmedRoot.endsWith(sep) ? "" : sep}${candidatePath}`;
}

function isErrnoCode(cause: unknown, code: string): boolean {
    return (
        typeof cause === "object" &&
        cause !== null &&
        "code" in cause &&
        (cause as { code?: unknown }).code === code
    );
}

/**
 * Resolves symlinks on the nearest existing ancestor before normalizing missing trailing segments
 * so lexical normalization never masks symlink traversal. Fails closed on dangling symlinks or
 * non-ENOENT filesystem errors.
 */
async function canonicalizeForContainment(targetPath: string): Promise<string | undefined> {
    let candidate = targetPath;
    const missingSuffix: string[] = [];

    for (;;) {
        try {
            const resolvedAncestor = await realpath(candidate);
            // If missing segments contain `..`, lexical resolution would collapse
            // `nonexistent/../symlink` without resolving the symlink target.
            if (missingSuffix.includes("..")) {
                return undefined;
            }
            return resolve(resolvedAncestor, ...missingSuffix);
        } catch (cause) {
            if (!isErrnoCode(cause, "ENOENT")) {
                return undefined;
            }
        }

        try {
            // If lstat succeeds after realpath returned ENOENT, candidate is a dangling symlink.
            await lstat(candidate);
            return undefined;
        } catch (cause) {
            if (!isErrnoCode(cause, "ENOENT")) {
                return undefined;
            }
        }

        const parent = dirname(candidate);
        if (parent === candidate) return undefined;
        missingSuffix.unshift(basename(candidate));
        candidate = parent;
    }
}

function isWithinCanonicalRoot(candidateCanonical: string, rootCanonical: string): boolean {
    const rel = relative(rootCanonical, candidateCanonical);
    return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * Returns `true` strictly when `candidatePath` is checkable and its symlink-resolved canonical
 * location lies inside `workspaceRoot`. Fails closed on dangling symlinks, traversal, URL schemes,
 * `~`, NUL bytes, or filesystem errors.
 */
export async function isPathInsideWorkspace(
    candidatePath: string,
    workspaceRoot: string,
): Promise<boolean> {
    if (!isCheckablePath(candidatePath)) return false;
    if (typeof workspaceRoot !== "string" || workspaceRoot.trim().length === 0) return false;
    if (workspaceRoot.includes("\0")) return false;

    const resolvedRootInput = isAbsolute(workspaceRoot) ? workspaceRoot : resolve(workspaceRoot);
    const canonicalRoot = await canonicalizeForContainment(resolvedRootInput);
    if (canonicalRoot === undefined) return false;

    const joined = joinPreservingSymlinks(candidatePath, resolvedRootInput);
    if (joined === undefined) return false;

    const canonicalCandidate = await canonicalizeForContainment(joined);
    if (canonicalCandidate === undefined) return false;

    return isWithinCanonicalRoot(canonicalCandidate, canonicalRoot);
}

/** Merges two path sets; `"unknown"` stays `"unknown"`. */
export function mergeAcpChangedPaths(
    left: AcpChangedPaths | undefined,
    right: AcpChangedPaths | undefined,
): AcpChangedPaths {
    if (left === "unknown" || right === "unknown") return "unknown";
    if (left === undefined || left.length === 0) return right ?? [];
    if (right === undefined || right.length === 0) return left;
    const merged = [...new Set([...left, ...right])];
    return merged.length > MAX_ACP_CHANGED_PATHS ? "unknown" : merged;
}

/**
 * Extracts every file path touched by an ACP tool call from `locations`, `content` diffs, and
 * standard `rawInput` path keys. Any malformed/uncheckable path or unknown diff operation causes
 * the result to fail closed as `"unknown"`.
 */
export function extractAcpToolCallPaths(toolCall: {
    readonly kind?: unknown;
    readonly locations?: unknown;
    readonly content?: unknown;
    readonly rawInput?: unknown;
}): AcpChangedPaths {
    const paths = new Set<string>();
    let complete = true;
    let hasExplicitMoveDiffEndpoints = false;

    const requirePath = (value: unknown): void => {
        if (!isCheckablePath(value)) {
            complete = false;
            return;
        }
        paths.add(value);
    };

    const { kind, locations, content, rawInput } = toolCall;
    if (Array.isArray(locations)) {
        for (const location of locations) {
            requirePath(asRecord(location)?.path);
        }
    } else if (locations !== undefined && locations !== null) {
        complete = false;
    }

    const inspectDiffPatch = (rawPatch: unknown): void => {
        if (rawPatch === undefined || rawPatch === null) return;
        const patchRec = asRecord(rawPatch);
        const patchText =
            typeof rawPatch === "string"
                ? rawPatch
                : patchRec && typeof patchRec.content === "string"
                  ? patchRec.content
                  : undefined;
        if (patchText === undefined) {
            complete = false;
            return;
        }
        const parsedPatch = parsePatchTargets(patchText);
        for (const target of parsedPatch.paths) {
            paths.add(target);
        }
        if (!parsedPatch.complete) {
            complete = false;
        }
    };

    if (Array.isArray(content)) {
        for (const entryValue of content) {
            const entry = asRecord(entryValue);
            if (entry?.type === "content" || entry?.type === "terminal") continue;
            if (entry?.type !== "diff") {
                complete = false;
                continue;
            }
            if (entry.changes === undefined || entry.changes === null) {
                requirePath(entry.path);
                inspectDiffPatch(entry.patch);
                continue;
            }
            if (!Array.isArray(entry.changes)) {
                complete = false;
                continue;
            }
            if (entry.path !== undefined && entry.path !== null) {
                requirePath(entry.path);
            }
            for (const changeValue of entry.changes) {
                const change = asRecord(changeValue);
                switch (change?.operation) {
                    case "move":
                        requirePath(change.oldPath);
                        requirePath(change.path);
                        if (isCheckablePath(change.oldPath) && isCheckablePath(change.path)) {
                            hasExplicitMoveDiffEndpoints = true;
                        }
                        break;
                    case "copy":
                        requirePath(
                            change.oldPath ?? change.sourcePath ?? change.from ?? change.source,
                        );
                        requirePath(change.path);
                        break;
                    case "add":
                    case "delete":
                    case "modify":
                        requirePath(change.path);
                        break;
                    default:
                        complete = false;
                        break;
                }
            }
            inspectDiffPatch(entry.patch);
        }
    } else if (content !== undefined && content !== null) {
        complete = false;
    }

    const input = asRecord(rawInput);
    let hasMoveSourceInput = false;
    let hasMoveDestInput = false;
    if (input !== undefined) {
        for (const key of ACP_RAW_INPUT_PATH_KEYS) {
            const value = input[key];
            if (value !== undefined && value !== null) {
                requirePath(value);
            }
        }
        for (const key of ACP_RAW_INPUT_PATCH_KEYS) {
            const value = input[key];
            if (value === undefined || value === null) continue;
            if (typeof value !== "string") {
                complete = false;
                continue;
            }
            const parsedPatch = parsePatchTargets(value);
            for (const target of parsedPatch.paths) {
                paths.add(target);
            }
            if (!parsedPatch.complete) {
                complete = false;
            }
        }
        for (const key of ACP_MOVE_SOURCE_KEYS) {
            if (isCheckablePath(input[key])) {
                hasMoveSourceInput = true;
                break;
            }
        }
        for (const key of ACP_MOVE_DEST_KEYS) {
            if (isCheckablePath(input[key])) {
                hasMoveDestInput = true;
                break;
            }
        }
    }

    if (
        kind === "move" &&
        !hasExplicitMoveDiffEndpoints &&
        !(hasMoveSourceInput && hasMoveDestInput)
    ) {
        complete = false;
    }

    return complete && paths.size <= MAX_ACP_CHANGED_PATHS ? [...paths] : "unknown";
}
