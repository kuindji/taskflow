import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DndContext } from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { MSG, SDK_TRANSCRIPT_GENERATION } from "@taskflow/shared";
import type {
    FileStatPayload,
    Project,
    SdkSessionSnapshot,
    SdkSessionSubscribeResponse,
    SdkStreamEnvelope,
    SessionRef,
} from "@taskflow/shared";
import { clearAgentModelsCache, makeSdkSessionKey, useSdkSessionStore } from "@taskflow/session-ui";
import type { Scoped } from "@/lib/backend-scope";
import { closeConnection, openConnection, setPrimary } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { useClosedChatStore } from "@/stores/closed-chat-store";
import { useSessionStore, type Tab } from "@/stores/session-store";
import { syncPaneTabs } from "@/stores/session-sync";
import { resetBackend } from "@/stores/store-reset";
import { focusChangesFile } from "@/stores/diff-store";
import { useProjectStore } from "@/stores/project-store";
import { useTaskStore } from "@/stores/task-store";
import { useUIStore } from "@/stores/ui-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useBackendStore } from "@/stores/backend-store";
import { settingsWith } from "@/lib/test-settings";
import { SessionBadge } from "@/components/sidebar/SessionBadge";
import { terminalCache, type CachedTerminal } from "@/components/panes/terminal/terminal-lifecycle";
import { requestCloseTab } from "./close-tab";
import { TabContent } from "./TabContent";
import { TabItem } from "./TabItem";
import { ChatGalleryHost } from "./ChatGallery";
import { TaskHeader } from "./TaskHeader";

const BACKEND = "sdk-ui";
const OTHER_BACKEND = "sdk-ui-primary";
const WORKSPACE = "project:p1";

let root: Root | null = null;
let container: HTMLElement | null = null;
const servers: TestServer[] = [];

beforeAll(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    closeConnection(BACKEND, "detach");
    resetBackend(BACKEND);
    closeConnection(OTHER_BACKEND, "detach");
    resetBackend(OTHER_BACKEND);
    servers.splice(0).forEach((server) => server.stop());
    useSessionStore.setState({
        tabsByWorkspace: {},
        activeTabByWorkspace: {},
        sessionStatus: {},
        pendingRequestsBySession: {},
        sdkOutcomes: {},
    });
    useProjectStore.setState({ projects: [] });
    useUIStore.setState({ masterWorkspaceActive: false, activeProjectId: null });
    useSettingsStore.setState({ settings: null });
    clearAgentModelsCache();
});

const project: Scoped<Project> = {
    id: "p1",
    name: "p1",
    path: "/repo/p1",
    sessions: [],
    attributes: [],
    createdAt: "2026-12-16T00:00:00.000Z",
    backendId: BACKEND,
};

const sdkTab: Tab = {
    id: "sdk-1",
    type: "claude",
    label: "Claude SDK",
    sessionId: "sdk-1",
    sessionMode: "sdk",
    sessionState: "live",
    cwd: "/repo/p1",
};

function mount(node: React.ReactNode): HTMLElement {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    // Prevent happy-dom click events from bubbling to monaco-editor's WebKit
    // clipboard workaround on document, which rejects an unhandled DeferredPromise
    // on the second click or keydown in happy-dom.
    container.addEventListener("click", (event) => event.stopPropagation());
    container.addEventListener("keydown", (event) => event.stopPropagation());
    act(() => {
        root?.render(node);
    });
    return container;
}

function snapshot(overrides?: Partial<SdkSessionSnapshot>): SdkSessionSnapshot {
    return {
        sessionId: "sdk-1",
        generation: "gen-1",
        lastSequence: 1,
        status: "working",
        activeTurnId: "turn-1",
        turns: [{ turnId: "turn-1", status: "running", startedAt: "2026-12-16T00:00:00.000Z" }],
        items: [
            {
                id: "u-1",
                turnId: "turn-1",
                createdAt: "2026-12-16T00:00:01.000Z",
                kind: "user_message",
                text: "Fix the build",
            },
            {
                id: "a-1",
                turnId: "turn-1",
                createdAt: "2026-12-16T00:00:02.000Z",
                kind: "assistant_message",
                phase: "final_answer",
                text: "Looking at [the entry](src/a.ts:12) first, then [the readme](../README.md).",
                streaming: false,
            },
            {
                id: "f-1",
                turnId: "turn-1",
                createdAt: "2026-12-16T00:00:03.000Z",
                kind: "file_change",
                path: "/repo/p1/src/a.ts",
                operation: "edit",
                additions: 2,
                deletions: 1,
                status: "completed",
            },
        ],
        pendingRequests: [],
        hasMoreHistory: false,
        ...overrides,
    };
}

function envelope(sequence: number, event: SdkStreamEnvelope["event"]): SdkStreamEnvelope {
    return {
        sessionId: "sdk-1",
        generation: "gen-1",
        sequence,
        timestamp: "2026-12-16T00:00:05.000Z",
        event,
    };
}

async function settle(ms = 30): Promise<void> {
    await act(async () => {
        await Bun.sleep(ms);
    });
}

async function attach(
    respond: (type: string, payload: unknown) => unknown,
): Promise<{ server: TestServer; requests: Array<{ type: string; payload: unknown }> }> {
    const requests: Array<{ type: string; payload: unknown }> = [];
    const server = startTestServer(BACKEND, (type, payload) => {
        requests.push({ type, payload });
        if (type === MSG.SYSTEM_INFO) return { editors: [] };
        if (type === MSG.MASTER_SESSIONS_LIST) return { sessions: [] };
        if (type === MSG.TASK_LIST) return { tasks: [] };
        if (type === MSG.PROJECT_LIST) return { projects: [project] };
        return respond(type, payload);
    });
    servers.push(server);
    await openConnection(BACKEND, server.origin);
    setPrimary(BACKEND);
    useProjectStore.setState({ projects: [project] });
    useTaskStore.setState({ activeTaskId: null });
    useUIStore.setState({ masterWorkspaceActive: false, activeProjectId: project.id });
    return { server, requests };
}

function showTabs(tabs: Tab[], activeTabId: string): HTMLElement {
    useSessionStore.setState({
        tabsByWorkspace: { [WORKSPACE]: tabs },
        activeTabByWorkspace: { [WORKSPACE]: activeTabId },
    });
    return mount(
        <TabContent tabs={tabs} activeTabId={activeTabId} workspaceKey={WORKSPACE} paneFocused />,
    );
}

/**
 * Shows the SDK tab with one assistant message (`text`) whose media mints on this pane's
 * backend. `beforeShow` runs once the media record is set, before the pane mounts.
 */
