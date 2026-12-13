import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DndContext } from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { MSG } from "@taskflow/shared";
import type { SessionRef } from "@taskflow/shared";
import { closeConnection, openConnection, setPrimary } from "@/lib/connection-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { useSessionStore, type Tab } from "@/stores/session-store";
import { resetBackend } from "@/stores/store-reset";
import { useUIStore } from "@/stores/ui-store";
import { SessionBadge } from "@/components/sidebar/SessionBadge";
import { terminalCache, type CachedTerminal } from "@/components/panes/terminal/terminal-lifecycle";
import { requestCloseTab } from "./close-tab";
import { SdkSessionPlaceholderPane } from "./SdkSessionPlaceholderPane";
import { TabContent } from "./TabContent";
import { TabItem } from "./TabItem";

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
    closeConnection("sdk-ui", "detach");
    resetBackend("sdk-ui");
    servers.splice(0).forEach((server) => server.stop());
    useSessionStore.setState({
        tabsByWorkspace: {},
        activeTabByWorkspace: {},
        sessionStatus: {},
        pendingRequestsBySession: {},
    });
    useUIStore.setState({ masterWorkspaceActive: false });
});

function mount(node: React.ReactNode): HTMLElement {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    // Prevent happy-dom click events from bubbling to monaco-editor's WebKit
    // clipboard workaround on document, which rejects an unhandled DeferredPromise
    // on the second click in happy-dom.
    container.addEventListener("click", (event) => event.stopPropagation());
    act(() => {
        root?.render(node);
    });
    return container;
}

const sdkTab: Tab = {
    id: "sdk-1",
    type: "claude",
    label: "Claude Mobile",
    sessionId: "sdk-1",
    sessionMode: "sdk",
    sessionState: "live",
    cwd: "/Users/me/project",
};

describe("SdkSessionPlaceholderPane and desktop SDK indicators", () => {
    test("renders agent icon, label, SDK badge, live status, pending approvals, cwd, note, and Close button", () => {
        useSessionStore.setState({
            sessionStatus: { "sdk-1": "attention" },
            pendingRequestsBySession: {
                "sdk-1": { backendId: "sdk-ui", count: 2 },
            },
        });

        let closed = false;
        const el = mount(
            <SdkSessionPlaceholderPane
                tab={sdkTab}
                onClose={() => {
                    closed = true;
                }}
            />,
        );

        expect(el.textContent).toContain("Claude Mobile");
        expect(el.textContent).toContain("SDK");
        expect(el.textContent).toContain("Needs attention");
        expect(el.textContent).toContain("2 pending approvals");
        expect(el.textContent).toContain("/Users/me/project");
        expect(el.textContent).toContain(
            "Started for Mobile Companion. Open Taskflow on your phone to interact with this session.",
        );
        expect(el.querySelector("svg")).not.toBeNull();

        const closeButton = Array.from(el.querySelectorAll("button")).find((btn) =>
            btn.textContent?.includes("Close Session"),
        );
        expect(closeButton).toBeTruthy();
        act(() => {
            closeButton?.click();
        });
        expect(closed).toBe(true);
    });

    test("TabContent renders SdkSessionPlaceholderPane with zero PTY requests and closes via SESSION_CLOSE", async () => {
        const requests: Array<{ type: string; payload: unknown }> = [];
        const server = startTestServer("sdk-ui", (type, payload) => {
            requests.push({ type, payload });
            if (type === MSG.MASTER_SESSIONS_LIST) return { sessions: [] };
            if (type === MSG.TASK_LIST) return { tasks: [] };
            if (type === MSG.PROJECT_LIST) return { projects: [] };
            return {};
        });
        servers.push(server);
        await openConnection("sdk-ui", server.origin);
        setPrimary("sdk-ui");
        useUIStore.setState({ masterWorkspaceActive: true });
        useSessionStore.setState({
            tabsByWorkspace: { master: [sdkTab] },
            activeTabByWorkspace: { master: sdkTab.id },
            sessionStatus: { "sdk-1": "working" },
        });

        const el = mount(
            <TabContent
                tabs={[sdkTab]}
                activeTabId={sdkTab.id}
                workspaceKey="master"
                paneFocused
            />,
        );
        await act(async () => {
            await Bun.sleep(30);
        });

        expect(el.textContent).toContain("Started for Mobile Companion.");
        expect(el.textContent).toContain("Working");

        const ptyRequests = requests.filter((req) =>
            (
                [
                    MSG.SESSION_SNAPSHOT,
                    MSG.SESSION_HISTORY,
                    MSG.TERMINAL_RESIZE,
                    MSG.SESSION_INPUT,
                ] as string[]
            ).includes(req.type),
        );
        expect(ptyRequests).toEqual([]);

        const closeButton = Array.from(el.querySelectorAll("button")).find((btn) =>
            btn.textContent?.includes("Close Session"),
        );
        expect(closeButton).toBeTruthy();
        await act(async () => {
            closeButton?.click();
            await Bun.sleep(30);
        });

        expect(requests.some((req) => req.type === MSG.SESSION_CLOSE)).toBe(true);
    });

    test("TabItem and SessionBadge display compact SDK and pending approval badges", () => {
        useSessionStore.setState({
            sessionStatus: { "sdk-1": "working" },
            pendingRequestsBySession: {
                "sdk-1": { backendId: "sdk-ui", count: 3 },
            },
        });

        const sessionRef: SessionRef = {
            id: "sdk-1",
            type: "claude",
            mode: "sdk",
            label: "Claude Mobile",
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

        expect(el.textContent).toContain("Claude Mobile");
        expect(el.textContent).toContain("SDK");
        expect(el.querySelectorAll('[aria-label="3 pending approvals"]').length).toBe(2);
    });

    test("requestCloseTab skips destroyTerminal for SDK tabs while still closing the session", async () => {
        let disposed = false;
        const noop = () => {};
        terminalCache.set(sdkTab.id, {
            element: document.createElement("div"),
            unsubOutput: noop,
            unsubExit: noop,
            unsubRecovery: noop,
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
        setPrimary("sdk-ui");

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
