import type { SdkCommand } from "@taskflow/shared";

export type SlashMenuRow =
    { type: "heading"; label: "Commands" | "Skills" } | { type: "command"; command: SdkCommand };

/** The slash and the first word, up to whitespace. */
const FIRST_WORD = /^\/\S*/;

/** The first word without its slash, or null when the menu must stay closed. */
export function slashQuery(text: string, caret: number): string | null {
    const word = FIRST_WORD.exec(text)?.[0];
    if (word === undefined || caret < 1 || caret > word.length) return null;
    const query = word.slice(1);
    // A second slash makes it a path.
    return query.includes("/") ? null : query;
}

/** 0 is the best match; null is none. `query` is lower-case. */
function matchRank(command: SdkCommand, query: string): number | null {
    const name = command.name.toLowerCase();
    if (name.startsWith(query)) return 0;
    const alternatives = [...name.split(":").slice(1), ...(command.aliases ?? [])];
    if (alternatives.some((part) => part.toLowerCase().startsWith(query))) return 1;
    if (name.includes(query)) return 2;
    if (command.description.toLowerCase().includes(query)) return 3;
    return null;
}

function toRow(command: SdkCommand): SlashMenuRow {
    return { type: "command", command };
}

export function buildSlashMenu(commands: readonly SdkCommand[], query: string): SlashMenuRow[] {
    if (query === "") {
        const plain = commands.filter((command) => command.kind === "command");
        const skills = commands.filter((command) => command.kind === "skill");
        const ordered = [
            ...plain.filter((command) => command.name === "compact"),
            ...plain.filter((command) => command.name !== "compact"),
        ];
        const rows: SlashMenuRow[] = [];
        if (ordered.length > 0) {
            rows.push({ type: "heading", label: "Commands" }, ...ordered.map(toRow));
        }
        if (skills.length > 0) {
            rows.push({ type: "heading", label: "Skills" }, ...skills.map(toRow));
        }
        return rows;
    }
    const needle = query.toLowerCase();
    return commands
        .flatMap((command) => {
            const rank = matchRank(command, needle);
            return rank === null ? [] : [{ command, rank }];
        })
        .sort((a, b) => a.rank - b.rank)
        .map(({ command }) => toRow(command));
}

/** Whether `query` is a command's full name or alias. */
export function isExactCommand(commands: readonly SdkCommand[], query: string): boolean {
    const needle = query.toLowerCase();
    return commands.some(
        (command) =>
            command.name.toLowerCase() === needle ||
            command.aliases?.some((alias) => alias.toLowerCase() === needle),
    );
}

/** Replaces the first word with `/name ` and puts the caret after the space. */
export function applySlashPick(text: string, name: string): { text: string; caret: number } {
    const head = `/${name} `;
    const rest = text.replace(FIRST_WORD, "").replace(/^ /, "");
    return { text: head + rest, caret: head.length };
}

/** The DOM id of the command in the menu's nth row, which the text field names as its active option. */
export function slashOptionId(listboxId: string, index: number): string {
    return `${listboxId}-${index}`;
}