async function showChatImage(text: string, beforeShow?: () => Promise<string>) {
    const mints: unknown[] = [];
    const { server } = await attach((type, payload) => {
        if (type === MSG.SDK_SESSION_SUBSCRIBE) {
            return {
                kind: "snapshot",
                snapshot: snapshot({
                    items: [
                        {
                            id: "a-1",
                            turnId: "turn-1",
                            createdAt: "2026-12-16T00:00:02.000Z",
                            kind: "assistant_message",
                            text,
                            streaming: false,
                        },
                    ],
                }),
            } satisfies SdkSessionSubscribeResponse;
        }
        if (type === MSG.MEDIA_URL_CREATE) {
            mints.push(payload);
            return {
                url: `/api/media/tok${mints.length}/shot.png`,
                expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            };
        }
        return {};
    });
    // The pane's backend is reached through its own (tunnel) origin.
    useBackendStore.setState((state) => ({
        mediaById: {
            ...state.mediaById,
            [BACKEND]: {
                origin: server.origin,
                readSupported: true,
                attachmentsSupported: false,
                htmlRenderSupported: false,
            },
        },
    }));
    const otherOrigin = await beforeShow?.();
    if (otherOrigin !== undefined) expect(server.origin).not.toBe(otherOrigin);
    const el = showTabs([sdkTab], sdkTab.id);
    await settle();
    await settle();
    return { server, mints, el };
}

async function withPortalClickGuard<T>(fn: () => Promise<T>): Promise<T> {
    // Portaled menus/popovers mount on document.body outside `mount`'s guard, so monaco's body
    // click handler writes a pending promise to the clipboard which the next click cancels.
    // Consume it so cancellation is not an unhandled rejection in happy-dom.
    const clipboard = navigator.clipboard;
    const write = clipboard.write;
    clipboard.write = (items: ClipboardItem[]) => {
        for (const entry of items) {
            for (const type of entry.types) void entry.getType(type).catch(() => {});
        }
        return Promise.resolve();
    };
    try {
        return await fn();
    } finally {
        clipboard.write = write;
    }
}

/** Right-clicks the chat's image and chooses `action`, with `bridge` as `window.taskflow`. */
async function chooseMediaAction(el: HTMLElement, action: string, bridge?: object) {
    const img = el.querySelector("img");
    if (!img) throw new Error("no chat image");
    await act(async () => {
        img.dispatchEvent(
            new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: 4,
                clientY: 4,
            }),
        );
    });
    await settle();
    const item = document.querySelector<HTMLElement>(`[data-media-action="${action}"]`);
    if (!item) throw new Error(`no ${action}`);
    if (bridge) Object.assign(window, { taskflow: bridge });
    try {
        await withPortalClickGuard(async () => {
            await act(async () => {
                item.click();
                await Bun.sleep(30);
            });
        });
    } finally {
        if (bridge) Reflect.deleteProperty(window, "taskflow");
    }
}

function findButton(el: HTMLElement, text: string): HTMLButtonElement | undefined {
    return Array.from(el.querySelectorAll("button")).find((btn) => btn.textContent?.includes(text));
}

const PTY_REQUESTS: string[] = [
    MSG.SESSION_SNAPSHOT,
    MSG.SESSION_HISTORY,
    MSG.TERMINAL_RESIZE,
    MSG.SESSION_INPUT,
];

