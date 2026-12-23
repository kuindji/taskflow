import { describe, expect, test } from "bun:test";
import type { SdkCommand } from "@taskflow/shared";
import { applySlashPick, buildSlashMenu, isExactCommand, slashQuery } from "./slash-menu";

function command(name: string, extra: Partial<SdkCommand> = {}): SdkCommand {
    return { name, description: "", kind: "command", ...extra };
}

const COMMANDS: SdkCommand[] = [
    command("context"),
    command("compact"),
    command("usage", { aliases: ["cost"] }),
    command("codex:review", { kind: "skill" }),
    command("code-review", { kind: "skill" }),
    command("unslop", { kind: "skill", description: "Cut AI tells" }),
];

/** Headings as `# Commands`, commands as their names. */
function menu(commands: readonly SdkCommand[], query: string): string[] {
    return buildSlashMenu(commands, query).map((row) =>
        row.type === "heading" ? `# ${row.label}` : row.command.name,
    );
}

describe("slashQuery", () => {
    test("is the first word while the caret is inside it", () => {
        expect(slashQuery("/", 1)).toBe("");
        expect(slashQuery("/co", 3)).toBe("co");
        expect(slashQuery("/compact now", 4)).toBe("compact");
        expect(slashQuery("/compact now", 8)).toBe("compact");
        expect(slashQuery("/compact\nnow", 8)).toBe("compact");
    });

    test("is null when the caret is outside the first word", () => {
        expect(slashQuery("/co", 0)).toBeNull();
        expect(slashQuery("/compact now", 12)).toBeNull();
        expect(slashQuery("/compact ", 9)).toBeNull();
    });

    test("is null for paths and for text that doesn't start with a slash", () => {
        expect(slashQuery("/Users/me", 9)).toBeNull();
        expect(slashQuery("/Users/me", 3)).toBeNull();
        expect(slashQuery("//", 2)).toBeNull();
        expect(slashQuery(" /co", 4)).toBeNull();
        expect(slashQuery("hi /co", 6)).toBeNull();
        expect(slashQuery("", 0)).toBeNull();
    });

    test("allows a slash after the first word", () => {
        expect(slashQuery("/review src/a.ts", 7)).toBe("review");
    });
});

describe("buildSlashMenu", () => {
    test("puts compact first, then commands, then skills, under headings", () => {
        expect(menu(COMMANDS, "")).toEqual([
            "# Commands",
            "compact",
            "context",
            "usage",
            "# Skills",
            "codex:review",
            "code-review",
            "unslop",
        ]);
    });

    test("leaves out a heading with nothing under it", () => {
        const skills = COMMANDS.filter((entry) => entry.kind === "skill");
        expect(menu(skills, "")).toEqual(["# Skills", "codex:review", "code-review", "unslop"]);
        expect(menu([command("compact")], "")).toEqual(["# Commands", "compact"]);
        expect(menu([], "")).toEqual([]);
    });

    test("ranks name prefix, then part or alias prefix, then name, then description", () => {
        const list = [
            command("a", { description: "runs a review" }),
            command("prereview"),
            command("b", { aliases: ["reviewer"] }),
            command("codex:review"),
            command("review-pr"),
        ];
        expect(menu(list, "review")).toEqual(["review-pr", "b", "codex:review", "prereview", "a"]);
    });

    test("filters without headings", () => {
        expect(menu(COMMANDS, "review")).toEqual(["codex:review", "code-review"]);
        expect(menu(COMMANDS, "cost")).toEqual(["usage"]);
        expect(menu(COMMANDS, "TELLS")).toEqual(["unslop"]);
        expect(menu(COMMANDS, "zzz")).toEqual([]);
    });

    test("keeps the agent's order between equal matches", () => {
        expect(menu(COMMANDS, "CO")).toEqual([
            "context",
            "compact",
            "codex:review",
            "code-review",
            "usage",
        ]);
    });
});

describe("isExactCommand", () => {
    test("matches a full name or alias only as the agent spells it", () => {
        expect(isExactCommand(COMMANDS, "compact")).toBe(true);
        expect(isExactCommand(COMMANDS, "COMPACT")).toBe(false);
        expect(isExactCommand(COMMANDS, "cost")).toBe(true);
        expect(isExactCommand(COMMANDS, "comp")).toBe(false);
        expect(isExactCommand(COMMANDS, "")).toBe(false);
    });
});

describe("applySlashPick", () => {
    test("replaces the first word and puts the caret after the space", () => {
        expect(applySlashPick("/co", "compact")).toEqual({ text: "/compact ", caret: 9 });
        expect(applySlashPick("/co keep this", "compact")).toEqual({
            text: "/compact keep this",
            caret: 9,
        });
    });

    test("keeps a line break after the first word", () => {
        expect(applySlashPick("/co\nkeep", "compact")).toEqual({
            text: "/compact \nkeep",
            caret: 9,
        });
    });
});
