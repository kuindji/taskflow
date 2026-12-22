import { isSdkSlashCommandPrompt, type SdkCommand } from "@taskflow/shared";

/** Skill descriptions can run to paragraphs; the menu shows one line. */
const COMMAND_DESCRIPTION_MAX = 200;

// Standard top-level POSIX filesystem roots, so path-led prose like `/tmp contains build
// artifacts` is routed as ordinary user input rather than as a slash command.
const ROOT_PATH_SEGMENTS = new Set([
    "tmp",
    "var",
    "etc",
    "usr",
    "opt",
    "bin",
    "sbin",
    "dev",
    "proc",
    "sys",
    "home",
    "root",
    "mnt",
    "srv",
    "lib",
    "lib64",
    "boot",
    "run",
    "Users",
    "Applications",
    "Library",
    "System",
    "Volumes",
    "private",
]);

function oneLine(text: string | undefined): string {
    return (text ?? "").replace(/\s+/g, " ").trim();
}

function shorten(text: string): string {
    if (text.length <= COMMAND_DESCRIPTION_MAX) return text;
    // The cut may land inside a surrogate pair; drop the orphaned half.
    const head = text.slice(0, COMMAND_DESCRIPTION_MAX - 1).replace(/[\uD800-\uDBFF]$/, "");
    return `${head}…`;
}

/** False for names that can't be sent as `/name`: blank, or led by whitespace or a slash. */
export function isSendableCommandName(name: string): boolean {
    return /^[^\s/]/.test(name);
}

export function toSdkCommand(raw: {
    name: string;
    description?: string;
    argumentHint?: string;
    aliases?: readonly string[];
    kind: SdkCommand["kind"];
}): SdkCommand {
    const argumentHint = oneLine(raw.argumentHint);
    return {
        name: raw.name,
        description: shorten(oneLine(raw.description)),
        ...(argumentHint ? { argumentHint } : {}),
        ...(raw.aliases?.length ? { aliases: [...raw.aliases] } : {}),
        kind: raw.kind,
    };
}

/** `/tmp is full`: a known root directory followed by more text. */
export function isRootPathProse(firstToken: string, hasFollowingText: boolean): boolean {
    return hasFollowingText && ROOT_PATH_SEGMENTS.has(firstToken);
}

/**
 * `/name rest` split; null for non-commands, nested paths and path-led prose. A name `isKnown`
 * confirms is a command even when it is also a root directory (`/run the tests`).
 */
export function parseSlashCommand(
    text: string,
    isKnown?: (name: string) => boolean,
): { name: string; args: string } | null {
    if (!isSdkSlashCommandPrompt(text)) return null;
    const command = text.trim().slice(1);
    const name = command.split(/\s/, 1)[0] ?? "";
    const args = command.slice(name.length).trim();
    if (isRootPathProse(name, args.length > 0) && !isKnown?.(name)) return null;
    return { name, args };
}
