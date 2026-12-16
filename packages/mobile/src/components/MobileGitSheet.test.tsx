import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MSG, type GitStatusResult } from "@taskflow/shared";
import type { SdkTransport } from "@taskflow/session-ui";
import { MobileGitSheet } from "./MobileGitSheet";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
});

function setTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function flush(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("MobileGitSheet", () => {
    test("commits 1 staged file with includeUnstaged:false leaving 1 unstaged file untouched and fetches per-file diff via GIT_DIFF_FILE", async () => {
        let status: GitStatusResult = {
            branch: "task/mobile-companion",
            stagedFiles: [{ path: "src/staged.ts", status: "modified", staged: true }],
            unstagedFiles: [{ path: "src/unstaged.ts", status: "modified", staged: false }],
            ahead: 1,
            behind: 0,
            hasUpstream: true,
        };

        const sent: Array<{ type: string; payload: unknown }> = [];
        const transport: SdkTransport = {
            async sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
                sent.push({ type, payload });
                if (type === MSG.GIT_STATUS) {
                    return { status } as TRes;
                }
                if (type === MSG.GIT_DIFF_FILE) {
                    return {
                        staged: "@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;",
                    } as TRes;
                }
                if (type === MSG.GIT_DIFF_FILE_CONTENT) {
                    return {
                        staged: { original: "const a = 1;", modified: "const a = 2;" },
                        unstaged: null,
                    } as TRes;
                }
                if (type === MSG.GIT_COMMIT) {
                    const body = payload as { includeUnstaged?: boolean };
                    if (body.includeUnstaged === false) {
                        status = {
                            ...status,
                            stagedFiles: [],
                            ahead: status.ahead + 1,
                        };
                    }
                    return { hash: "abc1234567890", message: "Commit staged only" } as TRes;
                }
                return {} as TRes;
            },
            subscribeEvents: () => () => {},
        };

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        await act(async () => {
            root.render(
                <MobileGitSheet
                    open
                    onClose={() => {}}
                    transport={transport}
                    repoPath="/repo/worktree"
                />,
            );
            await flush();
        });

        expect(container.textContent).toContain("src/staged.ts");
        expect(container.textContent).toContain("src/unstaged.ts");

        // Tap staged file -> fetches GIT_DIFF_FILE and GIT_DIFF_FILE_CONTENT
        const stagedRowBtn = [...container.querySelectorAll("button")].find((b) =>
            b.textContent?.includes("src/staged.ts"),
        );
        if (!stagedRowBtn) throw new Error("Expected staged file row button");
        await act(async () => {
            stagedRowBtn.click();
            await flush();
        });

        expect(sent.find((c) => c.type === MSG.GIT_DIFF_FILE)).toEqual({
            type: MSG.GIT_DIFF_FILE,
            payload: { repoPath: "/repo/worktree", filePath: "src/staged.ts" },
        });
        expect(
            container.querySelector('[data-testid="git-file-diff-view"]')?.textContent,
        ).toContain("+const a = 2;");

        // Return to file list
        const filesBtn = [...container.querySelectorAll("button")].find(
            (b) => b.textContent?.trim() === "Files",
        );
        if (!filesBtn) throw new Error("Expected Files button");
        act(() => {
            filesBtn.click();
        });

        // Commit staged only -> explicit includeUnstaged: false
        const msgInput = container.querySelector<HTMLTextAreaElement>(
            'textarea[aria-label="Commit message"]',
        );
        const commitBtn = [...container.querySelectorAll("button")].find((b) =>
            b.textContent?.includes("Commit Staged"),
        );
        if (!msgInput || !commitBtn) throw new Error("Expected commit controls");

        act(() => {
            setTextareaValue(msgInput, "Commit staged only");
        });
        await act(async () => {
            commitBtn.click();
            await flush();
        });

        const commitCall = sent.find((c) => c.type === MSG.GIT_COMMIT);
        expect(commitCall).toEqual({
            type: MSG.GIT_COMMIT,
            payload: {
                path: "/repo/worktree",
                message: "Commit staged only",
                push: false,
                includeUnstaged: false,
            },
        });

        // Unstaged file remains listed untouched
        expect(container.textContent).toContain("src/unstaged.ts");
        expect(container.textContent).toContain("Staged (0)");
        expect(container.textContent).toContain("Committed abc1234");
    });

    test("renders structured binary fallback when GIT_DIFF_FILE_CONTENT reports binary", async () => {
        const transport: SdkTransport = {
            async sendRequest<TRes>(type: string): Promise<TRes> {
                if (type === MSG.GIT_STATUS) {
                    return {
                        status: {
                            branch: "main",
                            stagedFiles: [],
                            unstagedFiles: [
                                { path: "assets/logo.png", status: "modified", staged: false },
                            ],
                            ahead: 0,
                            behind: 0,
                        },
                    } as TRes;
                }
                if (type === MSG.GIT_DIFF_FILE) {
                    return {
                        unstaged: "Binary files a/assets/logo.png and b/assets/logo.png differ",
                    } as TRes;
                }
                if (type === MSG.GIT_DIFF_FILE_CONTENT) {
                    return { staged: null, unstaged: { state: "binary" } } as TRes;
                }
                return {} as TRes;
            },
            subscribeEvents: () => () => {},
        };

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        await act(async () => {
            root.render(
                <MobileGitSheet
                    open
                    onClose={() => {}}
                    transport={transport}
                    repoPath="/repo/worktree"
                />,
            );
            await flush();
        });

        const fileBtn = [...container.querySelectorAll("button")].find((b) =>
            b.textContent?.includes("assets/logo.png"),
        );
        if (!fileBtn) throw new Error("Expected binary file row button");
        await act(async () => {
            fileBtn.click();
            await flush();
        });

        expect(container.querySelector('[data-testid="git-diff-binary"]')).not.toBeNull();
    });

    test("disables Git writes on checkout path change until status for the new path loads and blocks Commit while Unstage is in flight", async () => {
        const pendingStatus: { resolve?: (v: unknown) => void } = {};
        const pendingUnstage: { resolve?: (v: unknown) => void } = {};
        const sent: Array<{ type: string; payload: unknown }> = [];

        const transport: SdkTransport = {
            async sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
                sent.push({ type, payload });
                if (type === MSG.GIT_STATUS) {
                    const p = payload as { path: string };
                    if (p.path === "/repo/main") {
                        return new Promise<unknown>((resolve) => {
                            pendingStatus.resolve = resolve;
                        }) as Promise<TRes>;
                    }
                    return {
                        status: {
                            branch: "task/wt-1",
                            stagedFiles: [{ path: "src/a.ts", status: "modified", staged: true }],
                            unstagedFiles: [],
                            ahead: 1,
                            behind: 0,
                        },
                    } as TRes;
                }
                if (type === MSG.GIT_UNSTAGE) {
                    return new Promise<unknown>((resolve) => {
                        pendingUnstage.resolve = resolve;
                    }) as Promise<TRes>;
                }
                return {} as TRes;
            },
            subscribeEvents: () => () => {},
        };

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        await act(async () => {
            root.render(
                <MobileGitSheet
                    open
                    onClose={() => {}}
                    transport={transport}
                    repoPath="/repo/worktree"
                />,
            );
            await flush();
        });

        const msgInput = container.querySelector<HTMLTextAreaElement>(
            'textarea[aria-label="Commit message"]',
        );
        const unstageBtn = container.querySelector<HTMLButtonElement>(
            'button[aria-label="Unstage src/a.ts"]',
        );
        const commitBtn = [...container.querySelectorAll("button")].find((b) =>
            b.textContent?.includes("Commit Staged"),
        );
        if (!msgInput || !unstageBtn || !commitBtn) {
            throw new Error("Expected git sheet controls");
        }

        act(() => {
            setTextareaValue(msgInput, "Should wait for unstage");
        });
        expect(commitBtn.disabled).toBe(false);

        // Start unstage (remains pending) -> Commit Staged MUST be disabled!
        act(() => {
            unstageBtn.click();
        });
        expect(commitBtn.disabled).toBe(true);
        act(() => {
            commitBtn.click();
        });
        expect(sent.filter((c) => c.type === MSG.GIT_COMMIT)).toHaveLength(0);

        // Finish unstage
        await act(async () => {
            pendingUnstage.resolve?.({ success: true });
            await flush();
        });

        // Switch checkout path while open -> Push MUST stay disabled while new status loads!
        await act(async () => {
            root.render(
                <MobileGitSheet
                    open
                    onClose={() => {}}
                    transport={transport}
                    repoPath="/repo/main"
                />,
            );
            await flush();
        });

        const pushBtn = [...container.querySelectorAll("button")].find((b) =>
            b.textContent?.includes("Push"),
        );
        if (!pushBtn) throw new Error("Expected Push button");
        expect(pushBtn.disabled).toBe(true);
        act(() => {
            pushBtn.click();
        });
        expect(sent.filter((c) => c.type === MSG.GIT_PUSH)).toHaveLength(0);

        // Resolve new checkout status -> Push unlocks for the new branch
        await act(async () => {
            pendingStatus.resolve?.({
                status: {
                    branch: "main",
                    stagedFiles: [],
                    unstagedFiles: [],
                    ahead: 0,
                    behind: 0,
                },
            });
            await flush();
        });
        expect(pushBtn.disabled).toBe(false);
    });

    test("preflight blocks Push when branch changed externally and discards stale diff replies after selecting another file", async () => {
        let currentBranch = "task/original";
        const pendingDiffA: { resolve?: (v: unknown) => void } = {};
        const sent: Array<{ type: string; payload: unknown }> = [];

        const transport: SdkTransport = {
            async sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
                sent.push({ type, payload });
                if (type === MSG.GIT_STATUS) {
                    return {
                        status: {
                            branch: currentBranch,
                            stagedFiles: [
                                { path: "src/a.ts", status: "modified", staged: true },
                                { path: "src/b.ts", status: "modified", staged: true },
                            ],
                            unstagedFiles: [],
                            ahead: 1,
                            behind: 0,
                        },
                    } as TRes;
                }
                if (type === MSG.GIT_DIFF_FILE) {
                    const p = payload as { filePath: string };
                    if (p.filePath === "src/a.ts") {
                        return new Promise<unknown>((resolve) => {
                            pendingDiffA.resolve = resolve;
                        }) as Promise<TRes>;
                    }
                    return { staged: "@@ -1 +1 @@\n+from-b" } as TRes;
                }
                if (type === MSG.GIT_DIFF_FILE_CONTENT) {
                    return { staged: { original: "", modified: "x" }, unstaged: null } as TRes;
                }
                return {} as TRes;
            },
            subscribeEvents: () => () => {},
        };

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        await act(async () => {
            root.render(
                <MobileGitSheet
                    open
                    onClose={() => {}}
                    transport={transport}
                    repoPath="/repo/worktree"
                />,
            );
            await flush();
        });

        // Tap src/a.ts (slow diff), tap Files, tap src/b.ts (fast diff), then resolve src/a.ts
        const btnA = [...container.querySelectorAll("button")].find((b) =>
            b.textContent?.includes("src/a.ts"),
        );
        if (!btnA) throw new Error("Expected src/a.ts row");
        act(() => {
            btnA.click();
        });

        const filesBtn = [...container.querySelectorAll("button")].find(
            (b) => b.textContent?.trim() === "Files",
        );
        if (!filesBtn) throw new Error("Expected Files button");
        act(() => {
            filesBtn.click();
        });

        const btnB = [...container.querySelectorAll("button")].find((b) =>
            b.textContent?.includes("src/b.ts"),
        );
        if (!btnB) throw new Error("Expected src/b.ts row");
        await act(async () => {
            btnB.click();
            await flush();
        });
        expect(
            container.querySelector('[data-testid="git-file-diff-view"]')?.textContent,
        ).toContain("+from-b");

        // Stale diff reply for src/a.ts resolves -> MUST NOT overwrite src/b.ts
        await act(async () => {
            pendingDiffA.resolve?.({ staged: "@@ -1 +1 @@\n+from-a-stale" });
            await flush();
        });
        expect(
            container.querySelector('[data-testid="git-file-diff-view"]')?.textContent,
        ).toContain("+from-b");
        expect(
            container.querySelector('[data-testid="git-file-diff-view"]')?.textContent,
        ).not.toContain("+from-a-stale");

        // Go back to Files, simulate external branch switch, tap Push -> preflight blocks GIT_PUSH!
        const filesBtn2 = [...container.querySelectorAll("button")].find(
            (b) => b.textContent?.trim() === "Files",
        );
        if (!filesBtn2) throw new Error("Expected Files button");
        act(() => {
            filesBtn2.click();
        });

        currentBranch = "main";
        const pushBtn = [...container.querySelectorAll("button")].find((b) =>
            b.textContent?.includes("Push"),
        );
        if (!pushBtn) throw new Error("Expected Push button");
        await act(async () => {
            pushBtn.click();
            await flush();
        });

        expect(sent.filter((c) => c.type === MSG.GIT_PUSH)).toHaveLength(0);
        expect(container.querySelector('[data-testid="git-sheet-error"]')?.textContent).toContain(
            "Branch changed to main",
        );
    });

    for (const refreshFirst of [false, true]) {
        test(`blocks Commit Staged when a reviewed staged file's patch changes externally while status paths stay identical${refreshFirst ? ", even after Refresh" : ""}`, async () => {
            let stagedPatch = "@@ -1 +1 @@\n+reviewed-version";
            const sent: Array<{ type: string; payload: unknown }> = [];
            const transport: SdkTransport = {
                async sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
                    sent.push({ type, payload });
                    if (type === MSG.GIT_STATUS) {
                        return {
                            status: {
                                branch: "task/mobile",
                                stagedFiles: [
                                    { path: "src/index.ts", status: "modified", staged: true },
                                ],
                                unstagedFiles: [],
                                ahead: 0,
                                behind: 0,
                            },
                        } as TRes;
                    }
                    if (type === MSG.GIT_DIFF_FILE) {
                        return { staged: stagedPatch } as TRes;
                    }
                    if (type === MSG.GIT_DIFF_FILE_CONTENT) {
                        return { staged: { original: "a", modified: "b" }, unstaged: null } as TRes;
                    }
                    return {} as TRes;
                },
                subscribeEvents: () => () => {},
            };

            const container = document.createElement("div");
            document.body.appendChild(container);
            const root = createRoot(container);
            cleanups.push(() => act(() => root.unmount()));

            await act(async () => {
                root.render(
                    <MobileGitSheet
                        open
                        onClose={() => {}}
                        transport={transport}
                        repoPath="/repo/worktree"
                    />,
                );
                await flush();
            });

            // Open diff for src/index.ts so its staged patch is recorded as reviewed
            const fileBtn = [...container.querySelectorAll("button")].find((b) =>
                b.textContent?.includes("src/index.ts"),
            );
            if (!fileBtn) throw new Error("Expected file row");
            await act(async () => {
                fileBtn.click();
                await flush();
            });
            const filesBtn = [...container.querySelectorAll("button")].find(
                (b) => b.textContent?.trim() === "Files",
            );
            if (!filesBtn) throw new Error("Expected Files button");
            act(() => {
                filesBtn.click();
            });

            // Desktop re-stages different contents for the same file path
            stagedPatch = "@@ -1 +1 @@\n+unexpected-external-edit";
            if (refreshFirst) {
                const refreshBtn = [...container.querySelectorAll("button")].find(
                    (b) => b.textContent?.trim() === "Refresh",
                );
                if (!refreshBtn) throw new Error("Expected Refresh button");
                await act(async () => {
                    refreshBtn.click();
                    await flush();
                });
            }

            const msgInput = container.querySelector<HTMLTextAreaElement>(
                'textarea[aria-label="Commit message"]',
            );
            const commitBtn = [...container.querySelectorAll("button")].find((b) =>
                b.textContent?.includes("Commit Staged"),
            );
            if (!msgInput || !commitBtn) throw new Error("Expected commit controls");
            act(() => {
                setTextareaValue(msgInput, "Commit reviewed change");
            });
            await act(async () => {
                commitBtn.click();
                await flush();
            });

            expect(sent.filter((c) => c.type === MSG.GIT_COMMIT)).toHaveLength(0);
            expect(
                container.querySelector('[data-testid="git-sheet-error"]')?.textContent,
            ).toContain("File contents changed externally");
        });
    }

    test("staging from the sheet itself never trips the external-edit preflight", async () => {
        let stagedAll = false;
        const sent: Array<{ type: string; payload: unknown }> = [];
        const transport: SdkTransport = {
            async sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
                sent.push({ type, payload });
                if (type === MSG.GIT_STATUS) {
                    const file = { path: "src/index.ts", status: "modified" as const };
                    return {
                        status: {
                            branch: "task/mobile",
                            stagedFiles: [{ ...file, staged: true }],
                            unstagedFiles: stagedAll ? [] : [{ ...file, staged: false }],
                            ahead: 0,
                            behind: 0,
                        },
                    } as TRes;
                }
                if (type === MSG.GIT_STAGE) {
                    stagedAll = true;
                    return {} as TRes;
                }
                if (type === MSG.GIT_DIFF_FILE) {
                    return {
                        staged: stagedAll ? "@@ -1 +1 @@\n+all-of-it" : "@@ -1 +1 @@\n+part",
                        unstaged: stagedAll ? null : "@@ -1 +1 @@\n+rest",
                    } as TRes;
                }
                if (type === MSG.GIT_DIFF_FILE_CONTENT) {
                    return { staged: { original: "a", modified: "b" }, unstaged: null } as TRes;
                }
                if (type === MSG.GIT_COMMIT) {
                    return { hash: "abcdef1234" } as TRes;
                }
                return {} as TRes;
            },
            subscribeEvents: () => () => {},
        };

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));
        await act(async () => {
            root.render(
                <MobileGitSheet
                    open
                    onClose={() => {}}
                    transport={transport}
                    repoPath="/repo/wt"
                />,
            );
            await flush();
        });

        const button = (match: (text: string) => boolean) => {
            const found = [...container.querySelectorAll("button")].find((b) =>
                match(b.textContent?.trim() ?? ""),
            );
            if (!found) throw new Error("Expected button");
            return found;
        };
        await act(async () => {
            button((t) => t.includes("src/index.ts")).click();
            await flush();
        });
        act(() => button((t) => t === "Files").click());
        await act(async () => {
            button((t) => t === "Stage all").click();
            await flush();
        });

        const msgInput = container.querySelector<HTMLTextAreaElement>(
            'textarea[aria-label="Commit message"]',
        );
        if (!msgInput) throw new Error("Expected commit message");
        act(() => setTextareaValue(msgInput, "Commit everything"));
        await act(async () => {
            button((t) => t.includes("Commit Staged")).click();
            await flush();
        });

        expect(sent.filter((c) => c.type === MSG.GIT_COMMIT)).toHaveLength(1);
    });
});