describe("SdkSessionPane", () => {
    test("the chat uses its own font, scaling message text to the chosen size", async () => {
        await attach((type) =>
            type === MSG.SDK_SESSION_SUBSCRIBE
                ? ({ kind: "snapshot", snapshot: snapshot() } satisfies SdkSessionSubscribeResponse)
                : {},
        );
        useSettingsStore.setState({
            settings: {
                ...settingsWith("monaco"),
                chat: {
                    fontFamily: "Inter",
                    fontSize: 18,
                    hideWorkDetails: false,
                    followUpBehavior: "queue",
                },
            },
        });
        const el = showTabs([sdkTab], sdkTab.id);
        await settle();

        const pane = el.querySelector<HTMLElement>("[style*='font-family']");
        expect(pane?.style.fontFamily).toBe("Inter");
        expect(pane?.style.fontSize).toBe("18px");
        expect(pane?.style.getPropertyValue("--text-sm")).toBe("calc(18px * 14 / 14)");
        expect(pane?.style.getPropertyValue("--text-xs")).toBe("calc(18px * 12 / 14)");
    });

    test("session options button exposes changeable model, effort, and permissions for Claude", async () => {
        const setConfigPayloads: unknown[] = [];
        await attach((type, payload) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: snapshot({
                        status: "idle",
                        activeTurnId: null,
                        config: { model: "sonnet", effort: "medium", permissionMode: "default" },
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_SET_CONFIG) {
                setConfigPayloads.push(payload);
                return { success: true };
            }
            return {};
        });

        const el = showTabs([sdkTab], sdkTab.id);
        await settle();

        const trigger = el.querySelector<HTMLButtonElement>(
            "button[aria-label^='Session options']",
        );
        expect(trigger).not.toBeNull();
        expect(trigger?.getAttribute("aria-label")).toBe("Session options (permissions: Manual)");

        await act(async () => {
            trigger?.click();
            await Promise.resolve();
        });

        await withPortalClickGuard(async () => {
            const clickOption = async (groupLabel: string, text: string) => {
                const group = document.querySelector<HTMLElement>(
                    `[role='radiogroup'][aria-label='${groupLabel}']`,
                );
                if (!group) throw new Error(`missing radiogroup ${groupLabel}`);
                const item = Array.from(
                    group.querySelectorAll<HTMLButtonElement>("[role='radio']"),
                ).find((b) => b.textContent?.replace("✓", "").trim() === text);
                if (!item) throw new Error(`missing option ${text} in ${groupLabel}`);
                await act(async () => {
                    item.click();
                    await Promise.resolve();
                });
            };

            await clickOption("Model", "Opus");
            await clickOption("Effort", "Extra High");
            await clickOption("Permission mode", "Plan");
            await settle();

            expect(setConfigPayloads).toEqual([
                { sessionId: "sdk-1", model: "opus" },
                { sessionId: "sdk-1", effort: "xhigh" },
                { sessionId: "sdk-1", permissionMode: "plan" },
            ]);
        });
    });

    test("session options button lazily discovers Codex models and narrows efforts when opened", async () => {
        const setConfigPayloads: unknown[] = [];
        const modelRequests: unknown[] = [];
        const codexTab: Tab = {
            ...sdkTab,
            id: "codex-1",
            type: "codex",
            label: "Codex SDK",
            sessionId: "codex-1",
        };
        await attach((type, payload) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: snapshot({
                        sessionId: "codex-1",
                        status: "idle",
                        activeTurnId: null,
                        config: {
                            model: "gpt-5.3",
                            effort: "low",
                            approvalPolicy: "on-request",
                        },
                    }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.SDK_SESSION_SET_CONFIG) {
                setConfigPayloads.push(payload);
                return { success: true };
            }
            if (type === MSG.CODEX_MODELS) {
                modelRequests.push(payload);
                return {
                    account: { state: "signed-in", label: "me" },
                    models: [
                        {
                            id: "gpt-5.3",
                            model: "gpt-5.3",
                            displayName: "GPT-5.3",
                            description: "",
                            hidden: false,
                            defaultReasoningEffort: "medium",
                            supportedReasoningEfforts: [
                                { reasoningEffort: "low", description: "" },
                                { reasoningEffort: "high", description: "" },
                            ],
                            inputModalities: ["text"],
                            isDefault: true,
                        },
                        {
                            id: "gpt-5.4",
                            model: "gpt-5.4",
                            displayName: "GPT-5.4",
                            description: "",
                            hidden: false,
                            defaultReasoningEffort: "high",
                            supportedReasoningEfforts: [
                                { reasoningEffort: "medium", description: "" },
                                { reasoningEffort: "high", description: "" },
                            ],
                            inputModalities: ["text"],
                            isDefault: false,
                        },
                    ],
                };
            }
            return {};
        });

        const el = showTabs([codexTab], codexTab.id);
        await settle();
        expect(modelRequests).toHaveLength(0);

        const trigger = el.querySelector<HTMLButtonElement>(
            "button[aria-label^='Session options']",
        );
        await act(async () => {
            trigger?.click();
            await Promise.resolve();
        });
        await settle();

        expect(modelRequests).toEqual([{ projectId: "p1" }]);
        await withPortalClickGuard(async () => {
            const effortGroup = document.querySelector<HTMLElement>(
                "[role='radiogroup'][aria-label='Effort']",
            );
            const effortLabels = Array.from(
                effortGroup?.querySelectorAll<HTMLButtonElement>("[role='radio']") ?? [],
            ).map((b) => b.textContent?.trim());
            expect(effortLabels).toEqual(["Low", "High"]);

            const modelGroup = document.querySelector<HTMLElement>(
                "[role='radiogroup'][aria-label='Model']",
            );
            const gpt54 = Array.from(
                modelGroup?.querySelectorAll<HTMLButtonElement>("[role='radio']") ?? [],
            ).find((b) => b.textContent?.replace("✓", "").trim() === "GPT-5.4");
            expect(gpt54).not.toBeNull();
            await act(async () => {
                gpt54?.click();
                await Promise.resolve();
            });
            await settle();
            expect(setConfigPayloads).toEqual([{ sessionId: "codex-1", model: "gpt-5.4" }]);
        });
    });

    test("renders and streams the transcript over the desktop transport without PTY requests", async () => {
        const { server, requests } = await attach((type) =>
            type === MSG.SDK_SESSION_SUBSCRIBE
                ? ({ kind: "snapshot", snapshot: snapshot() } satisfies SdkSessionSubscribeResponse)
                : {},
        );
        const el = showTabs([sdkTab], sdkTab.id);
        await settle();

        expect(requests.some((req) => req.type === MSG.SDK_SESSION_SUBSCRIBE)).toBe(true);
        expect(el.textContent).toContain("Fix the build");
        expect(el.textContent).toContain("Looking at");
        // The file change shows workspace-relative in the work log.
        expect(el.textContent).toContain("src/a.ts");

        server.broadcast(
            MSG.SDK_SESSION_EVENT,
            envelope(2, {
                type: "item.upsert",
                item: {
                    id: "a-2",
                    turnId: "turn-1",
                    createdAt: "2026-12-16T00:00:04.000Z",
                    kind: "assistant_message",
                    text: "Streaming reply arrives",
                    streaming: true,
                },
            }),
        );
        await settle();
        expect(el.textContent).toContain("Streaming reply arrives");

        expect(requests.filter((req) => PTY_REQUESTS.includes(req.type))).toEqual([]);
    });

    test("file links open in the app and Open diff focuses the Changes pane on that file", async () => {
        const { requests } = await attach((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: snapshot(),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.GIT_STATUS) {
                // The project is a subfolder of the repository: Git paths start at /repo.
                return {
                    status: {
                        stagedFiles: [],
                        unstagedFiles: [
                            {
                                path: "p1/src/a.ts",
                                absolutePath: "/repo/p1/src/a.ts",
                                status: "modified",
                            },
                        ],
                    },
                };
            }
            if (type === MSG.GIT_DIFF_FILE_CONTENT) return { staged: null, unstaged: null };
            return {};
        });
        const el = showTabs([sdkTab], sdkTab.id);
        await settle();

        const link = Array.from(el.querySelectorAll("a")).find((a) =>
            a.textContent?.includes("the entry"),
        );
        expect(link).toBeTruthy();
        await act(async () => {
            link?.click();
            await Bun.sleep(30);
        });
        const editorTab = useSessionStore
            .getState()
            .tabsByWorkspace[WORKSPACE]?.find((tab) => tab.type === "editor");
        expect(editorTab?.filePath).toBe("/repo/p1/src/a.ts");

        // A parent-relative link resolves against the session's directory.
        const readme = Array.from(el.querySelectorAll("a")).find((a) =>
            a.textContent?.includes("the readme"),
        );
        await act(async () => {
            readme?.click();
            await Bun.sleep(30);
        });
        const readmeTab = useSessionStore
            .getState()
            .tabsByWorkspace[WORKSPACE]?.find((tab) => tab.filePath === "/repo/README.md");
        expect(readmeTab?.type).toBe("markdown");

        // Work groups start folded: open the one holding the file change.
        const workLog = findButton(el, "1 step");
        act(() => {
            workLog?.click();
        });
        const openDiff = findButton(el, "Open diff");
        expect(openDiff).toBeTruthy();
        act(() => {
            openDiff?.click();
        });
        const tabs = useSessionStore.getState().tabsByWorkspace[WORKSPACE] ?? [];
        const changesTab = tabs.find((tab) => tab.type === "changes");
        if (!changesTab) throw new Error("Open diff did not open a Changes tab");
        expect(useSessionStore.getState().activeTabByWorkspace[WORKSPACE]).toBe(changesTab.id);

        // The Changes pane mounts and shows the requested file's diff.
        act(() => root?.unmount());
        container?.remove();
        showTabs(tabs, changesTab.id);
        // Status first (its entry locates the file), then the diff.
        await settle();
        await settle();
        const diffRequests = requests.filter((req) => req.type === MSG.GIT_DIFF_FILE_CONTENT);
        expect(diffRequests.at(-1)?.payload).toEqual({
            repoPath: "/repo/p1",
            filePath: "p1/src/a.ts",
        });
    });

    test("the name on an agent's message shows that agent's chat", async () => {
        await attach((type) =>
            type === MSG.SDK_SESSION_SUBSCRIBE
                ? ({
                      kind: "snapshot",
                      snapshot: snapshot({
                          items: [
                              {
                                  id: "u-1",
                                  turnId: "turn-1",
                                  createdAt: "2026-12-16T00:00:01.000Z",
                                  kind: "user_message",
                                  text: "I need the iPad",
                                  sender: { sessionId: "sdk-2", label: "Astra", canReply: true },
                              },
                          ],
                      }),
                  } satisfies SdkSessionSubscribeResponse)
                : {},
        );
        const astra: Tab = { ...sdkTab, id: "sdk-2", sessionId: "sdk-2", label: "Astra" };
        const el = showTabs([sdkTab, astra], sdkTab.id);
        await settle();

        const name = el.querySelector<HTMLButtonElement>("button[aria-label='Open chat Astra']");
        expect(name).not.toBeNull();
        act(() => name?.click());
        expect(useSessionStore.getState().activeTabByWorkspace[WORKSPACE]).toBe("sdk-2");
    });

    test("a file named in inline code opens, also from a folder the message names", async () => {
        // The test DOM's observer never tells that something is on screen.
        const observer = globalThis.IntersectionObserver;
        Object.assign(globalThis, { IntersectionObserver: undefined });
        const files = ["/repo/p1/src/b.ts", "/repo/p1/notes/t03/todo.txt"];
        const { requests } = await attach((type, payload) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                const items: SdkSessionSnapshot["items"] = [
                    {
                        id: "a-1",
                        turnId: "turn-1",
                        createdAt: "2026-12-16T00:00:02.000Z",
                        kind: "assistant_message",
                        phase: "final_answer",
                        text: "In `notes/t03/`: `todo.txt`. Also `src/b.ts:7` and `gone.ts`.",
                        streaming: false,
                    },
                ];
                return {
                    kind: "snapshot",
                    snapshot: snapshot({ items }),
                } satisfies SdkSessionSubscribeResponse;
            }
            if (type === MSG.FILE_STAT) {
                const { path } = payload as FileStatPayload;
                return { exists: files.includes(path), isDirectory: false };
            }
            return {};
        });
        const el = showTabs([sdkTab], sdkTab.id);
        await settle();
        await settle();
        Object.assign(globalThis, { IntersectionObserver: observer });

        const links = Array.from(el.querySelectorAll("a"));
        expect(links.map((a) => a.textContent)).toEqual(["todo.txt", "src/b.ts:7"]);
        for (const a of links) {
            await act(async () => {
                a.click();
                await Bun.sleep(30);
            });
        }
        const opened = (useSessionStore.getState().tabsByWorkspace[WORKSPACE] ?? []).flatMap(
            (tab) => tab.filePath ?? [],
        );
        expect(opened).toEqual(["/repo/p1/notes/t03/todo.txt", "/repo/p1/src/b.ts"]);
        expect(
            requests.filter((req) => req.type === MSG.FILE_STAT).map((req) => req.payload),
        ).toContainEqual({ path: "/repo/p1/todo.txt" });
    });

    test("the header gallery tracks the focused chat, including live images, with one shared viewer", async () => {
        const { server } = await attach((type) =>
            type === MSG.SDK_SESSION_SUBSCRIBE ? { kind: "snapshot", snapshot: snapshot() } : {},
        );
        const view = (focused: boolean) => (
            <ChatGalleryHost>
                <TaskHeader project={project} />
                <TabContent
                    tabs={[sdkTab]}
                    activeTabId={sdkTab.id}
                    workspaceKey={WORKSPACE}
                    paneFocused={focused}
                />
            </ChatGalleryHost>
        );
        const el = mount(view(true));
        await settle();
        const trigger = () =>
            el.querySelector<HTMLButtonElement>('[aria-label="Show chat gallery"]');
        expect(trigger()).toBeNull();
        server.broadcast(
            MSG.SDK_SESSION_EVENT,
            envelope(2, {
                type: "item.upsert",
                item: {
                    id: "a-2",
                    turnId: "turn-1",
                    createdAt: "2026-12-16T00:00:04.000Z",
                    kind: "assistant_message",
                    streaming: false,
                    text: "![a](https://example.test/a.png) ![again](https://example.test/a.png) ![b](https://example.test/b.jpg)",
                },
            }),
        );
        await settle();
        expect(trigger()).toBeTruthy();
        await act(async () => trigger()?.click());
        const panel = el.querySelector('aside[aria-label="Chat gallery"]');
        expect(panel?.querySelectorAll("img").length).toBe(2);
        await act(async () =>
            panel?.querySelector<HTMLButtonElement>('[aria-label="Preview b.jpg"]')?.click(),
        );
        expect(document.querySelector("[data-lightbox-title]")?.textContent).toBe("b.jpg (2/2)");
        await withPortalClickGuard(async () => {
            await act(async () =>
                document.querySelector<HTMLButtonElement>('[aria-label="Close preview"]')?.click(),
            );
        });
        await act(async () =>
            panel?.querySelector<HTMLButtonElement>('[aria-label="Close chat gallery"]')?.click(),
        );
        expect(document.activeElement).toBe(trigger());
        await act(async () => root?.render(view(false)));
        expect(trigger()).toBeNull();
        expect(el.querySelector("aside")).toBeNull();
    });

    test("older images appear without expanding the timeline and a delta reconnect resumes the missing page", async () => {
        let subscriptions = 0;
        let pages = 0;
        let recovering = false;
        const { requests, server } = await attach((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE && subscriptions++ > 0)
                return { kind: "delta", generation: "gen-1", events: [], lastSequence: 1 };
            if (type === MSG.SDK_SESSION_SUBSCRIBE)
                return {
                    kind: "snapshot",
                    snapshot: snapshot({ hasMoreHistory: true, historyCursor: "50" }),
                };
            if (type === MSG.SDK_SESSION_HISTORY_PAGE) {
                pages++;
                // A timer may retry on the original connection before the test drops it.
                if (pages > 1 && !recovering) return new Error("Disconnected");
                const name = pages === 1 ? "before" : "first";
                return {
                    items: [
                        {
                            id: name,
                            turnId: "t0",
                            createdAt: "",
                            kind: "assistant_message",
                            streaming: false,
                            text: `Older text ![image](https://example.test/${name}.png)`,
                        },
                    ],
                    nextCursor: pages === 1 ? "12" : null,
                    hasMore: pages === 1,
                };
            }
            return {};
        });
        const el = mount(
            <ChatGalleryHost>
                <TaskHeader project={project} />
                <TabContent
                    tabs={[sdkTab]}
                    activeTabId={sdkTab.id}
                    workspaceKey={WORKSPACE}
                    paneFocused
                />
            </ChatGalleryHost>,
        );
        await settle();
        await settle();
        expect(
            requests.filter((r) => r.type === MSG.SDK_SESSION_HISTORY_PAGE).map((r) => r.payload),
        ).toContainEqual({
            sessionId: sdkTab.sessionId,
            cursor: "50",
            imageCandidatesOnly: true,
        });
        await act(async () =>
            el.querySelector<HTMLButtonElement>('[aria-label="Show chat gallery"]')?.click(),
        );
        expect(el.querySelector("aside")?.textContent).toContain("before.png");
        expect(pages).toBeGreaterThanOrEqual(2);
        server.drop();
        await settle();
        const beforeReconnect = pages;
        recovering = true;
        await act(async () => {
            await openConnection(BACKEND, server.origin);
        });
        await settle();
        expect(pages).toBe(beforeReconnect + 1);
        expect(
            requests.filter((r) => r.type === MSG.SDK_SESSION_HISTORY_PAGE).at(-1)?.payload,
        ).toMatchObject({ cursor: "12" });
        expect(el.querySelector("aside")?.textContent).toContain("first.png");
        expect(el.querySelector("aside")?.textContent).toContain("before.png");
        expect(el.textContent).not.toContain("Older text");
    });

    test("saving an image downloads it from the pane's own backend while another is primary", async () => {
        const { server, mints, el } = await showChatImage(
            "Here: ![shot](/repo/p1/shot.png)",
            async () => {
                const primary = startTestServer(OTHER_BACKEND, (type) => {
                    if (type === MSG.SYSTEM_INFO) return { editors: [] };
                    if (type === MSG.MASTER_SESSIONS_LIST) return { sessions: [] };
                    if (type === MSG.TASK_LIST) return { tasks: [] };
                    if (type === MSG.PROJECT_LIST) return { projects: [] };
                    return {};
                });
                servers.push(primary);
                await openConnection(OTHER_BACKEND, primary.origin);
                setPrimary(OTHER_BACKEND);
                return primary.origin;
            },
        );
        const downloads: string[] = [];
        await chooseMediaAction(el, "save", {
            downloadMediaUrl: (url: string) => (downloads.push(url), Promise.resolve(true)),
        });
        expect(mints.at(-1)).toEqual({
            sessionId: "sdk-1",
            resource: { kind: "file", path: "/repo/p1/shot.png" },
            download: true,
        });
        expect(downloads).toEqual([`${server.origin}/api/media/tok${mints.length}/shot.png`]);
    });

    test("in a browser, Save downloads through a hidden frame and leaves the chat in place", async () => {
        const { server, mints, el } = await showChatImage("Here: ![shot](/repo/p1/shot.png)");
        const href = window.location.href;
        await chooseMediaAction(el, "save");
        const url = `${server.origin}/api/media/tok${mints.length}/shot.png`;
        const frame = document.querySelector<HTMLIFrameElement>("iframe[data-media-download]");
        expect(frame?.getAttribute("src")).toBe(url);
        expect(frame?.hidden).toBe(true);
        expect(window.location.href).toBe(href);
        frame?.remove();
    });

    test("Open in browser goes to the system browser through the desktop bridge", async () => {
        const { el } = await showChatImage("See ![cat](https://example.test/cat.png)");
        const opened: string[] = [];
        await chooseMediaAction(el, "open-in-browser", {
            openExternalUrl: (url: string) => (opened.push(url), Promise.resolve()),
        });
        expect(opened).toEqual(["https://example.test/cat.png"]);
    });

    test("a clicked link opens a browser tab here; with Cmd, the system browser", async () => {
        const { el } = await showChatImage("See [docs](https://example.test/docs)");
        const anchor = el.querySelector<HTMLAnchorElement>('a[href="https://example.test/docs"]');
        if (!anchor) throw new Error("no link");
        const opened: string[] = [];
        const click = (init?: MouseEventInit) =>
            act(async () => {
                anchor.dispatchEvent(
                    new MouseEvent("click", { bubbles: true, cancelable: true, ...init }),
                );
            });
        const browserTabs = () =>
            (useSessionStore.getState().tabsByWorkspace[WORKSPACE] ?? []).filter(
                (tab) => tab.type === "browser",
            );
        const original = window.taskflow;
        window.taskflow = {
            openExternalUrl: (url: string) => (opened.push(url), Promise.resolve()),
        } as unknown as NonNullable<typeof window.taskflow>;
        try {
            await click({ metaKey: true });
            expect(opened).toEqual(["https://example.test/docs"]);
            expect(browserTabs()).toHaveLength(0);
            await click();
        } finally {
            window.taskflow = original;
        }
        expect(opened).toHaveLength(1);
        expect(browserTabs().map((tab) => tab.url)).toEqual(["https://example.test/docs"]);
    });

    test("Open diff against stale status refreshes it before giving up", async () => {
        let statusCalls = 0;
        const { requests } = await attach((type) => {
            if (type === MSG.GIT_STATUS) {
                statusCalls += 1;
                // The agent's new file is missing from the first status.
                const files =
                    statusCalls === 1
                        ? []
                        : [
                              {
                                  path: "p1/new.ts",
                                  absolutePath: "/repo/p1/new.ts",
                                  status: "untracked",
                              },
                          ];
                return { status: { stagedFiles: [], unstagedFiles: files } };
            }
            if (type === MSG.GIT_DIFF_FILE_CONTENT) return { staged: null, unstaged: null };
            return {};
        });
        focusChangesFile(WORKSPACE, "/repo/p1/new.ts");
        const changesTab: Tab = { id: "changes-1", type: "changes", label: "Changes" };
        showTabs([changesTab], changesTab.id);
        await settle();
        await settle();
        await settle();

        expect(
            requests.filter((req) => req.type === MSG.GIT_DIFF_FILE_CONTENT).at(-1)?.payload,
        ).toEqual({ repoPath: "/repo/p1", filePath: "p1/new.ts" });
    });

    test("Open diff waits for its own status refresh, not a stale reply already in flight", async () => {
        let statusCalls = 0;
        let releaseRefresh: () => void = () => {};
        const fresh = {
            status: {
                stagedFiles: [],
                unstagedFiles: [
                    { path: "p1/new.ts", absolutePath: "/repo/p1/new.ts", status: "untracked" },
                ],
            },
        };
        const stale = { status: { stagedFiles: [], unstagedFiles: [] } };
        const { server, requests } = await attach((type) => {
            if (type === MSG.GIT_STATUS) {
                statusCalls += 1;
                // 1: mount (stale), 2: the focus refresh (held), 3: a background refresh (stale).
                if (statusCalls === 2) {
                    return new Promise((resolve) => {
                        releaseRefresh = () => resolve(fresh);
                    });
                }
                return stale;
            }
            if (type === MSG.GIT_DIFF_FILE_CONTENT) return { staged: null, unstaged: null };
            return {};
        });
        focusChangesFile(WORKSPACE, "/repo/p1/new.ts");
        const changesTab: Tab = { id: "changes-1", type: "changes", label: "Changes" };
        showTabs([changesTab], changesTab.id);
        await settle();
        await settle();
        expect(statusCalls).toBe(2);

        server.broadcast(MSG.GIT_CHANGE_STATS, {
            targetId: project.id,
            stats: {
                additions: 1,
                deletions: 0,
                fileCount: 1,
                branch: "main",
                ahead: 0,
                behind: 0,
                hasChanges: true,
                diffDisabled: false,
                commitDisabled: false,
            },
        });
        await settle();
        expect(statusCalls).toBe(3);
        releaseRefresh();
        await settle();
        await settle();

        expect(
            requests.filter((req) => req.type === MSG.GIT_DIFF_FILE_CONTENT).at(-1)?.payload,
        ).toEqual({ repoPath: "/repo/p1", filePath: "p1/new.ts" });
    });

    test("Open diff matches a renamed file by its previous path and selects the unstaged diff", async () => {
        const { requests } = await attach((type) => {
            if (type === MSG.GIT_STATUS) {
                return {
                    status: {
                        stagedFiles: [
                            {
                                path: "p1/b.ts",
                                absolutePath: "/repo/p1/b.ts",
                                status: "modified",
                                staged: true,
                            },
                        ],
                        unstagedFiles: [
                            {
                                path: "p1/b.ts",
                                absolutePath: "/repo/p1/b.ts",
                                status: "modified",
                                staged: false,
                            },
                            {
                                path: "p1/renamed.ts",
                                absolutePath: "/repo/p1/renamed.ts",
                                previousPath: "p1/old.ts",
                                status: "renamed",
                                staged: false,
                            },
                        ],
                    },
                };
            }
            if (type === MSG.GIT_DIFF_FILE_CONTENT) {
                return { staged: { state: "binary" }, unstaged: { state: "binary" } };
            }
            return {};
        });
        const changesTab: Tab = { id: "changes-1", type: "changes", label: "Changes" };
        const el = showTabs([changesTab], changesTab.id);
        await settle();

        // The agent reported the rename's source path.
        focusChangesFile(WORKSPACE, "/repo/p1/old.ts");
        await settle();
        await settle();
        expect(
            requests.filter((req) => req.type === MSG.GIT_DIFF_FILE_CONTENT).at(-1)?.payload,
        ).toEqual({ repoPath: "/repo/p1", filePath: "p1/renamed.ts" });

        // A Staged toggle left selected does not hide the agent's latest edit.
        focusChangesFile(WORKSPACE, "/repo/p1/b.ts");
        await settle();
        await settle();
        const toggle = (label: string) =>
            Array.from(el.querySelectorAll("button")).find((btn) => btn.textContent === label);
        const stagedToggle = toggle("Staged");
        expect(stagedToggle).toBeTruthy();
        act(() => {
            stagedToggle?.click();
        });
        focusChangesFile(WORKSPACE, "/repo/p1/b.ts");
        await settle();
        await settle();
        expect(toggle("Unstaged")?.className).toContain("text-accent");
        expect(toggle("Staged")?.className).not.toContain("text-accent");
    });

    test("approving a pending request sends SDK_SESSION_RESPOND_REQUEST", async () => {
        const { requests } = await attach((type) =>
            type === MSG.SDK_SESSION_SUBSCRIBE
                ? ({
                      kind: "snapshot",
                      snapshot: snapshot({
                          status: "attention",
                          pendingRequests: [
                              {
                                  requestId: "req-1",
                                  sessionId: "sdk-1",
                                  turnId: "turn-1",
                                  kind: "approval",
                                  requestKind: "command",
                                  title: "Run bun test",
                                  command: "bun test",
                                  createdAt: "2026-12-16T00:00:04.000Z",
                                  options: ["allow_once", "deny"],
                              },
                          ],
                      }),
                  } satisfies SdkSessionSubscribeResponse)
                : {},
        );
        const el = showTabs([sdkTab], sdkTab.id);
        await settle();

        const allow = findButton(el, "Allow once");
        expect(allow).toBeTruthy();
        await act(async () => {
            allow?.click();
            await Bun.sleep(30);
        });
        expect(
            requests.find((req) => req.type === MSG.SDK_SESSION_RESPOND_REQUEST)?.payload,
        ).toEqual({ sessionId: "sdk-1", requestId: "req-1", decision: "allow_once" });
    });

    test("a shown chat takes the focus, but not in the other split pane or another panel", async () => {
        await attach((type) =>
            type === MSG.SDK_SESSION_SUBSCRIBE
                ? ({ kind: "snapshot", snapshot: snapshot() } satisfies SdkSessionSubscribeResponse)
                : {},
        );
        const tree = (paneFocused: boolean) => (
            <TabContent
                tabs={[sdkTab]}
                activeTabId={sdkTab.id}
                workspaceKey={WORKSPACE}
                paneFocused={paneFocused}
            />
        );
        useUIStore.setState({ focusedPanel: "workspace" });
        const el = mount(tree(false));
        await settle();
        const input = el.querySelector("textarea");
        expect(input).not.toBeNull();
        expect(document.activeElement).not.toBe(input);
        // A click in the pane activates it; the focus goes where the click went.
        act(() => root?.render(tree(true)));
        await settle();
        expect(document.activeElement).not.toBe(input);

        act(() => useUIStore.setState({ focusedPanel: "sidebar" }));
        await settle();
        expect(document.activeElement).not.toBe(input);
        act(() => useUIStore.setState({ focusedPanel: "workspace" }));
        await settle();
        expect(document.activeElement).toBe(input);

        // A click on a control in the chat activates the panel too, and that control has the focus.
        act(() => useUIStore.setState({ focusedPanel: "sidebar" }));
        const control = el.querySelector<HTMLElement>(
            "[data-sdk-chat-pane] button:not([disabled])",
        );
        expect(control).not.toBeNull();
        control?.focus();
        act(() => useUIStore.setState({ focusedPanel: "workspace" }));
        await settle();
        expect(document.activeElement).toBe(control);

        // Shown in the active pane from the start: once it has loaded.
        act(() => root?.render(null));
        act(() => root?.render(tree(true)));
        await settle();
        expect(document.activeElement).toBe(el.querySelector("textarea"));
        expect(document.activeElement).not.toBeNull();
    });

    test("Escape in the composer interrupts a running turn", async () => {
        const { requests } = await attach((type) =>
            type === MSG.SDK_SESSION_SUBSCRIBE
                ? ({ kind: "snapshot", snapshot: snapshot() } satisfies SdkSessionSubscribeResponse)
                : {},
        );
        const el = showTabs([sdkTab], sdkTab.id);
        await settle();

        const textarea = el.querySelector("textarea");
        expect(textarea).not.toBeNull();
        // Escape that ends an IME composition is the IME's, not an interrupt.
        await act(async () => {
            textarea?.dispatchEvent(
                new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing: true }),
            );
            await Bun.sleep(30);
        });
        expect(requests.some((req) => req.type === MSG.SDK_SESSION_INTERRUPT)).toBe(false);

        await act(async () => {
            textarea?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            await Bun.sleep(30);
        });
        expect(requests.some((req) => req.type === MSG.SDK_SESSION_INTERRUPT)).toBe(true);
    });

    test("an interrupted session shows Resume and Close above its read-only transcript", async () => {
        const { requests } = await attach((type) =>
            type === MSG.SDK_SESSION_TRANSCRIPT
                ? {
                      snapshot: snapshot({
                          generation: SDK_TRANSCRIPT_GENERATION,
                          lastSequence: 0,
                          status: "idle",
                          activeTurnId: null,
                      }),
                  }
                : {},
        );
        const interrupted: Tab = { ...sdkTab, sessionState: "interrupted", resumeAvailable: true };
        const el = showTabs([interrupted], interrupted.id);
        await settle();

        const banner = el.querySelector('[data-testid="sdk-interrupted-banner"]');
        expect(banner).not.toBeNull();
        expect(requests.some((req) => req.type === MSG.SDK_SESSION_SUBSCRIBE)).toBe(false);
        expect(requests.find((req) => req.type === MSG.SDK_SESSION_TRANSCRIPT)?.payload).toEqual({
            sessionId: "sdk-1",
        });
        expect(el.textContent).toContain("Fix the build");
        expect(el.querySelector("textarea")).toBeNull();

        const resume = findButton(el, "Resume Session");
        expect(resume).toBeTruthy();
        await act(async () => {
            resume?.click();
            await Bun.sleep(30);
        });
        expect(requests.find((req) => req.type === MSG.SESSION_RESUME)?.payload).toMatchObject({
            sessionId: "sdk-1",
        });

        const close = findButton(el, "Close");
        expect(close).toBeTruthy();
    });

    test("a restored chat that can't be continued says why and stays readable", async () => {
        await attach(() => ({}));
        const restored: Tab = {
            ...sdkTab,
            sessionState: "interrupted",
            resumeAvailable: true,
            restoreError: "The folder /gone no longer exists.",
        };
        const el = showTabs([restored], restored.id);
        await settle();
        const banner = el.querySelector<HTMLElement>('[data-testid="sdk-interrupted-banner"]');
        expect(banner?.querySelector("h2")?.textContent).toBe("Conversation can't be continued");
        expect(banner?.textContent).toContain("The folder /gone no longer exists.");
        expect(banner?.textContent).toContain("You can still read it here.");
        expect(banner?.textContent).not.toContain("backend restarted");
        expect(findButton(el, "Resume Session")).toBeTruthy();
        expect(findButton(el, "Close")).toBeTruthy();
    });

    test("a chat being restored shows that it resumes, not that it was interrupted", async () => {
        await attach(() => ({}));
        const restoring: Tab = { ...sdkTab, sessionState: "interrupted", resumeAvailable: true };
        const row = { backendId: "local", busy: true };
        useClosedChatStore.setState({ rows: { "sdk-1": row } });
        const el = showTabs([restoring], restoring.id);
        await settle();
        const banner = () => el.querySelector('[data-testid="sdk-interrupted-banner"]');
        expect(banner()?.querySelector("h2")?.textContent).toBe("Resuming session…");
        expect(banner()?.textContent).not.toContain("backend restarted");
        expect(findButton(el, "Resume Session")?.disabled).toBe(true);
        await act(async () => {
            useClosedChatStore.setState({ rows: { "sdk-1": { ...row, busy: false } } });
            await Bun.sleep(0);
        });
        expect(banner()?.querySelector("h2")?.textContent).toBe("Session interrupted");
        useClosedChatStore.setState({ rows: {} });
    });

    test("switching away and back before the first subscribe reply keeps the stream subscribed", async () => {
        let releaseFirst: () => void = () => {};
        let subscribes = 0;
        const { requests } = await attach((type) => {
            if (type !== MSG.SDK_SESSION_SUBSCRIBE) return {};
            subscribes += 1;
            const reply = {
                kind: "snapshot",
                snapshot: snapshot(),
            } satisfies SdkSessionSubscribeResponse;
            if (subscribes > 1) return reply;
            return new Promise((resolve) => {
                releaseFirst = () => resolve(reply);
            });
        });
        showTabs([sdkTab], sdkTab.id);
        await settle();
        act(() => root?.unmount());
        container?.remove();
        const el = showTabs([sdkTab], sdkTab.id);
        await settle();
        releaseFirst();
        await settle();

        const lastSubscribe = requests.findLastIndex(
            (req) => req.type === MSG.SDK_SESSION_SUBSCRIBE,
        );
        const laterUnsubscribes = requests
            .slice(lastSubscribe + 1)
            .filter((req) => req.type === MSG.SDK_SESSION_UNSUBSCRIBE);
        expect(subscribes).toBe(2);
        expect(laterUnsubscribes).toEqual([]);
        expect(el.textContent).toContain("Fix the build");
    });

    test("a session exit drops its transcript from the shared store", async () => {
        const { server } = await attach((type) =>
            type === MSG.SDK_SESSION_SUBSCRIBE
                ? ({ kind: "snapshot", snapshot: snapshot() } satisfies SdkSessionSubscribeResponse)
                : {},
        );
        showTabs([sdkTab], sdkTab.id);
        await settle();
        const key = makeSdkSessionKey(BACKEND, "sdk-1");
        expect(useSdkSessionStore.getState().sessions[key]).toBeTruthy();

        server.broadcast(MSG.SESSION_EXITED, { sessionId: "sdk-1", exitCode: 0 });
        await settle();
        expect(useSdkSessionStore.getState().sessions[key]).toBeUndefined();
    });

    test("detaching the backend clears its SDK session state", async () => {
        await attach((type) =>
            type === MSG.SDK_SESSION_SUBSCRIBE
                ? ({ kind: "snapshot", snapshot: snapshot() } satisfies SdkSessionSubscribeResponse)
                : {},
        );
        showTabs([sdkTab], sdkTab.id);
        await settle();
        const key = makeSdkSessionKey(BACKEND, "sdk-1");
        expect(useSdkSessionStore.getState().sessions[key]).toBeTruthy();

        resetBackend(BACKEND);
        expect(useSdkSessionStore.getState().sessions[key]).toBeUndefined();
    });
});

