import { describe, expect, test } from "bun:test";
import { isRootPathProse, parseSlashCommand, toSdkCommand } from "../sdk-commands";

describe("toSdkCommand", () => {
    test("collapses a multi-line description to one line", () => {
        expect(toSdkCommand({ name: "x", description: "a\n  b", kind: "skill" }).description).toBe(
            "a b",
        );
    });

    test("cuts a long description at 200 characters", () => {
        const { description } = toSdkCommand({
            name: "x",
            description: "y".repeat(300),
            kind: "skill",
        });
        expect(description).toHaveLength(200);
        expect(description.endsWith("y…")).toBe(true);
    });

    test("never cuts a surrogate pair in half", () => {
        const { description } = toSdkCommand({
            name: "x",
            description: `${"y".repeat(198)}😀${"z".repeat(50)}`,
            kind: "skill",
        });
        expect(description).toBe(`${"y".repeat(198)}…`);
    });

    test("leaves out empty optional fields", () => {
        expect(toSdkCommand({ name: "x", argumentHint: "", aliases: [], kind: "command" })).toEqual(
            { name: "x", description: "", kind: "command" },
        );
    });

    test("keeps the argument hint and aliases", () => {
        expect(
            toSdkCommand({
                name: "usage",
                description: "Show usage",
                argumentHint: "[period]",
                aliases: ["cost", "stats"],
                kind: "command",
            }),
        ).toEqual({
            name: "usage",
            description: "Show usage",
            argumentHint: "[period]",
            aliases: ["cost", "stats"],
            kind: "command",
        });
    });
});

describe("parseSlashCommand", () => {
    test("splits the name from the text after it", () => {
        expect(parseSlashCommand("/review the diff\nplease")).toEqual({
            name: "review",
            args: "the diff\nplease",
        });
        expect(parseSlashCommand("  /compact ")).toEqual({ name: "compact", args: "" });
        expect(parseSlashCommand("/tmp")).toEqual({ name: "tmp", args: "" });
    });

    test("is null for paths, path-led prose and ordinary text", () => {
        expect(parseSlashCommand("/Users/me/x")).toBeNull();
        expect(parseSlashCommand("/tmp is full")).toBeNull();
        expect(parseSlashCommand("/")).toBeNull();
        expect(parseSlashCommand("hello /compact")).toBeNull();
    });
});

test("isRootPathProse needs a known root directory and more text", () => {
    expect(isRootPathProse("tmp", true)).toBe(true);
    expect(isRootPathProse("tmp", false)).toBe(false);
    expect(isRootPathProse("compact", true)).toBe(false);
});
