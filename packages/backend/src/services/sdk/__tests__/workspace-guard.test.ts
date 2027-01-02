import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
    extractAcpToolCallPaths,
    isPathInsideWorkspace,
    mergeAcpChangedPaths,
} from "../workspace-guard";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

afterEach(async () => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            await rm(dir, { recursive: true, force: true });
        }
    }
});

describe("workspace-guard", () => {
    test("allows existing and not-yet-created files inside workspace", async () => {
        const ws = await makeTempDir("taskflow-ws-guard-");
        await mkdir(join(ws, "src"), { recursive: true });
        await writeFile(join(ws, "src", "index.ts"), "export {};\n");

        expect(await isPathInsideWorkspace("src/index.ts", ws)).toBe(true);
        expect(await isPathInsideWorkspace(join(ws, "src", "index.ts"), ws)).toBe(true);
        expect(await isPathInsideWorkspace("src/new-dir/new-file.ts", ws)).toBe(true);
        expect(await isPathInsideWorkspace(ws, ws)).toBe(true);
    });

    test("rejects traversal outside workspace and sibling prefix collisions", async () => {
        const parent = await makeTempDir("taskflow-ws-parent-");
        const ws = join(parent, "project");
        const sibling = join(parent, "project-other");
        await mkdir(ws, { recursive: true });
        await mkdir(sibling, { recursive: true });
        await writeFile(join(sibling, "secret.txt"), "secret");

        expect(await isPathInsideWorkspace("../project-other/secret.txt", ws)).toBe(false);
        expect(await isPathInsideWorkspace(join(sibling, "secret.txt"), ws)).toBe(false);
        expect(await isPathInsideWorkspace("src/../../project-other/new.txt", ws)).toBe(false);
    });

    test("resolves symlinks before containment and fails closed on escaping or dangling symlinks", async () => {
        const parent = await makeTempDir("taskflow-ws-sym-");
        const ws = join(parent, "ws");
        const outside = join(parent, "outside");
        await mkdir(ws, { recursive: true });
        await mkdir(outside, { recursive: true });
        await writeFile(join(outside, "target.txt"), "outside");

        await symlink(outside, join(ws, "escape-link"));
        await symlink(join(outside, "missing-target"), join(ws, "dangling-link"));

        // Existing file via symlink outside workspace
        expect(await isPathInsideWorkspace("escape-link/target.txt", ws)).toBe(false);
        // Not-yet-created file via symlink outside workspace
        expect(await isPathInsideWorkspace("escape-link/subdir/new.txt", ws)).toBe(false);
        // Dangling symlink and nested path under dangling symlink fail closed
        expect(await isPathInsideWorkspace("dangling-link", ws)).toBe(false);
        expect(await isPathInsideWorkspace("dangling-link/new.txt", ws)).toBe(false);
        // Non-existent segment followed by .. into an escaping symlink fails closed
        expect(await isPathInsideWorkspace("nonexistent/../escape-link/target.txt", ws)).toBe(
            false,
        );
    });

    test("rejects uncheckable paths (blank, NUL, tilde, URL scheme, POSIX backslash)", async () => {
        const ws = await makeTempDir("taskflow-ws-invalid-");
        expect(await isPathInsideWorkspace("", ws)).toBe(false);
        expect(await isPathInsideWorkspace("   ", ws)).toBe(false);
        expect(await isPathInsideWorkspace("src/a\0b.ts", ws)).toBe(false);
        expect(await isPathInsideWorkspace("~/secret", ws)).toBe(false);
        expect(await isPathInsideWorkspace("file:///etc/passwd", ws)).toBe(false);
        if (process.platform !== "win32") {
            expect(await isPathInsideWorkspace("..\\outside.txt", ws)).toBe(false);
        }
    });

    test("extractAcpToolCallPaths extracts locations, diffs, and rawInput paths and fails closed on unknown", () => {
        expect(
            extractAcpToolCallPaths({
                locations: [{ path: "src/a.ts" }],
                content: [
                    { type: "diff", path: "src/b.ts", oldText: "1", newText: "2" },
                    {
                        type: "diff",
                        changes: [{ operation: "move", oldPath: "src/c.ts", path: "src/d.ts" }],
                    },
                ],
                rawInput: { file_path: "src/e.ts" },
            }),
        ).toEqual(["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts"]);

        // ACP `copy` change requires both source and destination endpoints
        expect(
            extractAcpToolCallPaths({
                content: [
                    {
                        type: "diff",
                        changes: [
                            { operation: "copy", oldPath: "../secret.txt", path: "src/copied.txt" },
                        ],
                    },
                ],
            }),
        ).toEqual(["../secret.txt", "src/copied.txt"]);
        expect(
            extractAcpToolCallPaths({
                content: [
                    { type: "diff", changes: [{ operation: "copy", path: "src/copied.txt" }] },
                ],
            }),
        ).toBe("unknown");

        // Unknown diff operation fails closed to "unknown"
        expect(
            extractAcpToolCallPaths({
                content: [{ type: "diff", changes: [{ operation: "chmod", path: "src/a.ts" }] }],
            }),
        ).toBe("unknown");

        // Uncheckable path fails closed to "unknown"
        expect(
            extractAcpToolCallPaths({
                rawInput: { path: "~/outside.ts" },
            }),
        ).toBe("unknown");

        // v1 move reporting only source in locations fails closed unless destination is also known
        expect(
            extractAcpToolCallPaths({
                kind: "move",
                locations: [{ path: "src/a.ts" }],
            }),
        ).toBe("unknown");
        expect(
            extractAcpToolCallPaths({
                kind: "move",
                locations: [{ path: "src/a.ts" }],
                rawInput: { oldPath: "src/a.ts", newPath: "src/b.ts" },
            }),
        ).toEqual(["src/a.ts", "src/b.ts"]);

        expect(mergeAcpChangedPaths(["src/a.ts"], "unknown")).toBe("unknown");
        expect(mergeAcpChangedPaths(["src/a.ts"], ["src/a.ts", "src/b.ts"])).toEqual([
            "src/a.ts",
            "src/b.ts",
        ]);

        // OpenCode apply_patch rawInput.patchText targets (including Move to and Add File) are
        // extracted alongside locations, and unparseable patches fail closed to "unknown".
        expect(
            extractAcpToolCallPaths({
                kind: "edit",
                locations: [{ path: "/workspace/src/a.ts" }],
                rawInput: {
                    patchText: [
                        "*** Begin Patch",
                        "*** Update File: src/a.ts",
                        "*** Move to: /etc/passwd",
                        "@@",
                        "-old",
                        "+new",
                        "*** Add File: ../outside.ts",
                        "+export const x = 1;",
                        "*** End Patch",
                    ].join("\n"),
                },
            }),
        ).toEqual(["/workspace/src/a.ts", "src/a.ts", "/etc/passwd", "../outside.ts"]);

        expect(
            extractAcpToolCallPaths({
                kind: "edit",
                locations: [{ path: "/workspace/src/a.ts" }],
                rawInput: {
                    patchText: "not a recognizable patch format",
                },
            }),
        ).toBe("unknown");

        expect(
            extractAcpToolCallPaths({
                kind: "edit",
                rawInput: {
                    diff: [
                        "diff --git a/src/a.ts b/src/b.ts",
                        "rename from src/a.ts",
                        "rename to ../escaped.ts",
                        "--- a/src/a.ts",
                        "+++ b/../escaped.ts",
                        "@@ -1,1 +1,1 @@",
                        "-old",
                        "+new",
                    ].join("\n"),
                },
            }),
        ).toEqual(["src/a.ts", "src/b.ts", "../escaped.ts"]);

        // ACP v2 content[].patch targets missing from changes[] are extracted (or fail closed)
        expect(
            extractAcpToolCallPaths({
                kind: "edit",
                content: [
                    {
                        type: "diff",
                        changes: [{ path: "src/main.ts", operation: "modify" }],
                        patch: {
                            content: [
                                "diff --git a/src/main.ts b/src/main.ts",
                                "--- a/src/main.ts",
                                "+++ b/src/main.ts",
                                "@@ -1 +1 @@",
                                "-old",
                                "+new",
                                "diff --git a/../outside.md b/../outside.md",
                                "--- a/../outside.md",
                                "+++ b/../outside.md",
                                "@@ -1 +1 @@",
                                "-before",
                                "+after",
                            ].join("\n"),
                        },
                    },
                ],
            }),
        ).toEqual(["src/main.ts", "../outside.md"]);

        expect(
            extractAcpToolCallPaths({
                kind: "edit",
                content: [
                    {
                        type: "diff",
                        changes: [{ path: "src/main.ts", operation: "modify" }],
                        patch: { content: "unparseable binary blob" },
                    },
                ],
            }),
        ).toBe("unknown");

        // Preserves leading and trailing filename whitespace in patch headers verbatim.
        expect(
            extractAcpToolCallPaths({
                kind: "edit",
                rawInput: {
                    patchText: [
                        "*** Begin Patch",
                        "*** Update File: report.md ",
                        "@@",
                        "-a",
                        "+b",
                        "*** Update File:  leading.md",
                        "@@",
                        "-c",
                        "+d",
                        "*** End Patch",
                    ].join("\n"),
                },
            }),
        ).toEqual(["report.md ", " leading.md"]);

        expect(
            extractAcpToolCallPaths({
                kind: "edit",
                rawInput: {
                    patch: [
                        "--- report.md \t2026-01-01",
                        "+++ report.md \t2026-01-02",
                        "@@ -1 +1 @@",
                        "-old",
                        "+new",
                    ].join("\n"),
                },
            }),
        ).toEqual(["report.md "]);

        // Polyglot patch mixing apply_patch with unified diff headers fails closed
        expect(
            extractAcpToolCallPaths({
                kind: "edit",
                rawInput: {
                    patch: [
                        "*** Begin Patch",
                        "*** Update File: inside.ts",
                        "@@",
                        "-a",
                        "+b",
                        "*** End Patch",
                        "diff --git a/../outside.ts b/../outside.ts",
                    ].join("\n"),
                },
            }),
        ).toBe("unknown");

        expect(
            extractAcpToolCallPaths({
                kind: "edit",
                rawInput: {
                    patch: [
                        "*** Begin Patch",
                        "*** Update File: inside.ts",
                        "@@",
                        "-a",
                        "+b",
                        "*** End Patch",
                        "--- a/../outside.ts",
                        "+++ b/../outside.ts",
                        "@@ -1 +1 @@",
                        "-x",
                        "+y",
                    ].join("\n"),
                },
            }),
        ).toBe("unknown");

        // Deleting a SQL comment line ("-- note") inside apply_patch yields "--- note" and must still parse
        expect(
            extractAcpToolCallPaths({
                kind: "edit",
                rawInput: {
                    patch: [
                        "*** Begin Patch",
                        "*** Update File: schema.sql",
                        "@@",
                        "--- note",
                        "+-- updated note",
                        "*** End Patch",
                    ].join("\n"),
                },
            }),
        ).toEqual(["schema.sql"]);
    });
});