describe("SdkSessionPane notifications", () => {
    const record: SessionRef = {
        id: "sdk-1",
        type: "claude",
        mode: "sdk",
        label: "Claude SDK",
        cwd: "/repo/p1",
        createdAt: "2026-12-16T00:00:00.000Z",
        state: "live",
    };
    const settings = (enabled: boolean) => ({
        ...settingsWith("monaco"),
        mobileAccess: { enabled, tailscalePort: 443 },
    });

    /** The chat's machine isn't the primary one, whose Mobile Access is `primaryEnabled`. */
    async function openOptions(
        { enabled, primaryEnabled }: { enabled: boolean; primaryEnabled: boolean },
        answer: () => unknown = () => ({ success: true }),
    ) {
        const { requests } = await attach((type) => {
            if (type === MSG.SDK_SESSION_SUBSCRIBE) {
                return {
                    kind: "snapshot",
                    snapshot: snapshot({ status: "idle", activeTurnId: null }),
                } satisfies SdkSessionSubscribeResponse;
            }
            return type === MSG.SESSION_SET_NOTIFICATIONS ? answer() : {};
        });
        const primaryRequests: string[] = [];
        const primary = startTestServer(OTHER_BACKEND, (type) => {
            primaryRequests.push(type);
            return {};
        });
        servers.push(primary);
        await openConnection(OTHER_BACKEND, primary.origin);
        setPrimary(OTHER_BACKEND);
        useSettingsStore.setState({
            settings: settings(primaryEnabled),
            byBackend: {
                [BACKEND]: settings(enabled),
                [OTHER_BACKEND]: settings(primaryEnabled),
            },
        });
        const el = showTabs([sdkTab], sdkTab.id);
        await settle();
        await act(async () => {
            el.querySelector<HTMLButtonElement>("button[aria-label^='Session options']")?.click();
        });
        return { el, requests, primaryRequests };
    }

    const radios = () => [
        ...document.querySelectorAll<HTMLButtonElement>(
            "[role='radiogroup'][aria-label='Notifications'] [role='radio']",
        ),
    ];
    const choose = (label: string) =>
        withPortalClickGuard(async () => {
            await act(async () => {
                radios()
                    .find((radio) => radio.textContent === label)
                    ?.click();
            });
            await settle();
        });

    afterEach(() => useSettingsStore.setState({ byBackend: {} }));

    test("a choice goes to the chat's own machine", async () => {
        const { requests, primaryRequests } = await openOptions({
            enabled: true,
            primaryEnabled: false,
        });
        await choose("On");
        expect(requests.filter((r) => r.type === MSG.SESSION_SET_NOTIFICATIONS)).toEqual([
            {
                type: MSG.SESSION_SET_NOTIFICATIONS,
                payload: { sessionId: "sdk-1", notifications: "on" },
            },
        ]);
        expect(primaryRequests).not.toContain(MSG.SESSION_SET_NOTIFICATIONS);
    });

    test("hidden while the chat's machine has Mobile Access off", async () => {
        await openOptions({ enabled: false, primaryEnabled: true });
        expect(document.querySelector("[role='radiogroup']")).not.toBeNull();
        expect(radios()).toEqual([]);
    });

    test("a value changed elsewhere shows up", async () => {
        await openOptions({ enabled: true, primaryEnabled: false });
        const checked = () =>
            radios().find((radio) => radio.getAttribute("aria-checked") === "true")?.textContent;
        expect(checked()).toBe("Default");
        // `showTabs` renders one list; the workspace passes the store's.
        const [tab] = syncPaneTabs(
            [sdkTab],
            new Map([["sdk-1", { ...record, notifications: "off" }]]),
        );
        act(() => {
            root?.render(
                <TabContent
                    tabs={[tab]}
                    activeTabId={tab.id}
                    workspaceKey={WORKSPACE}
                    paneFocused
                />,
            );
        });
        expect(checked()).toBe("Off");
    });

    test("a failure shows in the chat", async () => {
        const { el } = await openOptions(
            { enabled: true, primaryEnabled: false },
            () => new Error("Session not found: sdk-1"),
        );
        await choose("Off");
        expect(el.querySelector("[role='alert']")?.textContent).toContain(
            "Session not found: sdk-1",
        );
    });
});

