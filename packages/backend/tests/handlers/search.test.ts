import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { MSG } from "@taskflow/shared";
import type {
    SearchMatch,
    SearchQueryResponse,
    SearchReplaceAllResponse,
    SearchReplaceResponse,
} from "@taskflow/shared";
import { config } from "../../src/config";
import { registerSearchHandlers } from "../../src/handlers/search";
import { TaskStore } from "../../src/services/task-store";
import { expectRejects } from "../expect-rejects";
import { TestRouter } from "../test-router";

describe("search handlers", () => {
    let router: TestRouter;
    let tempDir: string;
    let projectDir: string;

    beforeEach(async () => {
        tempDir = await realpath(await mkdtemp(join(tmpdir(), "taskflow-search-test-")));
        const store = new TaskStore({
            projectsFile: join(tempDir, "projects.json"),
            tasksDir: join(tempDir, "tasks"),
            archiveDir: join(tempDir, "archive"),
            sessionLogsDir: join(tempDir, "session-logs"),
            taskLogsDir: join(tempDir, "task-logs"),
        });
        await store.init();
        projectDir = join(tempDir, "project");
        await mkdir(projectDir, { recursive: true });
        await store.addProject({ name: "test", path: projectDir });
        router = new TestRouter();
        registerSearchHandlers({ router, taskStore: store });
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    const options = { caseSensitive: true, wholeWord: false, useRegex: false };

    async function search(
        query: string,
        overrides: Partial<typeof options> = {},
    ): Promise<SearchQueryResponse["result"]> {
        const response = (await router.handle(MSG.SEARCH_QUERY, {
            path: projectDir,
            query,
            ...options,
            ...overrides,
        })) as SearchQueryResponse;
        return response.result;
    }

    async function replaceMatch(
        filePath: string,
        query: string,
        match: SearchMatch,
    ): Promise<number> {
        const response = (await router.handle(MSG.SEARCH_REPLACE, {
            path: projectDir,
            filePath,
            query,
            replacement: "x",
            ...options,
            matches: [match],
        })) as SearchReplaceResponse;
        return response.replacedCount;
    }

    it("treats a query without the regex option as literal text", async () => {
        await writeFile(join(projectDir, "a.txt"), "a.b axb [x]\n");

        const dot = await search("a.b");
        expect(dot.totalMatches).toBe(1);
        expect(dot.files[0].matches[0].column).toBe(1);

        const bracket = await search("[");
        expect(bracket.totalMatches).toBe(1);
        expect(bracket.files[0].matches[0].column).toBe(9);
    });

    it("stops at its limit and says that there is more", async () => {
        await writeFile(join(projectDir, "few.txt"), "the é\n".repeat(3));
        expect((await search("the")).truncated).toBe(false);

        await writeFile(join(projectDir, "many.txt"), "the é\n".repeat(50_000));
        const broad = await search("the");
        expect(broad.truncated).toBe(true);
        expect(broad.totalMatches).toBe(2_000);
        expect(broad.files.flatMap((f) => f.matches)).toHaveLength(2_000);
    });

    it("a file with a huge line doesn't hide the others", async () => {
        await writeFile(join(projectDir, "a.min.js"), "the ".repeat(500_000));
        await writeFile(join(projectDir, "b.txt"), "the end\n");
        const { files, truncated } = await search("the");
        expect(truncated).toBe(true);
        expect(files.map((f) => f.path)).toContain(join(projectDir, "b.txt"));
        const chars = files.flatMap((f) => f.matches).map((m) => m.lineContent.length);
        expect(chars.reduce((sum, n) => sum + n, 0)).toBeLessThan(5_000_000);
    });

    it("replace all reaches every match past the search limit", async () => {
        const filePath = join(projectDir, "many.txt");
        await writeFile(filePath, "old\n".repeat(3_000));
        const response = (await router.handle(MSG.SEARCH_REPLACE_ALL, {
            path: projectDir,
            query: "old",
            replacement: "new",
            ...options,
        })) as SearchReplaceAllResponse;
        expect(response.replacedCount).toBe(3_000);
        expect(await readFile(filePath, "utf-8")).toBe("new\n".repeat(3_000));
    });

    it("counts columns in characters on a line with several matches", async () => {
        await writeFile(join(projectDir, "a.txt"), "é the 😀 the é the\n");
        const { files } = await search("the");
        expect(files[0].matches.map((m) => m.column)).toEqual([3, 10, 16]);
    });

    it("answers a search that matches a line which is not UTF-8", async () => {
        await writeFile(join(projectDir, "latin1.txt"), Buffer.from("caf\xe9 foo\n", "latin1"));

        const result = await search("foo");

        expect(result.totalMatches).toBe(1);
        const match = result.files[0].matches[0];
        expect(match.lineContent).toBe("caf� foo");
        expect(match.column).toBe(6);
        expect(match.matchLength).toBe(3);
    });

    it("leaves a file that is not UTF-8 untouched on replace all", async () => {
        const file = join(projectDir, "latin1.txt");
        const original = Buffer.from("caf\xe9 foo\n", "latin1");
        await writeFile(file, original);

        const response = (await router.handle(MSG.SEARCH_REPLACE_ALL, {
            path: projectDir,
            query: "foo",
            replacement: "bar",
            ...options,
        })) as SearchReplaceAllResponse;

        expect(response.replacedCount).toBe(0);
        expect(Buffer.compare(await readFile(file), original)).toBe(0);
    });

    it("replaces all whole-word regex matches only where the search found them", async () => {
        const file = join(projectDir, "words.txt");
        await writeFile(file, "foo foobar bar xbar\n");

        const response = (await router.handle(MSG.SEARCH_REPLACE_ALL, {
            path: projectDir,
            query: "foo|bar",
            replacement: "X",
            ...options,
            wholeWord: true,
            useRegex: true,
        })) as SearchReplaceAllResponse;

        expect(response.replacedCount).toBe(2);
        expect(await readFile(file, "utf-8")).toBe("X foobar X xbar\n");
    });

    it("refuses coordinates from a line that changed since the search", async () => {
        const file = join(projectDir, "two.txt");
        await writeFile(file, "foo foo tail\n");
        const [first, second] = (await search("foo")).files[0].matches;

        expect(await replaceMatch(file, "foo", first)).toBe(1);
        expect(await replaceMatch(file, "foo", second)).toBe(0);
        expect(await readFile(file, "utf-8")).toBe("x foo tail\n");

        // The same match moved by the first replacement, as the UI shifts it.
        const shifted = { ...second, column: second.column - 2, lineContent: "x foo tail" };
        expect(await replaceMatch(file, "foo", shifted)).toBe(1);
        expect(await readFile(file, "utf-8")).toBe("x x tail\n");
    });

    it("replaces a match on the first line of a file with a BOM and keeps the BOM", async () => {
        const file = join(projectDir, "bom.txt");
        await writeFile(file, "﻿foo bar\r\nfoo\r\n");
        const [match] = (await search("foo")).files[0].matches;

        expect(await replaceMatch(file, "foo", match)).toBe(1);
        expect(await readFile(file, "utf-8")).toBe("﻿x bar\r\nfoo\r\n");
    });

    async function replaceAll(
        query: string,
        replacement: string,
        overrides: Partial<typeof options> = {},
    ): Promise<number> {
        const response = (await router.handle(MSG.SEARCH_REPLACE_ALL, {
            path: projectDir,
            query,
            replacement,
            ...options,
            ...overrides,
            includePattern: "",
            excludePattern: "",
        })) as SearchReplaceAllResponse;
        return response.replacedCount;
    }

    it("replace all leaves the files and matches the user dismissed", async () => {
        const kept = join(projectDir, "kept.txt");
        const dismissed = join(projectDir, "dismissed.txt");
        await writeFile(kept, "foo foo\n");
        await writeFile(dismissed, "foo\n");
        const found = await search("foo");
        // The dismissed file is gone from the list, and so is the kept file's second match.
        const shown = found.files
            .filter((f) => f.path === kept)
            .map((f) => ({ ...f, matches: f.matches.slice(0, 1) }));

        const response = (await router.handle(MSG.SEARCH_REPLACE_ALL, {
            path: projectDir,
            query: "foo",
            replacement: "X",
            ...options,
            includePattern: "",
            excludePattern: "",
            shown,
        })) as SearchReplaceAllResponse;

        expect(response.replacedCount).toBe(1);
        expect(await readFile(kept, "utf-8")).toBe("X foo\n");
        expect(await readFile(dismissed, "utf-8")).toBe("foo\n");
    });

    it("replaces all whole-word matches exactly where rg found them", async () => {
        const file = join(projectDir, "words.txt");
        await writeFile(file, "C++ C++x\nfoo fooé éfoo\n");

        expect((await search("C++", { wholeWord: true })).totalMatches).toBe(1);
        expect((await search("foo", { wholeWord: true })).totalMatches).toBe(1);

        expect(await replaceAll("C++", "X", { wholeWord: true })).toBe(1);
        expect(await replaceAll("foo", "X", { wholeWord: true })).toBe(1);
        expect(await readFile(file, "utf-8")).toBe("X C++x\nX fooé éfoo\n");
    });

    it("inserts a literal replacement as typed", async () => {
        const file = join(projectDir, "dollar.txt");
        await writeFile(file, "foo foo\n");

        expect(await replaceAll("foo", "$&$1")).toBe(2);
        expect(await readFile(file, "utf-8")).toBe("$&$1 $&$1\n");
    });

    it("expands capture groups in a regex replace all", async () => {
        const file = join(projectDir, "groups.txt");
        await writeFile(file, "a=1 b=2\nc=3\n");

        expect(await replaceAll("(\\w)=(\\d)", "$2:$1", { useRegex: true })).toBe(3);
        expect(await readFile(file, "utf-8")).toBe("1:a 2:b\n3:c\n");
    });

    it("replaces regex matches where JS would pick a shorter or narrower match", async () => {
        const file = join(projectDir, "unicode.txt");
        const cases: Array<[string, string, string]> = [
            ["foobar\n", "foo|foobar", "X\n"],
            ["café\n", "\\w+", "X\n"],
            ["😀\n", "^.$", "X\n"],
        ];
        for (const [content, query, expected] of cases) {
            await writeFile(file, content);
            expect(await replaceAll(query, "X", { useRegex: true, wholeWord: true })).toBe(1);
            expect(await readFile(file, "utf-8")).toBe(expected);
        }
    });

    it("expands capture groups where JS's leftmost alternative is shorter than rg's match", async () => {
        const file = join(projectDir, "alternation.txt");
        await writeFile(file, "foobar\n");

        expect(await replaceAll("(foo|foobar)", "<$1>", { useRegex: true, wholeWord: true })).toBe(
            1,
        );
        expect(await readFile(file, "utf-8")).toBe("<foobar>\n");
    });
    it("expands capture groups the way rg matched them, not JS", async () => {
        const file = join(projectDir, "captures.txt");
        await writeFile(file, "café!\n");

        expect(await replaceAll("(\\w+)(.*)", "$1", { useRegex: true })).toBe(1);
        expect(await readFile(file, "utf-8")).toBe("café\n");
    });

    it("keeps JS replacement syntax in a regex replace all", async () => {
        const file = join(projectDir, "syntax.txt");
        const cases: Array<[string, string]> = [
            ["[$&]", "[a=1]\n"],
            ["$<key>-$2", "a-1\n"],
            ["$1x", "ax\n"],
            ["$$1 $x $", "$1 $x $\n"],
            ["-$2", "-1\n"],
        ];
        for (const [replacement, expected] of cases) {
            await writeFile(file, "a=1\n");
            expect(await replaceAll("(?<key>\\w)=(\\d)", replacement, { useRegex: true })).toBe(1);
            expect(await readFile(file, "utf-8")).toBe(expected);
        }
    });

    describe("in a project that contains Taskflow's config folder", () => {
        const originalSecretsDir = config.secretsDir;
        const originalCwd = process.cwd();
        const value = "made-up-value";
        let configDir: string;
        let secret: string;

        beforeEach(async () => {
            // Characters that mean something in a glob.
            configDir = join(projectDir, "[a] {b,c}!", ".config");
            config.secretsDir = join(configDir, "secrets");
            await mkdir(config.secretsDir, { recursive: true });
            secret = join(config.secretsDir, "0".repeat(32));
            await writeFile(secret, value);
            await writeFile(join(configDir, "settings.json"), value);
            await mkdir(join(projectDir, "secrets"));
            await writeFile(join(projectDir, "secrets", "own.txt"), value);
        });

        afterEach(() => {
            config.secretsDir = originalSecretsDir;
            process.chdir(originalCwd);
        });

        const found = async (path: string, includePattern?: string) => {
            const { result } = (await router.handle(MSG.SEARCH_QUERY, {
                path,
                query: value,
                ...options,
                includePattern,
            })) as SearchQueryResponse;
            return result.files.map((file) => file.path);
        };

        it("leaves out saved keys, whatever is included and wherever Taskflow runs", async () => {
            const own = join(projectDir, "secrets", "own.txt");
            const settings = join(configDir, "settings.json");
            for (const cwd of ["/", tempDir, projectDir, configDir]) {
                process.chdir(cwd);
                expect([cwd, await found(projectDir)]).toEqual([cwd, [own]]);
                for (const pattern of ["**", "*", ".*, **"]) {
                    expect([cwd, pattern, (await found(projectDir, pattern)).sort()]).toEqual([
                        cwd,
                        pattern,
                        [settings, own].sort(),
                    ]);
                }
                expect([cwd, await found(configDir, "**")]).toEqual([cwd, [settings]]);
            }
        });

        it("leaves them out when the project is searched through a symlink", async () => {
            const link = join(tempDir, "project-link");
            await symlink(projectDir, link);
            // The project's path is the start of the link's path, too.
            for (const cwd of ["/", tempDir, projectDir]) {
                process.chdir(cwd);
                expect([cwd, await found(`${link}/`, "**")]).toEqual([
                    cwd,
                    [
                        join(link, "[a] {b,c}!", ".config", "settings.json"),
                        join(link, "secrets", "own.txt"),
                    ],
                ]);
            }
        });

        it("searches the folder it has checked when the path goes up through a symlink", async () => {
            // The file system reads this as the project, joining the names as the folder above it.
            const link = join(tempDir, "link");
            await symlink(join(projectDir, "secrets"), link);
            await writeFile(join(tempDir, "outside.txt"), value);
            const path = `${link}/..`;
            const replaceAll = { path, query: value, replacement: "x", ...options };
            await expectRejects(found(path));
            await expectRejects(router.handle(MSG.SEARCH_REPLACE_ALL, replaceAll));
            expect(await readFile(join(tempDir, "outside.txt"), "utf-8")).toBe(value);
        });

        it("doesn't change them on replace all", async () => {
            const response = (await router.handle(MSG.SEARCH_REPLACE_ALL, {
                path: projectDir,
                query: value,
                replacement: "x",
                ...options,
                includePattern: "**",
            })) as SearchReplaceAllResponse;
            expect(response).toEqual({ replacedCount: 2, filesModified: 2 });
            expect(await readFile(secret, "utf-8")).toBe(value);
        });
    });
});