describe("SdkSessionPane outcome visits", () => {
    function visitsOf(requests: Array<{ type: string; payload: unknown }>): unknown[] {
        return requests.filter((req) => req.type === MSG.SDK_SESSION_VISIT).map((r) => r.payload);
    }

    const realHasFocus = document.hasFocus.bind(document);
    afterEach(() => {
        document.hasFocus = realHasFocus;
    });

    function focusWindow(): void {
        // No Electron bridge here: the visit sender follows the page's focus.
        document.hasFocus = () => true;
        window.dispatchEvent(new Event("focus"));
    }

    test("a live pane visits its outcome once the conversation is ready, and stops on unmount", async () => {
        let release: () => void = () => {};
        const { requests } = await attach(async (type) => {
            if (type !== MSG.SDK_SESSION_SUBSCRIBE) return {};
            await new Promise<void>((resolve) => {
                release = resolve;
            });
            return { kind: "snapshot", snapshot: snapshot() } satisfies SdkSessionSubscribeResponse;
        });
        focusWindow();
        useSessionStore.setState({
            sessionStatus: { "sdk-1": "attention" },
            sdkOutcomes: { "sdk-1": { id: "o1", at: null } },
        });
        showTabs([sdkTab], sdkTab.id);
        await settle();
        // Still connecting: nothing is on screen yet.
        expect(visitsOf(requests)).toEqual([]);

        release();
        await settle();
        expect(visitsOf(requests)).toEqual([{ sessionId: "sdk-1", outcome: "o1" }]);

        act(() => root?.unmount());
        root = null;
        useSessionStore.setState({ sdkOutcomes: { "sdk-1": { id: "o2", at: null } } });
        await settle();
        expect(visitsOf(requests)).toEqual([{ sessionId: "sdk-1", outcome: "o1" }]);
    });

    test("a pane whose connection fails stops visiting", async () => {
        const { requests } = await attach((type) =>
            type === MSG.SDK_SESSION_SUBSCRIBE
                ? ({ kind: "snapshot", snapshot: snapshot() } satisfies SdkSessionSubscribeResponse)
                : {},
        );
        focusWindow();
        showTabs([sdkTab], sdkTab.id);
        await settle();
        const key = makeSdkSessionKey(BACKEND, "sdk-1");
        act(() => {
            useSdkSessionStore.setState((s) => {
                const session = s.sessions[key];
                if (!session) return s;
                return {
                    sessions: { ...s.sessions, [key]: { ...session, connectionState: "error" } },
                };
            });
        });
        useSessionStore.setState({ sdkOutcomes: { "sdk-1": { id: "o1", at: null } } });
        await settle();
        expect(visitsOf(requests)).toEqual([]);
    });

    test("an interrupted pane never visits", async () => {
        const { requests } = await attach((type) =>
            type === MSG.SDK_SESSION_TRANSCRIPT
                ? {
                      snapshot: snapshot({
                          generation: SDK_TRANSCRIPT_GENERATION,
                          lastSequence: 0,
                          status: "idle",
                          activeTurnId: null,
                      }),
                  }
                : {},
        );
        focusWindow();
        useSessionStore.setState({ sdkOutcomes: { "sdk-1": { id: "o1", at: null } } });
        const interrupted: Tab = { ...sdkTab, sessionState: "interrupted", resumeAvailable: true };
        showTabs([interrupted], interrupted.id);
        await settle();
        expect(visitsOf(requests)).toEqual([]);
    });
});

describe("desktop SDK tab indicators", () => {
    test("TabItem and SessionBadge display compact SDK and pending approval badges", () => {
        useSessionStore.setState({
            sessionStatus: { "sdk-1": "working" },
            pendingRequestsBySession: {
                "sdk-1": { backendId: BACKEND, count: 3, kind: null, since: null },
            },
        });

        const sessionRef: SessionRef = {
            id: "sdk-1",
            type: "claude",
            mode: "sdk",
            label: "Claude SDK",
            createdAt: "2026-12-13T00:00:00.000Z",
            state: "live",
        };

        const el = mount(
            <div>
                <DndContext>
                    <SortableContext items={[sdkTab.id]}>
                        <TabItem
                            tab={sdkTab}
                            isActive
                            index={0}
                            cmdHeld={false}
                            onTabClick={() => {}}
                            onTabClose={() => {}}
                            onTabRename={() => {}}
                        />
                    </SortableContext>
                </DndContext>
                <SessionBadge session={sessionRef} mode={sessionRef.mode} />
            </div>,
        );

        expect(el.textContent).toContain("Claude SDK");
        expect(el.textContent).toContain("SDK");
        expect(el.querySelectorAll('[aria-label="3 pending approvals"]').length).toBe(2);
    });

    test("requestCloseTab skips destroyTerminal for SDK tabs while still closing the session", async () => {
        let disposed = false;
        const noop = () => {};
        terminalCache.set(sdkTab.id, {
            element: document.createElement("div"),
            unsubscribe: noop,
            leave: noop,
            attachment: { dispose: noop },
            disposeRuntime: noop,
            term: {
                dispose: () => {
                    disposed = true;
                },
            },
        } as unknown as CachedTerminal);

        const realCloseTab = useSessionStore.getState().closeTab;
        const closedTabs: Array<{ workspaceKey: string; tabId: string }> = [];
        useSessionStore.setState({
            tabsByWorkspace: { master: [sdkTab] },
            activeTabByWorkspace: { master: sdkTab.id },
            closeTab: async (workspaceKey, tabId) => {
                closedTabs.push({ workspaceKey, tabId });
            },
        });
        setPrimary(BACKEND);

        try {
            requestCloseTab("master", sdkTab);
            await Bun.sleep(20);
            expect(closedTabs).toEqual([{ workspaceKey: "master", tabId: sdkTab.id }]);
            expect(disposed).toBe(false);
            expect(terminalCache.has(sdkTab.id)).toBe(true);
        } finally {
            terminalCache.delete(sdkTab.id);
            useSessionStore.setState({ closeTab: realCloseTab });
        }
    });
});
